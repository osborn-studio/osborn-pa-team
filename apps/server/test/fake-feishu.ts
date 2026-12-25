type Time = { date: string } | { timestamp: string, timezone?: string }
export interface Event {
  event_id: string
  start_time: Time
  end_time: Time
  summary?: string
  description?: string
  status?: string
  visibility?: string
  free_busy_status?: string
  self_rsvp_status?: string
  app_link?: string
  recurring_event_id?: string
  attendees?: { type?: string, user_id?: string, rsvp_status?: string }[]
}

export const stamp = (date: string) => ({ timestamp: String(Date.parse(date) / 1000), timezone: 'Asia/Shanghai' })
export const times = { start: '2026-12-24T02:00:00Z', end: '2026-12-24T03:00:00Z' }
const seconds = (t: Time) => 'date' in t ? Date.parse(t.date + 'T00:00:00+08:00') / 1000 : Number(t.timestamp)
type Action = 'primary' | 'subscribe' | 'refresh' | 'view' | 'get' | 'create' | 'patch' | 'remove'
interface Call { action: Action, method: string, url: URL, token: string | null, body: Record<string, unknown> }
const ok = (data = {}) => Response.json({ code: 0, data })

export class FakeFeishu {
  readonly calls: Call[] = []
  readonly events = new Map<string, Event>()
  readonly keys = new Map<string, string>()
  readonly refreshTokens = new Set(['refresh'])
  limit = 999
  private serial = 0
  before?: (call: Call) => Promise<Response | void>
  after?: (call: Call) => Promise<void>

  add(fields: Partial<Event> = {}) {
    const event: Event = {
      event_id: 'event-' + ++this.serial + '_0', summary: '周会',
      start_time: stamp(times.start), end_time: stamp(times.end), ...fields,
    }
    this.events.set(event.event_id, event)
    return event
  }

  repeat(event: Event, count: number) {
    this.events.delete(event.event_id)
    return Array.from({ length: count }, (_, i) => {
      const start = seconds(event.start_time) + 86400 * i
      return this.add({ ...event, event_id: event.event_id.replace(/_0$/, '_' + start),
        recurring_event_id: event.event_id, start_time: { timestamp: String(start) },
        end_time: { timestamp: String(seconds(event.end_time) + 86400 * i) } })
    })
  }

  get writes() { return this.calls.filter(c => ['create', 'patch', 'remove'].includes(c.action)) }

  fail(action: Action, error: 'before' | 'after' | number, code = 0, wait = 0) {
    if (error === 'after') {
      this.after = async call => {
        if (call.action !== action) return
        this.after = undefined
        throw new Error('lost response')
      }
    } else {
      this.before = async call => {
        if (call.action !== action) return
        this.before = undefined
        if (error === 'before') throw new Error('offline')
        return Response.json({ code }, { status: error, headers: { 'x-ogw-ratelimit-reset': String(wait) } })
      }
    }
  }

  fetch: typeof globalThis.fetch = async (input, init) => {
    const req = new Request(input, init)
    const url = new URL(req.url)
    const part = url.pathname.split('/').pop()
    const action = part === 'primary' ? 'primary' : part === 'subscription' ? 'subscribe'
      : part === 'token' ? 'refresh' : part === 'instance_view' ? 'view' : req.method === 'GET' ? 'get'
        : req.method === 'POST' ? 'create' : req.method === 'PATCH' ? 'patch' : 'remove'
    const call: Call = { action, method: req.method, url, token: req.headers.get('authorization'), body: req.body ? await req.json() : {} }
    this.calls.push(call)
    const early = await this.before?.(call)
    if (early) return early
    const result = this.respond(call)
    await this.after?.(call)
    return result
  }

  private respond({ action, url, body }: Call) {
    const query = url.searchParams
    if (action === 'refresh') {
      if (!this.refreshTokens.delete(String(body.refresh_token))) return Response.json({ code: 20037 })
      const refresh = 'next-' + body.refresh_token
      this.refreshTokens.add(refresh)
      return Response.json({ code: 0, access_token: 'new', refresh_token: refresh,
        expires_in: 7200, refresh_token_expires_in: 86400 })
    }
    if (action === 'primary') return ok({ calendars: [{ calendar: { calendar_id: 'abc/def' } }] })
    if (action === 'subscribe') return ok()
    if (action === 'view') {
      const start = Number(query.get('start_time'))
      const end = Number(query.get('end_time'))
      if (end - start >= 40 * 86400) return Response.json({ code: 193103 })
      const items = [...this.events.values()].filter(e => seconds(e.start_time) < end && seconds(e.end_time) > start)
        .map(e => ({ ...e, attendees: e.attendees?.filter(a => a.type === 'resource') }))
      return items.length > this.limit ? Response.json({ code: 193104 }) : ok({ items })
    }
    if (action === 'create') {
      const key = query.get('idempotency_key')
      if (!key || key.length < 32 || key.length > 128) return Response.json({ code: 400 }, { status: 400 })
      const id = this.keys.get(key)
      const event = id ? this.events.get(id) : this.add(body)
      if (event) this.keys.set(key, event.event_id)
      return ok({ event })
    }
    const id = decodeURIComponent(url.pathname.split('/').pop()!)
    const event = this.events.get(id)
    if (!event) return Response.json({ code: 193001 }, { status: 404 })
    if (action === 'get') return ok({ event: { ...event,
      attendees: query.get('need_attendee') === 'true' && event.attendees?.length ? event.attendees : undefined } })
    if (action === 'patch') {
      Object.assign(event, body)
      return ok({ event })
    }
    this.events.delete(id)
    return ok()
  }
}
