import type { Block } from '@ospa/contract'

export const hour = 3_600_000

// Split overnight blocks at Shanghai midnight. Allow a full touch target for short blocks.
export function dayLayout(date: string, blocks: Block[], pixelsPerHour: number, minHeight: number) {
  const midnight = Date.parse(date + 'T00:00:00+08:00')
  const active = blocks.filter(b => Date.parse(b.end) > midnight && Date.parse(b.start) < midnight + 24 * hour)
  const events = active.filter(b => !b.allDay)
    .map(block => {
      const start = Math.max(0, (Date.parse(block.start) - midnight) / hour)
      const end = Math.min(24, (Date.parse(block.end) - midnight) / hour)
      return { block, top: start * pixelsPerHour, height: Math.max((end - start) * pixelsPerHour, minHeight), lane: 0, width: 1 }
    }).sort((a, b) => a.top - b.top)
  let lanes: number[] = []
  let group = 0
  for (const [index, event] of events.entries()) {
    if (lanes.every(end => end <= event.top)) {
      lanes = []
      group = index
    }
    const free = lanes.findIndex(end => end <= event.top)
    event.lane = free < 0 ? lanes.length : free
    lanes[event.lane] = event.top + event.height
    for (let i = group; i <= index; i++) events[i]!.width = lanes.length
  }
  return { date, midnight, events, allDay: active.filter(b => b.allDay), active }
}
