import { expect, it } from 'vitest'
import { normalize } from '../src/calendar-event.js'
import { calendar } from '../src/feishu/calendar.js'
import { FeishuError } from '../src/feishu/http.js'
import { fakeFetch } from './fixtures.js'

const event = { event_id: 'id', start_time: { timestamp: '1' }, end_time: { timestamp: '2' }, app_link: null }

it('accepts omitted or null items but still rejects a malformed list, ID or time', async () => {
  const fake = fakeFetch()
  const api = calendar(fake.fetch, 'token', 'primary')
  for (const items of [undefined, null]) {
    fake.reply({ code: 0, data: { items } })
    await expect(api.view(0, 10)).resolves.toEqual([])
  }
  for (const items of [{}, [{ ...event, event_id: '' }], [{ ...event, start_time: null }]]) {
    fake.reply({ code: 0, data: { items } })
    await expect(api.view(0, 10)).rejects.toBeInstanceOf(FeishuError)
  }
})

it('ignores empty or unfamiliar optional fields without losing valid attendee data', async () => {
  const fake = fakeFetch()
  const api = calendar(fake.fetch, 'token', 'primary')
  for (const value of [null, '', 42]) {
    fake.reply({ code: 0, data: { event: { ...event, summary: value, description: value, recurring_event_id: value,
      status: value, free_busy_status: value, self_rsvp_status: value, visibility: value, attendees: value } } })
    await expect(api.get('id')).resolves.toEqual(value === null ? { ...event, attendees: [] } : event)
  }
  fake.reply({ code: 0, data: { items: [{ ...event, status: 'new', free_busy_status: 'new',
    visibility: 'new', self_rsvp_status: 'new', attendees: [
      { type: 'new', user_id: 'guest', rsvp_status: 'new' }, { type: 'resource', user_id: null, rsvp_status: '' },
    ] }] } })
  await expect(api.view(0, 10)).resolves.toEqual([{ ...event, attendees: [{ user_id: 'guest' }, { type: 'resource' }] }])
})

it('gives nonpositive events one minute or one Shanghai calendar day', () => {
  for (const timestamp of ['1', '0']) {
    const { start, end } = normalize({ ...event, end_time: { timestamp } }).content
    expect(Date.parse(end) - Date.parse(start)).toBe(60_000)
  }
  const date = { date: '2026-12-25' }
  expect(normalize({ ...event, start_time: date, end_time: date }).content).toMatchObject({
    allDay: true, start: '2026-12-24T16:00:00.000Z', end: '2026-12-25T16:00:00.000Z',
  })
})

it('strips NULs before trimming and truncating titles', () => {
  expect(normalize({ ...event, summary: '\0 会\0议 ' }).content.title).toBe('会议')
  expect(normalize({ ...event, summary: '\0' }).content.title).toBeNull()
})

it.each([[400, 193002, undefined], [200, 190010, 3600], [429, 0, 3600]] as const)(
  'only uses a capped reset on throttling (%s, %s)', async (status, code, retryAfter) => {
    const headers = { 'x-ogw-ratelimit-reset': '7200' }
    const api = calendar(async () => Response.json({ code }, { status, headers }), 'token', 'primary')
    await expect(api.get('id')).rejects.toMatchObject({ status, code, retryAfter })
  })
