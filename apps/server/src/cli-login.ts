import { randomInt } from 'node:crypto'
import {
  CliLoginRequest, CliLoginResponse, CliTokenRequest, CliTokenResponse, UserCodeParams, Uuid, WriteHeaders,
  type CliLoginInfo, type CliToken,
} from '@ospa/contract'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { ApiFailure, parse, registerApi, setCompany, type Context, type Register } from './api.js'
import type { Deps } from './app.js'
import { me } from './members.js'
import { activity, page } from './records.js'
import { currentUser, hash, isBearer, randomToken, type User } from './session.js'

const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const tenMinutes = 600_000

async function start({ db, config, now }: Deps, ip: string, name: string) {
  const deviceCode = randomToken()
  return db.tx(async tx => {
    await tx.query('SELECT pg_advisory_xact_lock(728317, hashtext($1))', [ip])
    const time = now()
    const expiresAt = new Date(time.getTime() + tenMinutes).toISOString()
    await tx.query('DELETE FROM cli_logins WHERE expires_at <= $1', [time])
    const { rows: [pending] } = await tx.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM cli_logins WHERE ip = $1 AND status = 'pending'", [ip])
    if (pending!.count >= 20) throw new ApiFailure('rate_limited')
    for (;;) {
      const group = () => Array.from({ length: 4 }, () => alphabet[randomInt(alphabet.length)]).join('')
      const userCode = group() + '-' + group()
      const inserted = await tx.query(`INSERT INTO cli_logins (device_hash, user_code, name, ip, created_at, expires_at)
        VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (user_code) DO NOTHING RETURNING user_code`,
      [hash(deviceCode), userCode, name, ip, time, expiresAt])
      if (inserted.rows.length) return CliLoginResponse.parse({
        deviceCode, userCode, verifyUrl: config.publicOrigin + '/?cli=' + userCode, expiresAt, interval: 5,
      })
    }
  })
}

// A rejected lookup rolls back the request, so count guesses separately before looking up any device details.
async function limitGuesses(deps: Deps, req: FastifyRequest) {
  if (isBearer(req)) throw new ApiFailure('unauthorized')
  const failure = await deps.db.tx(async tx => {
    const user = await currentUser({ ...deps, db: tx }, req)
    if (!user) throw new ApiFailure('unauthorized')
    await tx.query('SELECT pg_advisory_xact_lock(728318, hashtext($1))', [user.id])
    const now = deps.now()
    const owner = [user.org.slug, user.id]
    if (req.method === 'POST') {
      const key = parse(WriteHeaders, req.headers)['idempotency-key']
      // The original decision can still be replayed after the device code has been cleaned up.
      await setCompany(tx, user.org.slug)
      const prior = await tx.query(`SELECT FROM operations WHERE org = $1 AND user_id = $2 AND key = $3
        AND created_at > $4::timestamptz - interval '7 days'`, [...owner, key, now])
      if (prior.rows.length) return
      await tx.query('SET LOCAL ROLE NONE')
    }
    await tx.query(`DELETE FROM cli_login_attempts WHERE org = $1 AND user_id = $2 AND created_at <= $3`,
      [...owner, new Date(now.getTime() - tenMinutes)])
    const { rows: [attempts] } = await tx.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM cli_login_attempts WHERE org = $1 AND user_id = $2', owner)
    if (attempts!.count >= 10) return new ApiFailure('rate_limited')
    const code = UserCodeParams.safeParse(req.params)
    if (code.success) {
      const login = await tx.query('SELECT FROM cli_logins WHERE user_code = $1', [code.data.userCode])
      if (login.rows.length) return
    }
    await tx.query('INSERT INTO cli_login_attempts (org, user_id, created_at) VALUES ($1,$2,$3)', [...owner, now])
    return new ApiFailure(code.success ? 'not_found' : 'invalid', '验证码无效。')
  })
  if (failure) throw failure
}

async function decide(ctx: Context & { params: UserCodeParams }, status: 'approved' | 'denied') {
  const { tx, user, now, params } = ctx
  await tx.query('SET LOCAL ROLE NONE')
  const result = await tx.query(`UPDATE cli_logins SET status = $2, org = $3, user_id = $4
    WHERE user_code = $1 AND status = 'pending' AND expires_at > $5 RETURNING user_code`,
  [params.userCode, status, user.org.slug, user.id, now])
  if (!result.rows.length) throw new ApiFailure('expired')
  await setCompany(tx, user.org.slug)
  await activity(ctx, 'member', user.id, 'update', {}, { cliLogin: status }, true)
  return undefined
}

async function redeem(deps: Deps, deviceCode: string) {
  return deps.db.tx(async tx => {
    const device = hash(deviceCode)
    const { rows: [login] } = await tx.query<{ status: string, org: string, user_id: string, name: string }>(`
      SELECT status, org, user_id, name FROM cli_logins
      WHERE device_hash = $1 AND expires_at > $2 FOR UPDATE`, [device, deps.now()])
    if (!login || login.status === 'consumed') throw new ApiFailure('expired')
    if (login.status === 'pending') return
    if (login.status === 'denied') throw new ApiFailure('forbidden', '登录请求已被拒绝。')
    const org = deps.config.orgs.get(login.org)
    const now = deps.now()
    const { rows: [profile] } = await tx.query<Omit<User, 'org' | 'token_id'>>(`
      SELECT id, name, avatar_url, open_id, role, EXISTS (SELECT FROM feishu_tokens
        WHERE org = $1 AND user_id = $2 AND access_expires_at > $3) AS calendar_connected
      FROM users WHERE org = $1 AND id = $2 AND active FOR SHARE`, [login.org, login.user_id, now])
    if (!org || !profile) throw new ApiFailure('unauthorized')
    const token = 'ospa_' + randomToken()
    const expiresAt = new Date(now.getTime() + 90 * 86_400_000).toISOString()
    await tx.query("UPDATE cli_logins SET status = 'consumed' WHERE device_hash = $1", [device])
    const { rows: [issued] } = await tx.query<{ id: string }>(`
      INSERT INTO cli_tokens (org, user_id, name, token_hash, created_at, expires_at)
      VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [org.slug, profile.id, login.name, hash(token), now, expiresAt])
    await setCompany(tx, org.slug)
    const ctx = { tx, now, user: { ...profile, org, token_id: issued!.id } }
    await activity(ctx, 'member', profile.id, 'update', {}, { cliToken: 'issued' }, true)
    return CliTokenResponse.parse({ token, expiresAt, user: await me(ctx) })
  })
}

async function revoke(ctx: Context, id: string) {
  const { tx, user, now } = ctx
  if (!Uuid.safeParse(id).success) throw new ApiFailure('not_found')
  await tx.query('SET LOCAL ROLE NONE')
  const result = await tx.query(`UPDATE cli_tokens SET revoked_at = $4
    WHERE org = $1 AND user_id = $2 AND id = $3 AND revoked_at IS NULL RETURNING id`,
  [user.org.slug, user.id, id, now])
  if (!result.rows.length) throw new ApiFailure('not_found')
  await setCompany(tx, user.org.slug)
  await activity(ctx, 'member', user.id, 'update', {}, { cliToken: 'revoked' }, true)
  return undefined
}

export function cliRoutes(app: FastifyInstance, deps: Deps, route: Register) {
  app.post('/api/cli/login', async req => {
    const { name } = parse(CliLoginRequest, req.body)
    return start(deps, req.ip, name)
  })
  app.post('/api/cli/token', async (req, reply) => {
    const { deviceCode } = parse(CliTokenRequest, req.body)
    const result = await redeem(deps, deviceCode)
    return result ?? reply.code(202).send()
  })

  app.register(async scope => {
    scope.addHook('preHandler', req => limitGuesses(deps, req))
    const code = registerApi(scope, deps)
    code('GET /api/cli/login/:userCode', async ({ tx, params, user, now }) => {
      await tx.query('SET LOCAL ROLE NONE')
      const { rows: [info] } = await tx.query<CliLoginInfo>(`
        SELECT name, user_code AS "userCode", to_jsonb(expires_at) AS "expiresAt" FROM cli_logins
        WHERE user_code = $1 AND status = 'pending' AND expires_at > $2`, [params.userCode, now])
      if (!info) throw new ApiFailure('expired')
      await setCompany(tx, user.org.slug)
      return info
    })
    code('POST /api/cli/login/:userCode/approve', ctx => decide(ctx, 'approved'))
    code('POST /api/cli/login/:userCode/deny', ctx => decide(ctx, 'denied'))
  })

  route('GET /api/cli/tokens', async ({ tx, user, now, query }) => {
    const pagination = page(query)
    await tx.query('SET LOCAL ROLE NONE')
    const { rows } = await tx.query<CliToken>(`
      SELECT id, name, to_jsonb(created_at) AS "createdAt", to_jsonb(expires_at) AS "expiresAt",
        to_jsonb(last_used_at) AS "lastUsedAt"
      FROM cli_tokens WHERE org = $1 AND user_id = $2 AND revoked_at IS NULL AND expires_at > $3
      ORDER BY created_at DESC, id DESC ${pagination.sql}`, [user.org.slug, user.id, now])
    await setCompany(tx, user.org.slug)
    return pagination.result(rows)
  })
  route('DELETE /api/cli/tokens/:id', ctx => revoke(ctx, ctx.params.id))
  route('POST /api/cli/logout', ctx => {
    if (!ctx.user.token_id) throw new ApiFailure('unauthorized')
    return revoke(ctx, ctx.user.token_id)
  })
}
