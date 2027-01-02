import { useContext } from 'react'
import type { Block } from '@ospa/contract'
import { monthDay, range, shanghai, weekday } from './dates'
import { firstSlot, freeSlots, noSlotToday } from './drag'
import { Entry, Gaps, type Day, type Plan } from './plan-entry'
import { Notify } from './ui'

export function ordered(day: Day): Block[] {
  return [...day.allDay, ...day.events.map(e => e.block)]
}

export function Month({ days, plan }: { days: Day[], plan: Plan }) {
  const { mobile, today, date, preview, select, ready } = plan
  const notify = useContext(Notify)
  const offset = (new Date(days[0]!.date).getUTCDay() + 6) % 7
  const count = Math.ceil((offset + days.length) / 7) * 7
  const active = days.find(day => day.date === date)!
  return <div className="plan-month">
    <div className="plan-cells">
      {Array.from('一二三四五六日', w => <span key={w}>{!mobile && '周'}{w}</span>)}
      {Array.from({ length: count }, (_, index) => {
        const day = days[index - offset]
        if (!day) return <div key={index} className="plan-outside" />
        const dayDate = day.date
        const length = day.active.length
        const saving = day.active.find(block => block.id === plan.saving)
        const hit = preview && shanghai(preview.start).slice(0, 10) === dayDate
        return <div data-mday={dayDate} key={index} className="plan-cell" data-hit={hit}
          onClick={e => {
            if (e.button !== 0 || e.target !== e.currentTarget || !ready) return
            if (mobile || plan.readOnly) select(dayDate)
            else if (plan.place) {
              const slot = plan.chosen && dayDate !== today ? freeSlots(dayDate, day.active, plan.chosen, plan.now)[0]
                : firstSlot(dayDate, day.active, plan.chosen ?? 30, plan.now)
              if (slot) plan.place(slot)
              else if (dayDate === today) notify(noSlotToday)
            }
          }}>
          <button type="button" className="plan-number" onClick={() => select(dayDate)}
            aria-current={dayDate === today ? 'date' : undefined} aria-pressed={mobile ? dayDate === date : undefined}
            aria-label={monthDay(dayDate) + '，' + length + ' 件安排'}>
            {Number(dayDate.slice(8))}{mobile && !!length && <small>{length} 件</small>}
          </button>
          {!mobile && <>
            {ordered(day).slice(0, 4).map(block =>
              <Entry key={block.id} block={block} mode="month" plan={plan} date={dayDate} />)}
            {length > 4 && <button type="button" className="plan-more" onClick={() => select(dayDate)}>还有 {length - 4} 件</button>}
            <Gaps day={day} plan={plan} one />
          </>}
          {saving && (mobile ? dayDate !== date : !ordered(day).slice(0, 4).includes(saving)) &&
            <span className="plan-saving" role="status">正在保存</span>}
          {hit && <div className="plan-preview" aria-hidden="true">{range(preview.start, preview.end)}</div>}
        </div>
      })}
    </div>
    {mobile && <section className="plan-agenda">
      <h3>{weekday(date)}，{monthDay(date)} <span className="meta">{active.active.length}</span></h3>
      {active.active.length ? <ul>{ordered(active).map(block =>
        <li key={block.id}><Entry block={block} mode="list" plan={plan} date={date} /></li>)}</ul>
        : <p className="meta">这天没有安排</p>}
      <Gaps day={active} plan={plan} />
    </section>}
  </div>
}
