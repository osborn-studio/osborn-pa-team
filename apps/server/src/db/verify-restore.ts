import { readdir } from 'node:fs/promises'
import type { Config } from '../config.js'
import { unseal } from '../crypto/seal.js'
import type { Db } from './index.js'

// Cloud activation is a restore of an existing installation. It must not repair
// an empty or older database, start consumers or refresh credentials on failure.
export async function verifyRestore(db: Db, config: Config, directory: URL) {
  const files = (await readdir(directory)).filter(file => file.endsWith('.sql')).sort()
  if (!config.restoredClusterId || !config.crmAppUserId || !config.existingMembersOnly || config.orgs.size !== 1 || !files.length) {
    throw new Error('Missing restore configuration')
  }
  await db.tx(async tx => {
    await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
    await tx.query("SET LOCAL statement_timeout = '8s'")
    await tx.query("SET LOCAL lock_timeout = '500ms'")
    await tx.query('SET LOCAL row_security = off')
    const { rows: [cluster] } = await tx.query<{ ok: boolean }>(`
      SELECT system_identifier::text = $1 AND current_database() = 'ospa'
        AND current_setting('server_version_num')::int / 10000 = 17
        AND NOT pg_is_in_recovery() AS ok FROM pg_catalog.pg_control_system()`, [config.restoredClusterId])
    if (!cluster?.ok) throw new Error('Unverified restore destination')
    const { rows } = await tx.query<{ filename: string }>(
      'SELECT filename FROM public.schema_migrations ORDER BY filename COLLATE "C"')
    if (files.length !== rows.length || files.some((name, i) => name !== rows[i]?.filename)) {
      throw new Error('Unexpected migration set')
    }
    const managers = await tx.query(`SELECT 1 FROM public.users
      WHERE org = $1 AND active AND role = 'manager' AND app_access IS NULL LIMIT 1`, [...config.orgs.keys()])
    if (!managers.rows.length) throw new Error('No active manager')
    const caller = await tx.query(`SELECT 1 FROM public.users u JOIN public.cli_tokens t
      ON (u.org,u.id) = (t.org,t.user_id)
      WHERE u.org = $1 AND u.id = $2 AND u.active AND u.app_access = 'write'
        AND t.revoked_at IS NULL AND t.expires_at > now() LIMIT 1`, [...config.orgs.keys(), config.crmAppUserId])
    if (!caller.rows.length) throw new Error('Unverified CRM application binding')
    // Validate every preserved grant in memory only, including inactive orgs.
    // Never call accessToken(), which might rotate a live refresh token.
    const grants = await tx.query<{
      user_id: string, access_token_enc: Uint8Array, refresh_token_enc: Uint8Array | null,
    }>('SELECT user_id, access_token_enc, refresh_token_enc FROM public.feishu_tokens')
    for (const grant of grants.rows) {
      unseal(config.tokenKey, grant.user_id, grant.access_token_enc)
      if (grant.refresh_token_enc) unseal(config.tokenKey, grant.user_id, grant.refresh_token_enc)
    }
  })
}
