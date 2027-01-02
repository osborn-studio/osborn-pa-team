import { existsSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import cookie from '@fastify/cookie'
import fastifyStatic from '@fastify/static'
import Fastify, { type FastifyRequest } from 'fastify'
import { ApiFailure, appLimiter, handleError, registerApi, sendError } from './api.js'
import { appRoutes } from './apps.js'
import { authPage, authRoutes } from './auth.js'
import { blockRoutes } from './blocks.js'
import { cliRoutes } from './cli-login.js'
import type { Config } from './config.js'
import { connectionRoutes } from './connections.js'
import type { Db } from './db/index.js'
import { importRoutes } from './import-personal.js'
import { log, type Logger } from './log.js'
import { registerMcp } from './mcp.js'
import { memberRoutes } from './members.js'
import { okrRoutes } from './okr.js'
import { registerDocs } from './openapi.js'
import { overviewRoutes } from './overview.js'
import { planningRoutes } from './planning.js'
import { projectRoutes } from './projects.js'
import { currentUser, isBearer } from './session.js'
import { registerShift } from './shift.js'

export interface Deps {
  config: Config
  db: Db
  fetch: typeof globalThis.fetch
  now: () => Date
  log: Logger
}

const csp = "default-src 'self'; img-src 'self' https: data:; frame-ancestors 'self' https://*.feishu.cn"
const reserved = /^\/(api|auth|mcp|\.well-known)(?:[/?]|$)/
const staticOnly = /^\/(assets|cli)(?:[/?]|$)/
const gzipAsync = promisify(gzip)
// Feishu reads view-meta on first load and page-meta on subsequent navigations.
const hideBottomBar = { showBottomNavBar: 'false' }
const larkMeta = 'lk_meta=' + encodeURIComponent(JSON.stringify({ 'page-meta': hideBottomBar, 'view-meta': hideBottomBar }))

function authNavigation(req: FastifyRequest) {
  return req.method === 'GET' && req.url.startsWith('/auth/') && !isBearer(req)
}

function cliExchange(url?: string) {
  return url === '/api/cli/token' || url === '/api/cli/login'
}

function acceptsGzip(header = '') {
  let wildcard = false
  for (const entry of header.toLowerCase().split(',')) {
    const [name, quality = '1'] = entry.split(/;\s*q\s*=/)
    const encoding = name?.trim()
    if (encoding === 'gzip') return Number(quality) > 0
    if (encoding === '*') wildcard = Number(quality) > 0
  }
  return wildcard
}

export function buildApp(input: Omit<Deps, 'log'> & { log?: Logger }) {
  const deps = { ...input, limit: appLimiter(), log: input.log ?? log }
  const app = Fastify({ logger: false, exposeHeadRoutes: false, trustProxy: deps.config.trustedProxy })
  app.register(cookie)
  app.addHook('onRequest', async (req, reply) => {
    reply.header('Content-Security-Policy', csp)
      .header('Referrer-Policy', 'no-referrer')
      .header('X-Content-Type-Options', 'nosniff')
    if (reserved.test(req.url)) reply.header('Cache-Control', 'no-store')
    if (/^\/(mcp|\.well-known)\//.test(req.url)) return sendError(reply, new ApiFailure('not_found'))
    if (isBearer(req)) {
      req.cookies = {}
      const route = req.routeOptions.url
      // CLI exchanges and code lookups run before the authenticated API handler.
      if (cliExchange(route) || route?.startsWith('/api/cli/login/')) {
        const user = await currentUser(deps, req)
        if (user?.app) {
          deps.limit(user, deps.now(), reply)
          throw new ApiFailure('forbidden')
        }
      }
      if (route?.startsWith('/auth/')) return sendError(reply, new ApiFailure('unauthorized'))
      return
    }
    if (req.routeOptions.url === '/mcp' || cliExchange(req.routeOptions.url)) return
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers.origin !== deps.config.publicOrigin) {
      return sendError(reply, new ApiFailure('forbidden'))
    }
  })
  app.addHook('onSend', async (req, reply, payload) => {
    if (reply.statusCode === 500 && authNavigation(req)) {
      return authPage(reply, '无法登录', '暂时无法登录，请稍后重试。', '重试')
    }
    const route = req.routeOptions.url
    if (!route?.startsWith('/api/') || cliExchange(route) || reply.statusCode === 204) return payload
    if (reply.hasHeader('Content-Encoding')) return payload
    const type = reply.getHeader('Content-Type')
    if (typeof type !== 'string' || !/^application\/json(;|$)/i.test(type)) return payload
    if (typeof payload !== 'string' && !Buffer.isBuffer(payload)) return payload
    if (Buffer.byteLength(payload) <= 1024) return payload

    reply.header('Vary', 'Accept-Encoding')
    if (!acceptsGzip(req.headers['accept-encoding'])) return payload
    const compressed = await gzipAsync(payload)
    reply.header('Content-Encoding', 'gzip')
    return compressed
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
  registerDocs(app, deps.config.publicOrigin)
  const { route, invoke } = registerApi(app, deps)
  registerMcp(app, deps, invoke)
  connectionRoutes(route)
  memberRoutes(route)
  appRoutes(route)
  okrRoutes(route)
  planningRoutes(route)
  blockRoutes(route)
  projectRoutes(route)
  overviewRoutes(route)
  cliRoutes(app, deps, route)
  importRoutes(app, route)
  registerShift(app, deps)

  const root = deps.config.webDist ?? resolve(import.meta.dirname, '../../web/dist')
  const assets = join(root, 'assets') + sep
  const hasWeb = existsSync(join(root, 'index.html'))
  if (hasWeb) app.get('/', { exposeHeadRoute: true }, async (req, reply) => {
    reply.header('Vary', 'User-Agent')
    const agent = req.headers['user-agent'] ?? ''
    if (req.method === 'GET' && agent.includes('Lark/') && /iPhone|iPad|Android/.test(agent) &&
        !new URLSearchParams(req.url.slice(1)).has('lk_meta')) {
      const query = req.url.slice(2)
      return reply.header('Cache-Control', 'no-store').redirect('/?' + (query ? query + '&' : '') + larkMeta, 302)
    }
    return reply.sendFile('index.html')
  })
  if (hasWeb) app.register(fastifyStatic, {
    root,
    allowedPath: path => !reserved.test(path),
    preCompressed: true,
    cacheControl: false,
    setHeaders(reply, path) {
      reply.header('Cache-Control', path.startsWith(assets)
        ? 'public, max-age=31536000, immutable' : 'no-cache')
    },
  })
  app.setNotFoundHandler(async (req, reply) => {
    if (authNavigation(req)) return authPage(reply.code(404), '页面不存在', '页面不存在。')
    if (hasWeb && req.method === 'GET' && !reserved.test(req.url) && !staticOnly.test(req.url)) {
      return reply.sendFile('index.html')
    }
    return sendError(reply, new ApiFailure('not_found'))
  })
  return app
}
