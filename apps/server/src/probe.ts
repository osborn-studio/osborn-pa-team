import type { FastifyInstance } from 'fastify'
import type { Deps } from './app.js'
import { FeishuError } from './feishu/http.js'
import { primaryCalendar, subscribe } from './feishu/calendar.js'
import { currentUser } from './session.js'
import { accessToken } from './tokens.js'

export function probeRoutes(app: FastifyInstance, deps: Deps) {
  app.post('/api/probe/subscribe', async (req, reply) => {
    const user = await currentUser(deps, req)
    if (!user) return reply.code(401).send()
    const token = await accessToken(deps, user.id)
    if (!token) return reply.code(403).send()
    const org = user.org.slug
    let stage: 'primary' | 'subscribe' = 'primary'
    try {
      const id = await primaryCalendar(deps.fetch, token)
      stage = 'subscribe'
      await subscribe(deps.fetch, token, id)
      deps.log('subscribe.ok', { org, stage })
      return reply.code(204).send()
    } catch (error) {
      deps.log('subscribe.failed', { org, stage, feishuCode: error instanceof FeishuError ? error.code : undefined })
      return reply.code(502).send()
    }
  })

  app.get('/api/probe', async (req, reply) => {
    const user = await currentUser(deps, req)
    if (!user) return reply.code(401).send()
    const { rows } = await deps.db.query(`
      SELECT event_type AS "eventType", change_type AS "changeType", has_event_id AS "hasEventId",
             feishu_created_at AS "feishuCreatedAt", received_at AS "receivedAt"
      FROM probe_events WHERE org = $1 AND open_id = $2
      ORDER BY received_at DESC, id DESC LIMIT 5`, [user.org.slug, user.open_id])
    return { connection: deps.events.status(user.org.slug), lastEvents: rows }
  })
}
