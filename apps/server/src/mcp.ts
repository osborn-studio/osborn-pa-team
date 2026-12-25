import { createMcpHandler } from '@modelcontextprotocol/server'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { ApiFailure, withUser, type ApiDeps, type Invoke } from './api.js'
import { isBearer, type User } from './session.js'
import { toolServer } from './tools.js'

export function registerMcp(app: FastifyInstance, deps: ApiDeps, invoke: Invoke) {
  const callers = new WeakMap<FastifyRequest, User>()
  app.route({ method: ['GET', 'DELETE'], url: '/mcp', async handler(_, reply) {
    return reply.code(405).header('Allow', 'POST').send()
  } })

  app.post('/mcp', {
    async onRequest(req, reply) {
      const { origin } = req.headers
      if (origin !== undefined && origin !== deps.config.publicOrigin) throw new ApiFailure('forbidden')
      try {
        if (!isBearer(req)) throw new ApiFailure('unauthorized')
        await withUser(deps, req, async ({ user, now }) => {
          deps.limit(user, now, reply)
          callers.set(req, user)
        })
      } catch (error) {
        if (error instanceof ApiFailure && error.code === 'unauthorized') reply.header('WWW-Authenticate', 'Bearer')
        throw error
      }
    },
  }, async (req, reply) => {
    if (Array.isArray(req.body) && req.body.length > 20) throw new ApiFailure('invalid', '每批最多 20 条请求。')
    const headers = new Headers()
    for (const [name, value] of Object.entries(req.headers)) {
      if (typeof value === 'string' && name !== 'authorization' && name !== 'cookie') headers.set(name, value)
    }
    // Fastify's signal aborts when the request body closes, even while the client awaits a reply.
    const request = new Request(deps.config.publicOrigin + '/mcp', { method: 'POST', headers })
    // A legacy batch can contain independent writes. Each tool needs its own transaction and rollback.
    const handler = createMcpHandler(() => toolServer(callers.get(req)!.app, invoke, deps.log,
      call => withUser(deps, req, call)), { maxSubscriptions: 0, logger: {} })
    return reply.send(await handler.fetch(request, { parsedBody: req.body }))
  })
}
