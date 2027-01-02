import { appRoutes, endpoints, WriteHeaders, type ApiError, type Endpoints, type ErrorCode } from '@ospa/contract'
import type { FastifyInstance, FastifyReply, FastifyRequest, HTTPMethods } from 'fastify'
import type { ZodType, output } from 'zod'
import { checkAppReplay } from './access.js'
import type { Deps } from './app.js'
import type { Db } from './db/index.js'
import { errorFields } from './log.js'
import { currentUser, hash, type User } from './session.js'

const status = {
  invalid: 400, unauthorized: 401, forbidden: 403, not_found: 404, conflict: 409,
  key_reused: 422, expired: 410, rate_limited: 429, internal: 500,
}
const messages = {
  invalid: '请求参数有误。', unauthorized: '请重新登录。', forbidden: '没有操作权限。', not_found: '找不到该记录。',
  conflict: '记录已更新，请核对后重试。', key_reused: '请求标识已用于其他操作，请换一个新的 UUID。', expired: '请求已过期。',
  rate_limited: '操作过于频繁，请稍后再试。', internal: '服务暂时不可用，请稍后再试。',
}

export class ApiFailure extends Error {
  constructor(readonly code: ErrorCode, message = messages[code],
    readonly details: Pick<ApiError['error'], 'fields' | 'current'> = {}) {
    super(message)
  }
}

export function sendError(reply: FastifyReply, error: ApiFailure) {
  return reply.code(status[error.code]).send({ error: { code: error.code, message: error.message, ...error.details } })
}

export function handleError(deps: Deps, error: unknown, reply: FastifyReply) {
  if (error instanceof ApiFailure) return sendError(reply, error)
  if (error instanceof Error && 'statusCode' in error && Number(error.statusCode) < 500) {
    return sendError(reply, new ApiFailure('invalid'))
  }
  deps.log('request.failed', errorFields(error))
  return sendError(reply, new ApiFailure('internal'))
}

export interface Context {
  tx: Db
  user: User
  now: Date
}

export async function setCompany(tx: Db, org: string) {
  await tx.query('SET LOCAL ROLE ospa_app')
  await tx.query("SELECT set_config('app.org', $1, true)", [org])
}

export function withUser<T>(deps: Deps, req: FastifyRequest, run: (ctx: Context) => Promise<T>) {
  return deps.db.tx(async tx => {
    const now = deps.now()
    const user = await currentUser({ ...deps, db: tx, now: () => now }, req)
    if (!user) throw new ApiFailure('unauthorized')
    await setCompany(tx, user.org.slug)
    await tx.query("SELECT set_config('app.viewer', $1, true), set_config('app.role', $2, true)", [user.id, user.role])
    const result = await run({ tx, user, now })
    await tx.query(`UPDATE users SET last_active_at = $2 WHERE id = $1
      AND (last_active_at IS NULL OR last_active_at < $2::timestamptz - interval '1 minute')`, [user.id, now])
    if (user.token_id) {
      await tx.query('SET LOCAL ROLE NONE')
      // Usage tracking must not wait behind a concurrent revocation.
      await tx.query(`UPDATE cli_tokens SET last_used_at = $1 WHERE org = $3 AND id IN (
        SELECT id FROM cli_tokens WHERE id = $2 AND org = $3 AND user_id = $4 AND revoked_at IS NULL
          AND (last_used_at IS NULL OR last_used_at < $1::timestamptz - interval '1 minute')
        FOR UPDATE SKIP LOCKED)`,
      [now, user.token_id, user.org.slug, user.id])
    }
    return result
  })
}

interface Result { status: number, body: unknown }
async function once({ tx, user, now }: Context, key: string, fingerprint: Buffer, run: () => Promise<Result>) {
  const identity = [user.org.slug, user.id, key]
  // The unique index makes a concurrent retry wait for the original transaction to commit.
  const claim = await tx.query(`INSERT INTO operations (org, user_id, key, request_hash, created_at)
    VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT (org, user_id, key) DO UPDATE SET
      request_hash = EXCLUDED.request_hash, created_at = EXCLUDED.created_at, status = NULL, body = NULL
    WHERE operations.created_at <= EXCLUDED.created_at - interval '7 days'
    RETURNING key`, [...identity, fingerprint, now])
  if (!claim.rows.length) {
    const { rows: [cached] } = await tx.query<Result & { matches: boolean }>(`
      SELECT status, body, request_hash = $4 AS matches FROM operations
      WHERE org = $1 AND user_id = $2 AND key = $3`, [...identity, fingerprint])
    if (!cached?.matches) throw new ApiFailure('key_reused')
    if (user.app) await checkAppReplay(tx, cached.body)
    return cached
  }
  const result = await run()
  await tx.query(`UPDATE operations SET status = $4, body = $5
    WHERE org = $1 AND user_id = $2 AND key = $3`, [...identity, result.status, JSON.stringify(result.body) ?? null])
  return result
}

export type Route = Exclude<keyof Endpoints, 'POST /api/cli/login' | 'POST /api/cli/token'>
export type Register = <K extends Route>(key: K, handler: (
  args: Context & Omit<Endpoints[K], 'response'>
) => Promise<Endpoints[K]['response']>) => void

export function parse<T extends ZodType>(schema: T, input: unknown): output<T> {
  const result = schema.safeParse(input)
  if (result.success) return result.data
  const fields = Object.fromEntries(result.error.issues.map(issue => [
    issue.path.join('.') || 'request', /[\u4e00-\u9fff]/.test(issue.message) ? issue.message : '格式或取值不正确。',
  ]))
  throw new ApiFailure('invalid', messages.invalid, { fields })
}

export function appLimiter() {
  const usage = new Map<string, { count: number, until: number }>()
  return (user: User, now: Date, reply: FastifyReply) => {
    if (!user.app) return
    const window = usage.get(user.id)
    if (!window || window.until <= +now) {
      usage.set(user.id, { count: 1, until: +now + 60000 })
    } else if (++window.count > 600) {
      reply.header('Retry-After', Math.ceil((window.until - +now) / 1000))
      throw new ApiFailure('rate_limited')
    }
  }
}

export interface ApiDeps extends Deps {
  limit: ReturnType<typeof appLimiter>
}

function authorize(key: Route, user: User) {
  if (user.app && !appRoutes[user.app].includes(key)) {
    if (key.startsWith('DELETE ')) throw new ApiFailure('forbidden', '对接应用不能删除内容，可以改为取消。')
    throw new ApiFailure('forbidden')
  }
  if (key.includes(' /api/cli/login/') && user.token_id) throw new ApiFailure('unauthorized')
  if (key.includes(' /api/apps') && (user.token_id || user.role !== 'manager')) throw new ApiFailure('forbidden')
}

function requireOwners(key: Route, body: unknown) {
  function required(value: unknown, field: string) {
    if (!value) throw new ApiFailure('invalid', '请指定负责人。', { fields: { [field]: '请指定负责人。' } })
  }
  const input = body as { ownerId?: string, assigneeId?: string, keyResults?: { ownerId?: string }[] }
  if (key === 'POST /api/tasks') required(input.assigneeId, 'assigneeId')
  if (key === 'POST /api/goals' || key === 'POST /api/projects' || key === 'POST /api/objectives'
    || key === 'POST /api/objectives/:id/key-results') {
    required(input.ownerId, 'ownerId')
    input.keyResults?.forEach((kr, i) => required(kr.ownerId, `keyResults.${i}.ownerId`))
  }
}

interface Input {
  params?: unknown
  query?: unknown
  body?: unknown
  headers?: unknown
}
export type Invoke = (key: Route, input: Input, caller: Context) => Promise<Result>

export function registerApi(app: FastifyInstance, deps: ApiDeps) {
  const handlers = new Map<Route, (args: Context & Input) => Promise<unknown>>()

  const invoke: Invoke = async (key, input, caller) => {
    authorize(key, caller.user)
    const spec = endpoints[key]
    const handler = handlers.get(key)
    if (!handler) throw new ApiFailure('not_found')
    const params = 'params' in spec ? parse(spec.params, input.params) : undefined
    const query = 'query' in spec ? parse(spec.query, input.query) : undefined
    const body = 'body' in spec ? parse(spec.body, input.body) : undefined
    if (caller.user.app) requireOwners(key, body)
    const headers = 'headers' in spec ? parse(spec.headers, input.headers)
      : input.headers ? parse(WriteHeaders, input.headers) : undefined
    if (!('query' in spec) && Object.keys(input.query ?? {}).length) throw new ApiFailure('invalid')
    if (!('body' in spec) && input.body != null && JSON.stringify(input.body) !== '{}') throw new ApiFailure('invalid')

    const run = async () => {
      const output = spec.response.parse(await handler({ ...caller, params, query, body, headers }))
      return { status: output === undefined ? 204 : key.startsWith('POST ') ? 201 : 200, body: output }
    }
    if (!headers) return run()
    const fingerprint = hash(JSON.stringify([key, params, body]))
    return once(caller, headers['idempotency-key'], fingerprint, run)
  }

  const route: Register = (key, handler) => {
    handlers.set(key, args => handler(args as Parameters<typeof handler>[0]))
    const [method, url] = key.split(' ') as [HTTPMethods, string]
    app.route({ method, url, async handler(req, reply) {
      const result = await withUser(deps, req, ctx => {
        deps.limit(ctx.user, ctx.now, reply)
        const { params, query, body } = req
        // POSTs without contract headers can return secrets that must never enter operations.
        const keyedEdit = (method === 'PATCH' || method === 'DELETE') && req.headers['idempotency-key'] !== undefined
        const headers = 'headers' in endpoints[key] || keyedEdit ? req.headers : undefined
        return invoke(key, { params, query, body, headers }, ctx)
      })
      return reply.code(result.status).send(result.status === 204 ? undefined : result.body)
    } })
  }
  return { route, invoke }
}
