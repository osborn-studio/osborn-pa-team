import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { loadConfig } from '../src/config.js'
import { seal } from '../src/crypto/seal.js'
import { migrate } from '../src/db/migrate.js'
import { verifyRestore } from '../src/db/verify-restore.js'
import { env } from './fixtures.js'
import { privatePg17 } from './private-pg17.js'

it('requires explicit existing-member mode for a restore', () => {
  expect(loadConfig(env).existingMembersOnly).toBe(false)
  expect(() => loadConfig({ ...env, EXISTING_MEMBERS_ONLY: 'yes' })).toThrow('EXISTING_MEMBERS_ONLY')
  expect(() => loadConfig({ ...env, RESTORED_CLUSTER_ID: '123' })).toThrow('EXISTING_MEMBERS_ONLY')
  expect(() => loadConfig({ ...env, RESTORED_CLUSTER_ID: '123', EXISTING_MEMBERS_ONLY: 'true' })).toThrow('CRM_APP_USER_ID')
  expect(() => loadConfig({ ...env, RESTORED_CLUSTER_ID: '0', EXISTING_MEMBERS_ONLY: 'true' })).toThrow('RESTORED_CLUSTER_ID')
})

const bin = process.env.OSPA_TEST_PG17_BIN
it.skipIf(!bin)('checks restored identity, active manager, migration set and encrypted grants without rotating them', async () => {
  const pg = privatePg17(bin!)
  try {
    const { db } = pg.create('ospa')
    const directory = new URL('../migrations/', import.meta.url)
    const { rows: [row] } = await db.query<{ id: string }>('SELECT system_identifier::text AS id FROM pg_control_system()')
    const appId = randomUUID()
    const config = loadConfig({ ...env, CRM_APP_USER_ID: appId, RESTORED_CLUSTER_ID: row!.id, EXISTING_MEMBERS_ONLY: 'true' })
    const check = () => verifyRestore(db, config, directory)
    await expect(check()).rejects.toThrow()
    expect((await db.query("SELECT to_regclass('public.users') AS users")).rows).toEqual([{ users: null }])
    await migrate(db)
    await expect(check()).rejects.toThrow('No active manager')
    const id = randomUUID()
    await db.query("INSERT INTO users (id,org,open_id,name,role,last_login_at) VALUES ($1,'dm','a','A','manager',now())", [id])
    await db.query(`INSERT INTO feishu_tokens
      (org,user_id,access_token_enc,refresh_token_enc,scopes,access_expires_at,updated_at)
      VALUES ('dm',$1,$2,$3,'{}',now(),now())`, [id, seal(config.tokenKey,id,'sample'),seal(config.tokenKey,id,'sample2')])
    await expect(check()).rejects.toThrow('CRM application')
    await db.query(`INSERT INTO users (id,org,open_id,name,role,last_login_at,app_access)
      VALUES ($1,'dm','app:sample','app','member',now(),'write')`, [appId])
    await db.query(`INSERT INTO cli_tokens(org,user_id,token_hash,name,expires_at)
      VALUES ('dm',$1,$2,'fixture',now()+interval '1 day')`, [appId,Buffer.alloc(32)])
    await check()
    await expect(verifyRestore(db, { ...config, restoredClusterId: '1' }, directory)).rejects.toThrow('destination')
    await expect(verifyRestore(db, { ...config, tokenKey: Buffer.alloc(32,9) }, directory)).rejects.toThrow()
    await db.query("INSERT INTO schema_migrations(filename) VALUES ('unexpected.sql')")
    await expect(check()).rejects.toThrow('migration set')
  } finally { await pg.close() }
}, 30000)
