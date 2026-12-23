import { errorFields, log, type Logger } from '../log.js'
import { EventDispatcher, WSClient } from '@larksuiteoapi/node-sdk'
import { z } from 'zod'
import type { Org } from '../config.js'
import type { Db } from '../db/index.js'

const change = z.object({
  header: z.object({
    tenant_key: z.string(),
    event_type: z.literal('calendar.calendar.event.changed_v4'),
    create_time: z.coerce.number().optional(),
  }),
  event: z.object({
    change_type: z.string().optional(),
    calendar_event_id: z.string().optional(),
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
      const { header, event } = parsed.data
      const users = event.user_id_list.map(user => user.open_id).filter(Boolean)
      if (!users.length) return this.record('event.ignored', { stage: 'shape' })
      await this.db.query(`INSERT INTO probe_events
        (org, event_type, change_type, open_id, has_event_id, feishu_created_at, received_at)
        SELECT $1, $2, $3, open_id, $4, $5, $6 FROM unnest($7::text[]) AS ids(open_id)`,
        [this.org.slug, header.event_type, event.change_type ?? null, !!event.calendar_event_id,
          header.create_time ? new Date(header.create_time) : null, this.now(), users])
      this.record('event.recorded', { org: this.org.slug })
    } catch {
      this.record('event.failed')
    }
  }
}

export interface Events {
  status(org: string): 'connected' | 'connecting' | 'down'
}

export function startEvents(orgs: Iterable<Org>, db: Db, now: () => Date, record: Logger = log) {
  const clients = new Map<string, WSClient>()
  for (const org of orgs) {
    const connected = () => record('ws.connected', { org: org.slug })
    const onError = (error: unknown) => record('ws.error', { errorName: errorFields(error).errorName })
    const client = new WSClient({
      appId: org.appId, appSecret: org.appSecret, logger: silent, handshakeTimeoutMs: 10_000,
      onError, onReady: connected, onReconnected: connected,
      onReconnecting: () => record('ws.reconnecting', { org: org.slug }),
    })
    clients.set(org.slug, client)
    void client.start({ eventDispatcher: new CalendarDispatcher(db, org, now, record) })
      .catch(onError)
  }
  return {
    status(org: string): ReturnType<Events['status']> {
      const state = clients.get(org)?.getConnectionStatus().state
      if (state === 'connected') return state
      return state === 'connecting' || state === 'reconnecting' ? 'connecting' : 'down'
    },
    close() {
      for (const client of clients.values()) client.close({ force: true })
    },
  }
}
