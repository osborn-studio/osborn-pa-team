import type { CalendarEvent } from './feishu/calendar.js'
import { FeishuError } from './feishu/http.js'

export interface Content {
  title: string | null
  start: string
  end: string
  allDay: boolean
  visibility: 'default' | 'private'
}

export interface Remote {
  id: string
  series?: string
  description?: string
  content: Content
  busy: boolean
  url: string | null
  attendees?: CalendarEvent['attendees']
}

function instant(time: NonNullable<CalendarEvent['start_time']>) {
  const ms = 'date' in time ? Date.parse(time.date + 'T00:00:00+08:00') : Number(time.timestamp) * 1000
  return new Date(ms).toISOString()
}

export function normalize(event: CalendarEvent): Remote {
  const { start_time, end_time } = event
  if (!start_time || !end_time || ('date' in start_time) !== ('date' in end_time)) throw new FeishuError()
  const allDay = 'date' in start_time
  const start = instant(start_time)
  let end = instant(end_time)
  if (end <= start) end = new Date(Date.parse(start) + (allDay ? 86400_000 : 60_000)).toISOString()
  const title = event.summary?.replaceAll('\0', '').trim().slice(0, 200).replace(/[\uD800-\uDBFF]$/, '').trimEnd() || null
  return {
    id: event.event_id, series: event.recurring_event_id, description: event.description,
    busy: event.free_busy_status !== 'free' && event.self_rsvp_status !== 'decline' &&
      event.self_rsvp_status !== 'removed',
    url: event.app_link, attendees: event.attendees,
    content: { title, start, end, allDay,
      visibility: event.visibility === 'private' ? 'private' : 'default' },
  }
}

export function overlaps(event: Content, from: string, to: string) {
  return event.start < to && event.end > from
}

function sameTime(a: Content, b: Content) {
  return a.start === b.start && a.end === b.end && a.allDay === b.allDay
}

// A range is one field. Combining endpoints from different edits can invert it.
export function pull(agreed: Content, remote: Content, local: Content) {
  const title = remote.title !== agreed.title && remote.title !== local.title ? remote.title : undefined
  const times = !sameTime(remote, agreed) && !sameTime(remote, local)
  if (title !== undefined || times) return {
    title, start_at: times ? remote.start : undefined, end_at: times ? remote.end : undefined,
    all_day: times ? remote.allDay : undefined,
  }
}

function time(value: string, allDay: boolean) {
  if (allDay) return { date: new Date(Date.parse(value) + 8 * 3600_000).toISOString().slice(0, 10) }
  return { timestamp: String(Math.floor(Date.parse(value) / 1000)), timezone: 'Asia/Shanghai' }
}

export function patchFields(local: Content, remote?: Content) {
  const changes: Record<string, unknown> = {}
  if (local.title !== remote?.title) changes.summary = local.title
  if (local.visibility !== remote?.visibility) changes.visibility = local.visibility
  if (!remote || !sameTime(local, remote)) {
    changes.start_time = time(local.start, local.allDay)
    changes.end_time = time(local.end, local.allDay)
  }
  return changes
}

export function blockUrl(origin: string, id: string) {
  return origin + '/?block=' + id + '#cal'
}

export function createFields(local: Content, url: string) {
  return {
    ...patchFields(local), free_busy_status: 'busy', need_notification: false,
    vchat: { vc_type: 'no_meeting' }, description: '来自 Osborn PA 团队版\n' + url,
  }
}
