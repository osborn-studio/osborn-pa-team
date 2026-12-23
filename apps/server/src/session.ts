import { createHash, randomBytes } from 'node:crypto'
import type { FastifyRequest } from 'fastify'
import type { Deps } from './app.js'
import type { Db } from './db/index.js'
import type { Profile } from './feishu/oauth.js'

export const sessionCookie = '__Host-ospa_session'
export const loginCookie = '__Host-ospa_login'
export const flags = { secure: true, httpOnly: true, sameSite: 'lax', path: '/' } as const
export const sessionSeconds = 30 * 86400
export const randomToken = () => randomBytes(32).toString('base64url')
export const hash = (value: string) => createHash('sha256').update(value).digest()

interface User {
  id: string
  org: string
  open_id: string
  name: string
  avatar_url: string | null
  calendar_connected: boolean
}

export async function currentUser({ db, now, config }: Deps, req: FastifyRequest) {
  const token = req.cookies[sessionCookie]
  if (!token) return
  const { rows: [user] } = await db.query<User>(`
    SELECT u.id, u.org, u.open_id, u.name, u.avatar_url,
      EXISTS (SELECT 1 FROM feishu_tokens t WHERE t.user_id = u.id AND t.access_expires_at > $2)
        AS calendar_connected
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = $1 AND s.expires_at > $2`, [hash(token), now()])
  if (!user) return
  const org = config.orgs.get(user.org)
  if (org) return { ...user, org }
}

export function createSession(db: Db, org: string, profile: Profile, now: Date) {
  return db.tx(async tx => {
    const { rows: [user] } = await tx.query<{ id: string }>(`
      INSERT INTO users (org, open_id, union_id, name, avatar_url, created_at, last_login_at)
      VALUES ($1, $2, $3, $4, $5, $6, $6)
      ON CONFLICT (org, open_id) DO UPDATE SET
        union_id = EXCLUDED.union_id, name = EXCLUDED.name,
        avatar_url = EXCLUDED.avatar_url, last_login_at = EXCLUDED.last_login_at
      RETURNING id`, [org, profile.open_id, profile.union_id ?? null, profile.name, profile.avatar_url ?? null, now])
    if (!user) throw new Error('Login failed')
    const token = randomToken()
    await tx.query(`INSERT INTO sessions (token_hash, user_id, created_at, expires_at)
      VALUES ($1, $2, $3, $4)`, [hash(token), user.id, now, new Date(now.getTime() + sessionSeconds * 1000)])
    return token
  })
}
