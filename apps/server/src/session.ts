import { createHash, randomBytes } from 'node:crypto'
import type { AppAccess, Role } from '@ospa/contract'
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

interface UserRow {
  id: string
  org: string
  open_id: string
  role: Role
  app: AppAccess | null
  name: string
  avatar_url: string | null
  token_id: string | null
}

export function isBearer(req: FastifyRequest) {
  return /^Bearer(?:\s|$)/i.test(req.headers.authorization ?? '')
}

export async function currentUser({ db, now, config }: Deps, req: FastifyRequest) {
  const bearer = isBearer(req)
  const token = bearer ? /^Bearer +(ospa_\S+)$/i.exec(req.headers.authorization!)?.[1] : req.cookies[sessionCookie]
  if (!token) return
  const { rows: [user] } = await db.query<UserRow>(`
    SELECT u.id, u.org, u.open_id, u.name, u.avatar_url, u.role, u.app_access AS app, ${bearer ? 's.id' : 'NULL'} AS token_id
    FROM ${bearer ? 'cli_tokens' : 'sessions'} s JOIN users u ON u.id = s.user_id AND u.org = s.org
    WHERE u.active AND s.token_hash = $1 AND s.expires_at > $2 ${bearer ? 'AND s.revoked_at IS NULL' : 'AND u.app_access IS NULL'}`,
  [hash(token), now()])
  if (!user) return
  // Gateway markers can only narrow a validated identity, never grant one.
  const channel = req.headers['x-ospa-channel']
  if (channel === 'personal' && (!bearer || user.app)) return
  if (channel === 'crm' && (!bearer || user.app !== 'write' || user.id !== config.crmAppUserId)) return
  const org = config.orgs.get(user.org)
  if (org) return { ...user, org }
}
export type User = NonNullable<Awaited<ReturnType<typeof currentUser>>>

export function createSession(db: Db, org: string, profile: Profile, now: Date, existingOnly = false) {
  return db.tx(async tx => {
    // Serialize the first two sign-ins so exactly one creates the initial manager.
    await tx.query('SELECT pg_advisory_xact_lock(728315, hashtext($1))', [org])
    // At cutover an unknown identity must never create a member or bootstrap an owner.
    // Match the original app-scoped identity. Do not rebind or erase an existing union ID.
    const { rows: [user] } = await tx.query<{ id: string }>(existingOnly ? `
      UPDATE users SET name = $4, avatar_url = $5, last_login_at = $6, last_active_at = $6
      WHERE org = $1 AND open_id = $2 AND active AND app_access IS NULL
        AND (union_id IS NULL OR $3::text IS NULL OR union_id = $3)
      RETURNING id` : `
      INSERT INTO users (org, open_id, union_id, name, avatar_url, created_at, last_login_at, last_active_at, role)
      VALUES ($1, $2, $3, $4, $5, $6, $6, $6,
        CASE WHEN EXISTS (SELECT 1 FROM users WHERE org = $1 AND app_access IS NULL) THEN 'member' ELSE 'manager' END)
      ON CONFLICT (org, open_id) DO UPDATE SET
        union_id = EXCLUDED.union_id, name = EXCLUDED.name, avatar_url = EXCLUDED.avatar_url,
        last_login_at = EXCLUDED.last_login_at, last_active_at = EXCLUDED.last_active_at
      WHERE users.active AND users.app_access IS NULL
      RETURNING id`, [org, profile.open_id, profile.union_id ?? null, profile.name, profile.avatar_url ?? null, now])
    if (!user) throw new Error('Login failed')
    const token = randomToken()
    await tx.query(`INSERT INTO sessions (token_hash, user_id, created_at, expires_at, org)
      VALUES ($1, $2, $3, $4, $5)`, [hash(token), user.id, now, new Date(now.getTime() + sessionSeconds * 1000), org])
    return token
  })
}
