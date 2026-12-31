import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { ActivityList, BlockWrite, Goal, Project, Task } from '@ospa/contract'
import { beforeAll, describe, expect, it } from 'vitest'
import { buildApp, type Deps } from '../src/app.js'
import { syncRound } from '../src/calendar-sync.js'
import { loadConfig } from '../src/config.js'
import type { Db } from '../src/db/index.js'
import { migrate } from '../src/db/migrate.js'
import { hash, sessionCookie } from '../src/session.js'
import { saveTokens } from '../src/tokens.js'
import { FakeFeishu, times } from './fake-feishu.js'
import { env } from './fixtures.js'
import { privatePg17 } from './private-pg17.js'

const bin = process.env.OSPA_TEST_PG17_BIN
const owner = randomUUID(), member = randomUUID(), colleague = randomUUID(), outsider = randomUUID(), writer = randomUUID()
const start = Date.parse('2026-12-23T08:00:00Z')
const grant = { access_token: 'access', expires_in: 7200, scope: 'calendar:calendar' }

function service(db: Db, fake: FakeFeishu, now: () => Date) {
  const config = { ...loadConfig(env), webDist: join(import.meta.dirname, 'site') }
  config.orgs.set('other', { ...config.orgs.get('dm')!, slug: 'other' })
  const deps = { db, config, now, fetch: fake.fetch, log: () => {} }
  const app = buildApp(deps)
  async function send(actor: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, status: number,
    payload?: object, key: string = randomUUID()) {
    const result = await app.inject({ method, url: '/api/' + path, payload,
      cookies: actor === writer ? {} : { [sessionCookie]: actor },
      headers: { origin: config.publicOrigin, ...(actor === writer ? { authorization: 'Bearer ospa_fixture' } : {}),
        ...(method === 'POST' ? { 'idempotency-key': key } : {}) } })
    expect(result.statusCode, method + ' ' + path).toBe(status)
    return result.body ? result.json() as unknown : undefined
  }
  let closing: Promise<void> | undefined
  return { deps, send, close: () => closing ??= app.close() }
}

// Synthetic identities only. No sign-in, app key issuance or network requests.
async function seed(deps: Deps) {
  const { db, now } = deps
  await migrate(db)
  for (const [name, id] of Object.entries({ owner, member, colleague, outsider, writer })) {
    const org = id === outsider ? 'other' : 'dm'
    const role = id === writer || id === outsider ? 'manager' : 'member'
    await db.query(`INSERT INTO users (org, id, open_id, name, last_login_at, role, app_access)
      VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [org, id, id === writer ? 'app:' + id : name, name, now(), role, id === writer ? 'write' : null])
    const expires = new Date(+now() + 86400000)
    if (id === writer) {
      await db.query(`INSERT INTO cli_tokens (org, user_id, name, token_hash, expires_at)
        VALUES ($1, $2, 'fixture', $3, $4)`, [org, id, hash('ospa_fixture'), expires])
    } else {
      await db.query('INSERT INTO sessions (org, user_id, token_hash, expires_at) VALUES ($1,$2,$3,$4)',
        [org, id, hash(id), expires])
    }
  }
  await saveTokens(deps, owner, grant, 'dm')
}

async function manifest(db: Db) {
  const rows = async (sql: string) => (await db.query(sql)).rows
  const tables = await rows(`SELECT quote_ident(relname) AS name, relrowsecurity, relforcerowsecurity
    FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' ORDER BY relname`)
  const counts = await rows(tables.map(({ name }, i) =>
    `SELECT ${i} AS position, count(*)::int AS n FROM ${name}`).join(' UNION ALL ') + ' ORDER BY position')
  return {
    tables, counts,
    indexes: await rows(`SELECT c.relname, i.indisvalid, i.indisready, pg_get_indexdef(c.oid) AS definition
      FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
      WHERE c.relnamespace = 'public'::regnamespace ORDER BY c.relname`),
    migrations: await rows('SELECT filename, applied_at FROM schema_migrations ORDER BY filename'),
    counters: await rows('SELECT * FROM ref_counters ORDER BY org, prefix'),
    sequence: await rows('SELECT last_value, is_called FROM probe_events_id_seq'),
    operations: await rows('SELECT * FROM operations ORDER BY org, user_id, key'),
    queue: await rows('SELECT * FROM calendar_connections ORDER BY user_id'),
    links: await rows(`SELECT t.org, t.id, t.ref, t.creator_id, t.assignee_id, t.version, t.status, t.done_at,
        t.project_id, t.goal_id, g.project_id AS goal_project, b.id AS block, b.goal_id AS block_goal,
        b.owner_id, b.sync, e.key, e.remote_id, e.agreed
      FROM tasks t LEFT JOIN goals g ON g.org = t.org AND g.id = t.goal_id
      LEFT JOIN blocks b ON b.org = t.org AND b.task_id = t.id
      LEFT JOIN block_events e ON e.org = b.org AND e.block_id = b.id AND e.user_id = b.owner_id
      ORDER BY t.org, t.id, b.id`),
  }
}

type Manifest = Awaited<ReturnType<typeof manifest>>
function differences(a: Manifest, b: Manifest) {
  return (Object.keys(a) as (keyof Manifest)[]).filter(k => !isDeepStrictEqual(a[k], b[k]))
}

describe.skipIf(!bin)('private PostgreSQL 17', () => {
  let pg: ReturnType<typeof privatePg17>
  beforeAll(() => {
    pg = privatePg17(bin!)
    return () => pg.close()
  }, 30000)

  it.each(['same', 'copied'])('runs a competing process against the %s database during a pending create', async mode => {
    const first = pg.create(mode)
    const fake = new FakeFeishu()
    const server = service(first.db, fake, () => new Date(start))
    try {
      await seed(server.deps)
      await server.send(owner, 'POST', 'blocks', 201, { ...times, title: '安排' })
      const peer = mode === 'same' ? first : pg.create('independent')
      if (mode === 'copied') pg.restore(first.name, peer.name)
      const locks = async () => (await first.db.query(`SELECT FROM pg_locks WHERE locktype='advisory'
        AND classid=728317 AND granted AND database=(SELECT oid FROM pg_database WHERE datname=current_database())`)).rows
      let calls: string[] | undefined
      let held = 0
      fake.before = async ({ action }) => {
        if (action !== 'create') return
        // The first transaction is committed. Only the session-level lock still spans the network call.
        held = (await locks()).length
        const stdout = execFileSync(process.execPath, ['--import', 'tsx', join(import.meta.dirname, 'sync-peer.ts'),
          peer.url, owner, new Date(start).toISOString()], { timeout: 10000, encoding: 'utf8' })
        calls = JSON.parse(stdout)
      }
      await syncRound(server.deps, owner)
      expect(held).toBe(1)
      expect(await locks()).toHaveLength(0)
      expect(fake.writes.map(w => w.action)).toEqual(['create'])
      const links = async (db: Db) => (await db.query('SELECT key, remote_id FROM block_events')).rows
      const [local] = await links(first.db)
      expect(local?.remote_id).toBeTruthy()
      if (mode === 'same') {
        expect(calls).toEqual([])
      } else {
        // A snapshot taken before reservation lets both databases issue different creation keys.
        expect(calls?.filter(action => action === 'create')).toHaveLength(1)
        const [other] = await links(peer.db)
        expect(other?.remote_id).toBeTruthy()
        expect(other?.key).not.toBe(local?.key)
      }
    } finally {
      await server.close()
    }
  }, 20000)

  it('restores the frozen app task, visibility, watermarks and pending event into an empty database', async () => {
    const source = pg.create('source'), copy = pg.create('restored')
    const fake = new FakeFeishu()
    let time = start
    const now = () => new Date(time)
    const before = service(source.db, fake, now)
    const after = service(copy.db, fake, now)
    const key = randomUUID()
    const probe = `INSERT INTO probe_events (org, event_type, has_event_id) VALUES ('dm', 'fixture', false) RETURNING id`
    const visibility = async (send: typeof before.send, id: string) => {
      expect(await send(member, 'GET', 'tasks/' + id, 200)).toMatchObject({ id, canEdit: false })
      for (const viewer of [colleague, outsider]) {
        await send(viewer, 'GET', 'tasks/' + id, 404)
        expect(await send(viewer, 'GET', 'activity?record=' + id, 200)).toMatchObject({ items: [] })
      }
    }
    try {
      await seed(before.deps)
      const { send } = before
      expect(await send(writer, 'GET', 'me', 200)).toMatchObject({ id: writer, app: 'write', role: 'manager' })
      const project = Project.parse(await send(owner, 'POST', 'projects', 201, { title: '交付', memberIds: [member] }))
      const goal = Goal.parse(await send(owner, 'POST', 'goals', 201, { title: '验收', projectId: project.id }))
      const body = { title: '复核', assigneeId: owner, projectId: project.ref, goalId: goal.id }
      const task = Task.parse(await send(writer, 'POST', 'tasks', 201, body, key))
      expect(task).toMatchObject({ ref: 'T-1', version: 1, status: 'todo', creator: { id: writer },
        assignee: { id: owner }, goal: { id: goal.id }, project: { id: project.id } })
      expect(await send(writer, 'POST', 'tasks', 201, body, key)).toEqual(task)
      const block = BlockWrite.parse(await send(owner, 'POST', 'blocks', 201, { ...times, taskId: task.id, goalId: goal.id }))
      const edit = 'tasks/' + task.id
      const done = Task.parse(await send(writer, 'PATCH', edit, 200, { version: 1, status: 'done' }))
      expect(done).toMatchObject({ version: 2, status: 'done' })
      expect(Date.parse(done.doneAt!)).toBe(time)
      const history = 'activity?record=' + task.id + '&since=' + now().toISOString()
      const prior = ActivityList.parse(await send(writer, 'GET', history, 200)).items
      expect(prior.map(a => a.action).sort()).toEqual(['create', 'update'])
      await visibility(send, task.id)
      expect((await source.db.query(probe)).rows).toEqual([{ id: '1' }])
      fake.fail('create', 'after')
      await syncRound(before.deps, owner)
      await before.close()

      // No HTTP, event listener or poller is running at this point.
      const frozen = await manifest(source.db)
      expect(frozen.tables).toHaveLength(25)
      expect(frozen.migrations).toHaveLength(5)
      expect(frozen.indexes.map(i => i.relname)).toEqual(expect.arrayContaining(['tasks_recent', 'block_events_pkey']))
      expect(frozen.indexes.every(i => i.indisvalid && i.indisready)).toBe(true)
      expect(frozen.links).toMatchObject([{ id: task.id, project_id: project.id, goal_id: goal.id, block: block.id,
        goal_project: project.id, block_goal: goal.id, owner_id: owner, assignee_id: owner, creator_id: writer,
        sync: 'pending', remote_id: null, key: expect.any(String), status: 'done' }])
      expect(frozen.queue).toMatchObject([{ failures: 1, last_error: 'create', next_run_at: new Date(time + 5000) }])
      expect((await copy.db.query("SELECT FROM pg_tables WHERE schemaname = 'public'")).rows).toHaveLength(0)
      pg.restore(source.name, copy.name)
      expect(differences(frozen, await manifest(copy.db))).toEqual([])
      await copy.db.tx(async tx => {
        await tx.query('SAVEPOINT mismatch')
        await tx.query('UPDATE tasks SET goal_id = NULL WHERE id = $1', [task.id])
        expect(differences(frozen, await manifest(tx))).toEqual(['links'])
        await tx.query('ROLLBACK TO mismatch')
      })
      expect(differences(frozen, await manifest(copy.db))).toEqual([])
      expect(await migrate(copy.db)).toEqual([])

      const call = after.send
      await visibility(call, task.id)
      expect(await call(writer, 'POST', 'tasks', 201, body, key)).toEqual(task)
      expect(await call(writer, 'POST', 'tasks', 422, { ...body, title: '不同请求' }, key))
        .toMatchObject({ error: { code: 'key_reused' } })
      expect(await call(writer, 'GET', 'tasks/' + task.ref, 200)).toEqual(done)
      expect(await call(writer, 'PATCH', edit, 409, { version: 1, status: 'todo' }))
        .toMatchObject({ error: { code: 'conflict', current: done } })
      fake.keys.clear()
      time += 5000
      await syncRound(after.deps, owner)
      expect((await manifest(copy.db)).links).toMatchObject([{ block: block.id, sync: 'synced',
        remote_id: [...fake.events.keys()][0], key: frozen.links[0]!.key }])
      const reopened = Task.parse(await call(writer, 'PATCH', edit, 200, { version: 2, status: 'doing' }))
      expect(reopened).toMatchObject({ version: 3, status: 'doing', doneAt: null,
        goal: { id: goal.id }, project: { id: project.id } })
      expect(await call(writer, 'GET', 'tasks?status=all&goal=' + goal.ref, 200))
        .toEqual({ items: [reopened], nextCursor: null })
      const page = ActivityList.parse(await call(writer, 'GET', history + '&limit=2', 200))
      expect(page.nextCursor).toBe('2')
      const last = ActivityList.parse(await call(writer, 'GET', history + '&limit=2&cursor=' + page.nextCursor, 200))
      expect(last.nextCursor).toBeNull()
      const replay = [...page.items, ...last.items]
      expect(replay.slice(1)).toEqual(prior)
      expect(replay[0]).toMatchObject({ record: task.id, action: 'update', actor: { id: writer } })
      expect(replay[0]!.changes).toContainEqual({ field: 'status', old: 'done', new: 'doing' })
      expect(new Set(replay.map(a => a.id)).size).toBe(3)
      const since = encodeURIComponent(replay[0]!.createdAt)
      expect(await call(writer, 'GET', 'activity?record=' + task.ref + '&since=' + since, 200))
        .toEqual({ items: [replay[0]], nextCursor: null })
      await call(owner, 'DELETE', 'calendar', 204)
      await saveTokens(after.deps, owner, grant, 'dm')
      await syncRound(after.deps, owner)
      expect(fake.writes.map(w => w.action)).toEqual(['create'])
      expect(fake.events.size).toBe(1)
      expect((await manifest(copy.db)).links).toMatchObject([{ id: task.id, block: block.id, sync: 'synced' }])
      expect(await call(writer, 'POST', 'tasks', 201, { ...body, title: '下一项' })).toMatchObject({ ref: 'T-2' })
      expect((await copy.db.query(probe)).rows).toEqual([{ id: '2' }])
      expect(differences(frozen, await manifest(source.db))).toEqual([])
    } finally {
      await before.close()
      await after.close()
    }
  }, 30000)
})
