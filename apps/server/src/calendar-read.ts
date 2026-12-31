import type { Context } from './api.js'
import { blockUrl, normalize, overlaps, type Content, type Remote } from './calendar-event.js'
import { refusal, type Calendar } from './feishu/calendar.js'
import { FeishuError } from './feishu/http.js'

const day = 86400
export async function readWindow(api: Calendar, now: Date) {
  const seconds = Math.floor(now.getTime() / 1000)
  const start = seconds - 7 * day
  const end = seconds + 60 * day
  const events = new Map<string, Remote | null>()
  for (let at = start; at < end; at += 35 * day) {
    for (const item of await api.view(at, Math.min(at + 35 * day, end))) {
      events.set(item.event_id, item.status === 'cancelled' ? null : normalize(item))
    }
  }
  return {
    events, from: new Date(start * 1000).toISOString(), to: new Date(end * 1000).toISOString(),
    links: new Map<string, Remote | null>(), checked: new Set<string>(),
  }
}
export type Window = Awaited<ReturnType<typeof readWindow>>

interface Link {
  id: string
  remote_id: string | null
  agreed: Content | null
  inside: boolean
  pending: boolean
  cancelled: boolean
}

export async function stored({ tx, user }: Context, window: Window) {
  const args = [user.org.slug, user.id, window.from, window.to]
  const { rows: links } = await tx.query<Link>(`
    SELECT b.id, e.remote_id, e.agreed, b.start_at < $4 AND b.end_at > $3 AS inside,
      b.sync = 'pending' AS pending, b.status = 'cancelled' OR b.deleted_at IS NOT NULL AS cancelled
    FROM block_events e JOIN blocks b ON b.org = e.org AND b.id = e.block_id
    WHERE e.org = $1 AND e.user_id = $2`, args)
  if (window.events.size) return { links }
  const { rows: [sample] } = await tx.query<{ remote_id: string }>(`
    SELECT remote_id FROM blocks WHERE org = $1 AND owner_id = $2 AND source = 'feishu'
      AND deleted_at IS NULL AND remote_id IS NOT NULL AND start_at < $4 AND end_at > $3
    ORDER BY right(remote_id, 2) = '_0' DESC LIMIT 1`, args)
  return { links, sample }
}

export async function verify(
  api: Calendar, window: Window, snapshot: Awaited<ReturnType<typeof stored>>, origin: string, legacyOrigin?: string,
) {
  const { events, from, to } = window
  const seen = [...events.values()].filter(e => e !== null)
  const series = new Map<string, Remote[]>()
  for (const e of seen) {
    if (!e.series) continue
    const group = series.get(e.series) ?? []
    group.push(e)
    series.set(e.series, group)
  }
  async function direct(id: string) {
    try {
      const item = await api.get(id)
      return item && normalize(item)
    } catch (error) {
      if (!refusal(error)) throw error
      // Only null means gone. A refusal leaves this link untouched.
      return undefined
    }
  }
  if (snapshot.sample) {
    const item = await direct(snapshot.sample.remote_id)
    if (item?.busy && overlaps(item.content, from, to)) throw new FeishuError()
  }
  for (const link of snapshot.links) {
    const id = link.remote_id
    let item = id ? events.get(id) : undefined
    if (!id) {
      const marker = blockUrl(origin, link.id)
      const legacy = legacyOrigin && blockUrl(legacyOrigin, link.id)
      const matches = (text?: string) => text?.includes(marker) ||
        (legacy && text?.split(/\r?\n/).some(line => line.trim() === legacy))
      const candidates = new Map<string, Remote>()
      for (const e of seen) {
        if (!matches(e.description)) continue
        candidates.set(e.id, e)
        if (!legacy) break // Original single-origin selection when the migration option is unset.
      }
      // A future create can lose its answer long before it enters the import window.
      // During a host change check both locations even if a match has already moved into view.
      if ((!candidates.size || legacy) && link.pending && link.agreed && !overlaps(link.agreed, from, to)) {
        const start = Math.floor(Date.parse(link.agreed.start) / 1000)
        for (const e of await api.view(start, start + day)) {
          if (e.status === 'cancelled' || !matches(e.description)) continue
          candidates.set(e.event_id, normalize(e))
          if (!legacy) break
        }
      }
      // Fail the round before reconcile or another create. Do not pick a winner by response order.
      if (candidates.size > 1) throw Object.assign(new Error(), { code: 'E_CALENDAR_MARKER_AMBIGUOUS' })
      item = candidates.values().next().value
    } else if (!item) {
      const occurrences = series.get(id)
      if (occurrences) {
        const start = link.agreed?.start
        const original = start && id.replace(/_0$/, '_' + Math.floor(Date.parse(start) / 1000))
        item = occurrences.find(e => e.id === original) ?? occurrences.find(e => e.content.start === start)
          ?? occurrences[0]
      }
    }
    const expected = link.inside || (link.agreed && overlaps(link.agreed, from, to))
    if (item === undefined && id && (expected || link.pending)) {
      item = await direct(id)
      window.checked.add(link.id)
    }
    // instance_view only includes rooms. Verify the guest list before any deletion.
    if (link.cancelled && item && !item.series && !window.checked.has(link.id)) {
      events.delete(item.id)
      item = await direct(item.id)
      window.checked.add(link.id)
    }
    if (item !== undefined) window.links.set(link.id, item)
  }
}
