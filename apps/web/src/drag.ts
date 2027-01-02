import type { Block, FreeSlot, Goal, Task } from '@ospa/contract'
import { shanghai } from './dates'
import { hour } from './lanes'
import { titleOf } from './Schedule'

export type Work = Goal | Task
export type Source = { kind: 'pool', item: Work, length: number }
  | { kind: 'move' | 'resize', block: Block, grabbedDay?: string }
  | { kind: 'draw', date: string }
export type Target = FreeSlot | 'pool'

const minute = 60_000
const step = 15 * minute
export const midnight = (date: string) => Date.parse(date + 'T00:00:00+08:00')
const snap = (at: number) => Math.round(at / step) * step
const limit = (at: number, from: number, to: number) => Math.min(to, Math.max(from, at))

function stamp(at: number) {
  // Existing blocks can include seconds. Keep them when moving or undoing.
  return shanghai(at) + new Date(at).toISOString().slice(16, 23).replace(/\.000$/, '') + '+08:00'
}

export function makeSlot(start: number, length: number): FreeSlot {
  return { start: stamp(start), end: stamp(start + Math.round(length * minute)) }
}

export function sameSlot(a: FreeSlot, b: FreeSlot) {
  return Date.parse(a.start) === Date.parse(b.start) && Date.parse(a.end) === Date.parse(b.end)
}

type Box = Pick<DOMRect, 'top' | 'bottom' | 'left' | 'right'>
export type Column = { date: string, rect: Box & { height: number } }

export function inside(rect: Box, x: number, y: number) {
  return x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom
}

export function dayAt(columns: Column[], x: number, y: number) {
  return columns.find(({ rect }) => inside(rect, x, y))
}

export function gridTime(date: string, y: number, rect: Pick<DOMRect, 'top' | 'height'>, first: number, last: number, drawStart = false) {
  const scale = (last - first) * hour / (rect.height || (last - first) * 60)
  let offset = y - rect.top
  if (drawStart) {
    // Safari can round a press on the line down to the preceding pixel.
    const quarter = step / scale
    const next = Math.ceil(offset / quarter) * quarter
    if (next - offset < 3) offset = next
  }
  return midnight(date) + first * hour + Math.round(offset * scale)
}

export function slotAt(date: string, y: number, rect: Pick<DOMRect, 'top' | 'height'>, first: number, last: number, length?: number) {
  const at = gridTime(date, y, rect, first, last)
  const size = length === undefined ? 2 * step : step
  const start = Math.floor(at / size) * size
  const duration = length ?? 30
  return makeSlot(limit(start, midnight(date) + first * hour, midnight(date) + last * hour - duration * minute), duration)
}

// As in overview.freeSlots, every non-cancelled block occupies time, including all-day ones.
export function freeSlots(date: string, blocks: Block[], length: number, now = -Infinity) {
  const start = midnight(date) + 9 * hour
  const end = start + 10 * hour
  const intervals = blocks.filter(block => block.status !== 'cancelled'
    && Date.parse(block.start) < end && Date.parse(block.end) > start)
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
  let cursor = Math.max(start, Math.ceil(now / step) * step)
  const slots: FreeSlot[] = []
  function offer(until: number) {
    if (until - cursor >= length * minute) slots.push(makeSlot(cursor, length))
  }
  for (const block of intervals) {
    offer(Date.parse(block.start))
    cursor = Math.max(cursor, Date.parse(block.end))
  }
  offer(end)
  return slots
}

export const noSlotToday = '今天没有空档了，换一天试试'

export function firstSlot(date: string, blocks: Block[], length: number, now: number) {
  const today = date === shanghai(now).slice(0, 10)
  const free = freeSlots(date, blocks, length, today ? now : undefined)[0]
  if (free) return free
  const start = today ? (Math.floor(now / step) + 1) * step : midnight(date) + 9 * hour
  if (!today || start + length * minute <= midnight(date) + 24 * hour) return makeSlot(start, length)
}

export function overlap(slot: FreeSlot, blocks: Block[], id?: string) {
  const matches = blocks.filter(block => !block.allDay && block.id !== id && block.status !== 'cancelled'
    && Date.parse(block.start) < Date.parse(slot.end) && Date.parse(block.end) > Date.parse(slot.start))
  if (!matches[0]) return ''
  return '和「' + titleOf(matches[0]) + '」' + (matches.length > 1 ? '等 ' + matches.length + ' 件' : '') + '时间重叠'
}

export function monthSlot(source: Source, date: string, blocks: Block[], now: number) {
  if (source.kind === 'pool') return firstSlot(date, blocks, source.length, now)
  if (source.kind !== 'move') return
  const { start, end } = source.block
  const delta = midnight(date) - midnight(source.grabbedDay ?? shanghai(start).slice(0, 10))
  return makeSlot(Date.parse(start) + delta, (Date.parse(end) - Date.parse(start)) / minute)
}

// Both grab and at are instants, even when they fall on opposite sides of midnight.
export function dragSlot(source: Source, grab: number, date: string, at: number, first: number, last: number, finger: boolean) {
  const from = midnight(date) + first * hour
  const to = midnight(date) + last * hour
  if (source.kind === 'draw') {
    const anchor = limit(Math.floor(grab / step) * step, from, to - step)
    const now = limit(snap(at), from, to)
    return makeSlot(Math.min(anchor, now), Math.max(step, Math.abs(now - anchor)) / minute)
  }
  if (source.kind === 'pool') return makeSlot(limit(snap(at), from, to - source.length * minute), source.length)
  const start = Date.parse(source.block.start)
  const end = Date.parse(source.block.end)
  const delta = at - grab
  const duration = end - start
  if (Math.abs(delta) < step / 2) return makeSlot(start, duration / minute)
  if (source.kind === 'resize') {
    const min = start + (finger ? 2 : 1) * step
    const max = Math.min(start + 24 * hour, to)
    const target = limit(snap(end + delta), min, Math.max(min, max))
    return makeSlot(start, (target - start) / minute)
  }
  const target = snap(start + delta)
  if (end > midnight(shanghai(start).slice(0, 10)) + 24 * hour) return makeSlot(target, duration / minute)
  // A newly opened day can show fewer hours than the original block occupies.
  const fit = duration <= to - from ? limit(target, from, to - duration)
    : limit(target, midnight(date), midnight(date) + 24 * hour - duration)
  return makeSlot(fit, duration / minute)
}

export function edgeSpeed(y: number, top: number, bottom: number, armed: boolean) {
  if (!armed) return 0
  const distance = Math.min(y - top, bottom - y)
  if (distance >= 48) return 0
  const direction = y - top < bottom - y ? -1 : 1
  return direction * Math.ceil(16 * (1 - Math.max(0, distance) / 48) ** 2)
}
