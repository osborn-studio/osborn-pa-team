import { errorFields, log, type Logger } from '../log.js'
import { EventDispatcher, WSClient } from '@larksuiteoapi/node-sdk'
import { z } from 'zod'
import type { Org } from '../config.js'
import type { Db } from '../db/index.js'

const change = z.object({
  header: z.object({
    tenant_key: z.string(),
    event_type: z.literal('calendar.calendar.event.changed_v4'),
  }),
  event: z.object({
    user_id_list: z.array(z.object({ open_id: z.string().optional() })),
  }),
})

// SDK diagnostics can include entire frames and signed connection URLs.
const silent = { trace() {}, debug() {}, info() {}, warn() {}, error() {} }

export class CalendarDispatcher extends EventDispatcher {
  constructor(
    private db: Db,
    private org: Pick<Org, 'slug' | 'tenantKey'>,
    private now: () => Date,
    private record: Logger = log,
  ) {
    super({ logger: silent })
  }

  // WSClient invokes this before the default dispatcher merges event fields into the header.
  override async invoke(input: unknown) {
    try {
      const parsed = change.safeParse(input)
      if (!parsed.success) return this.record('event.ignored', { stage: 'shape' })
      if (parsed.data.header.tenant_key !== this.org.tenantKey) {
        return this.record('event.ignored', { stage: 'tenant' })
      }
      const users = parsed.data.event.user_id_list.map(user => user.open_id).filter(Boolean)
      if (!users.length) return this.record('event.ignored', { stage: 'shape' })
      await this.db.query(`UPDATE calendar_connections c SET requested_at = COALESCE(c.requested_at, $3)
        FROM users u WHERE c.org = $1 AND u.org = c.org AND c.user_id = u.id AND u.open_id = ANY($2::text[])`,
      [this.org.slug, users, this.now()])
    } catch {
      this.record('event.failed')
    }
  }
}

export function startEvents(orgs: Iterable<Org>, db: Db, now: () => Date, record: Logger = log) {
  const clients: WSClient[] = []
  for (const org of orgs) {
    const connected = () => record('ws.connected', { org: org.slug })
    const onError = (error: unknown) => record('ws.error', { errorName: errorFields(error).errorName })
    const client = new WSClient({
      appId: org.appId, appSecret: org.appSecret, logger: silent, handshakeTimeoutMs: 10_000,
      wsConfig: { pingTimeout: 30 }, onError, onReady: connected, onReconnected: connected,
      onReconnecting: () => record('ws.reconnecting', { org: org.slug }),
    })
    clients.push(client)
    void client.start({ eventDispatcher: new CalendarDispatcher(db, org, now, record) })
      .catch(onError)
  }
  return {
    close() {
      for (const client of clients) client.close({ force: true })
    },
  }
}
