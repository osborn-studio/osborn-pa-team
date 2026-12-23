import type { Deps } from './app.js'
import { seal, unseal } from './crypto/seal.js'
import type { Tokens } from './feishu/oauth.js'

export async function saveTokens({ config, db, now }: Deps, userId: string, tokens: Tokens, org: string) {
  const time = now()
  const expiry = (seconds: number) => new Date(time.getTime() + seconds * 1000)
  const encrypt = (value: string) => seal(config.tokenKey, userId, value)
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
      tokens.scope?.split(/\s+/).filter(Boolean) ?? [], expiry(tokens.expires_in),
      tokens.refresh_token_expires_in ? expiry(tokens.refresh_token_expires_in) : null, time, org])
}

export async function accessToken({ config, db, now }: Deps, userId: string) {
  const { rows: [row] } = await db.query<{ access_token_enc: Uint8Array }>(
    'SELECT access_token_enc FROM feishu_tokens WHERE user_id = $1 AND access_expires_at > $2',
    [userId, now()])
  if (row) return unseal(config.tokenKey, userId, row.access_token_enc)
}
