import { readFile } from 'node:fs/promises'
import { Client, Pool } from 'pg'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { postgres, type Db } from '../src/db/index.js'
import { migrate } from '../src/db/migrate.js'
import { database } from './database.js'

const { db, close } = database()
afterAll(close)

function asApp<T>(org: string | null, fn: (tx: Db) => Promise<T>) {
  return db.tx(async tx => {
    await tx.query('SET LOCAL ROLE ospa_app')
    if (org) await tx.query("SELECT set_config('app.org', $1, true)", [org])
    return fn(tx)
  })
}

const goalSql = 'INSERT INTO goals (org, ref, owner_id, title) VALUES ($1, $2, $3, $4)'
const anna = '00000000-0000-4000-8000-000000000001'
const bo = '00000000-0000-4000-8000-000000000002'
let pending: string[]
beforeAll(async () => {
  await db.query(await readFile(new URL('../migrations/001_init.sql', import.meta.url), 'utf8'))
  await db.query(`
    CREATE TABLE schema_migrations (filename text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());
    INSERT INTO schema_migrations (filename) VALUES ('001_init.sql');
    INSERT INTO users (id, org, open_id, name, created_at, last_login_at) VALUES
      ('${anna}', 'a', 'first', '小安', '2026-12-21', now()),
      ('${bo}', 'b', 'first', '小博', '2026-12-21', now()),
      (gen_random_uuid(), 'a', 'second', '小吴', '2026-12-22', now());
    INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ('hash', '${anna}', now() + interval '1 day');
    INSERT INTO feishu_tokens (user_id, access_token_enc, scopes, access_expires_at)
      VALUES ('${bo}', 'ciphertext', '{calendar:calendar:readonly}', now() + interval '1 hour'),
        ('${anna}', 'other', '{offline_access,calendar:calendar}', now() + interval '1 hour');
    INSERT INTO login_attempts (state_hash, org, purpose, code_verifier, user_id, expires_at)
      VALUES ('state', 'a', 'calendar', 'verifier', '${anna}', now() + interval '1 minute');
  `)
  pending = await migrate(db)
  await asApp('a', tx => tx.query(goalSql, ['a', 'G-1', anna, '目标甲']))
  await asApp('b', tx => tx.query(goalSql, ['b', 'G-1', bo, '目标乙']))
}, 20000)

it('logs a checked-out client error and discards the connection when the session ends', async () => {
  const client = Object.assign(new Client(), { release: vi.fn() })
  const connect = vi.spyOn(Pool.prototype, 'connect').mockImplementationOnce(async () => client)
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  const pool = postgres('')
  try {
    await pool.db.session(async () => {
      client.emit('error', Object.assign(new Error('private'), { code: 'ECONNRESET' }))
    })
    expect(client.release).toHaveBeenCalledExactlyOnceWith(true)
    expect(client.listenerCount('error')).toBe(0)
    const line = String(stderr.mock.calls[0]?.[0])
    expect(JSON.parse(line)).toMatchObject({ event: 'database.failed', errorCode: 'ECONNRESET' })
    expect(line).not.toContain('private')
  } finally {
    stderr.mockRestore()
    connect.mockRestore()
    await pool.close()
  }
})

it('applies pending migrations only once under the lock', async () => {
  expect(pending).toEqual(['002_core.sql', '003_tasks_recent.sql', '004_calendar_sync.sql', '005_apps.sql'])
  expect(await migrate(db)).toEqual([])
  expect((await db.query('SELECT * FROM schema_migrations')).rows).toHaveLength(5)
})

it('schedules existing grants with their actual scopes and limits app writes to scheduling', async () => {
  expect((await db.query(`
    SELECT org, user_id, can_write, status, failures, next_run_at <= now() AS due
    FROM calendar_connections ORDER BY org`)).rows).toEqual([
    { org: 'a', user_id: anna, can_write: true, status: 'ok', failures: 0, due: true },
    { org: 'b', user_id: bo, can_write: false, status: 'ok', failures: 0, due: true },
  ])
  await asApp('a', async tx => {
    expect((await tx.query(`UPDATE calendar_connections SET requested_at = now(), next_run_at = now()
      RETURNING user_id`)).rows).toEqual([{ user_id: anna }])
  })
  await expect(asApp('b', tx => tx.query('UPDATE calendar_connections SET can_write = true')))
    .rejects.toMatchObject({ code: '42501' })
  await asApp(null, async tx => {
    expect((await tx.query('SELECT * FROM calendar_connections')).rows).toEqual([])
  })
})

it('preserves phase 0 accounts and credentials and promotes the first user of each company', async () => {
  expect((await db.query('SELECT org, name, active, role FROM users ORDER BY org, created_at')).rows).toEqual([
    { org: 'a', name: '小安', active: true, role: 'manager' },
    { org: 'a', name: '小吴', active: true, role: 'member' },
    { org: 'b', name: '小博', active: true, role: 'manager' },
  ])
  expect((await db.query("SELECT org, user_id FROM sessions WHERE token_hash = 'hash'")).rows)
    .toEqual([{ org: 'a', user_id: anna }])
  expect((await db.query("SELECT org, user_id FROM feishu_tokens WHERE access_token_enc = 'ciphertext'")).rows)
    .toEqual([{ org: 'b', user_id: bo }])
  expect((await db.query("SELECT org, user_id FROM login_attempts WHERE state_hash = 'state'")).rows)
    .toEqual([{ org: 'a', user_id: anna }])
})

it('scopes unfiltered reads to the transaction and denies reads with no company', async () => {
  await asApp('a', async tx => {
    expect((await tx.query('SELECT org FROM users')).rows).toEqual([{ org: 'a' }, { org: 'a' }])
    expect((await tx.query('SELECT title FROM goals')).rows).toEqual([{ title: '目标甲' }])
  })
  await asApp(null, async tx => {
    expect((await tx.query('SELECT * FROM users')).rows).toEqual([])
    expect((await tx.query('SELECT * FROM goals')).rows).toEqual([])
  })
})

it('rejects both a foreign row and a local row referencing a foreign user', async () => {
  await expect(asApp('a', tx => tx.query(goalSql, ['b', 'G-2', bo, '跨企业写入'])))
    .rejects.toMatchObject({ code: '42501' })
  await expect(asApp('a', tx => tx.query(goalSql, ['a', 'G-2', bo, '跨企业引用'])))
    .rejects.toMatchObject({ code: '23503' })
  const foreign = await asApp('b', tx => tx.query<{ id: string }>('SELECT id FROM goals'))
  await expect(asApp('a', tx => tx.query(`INSERT INTO activity
    (org, actor_id, record_type, record_id, action, changes) VALUES ('a', $1, 'goal', $2, 'update', '[]')`,
  [anna, foreign.rows[0]!.id]))).rejects.toMatchObject({ code: '23503' })
})

it('forces row security on company tables and keeps credentials inaccessible to the application role', async () => {
  expect((await db.query(`
    SELECT relname FROM pg_class c JOIN pg_attribute a ON c.oid = a.attrelid
    WHERE c.relnamespace = current_schema()::regnamespace AND c.relkind = 'r' AND a.attname = 'org'
      AND NOT (c.relrowsecurity AND c.relforcerowsecurity)
  `)).rows).toEqual([])
  expect((await db.query(`
    SELECT rolcanlogin, rolbypassrls, rolsuper FROM pg_roles WHERE rolname = 'ospa_app'
  `)).rows).toEqual([{ rolcanlogin: false, rolbypassrls: false, rolsuper: false }])
  for (const table of ['sessions', 'login_attempts', 'feishu_tokens', 'cli_tokens', 'block_events']) {
    expect((await db.query(`
      SELECT has_table_privilege('ospa_app', $1::text, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') AS allowed
    `, [table])).rows).toEqual([{ allowed: false }])
  }
})
