import type { CSSProperties, PointerEvent } from 'react'
import type { Block, FreeSlot } from '@ospa/contract'
import { monthDay, planDay, range, time } from './dates'
import { DoneCheck, isDone, type Lookup } from './done'
import { freeSlots, type Source } from './drag'
import { Icon } from './icons'
import { hour, type dayLayout } from './lanes'
import { calendarNames, editable, titleOf } from './Schedule'
import { Status } from './ui'

export type Day = ReturnType<typeof dayLayout>
export type Plan = {
  now: number, date: string, today: string, mobile: boolean, readOnly: boolean, ready: boolean,
  lookup: Lookup, saving?: string, source?: Source, preview?: FreeSlot, chosen?: number,
  press: (event: PointerEvent, source: Source) => void,
  open: (block: Block) => void, place?: (slot: FreeSlot) => void, select: (date: string) => void,
}

export function Entry({ block, plan, date, mode, style, resize, hidden }: {
  block: Block, plan: Plan, date: string, mode: 'timed' | 'all' | 'month' | 'list',
  style?: CSSProperties, resize?: boolean, hidden?: boolean,
}) {
  const { now, readOnly, source, lookup } = plan
  const saving = plan.saving === block.id
  const lifted = source && 'block' in source && source.block.id === block.id
  const title = titleOf(block)
  const height = typeof style?.height === 'number' ? Math.round(style.height) : 0
  const clock = block.allDay ? '全天' : range(block.start, block.end)
  const external = !block.busyOnly && block.source !== 'app'
  const goal = !external && !!block.goal
  const done = isDone(block, lookup)
  const state = block.busyOnly ? '' : done ? '已完成' : Date.parse(block.end) <= now ? '已结束'
    : Date.parse(block.start) <= now ? '进行中' : ''
  const sync = block.sync === 'failed' ? '没有写进飞书' : block.sync === 'pending' ? '待同步到飞书'
    : block.sync === 'synced' ? '已同步到飞书' : ''
  const origin = block.source && block.source !== 'app' ? calendarNames[block.source] : goal ? '目标' : block.task ? '任务' : ''
  const label = [title, clock, state || !block.busyOnly && '未开始', origin, sync, saving && '正在保存', monthDay(date)].filter(Boolean).join('，')
  const canMove = !readOnly && !saving && editable(block) && !block.allDay &&
    Date.parse(block.end) - Date.parse(block.start) <= 24 * hour
  const drag = canMove || !readOnly && external && !block.allDay
  const classes = ['plan-entry', 'plan-entry-' + mode, lifted && 'plan-lifted', done && 'plan-done', external && 'plan-external',
    goal && 'plan-goal', state === '进行中' && 'plan-running', block.sync === 'failed' && 'plan-failed']
  return <div className={classes.filter(Boolean).join(' ')} style={style} hidden={hidden}>
    {!readOnly && !saving && !external && !block.busyOnly && <DoneCheck target={block} lookup={lookup} />}
    <button type="button" data-block={block.id} aria-label={label} title={label}
      aria-current={state === '进行中' ? 'time' : undefined} aria-busy={saving}
      data-plan-drag={drag || undefined} data-movable={canMove || undefined}
      onPointerDown={drag ? e => plan.press(e, { kind: 'move', block, grabbedDay: date }) : undefined}
      onClick={() => { if (!saving) plan.open(block) }}>
      <b data-lines={height >= 90 ? 3 : height >= 50 ? 2 : undefined}>
        {external ? <Icon name="lock" /> : goal && <Icon name="goal" />}
        <span>{mode === 'month' && (block.allDay ? '全天' : time(block.start)) + ' '}{title}</span>
      </b>
      {saving && <strong>正在保存</strong>}
      {mode !== 'month' && !saving && <span className="plan-details">
        <span className="plan-clock">{clock}</span>
        {state && <span className="plan-state">{state}</span>}
        {external && <span className="plan-origin">{block.source === 'feishu' ? '飞书' : '谷歌'}</span>}
        {block.sync === 'pending' && <span className="plan-pending">待同步</span>}
      </span>}
      {block.sync === 'failed' && <Status kind="bad">{sync}</Status>}
    </button>
    {resize && canMove && <span aria-hidden="true" className="plan-resize" data-plan-drag
      onPointerDown={e => plan.press(e, { kind: 'resize', block })} onClick={() => plan.open(block)} />}
  </div>
}

export function Gaps({ plan, day, first, pixels, one }: {
  plan: Plan, day: Day, first?: number, pixels?: number, one?: boolean,
}) {
  const { place, chosen, now } = plan
  if (!chosen || !place) return null
  const slots = freeSlots(day.date, day.active, chosen, now)
  return (one ? slots.slice(0, 1) : slots).map(slot =>
    <button className="plan-gap" key={slot.start} type="button" onClick={() => place(slot)}
      aria-label={'排到' + planDay(day.date, now) + ' ' + range(slot.start, slot.end)}
      style={pixels && first !== undefined ? {
        top: ((Date.parse(slot.start) - day.midnight) / hour - first) * pixels, height: chosen / 60 * pixels,
      } : undefined}>
      排到 {time(slot.start)}
    </button>)
}
