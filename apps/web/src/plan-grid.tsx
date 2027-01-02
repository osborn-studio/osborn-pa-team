import { useState, type PointerEvent } from 'react'
import type { FreeSlot } from '@ospa/contract'
import { addDays, monday, monthDay, range, shanghai, weekday } from './dates'
import { overlap, slotAt } from './drag'
import { hour } from './lanes'
import { Entry, Gaps, type Day, type Plan } from './plan-entry'

export function DayStrip({ plan }: { plan: Plan }) {
  const start = monday(plan.date)
  return <div className="plan-strip" role="group" aria-label="选择日期">
    {Array.from({ length: 7 }, (_, i) => {
      const date = addDays(start, i)
      return <button key={i} type="button" data-hday={date} aria-label={weekday(date) + '，' + monthDay(date)}
        aria-pressed={date === plan.date} aria-current={date === plan.today ? 'date' : undefined}
        onClick={() => plan.select(date)}>
        {weekday(date)}<b>{Number(date.slice(8))}</b>
      </button>
    })}
  </div>
}

type Scale = { first: number, last: number, pixels: number }

function Column({ day, plan, scale }: { day: Day, plan: Plan, scale: Scale }) {
  const { date, midnight, active } = day
  const { first, last, pixels } = scale
  const { source, place } = plan
  const height = (last - first) * pixels
  const offset = (instant: number) => ((instant - midnight) / hour - first) * pixels
  const [hover, setHover] = useState<FreeSlot>()
  const preview = source || plan.preview || !place || plan.chosen ? plan.preview : hover
  const top = preview && Math.max(0, offset(Date.parse(preview.start)))
  const end = preview && Math.min(height, offset(Date.parse(preview.end)))
  const lifted = source && 'block' in source ? source.block : undefined
  const clash = preview && overlap(preview, active, lifted?.id)
  const now = offset(plan.now)
  const events = [...day.events]
  // Keep the original touch target in its keyed list when the day under a held finger changes.
  if (lifted && !events.some(e => e.block.id === lifted.id)) {
    events.push({ block: lifted, top: 0, height: 0, lane: 0, width: 1 })
  }
  function point(e: PointerEvent<HTMLDivElement>) {
    if (place && e.target === e.currentTarget && e.pointerType === 'mouse' && !e.buttons && !source && !plan.chosen && !plan.preview) {
      setHover(slotAt(date, e.clientY, e.currentTarget.getBoundingClientRect(), first, last))
    } else if (hover) setHover(undefined)
  }

  return <div data-day={date} className="plan-day" style={{ height, backgroundSize: '100% ' + pixels + 'px' }}
    aria-current={date === plan.today ? 'date' : undefined} data-plan-drag={place ? true : undefined}
    onPointerOver={point} onPointerMove={point} onPointerLeave={() => setHover(undefined)}
    onPointerCancel={() => setHover(undefined)}
    onPointerDown={e => {
      setHover(undefined)
      if (place && !plan.chosen && e.target === e.currentTarget) plan.press(e, { kind: 'draw', date })
    }}
    onClick={e => {
      if (e.button === 0 && e.target === e.currentTarget && place) {
        setHover(undefined)
        place(slotAt(date, e.clientY, e.currentTarget.getBoundingClientRect(), first, last, plan.chosen))
      }
    }}>
    {now >= 0 && now < height && <div className="plan-now" style={{ top: now }} />}
    {events.map(({ block, top, height, lane, width }) =>
      <Entry block={block} plan={plan} key={block.id} date={date} mode="timed" hidden={!height}
        resize={Date.parse(block.end) <= midnight + 24 * hour}
        style={{ top: top - first * pixels, height, left: lane / width * 100 + '%', width: 100 / width + '%' }} />)}
    {!source && <Gaps day={day} plan={plan} first={first} pixels={pixels} />}
    {preview && top !== undefined && end !== undefined && end > top &&
      <div className="plan-preview" aria-hidden="true" data-clash={!!clash} style={{ top, height: end - top }}>
        {range(preview.start, preview.end)}
      </div>}
  </div>
}

export function Grid({ days, plan, scale }: { days: Day[], plan: Plan, scale: Scale }) {
  const { first, last, pixels } = scale
  const today = days.find(d => d.date === plan.today)
  const current = today && (plan.now - today.midnight) / hour
  const full = days.some(d => d.allDay.length > 0)
  return <div className="plan-grid" hidden={!plan.ready}
    style={{ gridTemplateColumns: 'var(--plan-axis) repeat(' + days.length + ', minmax(0, 1fr))' }}>
    {!plan.mobile && <>
      <div className="plan-date" />
      {days.map(day => <div key={day.date} className="plan-date" aria-current={day === today ? 'date' : undefined}>
        <span>{weekday(day.date)}，</span><span>{monthDay(day.date)}{day === today && '，'}</span>
        {day === today && <span>今天</span>}
      </div>)}
    </>}
    {full && <>
      <div className="plan-date">全天</div>
      {days.map(day => <div key={day.date} className="plan-allday">
        {day.allDay.map(block => <Entry key={block.id} plan={plan} block={block} mode="all" date={day.date} />)}
      </div>)}
    </>}
    <div className="plan-hours" style={{ height: (last - first) * pixels }}>
      {Array.from({ length: last - first + 1 }, (_, i) =>
        <span key={i} style={{ top: i * pixels }}>{String(i + first).padStart(2, '0')}:00</span>)}
      {current !== undefined && current >= first && current < last &&
        <strong style={{ top: (current - first) * pixels }}>{shanghai(plan.now).slice(11)}</strong>}
    </div>
    {days.map((day, i) => <Column key={i} day={day} plan={plan} scale={scale} />)}
  </div>
}
