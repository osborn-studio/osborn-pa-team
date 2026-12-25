import { randomUUID } from 'node:crypto'
import { Uuid, type App } from '@ospa/contract'
import { ApiFailure, type Context, type Register } from './api.js'
import { activity } from './records.js'
import { hash, randomToken } from './session.js'

// cli_tokens stays inaccessible to ospa_app. Scope every privileged query to the manager's company.
async function administer({ tx, user }: Context) {
  if (user.token_id || user.role !== 'manager') throw new ApiFailure('forbidden')
  const org = user.org.slug
  await tx.query('SELECT pg_advisory_xact_lock(728315, hashtext($1))', [org])
  const manager = await tx.query("SELECT FROM users WHERE id = $1 AND active AND role = 'manager'", [user.id])
  if (!manager.rows.length) throw new ApiFailure('forbidden')
  await tx.query('SET LOCAL ROLE NONE')
  return org
}

async function apps({ tx, user }: Context, id?: string) {
  if (id && !Uuid.safeParse(id).success) throw new ApiFailure('not_found')
  const { rows } = await tx.query<App>(`
    SELECT u.id, u.name, u.app_access AS access, u.role, u.active, to_jsonb(u.created_at) AS "createdAt",
      to_jsonb(t.last_used_at) AS "lastUsedAt", to_jsonb(t.expires_at) AS "expiresAt"
    FROM users u JOIN cli_tokens t ON t.org = u.org AND t.user_id = u.id AND t.revoked_at IS NULL
    WHERE u.org = $1 AND u.app_access IS NOT NULL AND ($2::uuid IS NULL OR u.id = $2)
    ORDER BY u.name, u.id`, [user.org.slug, id])
  if (id && !rows.length) throw new ApiFailure('not_found')
  return rows
}

async function checkName({ tx, user }: Context, name: string, id: string) {
  const found = await tx.query('SELECT FROM users WHERE org = $1 AND active AND name = $2 AND id <> $3',
    [user.org.slug, name, id])
  if (found.rows.length) {
    const message = '名称已被使用。'
    throw new ApiFailure('invalid', message, { fields: { name: message } })
  }
}

async function issue(ctx: Context, id: string, name: string) {
  const { tx, now, user } = ctx
  const token = 'ospa_' + randomToken()
  const expires = new Date(now.getTime() + 365 * 86400_000)
  await tx.query(`UPDATE cli_tokens SET revoked_at = $3
    WHERE org = $1 AND user_id = $2 AND revoked_at IS NULL`, [user.org.slug, id, now])
  await tx.query(`INSERT INTO cli_tokens (org, user_id, name, token_hash, created_at, expires_at)
    VALUES ($1, $2, $3, $4, $5, $6)`, [user.org.slug, id, name, hash(token), now, expires])
  const [app] = await apps(ctx, id)
  await tx.query('SET LOCAL ROLE ospa_app')
  return { app: app!, token }
}

export function appRoutes(route: Register) {
  route('GET /api/apps', async ctx => {
    await administer(ctx)
    const list = await apps(ctx)
    await ctx.tx.query('SET LOCAL ROLE ospa_app')
    return list
  })

  route('POST /api/apps', async ctx => {
    const org = await administer(ctx)
    const { tx, now, body } = ctx
    const id = randomUUID()
    await checkName(ctx, body.name, id)
    await tx.query(`INSERT INTO users (org, id, open_id, name, app_access, role, created_at, last_login_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $7)`, [org, id, 'app:' + id, body.name, body.access, body.role, now])
    const result = await issue(ctx, id, body.name)
    await activity(ctx, 'member', id, 'create', {}, body)
    return result
  })

  route('PATCH /api/apps/:id', async ctx => {
    const org = await administer(ctx)
    const { tx, body, params } = ctx
    const before = (await apps(ctx, params.id))[0]!
    const app = { ...before, ...body }
    if (body.name || body.active) await checkName(ctx, app.name, app.id)
    await tx.query(`UPDATE users SET name = $3, app_access = $4, role = $5, active = $6
      WHERE org = $1 AND id = $2 AND app_access IS NOT NULL`, [org, app.id, app.name, app.access, app.role, app.active])
    await tx.query('SET LOCAL ROLE ospa_app')
    await activity(ctx, 'member', app.id, 'update', before, body)
    return app
  })

  route('POST /api/apps/:id/key', async ctx => {
    await administer(ctx)
    const before = (await apps(ctx, ctx.params.id))[0]!
    const result = await issue(ctx, before.id, before.name)
    await activity(ctx, 'member', before.id, 'rotate', {}, {})
    return result
  })
}
