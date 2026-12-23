import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import cookie from '@fastify/cookie'
import fastifyStatic from '@fastify/static'
import Fastify from 'fastify'
import { authRoutes } from './auth.js'
import type { Config } from './config.js'
import type { Db } from './db/index.js'
import type { Events } from './feishu/events.js'
import { errorFields, log, type Logger } from './log.js'
import { probeRoutes } from './probe.js'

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
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers.origin !== deps.config.publicOrigin) {
      return reply.code(403).send()
    }
  })
  app.setErrorHandler((error, _req, reply) => {
    deps.log('request.failed', errorFields(error))
    return reply.code(500).send()
  })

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

  const root = deps.config.webDist ?? resolve(import.meta.dirname, '../../web/dist')
  const hasWeb = existsSync(join(root, 'index.html'))
  if (hasWeb) app.register(fastifyStatic, { root, allowedPath: path => !reserved.test(path) })
  app.setNotFoundHandler((req, reply) => {
    if (hasWeb && req.method === 'GET' && !reserved.test(req.url)) return reply.sendFile('index.html')
    return reply.code(404).send()
  })
  return app
}
