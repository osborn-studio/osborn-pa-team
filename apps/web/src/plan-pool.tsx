import { useId, useLayoutEffect, useRef, type PointerEvent } from 'react'
import type { Block, Goal } from '@ospa/contract'
import { useLoad } from './api'
import { buckets, calendarDate, hours, planDay, range, shanghai, time, today } from './dates'
import { DoneCheck } from './done'
import type { Source, Work } from './drag'
import { Icon } from './icons'
import { DueStatus } from './status'
import { Chips, Load, useMe, usePageFlag } from './ui'

export type Choice = Extract<Source, { kind: 'pool' }>

export function usePool(now: number) {
  const me = useMe()
  const tasks = useLoad('GET /api/tasks', { query: {} }, { poll: true })
  const goals = useLoad('GET /api/goals', { query: {} }, { poll: true })
  const agenda = useLoad('GET /api/today', { query: {} }, { poll: true })
  const current = agenda.data?.blocks.filter(b => b.source === 'app' && b.status === 'planned' &&
    (!me || b.owner.id === me.id) && Date.parse(b.start) <= now && now < Date.parse(b.end)) ?? []
  const taskState = tasks.error ? tasks : agenda.error || !agenda.data ? agenda : tasks
  const waiting = taskState.data && !taskState.error ? tasks.data?.items.filter(t =>
    (!me || t.assignee.id === me.id) && (t.status === 'todo' || t.status === 'doing') &&
    !t.nextBlockAt && !current.some(b => b.task?.id === t.id))
    .sort((a, b) => (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999')) : undefined
  const open = goals.error ? undefined : goals.data?.items.filter(g => g.status === 'open' && (!me || g.owner.id === me.id))
  const minutes = agenda.data?.freeSlots.reduce((sum, slot) =>
    sum + Math.max(0, Date.parse(slot.end) - Math.max(now, Date.parse(slot.start))) / 60_000, 0)
  const heading = !waiting || minutes === undefined ? '排期'
    : waiting.length ? waiting.length + ' 件任务还没排时间'
    : minutes ? '任务都排好了，今天还空 ' + hours(Math.ceil(minutes)) : '任务都排好了，今天排满了'
  const known = [...(tasks.error ? [] : tasks.data?.items ?? []), ...(goals.error ? [] : goals.data?.items ?? [])]
  const settled = [tasks, goals, agenda].every(state => state.data || state.error)
  return { taskState, goals, settled, waiting, open, heading, known, todayBlocks: agenda.data?.blocks ?? [] }
}

function Reservation({ goal, blocks }: { goal: Goal, blocks: Block[] }) {
  const start = goal.nextBlockAt
  if (!start) return null
  const next = blocks.find(b => b.goal?.id === goal.id && b.status === 'planned' && Date.parse(b.start) === Date.parse(start))
  return <span>已留 {planDay(shanghai(start).slice(0, 10))} {next ? range(start, next.end) : time(start)}</span>
}

function Details({ item, blocks }: { item: Work, blocks: Block[] }) {
  if (!('bucket' in item)) return <DueStatus item={item} />
  return <>
    <span>{buckets[item.bucket]}{item.dueDate && <>，{item.dueDate <= today()
      ? <DueStatus item={item} /> : calendarDate(item.dueDate, today()) + '截止'}</>}</span>
    <Reservation goal={item} blocks={blocks} />
  </>
}

export function Pool({ pool, blocks, mobile, expanded, expand, choice, choose, press, source, over, other, busy }: {
  pool: ReturnType<typeof usePool>, blocks: Block[], mobile: boolean, expanded: boolean, expand: (open: boolean) => void,
  choice?: Choice, choose: (value?: Choice) => void, press: (event: PointerEvent, source: Source) => void,
  source?: Source, over: boolean, other: (choice: Choice) => void, busy: boolean,
}) {
  const { waiting, open, taskState, goals } = pool
  const details = useId()
  const head = useRef<HTMLButtonElement>(null)
  const tasksHead = useRef<HTMLHeadingElement>(null)
  const goalsHead = useRef<HTMLHeadingElement>(null)
  const checked = useRef<{ row: HTMLLIElement, list: HTMLElement, index: number, goal: boolean } | null>(null)
  useLayoutEffect(() => {
    if (!checked.current) return
    const { row, list, index, goal } = checked.current
    if (row.isConnected) return
    checked.current = null
    if (document.activeElement !== document.body) return
    const rows = list.isConnected ? list.children : []
    const box = (i: number) => rows[i]?.querySelector<HTMLInputElement>('input[type=checkbox]:enabled')
    const target = box(index) ?? box(index - 1) ?? (goal ? goalsHead : tasksHead).current
    target?.focus()
  }, [waiting, open])
  const show = !mobile || expanded && !source
  usePageFlag('plan-pool')
  usePageFlag('plan-expanded', mobile && show)
  usePageFlag('plan-dragging', !!source)
  const cancel = source?.kind === 'move' && (source.block.task || source.block.goal)
  function rows(items: Work[] | undefined, goal: boolean) {
    if (!items) return null
    if (!items.length) return <p className="meta">{goal ? '目标都完成了。' : '任务都排好了。'}</p>
    return <ul>{items.map((item, index) => {
      const selected = item.id === choice?.item.id
      const option: Choice = selected ? choice : { kind: 'pool', item, length: goal ? 60 : 30 }
      return <li key={item.id} className={source?.kind === 'pool' && source.item.id === item.id ? 'plan-lifted' : ''}
        onChangeCapture={({ currentTarget: row }) => {
          const list = row.parentElement
          checked.current = list && row.contains(document.activeElement) ? { row, list, index, goal } : null
        }}>
        <DoneCheck target={item} />
        <button type="button" className="plan-pick" aria-pressed={selected} aria-label={'排期 ' + item.title} aria-describedby={details + item.id}
          data-plan-drag onPointerDown={e => press(e, option)}
          onClick={() => {
            choose(selected ? undefined : option)
            if (mobile && !selected) {
              expand(false)
              head.current?.focus()
            }
          }}>
          <Icon name="grip" />
          <span><b>{item.title}</b><span className="meta" id={details + item.id}><Details item={item} blocks={blocks} /></span></span>
        </button>
      </li>
    })}</ul>
  }
  const counts = [waiting && '任务 ' + waiting.length, open && '目标 ' + open.length].filter(Boolean).join('，')
  return <aside data-pool className="plan-pool" aria-label="还没排时间">
    {mobile ? <div className="plan-drawer">
      <button type="button" ref={head} aria-expanded={show} onClick={() => expand(!expanded)}>
        <b>{choice ? '点日历里的空档' : '还没排时间'}</b>
        {!choice && <span className="meta">{counts}</span>}
        <span>{show ? '收起' : '展开'}</span>
      </button>
      {choice && <button type="button" className="btn text" onClick={() => choose()}>不选了</button>}
    </div> : <h2>还没排时间</h2>}
    <div className="plan-list" data-collapsed={mobile && !expanded} aria-hidden={!show}>
      <p className="meta">{mobile ? '按住一件再拖进日历' : '拖进日历'}，或者先点一件，再点空档。</p>
      <h3 ref={tasksHead} tabIndex={-1}>任务 <span className="meta">{waiting?.length}</span></h3>
      <Load state={taskState} what="待排任务" />
      {rows(waiting, false)}
      <h3 ref={goalsHead} tabIndex={-1}>目标 <span className="meta">{open?.length}</span></h3>
      <p className="meta">给目标留一段时间，不改截止日期。</p>
      <Load state={goals} what="目标" />
      {rows(open, true)}
      {choice && <div className="plan-length">
        <Chips label="要多久" value={choice.length} options={[30, 60, 90].map(value => ({ value, label: hours(value) }))}
          onChange={length => choose({ ...choice, length })} />
        <button className="btn text" type="button" disabled={busy} onClick={() => other(choice)}>选别的时间</button>
        {!mobile && <button className="btn text" type="button" onClick={() => choose()}>不选了</button>}
      </div>}
    </div>
    {cancel && <b className="plan-return" data-over={over}>放到这里，取消排期</b>}
  </aside>
}
