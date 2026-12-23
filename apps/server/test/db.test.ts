import { readFile } from 'node:fs/promises'
import { afterAll, beforeAll, expect, it } from 'vitest'
import type { Db } from '../src/db/index.js'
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
      VALUES ('${bo}', 'ciphertext', '{}', now() + interval '1 hour');
    INSERT INTO login_attempts (state_hash, org, purpose, code_verifier, user_id, expires_at)
      VALUES ('state', 'a', 'calendar', 'verifier', '${anna}', now() + interval '1 minute');
  `)
  pending = await migrate(db)
  await asApp('a', tx => tx.query(goalSql, ['a', 'G-1', anna, '目标甲']))
  await asApp('b', tx => tx.query(goalSql, ['b', 'G-1', bo, '目标乙']))
}, 20000)

it('applies pending migrations only once under the lock', async () => {
  expect(pending).toEqual(['002_core.sql', '003_tasks_recent.sql'])
  expect(await migrate(db)).toEqual([])
  expect((await db.query('SELECT * FROM schema_migrations')).rows).toHaveLength(3)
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
  for (const table of ['sessions', 'login_attempts', 'feishu_tokens', 'cli_tokens']) {
    expect((await db.query(`
      SELECT has_table_privilege('ospa_app', $1::text, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') AS allowed
    `, [table])).rows).toEqual([{ allowed: false }])
  }
})
