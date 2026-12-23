import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import cookie from '@fastify/cookie'
import fastifyStatic from '@fastify/static'
import Fastify from 'fastify'
import { ApiFailure, handleError, registerApi, sendError } from './api.js'
import { authRoutes } from './auth.js'
import { blockRoutes } from './blocks.js'
import { cliRoutes } from './cli-login.js'
import type { Config } from './config.js'
import type { Db } from './db/index.js'
import type { Events } from './feishu/events.js'
import { importRoutes } from './import-personal.js'
import { log, type Logger } from './log.js'
import { memberRoutes } from './members.js'
import { okrRoutes } from './okr.js'
import { overviewRoutes } from './overview.js'
import { planningRoutes } from './planning.js'
import { probeRoutes } from './probe.js'
import { projectRoutes } from './projects.js'
import { isBearer } from './session.js'
import { registerShift } from './shift.js'

export interface Deps {
  config: Config
  db: Db
  fetch: typeof globalThis.fetch
  now: () => Date
  log: Logger
  events: Events
}

const csp = "default-src 'self'; img-src 'self' https: data:; frame-ancestors 'self' https://*.feishu.cn"
const reserved = /^\/(api|auth)(?:[/?]|$)/

export function buildApp(input: Omit<Deps, 'log'> & { log?: Logger }) {
  const deps = { ...input, log: input.log ?? log }
  const app = Fastify({ logger: false, exposeHeadRoutes: false })
  app.register(cookie)
  app.addHook('onRequest', async (req, reply) => {
    reply.header('Content-Security-Policy', csp)
      .header('Referrer-Policy', 'no-referrer')
      .header('X-Content-Type-Options', 'nosniff')
    if (reserved.test(req.url)) reply.header('Cache-Control', 'no-store')
    if (isBearer(req)) {
      req.cookies = {}
      if (req.routeOptions.url?.startsWith('/auth/')) return sendError(reply, new ApiFailure('unauthorized'))
      return
    }
    if (req.routeOptions.url === '/api/cli/token' || req.routeOptions.url === '/api/cli/login') return
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers.origin !== deps.config.publicOrigin) {
      return sendError(reply, new ApiFailure('forbidden'))
    }
  })
  app.setErrorHandler((error, _req, reply) => handleError(deps, error, reply))

  app.get('/healthz', async (_req, reply) => {
    try {
      await deps.db.query('SELECT 1')
      return { ok: true }
    } catch {
      return reply.code(503).send({ ok: false })
    }
  })
  authRoutes(app, deps)
  probeRoutes(app, deps)
  const route = registerApi(app, deps)
  memberRoutes(route)
  okrRoutes(route)
  planningRoutes(route)
  blockRoutes(route)
  projectRoutes(route)
  overviewRoutes(route)
  cliRoutes(app, deps, route)
  importRoutes(app, route)
  registerShift(app, deps)

  const root = deps.config.webDist ?? resolve(import.meta.dirname, '../../web/dist')
  const hasWeb = existsSync(join(root, 'index.html'))
  if (hasWeb) app.register(fastifyStatic, { root, allowedPath: path => !reserved.test(path) })
  app.setNotFoundHandler((req, reply) => {
    if (hasWeb && req.method === 'GET' && !reserved.test(req.url)) return reply.sendFile('index.html')
    return sendError(reply, new ApiFailure('not_found'))
  })
  return app
}
