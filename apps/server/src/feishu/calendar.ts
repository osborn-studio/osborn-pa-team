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
