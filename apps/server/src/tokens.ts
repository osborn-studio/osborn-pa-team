import type { Deps } from './app.js'
import { seal, unseal } from './crypto/seal.js'
import type { Db } from './db/index.js'
import { refresh, type Tokens } from './feishu/oauth.js'

export class MissingGrant extends Error {}

async function store(db: Db, key: Buffer, time: Date, userId: string, org: string, tokens: Tokens, scopes: string[]) {
  const expiry = (seconds: number) => new Date(time.getTime() + seconds * 1000)
  const encrypt = (value: string) => seal(key, userId, value)
  if (!tokens.expires_in) throw new Error('Missing calendar token lifetime')
  await db.query(`
    INSERT INTO feishu_tokens
      (user_id, access_token_enc, refresh_token_enc, scopes, access_expires_at, refresh_expires_at, updated_at, org)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    ON CONFLICT (user_id) DO UPDATE SET
      access_token_enc = EXCLUDED.access_token_enc, refresh_token_enc = EXCLUDED.refresh_token_enc,
      scopes = EXCLUDED.scopes, access_expires_at = EXCLUDED.access_expires_at,
      refresh_expires_at = EXCLUDED.refresh_expires_at, updated_at = EXCLUDED.updated_at`,
    [userId, encrypt(tokens.access_token), tokens.refresh_token ? encrypt(tokens.refresh_token) : null,
      scopes, expiry(tokens.expires_in), tokens.refresh_token_expires_in ? expiry(tokens.refresh_token_expires_in) : null,
      time, org])
}

export async function saveTokens({ config, db, now }: Deps, userId: string, tokens: Tokens, org: string) {
  const scopes = tokens.scope?.split(/\s+/).filter(Boolean) ?? []
  const canWrite = scopes.includes('calendar:calendar')
  const time = now()
  await db.tx(async tx => {
    await tx.query("SELECT set_config('app.org', $1, true)", [org])
    await tx.query(`
      INSERT INTO calendar_connections (org, user_id, can_write, next_run_at)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (user_id) DO UPDATE SET can_write = EXCLUDED.can_write,
        status = 'ok', failures = 0, last_error = NULL, subscribed_at = NULL, next_run_at = EXCLUDED.next_run_at`,
    [org, userId, canWrite, time])
    await store(tx, config.tokenKey, time, userId, org, tokens, scopes)
    if (canWrite) {
      await tx.query(`UPDATE blocks SET sync = 'pending'
        WHERE org = $1 AND owner_id = $2 AND source = 'app' AND end_at > $3`, [org, userId, time])
    }
  })
}

interface Stored {
  org: string
  scopes: string[]
  access_token_enc: Uint8Array
  refresh_token_enc: Uint8Array | null
  access_expires_at: Date
  refresh_expires_at: Date | null
}

export function accessToken({ config, db, now, fetch }: Deps, userId: string) {
  return db.tx(async tx => {
    const { rows: [row] } = await tx.query<Stored>(
      'SELECT * FROM feishu_tokens WHERE user_id = $1 FOR UPDATE', [userId])
    if (!row) throw new MissingGrant()
    const org = config.orgs.get(row.org)
    if (!org) throw new MissingGrant()
    const time = now()
    const decrypt = (value: Uint8Array) => unseal(config.tokenKey, userId, value)
    if (row.access_expires_at.getTime() > time.getTime() + 300_000) return decrypt(row.access_token_enc)
    if (!row.refresh_token_enc || (row.refresh_expires_at && row.refresh_expires_at <= time)) {
      throw new MissingGrant()
    }
    const tokens = await refresh(org, decrypt(row.refresh_token_enc), fetch)
    await store(tx, config.tokenKey, time, userId, row.org, tokens, row.scopes)
    return tokens.access_token
  })
}
