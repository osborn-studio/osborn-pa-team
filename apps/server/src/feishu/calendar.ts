import { z } from 'zod'
import { request, FeishuError } from './http.js'

const base = 'https://open.feishu.cn/open-apis/calendar/v4/calendars/'
const primary = z.object({
  data: z.object({
    calendars: z.array(z.object({ calendar: z.object({ calendar_id: z.string().min(1) }) })),
  }),
})

export async function primaryCalendar(fetch: typeof globalThis.fetch, token: string) {
  const init = { method: 'POST', headers: { Authorization: 'Bearer ' + token } }
  const { data } = await request(fetch, base + 'primary', init, primary)
  const id = data.calendars[0]?.calendar.calendar_id
  if (!id) throw new FeishuError()
  return id
}

export async function subscribe(fetch: typeof globalThis.fetch, token: string, id: string) {
  const init = { method: 'POST', headers: { Authorization: 'Bearer ' + token } }
  await request(fetch, base + encodeURIComponent(id) + '/events/subscription', init, z.object({ code: z.literal(0) }))
}

const time = z.union([z.object({ date: z.iso.date() }), z.object({ timestamp: z.string().regex(/^-?\d+$/) })])
const text = z.string().min(1).optional().catch(undefined)
const rsvp = z.enum(['accept', 'decline', 'tentative', 'needs_action', 'removed']).optional().catch(undefined)
const event = z.object({
  event_id: z.string().min(1),
  recurring_event_id: text,
  summary: text,
  description: text,
  status: z.enum(['confirmed', 'tentative', 'cancelled']).optional().catch(undefined),
  free_busy_status: z.enum(['busy', 'free']).optional().catch(undefined),
  self_rsvp_status: rsvp,
  visibility: z.enum(['public', 'default', 'private']).optional().catch(undefined),
  start_time: time.optional(),
  end_time: time.optional(),
  app_link: z.url({ protocol: /^https$/ }).nullable().catch(null),
  attendees: z.array(z.object({
    type: z.enum(['user', 'chat', 'third_party', 'resource']).optional().catch(undefined),
    user_id: text, rsvp_status: rsvp,
  })).optional().catch(undefined),
})
export type CalendarEvent = z.infer<typeof event>
const success = z.object({ code: z.literal(0) })
const instances = success.extend({ data: z.object({
  items: z.array(event).nullish(), has_more: z.literal(false).optional(),
}) })
const directEvent = event.extend({
  // With need_attendee=true Feishu omits empty lists. Keep unreadable lists undefined to defer deletion.
  attendees: event.shape.attendees.nullable().prefault(null).transform(value => value === null ? [] : value),
})
const detail = success.extend({ data: z.object({ event: directEvent }) })
const created = success.extend({ data: z.object({ event: event.pick({ event_id: true }) }) })

export function refusal(error: unknown) {
  if (!(error instanceof FeishuError)) return false
  // A transient HTTP failure cannot confirm an event-level refusal, even with a 193xxx body.
  if (error.status === 429 || (error.status ?? 0) >= 500) return false
  const code = error.code ?? 0
  const group = Math.floor(code / 1000)
  if (group === 193) return true
  if (error.status !== 400 && error.status !== 422) return false
  // 190xxx includes the rate limits. Only 190002 concerns the event.
  return code === 190002 || (group !== 190 && group !== 191 && group !== 195 && Math.floor(code / 10000) !== 9999)
}

function gone(error: unknown) {
  return error instanceof FeishuError && (error.code === 193000 || error.code === 193001 || error.code === 193003) &&
    (error.status === 200 || error.status === 400 || error.status === 404 || error.status === 410)
}

export function calendar(fetch: typeof globalThis.fetch, token: string, id: string) {
  const url = base + encodeURIComponent(id) + '/events'
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }
  const read = { method: 'GET', headers }
  return {
    async view(start: number, end: number): Promise<CalendarEvent[]> {
      try {
        const query = '?start_time=' + start + '&end_time=' + end
        return (await request(fetch, url + '/instance_view' + query, read, instances)).data.items ?? []
      } catch (error) {
        if (!(error instanceof FeishuError) || error.code !== 193104 || end - start <= 1 ||
            (error.status !== 200 && error.status !== 400)) throw error
        const mid = Math.floor((start + end) / 2)
        return [...await this.view(start, mid), ...await this.view(mid, end)]
      }
    },
    async get(remoteId: string) {
      try {
        const path = url + '/' + encodeURIComponent(remoteId) + '?need_attendee=true&user_id_type=open_id'
        const { data } = await request(fetch, path, read, detail)
        if (data.event.event_id !== remoteId) throw new FeishuError()
        return data.event.status === 'cancelled' ? null : data.event
      } catch (error) {
        if (gone(error)) return null
        throw error
      }
    },
    async create(key: string, fields: object) {
      const { data } = await request(fetch, url + '?idempotency_key=' + encodeURIComponent(key),
        { method: 'POST', headers, body: JSON.stringify(fields) }, created)
      return data.event.event_id
    },
    async patch(remoteId: string, fields: object) {
      await request(fetch, url + '/' + encodeURIComponent(remoteId),
        { method: 'PATCH', headers, body: JSON.stringify(fields) }, success)
    },
    async remove(remoteId: string) {
      try {
        await request(fetch, url + '/' + encodeURIComponent(remoteId) + '?need_notification=false',
          { method: 'DELETE', headers }, success)
      } catch (error) {
        if (!gone(error)) throw error
      }
    },
  }
}
export type Calendar = ReturnType<typeof calendar>
