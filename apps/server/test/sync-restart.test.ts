import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ActivityList, BlockWrite, Goal, Me, Project, Task } from '@ospa/contract'
import { expect, it, vi } from 'vitest'
import { buildApp } from '../src/app.js'
import { syncRound } from '../src/calendar-sync.js'
import { loadConfig } from '../src/config.js'
import { migrate } from '../src/db/migrate.js'
import { CalendarDispatcher } from '../src/feishu/events.js'
import { createSession, sessionCookie } from '../src/session.js'
import { saveTokens } from '../src/tokens.js'
import { embeddedDatabase } from './database.js'
import { FakeFeishu, times } from './fake-feishu.js'
import { env } from './fixtures.js'

vi.mock('@larksuiteoapi/node-sdk', () => ({ EventDispatcher: class {} }))

it('recovers one linked task and one calendar event after a lost create response and a database restart', async () => {
  const scratch = process.env.OSSTACK_SCRATCH_ROOT || join(tmpdir(), 'osstack')
  await mkdir(scratch, { recursive: true })
  const directory = await mkdtemp(join(scratch, 'ospa-restart-'))
  const fake = new FakeFeishu()
  let time = Date.parse('2026-12-23T08:00:00Z')
  const now = () => new Date(time)
  const cookies: Record<string, string> = {}
  const taskKey = randomUUID()
  const change = {
    header: { tenant_key: env.ORG_DM_TENANT_KEY, event_type: 'calendar.calendar.event.changed_v4' },
    event: { user_id_list: [{ open_id: 'owner' }] },
  }

  function open() {
    const { db, close } = embeddedDatabase(directory)
    const config = { ...loadConfig(env), webDist: join(import.meta.dirname, 'site') }
    const deps = { db, config, now, fetch: fake.fetch, log: () => {} }
    const app = buildApp(deps)
    const dispatcher = new CalendarDispatcher(db, config.orgs.get('dm')!, now, deps.log)
    async function send(method: 'GET' | 'POST' | 'PATCH', path: string, payload?: object, key: string = randomUUID()) {
      const res = await app.inject({ method, url: '/api/' + path, cookies, payload,
        headers: { origin: config.publicOrigin, 'idempotency-key': key } })
      expect(res.statusCode, path).toBe(method === 'POST' ? 201 : 200)
      return res.json() as unknown
    }
    async function shutdown() {
      try { await app.close() } finally { await close() }
    }
    return { deps, send, notify: () => dispatcher.invoke(change), shutdown }
  }

  async function run<T>(work: (server: ReturnType<typeof open>) => Promise<T>) {
    const server = open()
    try { return await work(server) } finally { await server.shutdown() }
  }

  try {
    const initial = await run(async ({ deps, send, notify }) => {
      await migrate(deps.db)
      cookies[sessionCookie] = await createSession(deps.db, 'dm', { open_id: 'owner', name: '甲' }, now())
      const owner = Me.parse(await send('GET', 'me')).id
      await saveTokens(deps, owner, { access_token: 'access', refresh_token: 'refresh',
        expires_in: 7200, scope: 'calendar:calendar' }, 'dm')
      const project = Project.parse(await send('POST', 'projects', { title: '交付' }))
      const goal = Goal.parse(await send('POST', 'goals', { title: '验收', projectId: project.ref }))
      const body = { title: '初稿', projectId: project.id, goalId: goal.ref }
      const task = Task.parse(await send('POST', 'tasks', body, taskKey))
      const block = BlockWrite.parse(await send('POST', 'blocks', { ...times, taskId: task.ref, goalId: goal.id }))
      const done = Task.parse(await send('PATCH', 'tasks/' + task.ref, { version: 1, status: 'done' }))
      expect(Date.parse(done.doneAt!)).toBe(time)
      const history = 'activity?record=' + task.id + '&since=' + now().toISOString()
      const first = ActivityList.parse(await send('GET', history + '&limit=1'))
      expect(first.nextCursor).toBe('1')
      fake.fail('create', 'after')
      await syncRound(deps, owner)
      expect(fake.events.size).toBe(1)
      expect(Me.parse(await send('GET', 'me')).calendar.failing).toBe(true)
      await notify()
      return { owner, project, goal, body, task, block, done, history, first }
    })

    // No provider-side key cache or in-memory app state can mask a missing reservation.
    fake.keys.clear()
    time += 5000
    await run(async ({ deps, send, notify }) => {
      const { owner, project, goal, body, task, block, done, history, first } = initial
      const { db } = deps
      expect(await migrate(db)).toEqual([])
      await notify()
      expect((await db.query('SELECT requested_at, failures FROM calendar_connections')).rows)
        .toEqual([{ requested_at: new Date(time - 5000), failures: 1 }])
      expect(await send('POST', 'tasks', body, taskKey)).toEqual(task)
      expect(await send('GET', 'tasks/' + task.id)).toEqual(done)
      expect(await send('GET', 'tasks?status=all')).toEqual({ items: [done], nextCursor: null })
      // Finish the frozen page set before resuming writes. Both rows share the same timestamp.
      const last = ActivityList.parse(await send('GET', history + '&limit=1&cursor=' + first.nextCursor))
      expect(last.nextCursor).toBeNull()
      const prior = [...first.items, ...last.items]
      expect(prior.map(a => a.action).sort()).toEqual(['create', 'update'])
      expect(prior[0]!.id).not.toBe(prior[1]!.id)
      await send('PATCH', 'tasks/' + task.id, { version: done.version, status: 'doing', title: '复核' })
      await syncRound(deps, owner)
      await notify()
      time += 1000
      await syncRound(deps, owner)
      expect(fake.writes.map(w => w.action)).toEqual(['create', 'patch'])
      expect(fake.events.size).toBe(1)
      const [event] = fake.events.values()
      expect(event!.summary).toBe('复核')
      expect((await db.query(`SELECT t.project_id, t.goal_id, t.status, t.done_at, t.version,
          b.id, b.sync, e.remote_id FROM tasks t JOIN blocks b ON b.org = t.org AND b.task_id = t.id
          AND b.goal_id = t.goal_id JOIN block_events e ON e.org = b.org AND e.block_id = b.id`)).rows)
        .toEqual([{ project_id: project.id, goal_id: goal.id, status: 'doing', done_at: null,
          version: 3, id: block.id, sync: 'synced', remote_id: event!.event_id }])
      const replay = ActivityList.parse(await send('GET', history))
      expect(replay.items).toEqual([expect.objectContaining({ record: task.id, action: 'update' }), ...prior])
      expect(new Set(replay.items.map(a => a.id)).size).toBe(3)
      expect(Me.parse(await send('GET', 'me')).calendar).toMatchObject({ status: 'write', failing: false })
      expect((await db.query('SELECT requested_at, last_sync_at, failures FROM calendar_connections')).rows)
        .toEqual([{ requested_at: null, last_sync_at: now(), failures: 0 }])
    })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}, 30000)
