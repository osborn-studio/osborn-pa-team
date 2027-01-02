import { useContext, useEffect, useEffectEvent, useState, type CSSProperties, type ReactNode } from 'react'
import type { Block, FreeSlot, Goal, KeyResult, Task, Today as Day, Visibility } from '@ospa/contract'
import { refresh, request, useLoad } from './api'
import {
  addDays, calendarDate, dayName, duration, hours, monday, monthDay, period, quadrants, range, shanghai, time, weekday,
} from './dates'
import { DoneCheck, isDone, useDone, useLinkedState, type Lookup } from './done'
import { Icon } from './icons'
import { dayLayout, hour } from './lanes'
import { weekLimit } from './limits'
import { CheckinForm, confidence } from './OkrForm'
import { ReviewButton } from './ProjectForm'
import { BlockButton, calendarNames, editable, link, ScheduleButton, ScheduleDialog, span, SyncFailure, titleOf } from './Schedule'
import { DueStatus, dueText } from './status'
import { Chips, Dialog, Empty, Load, Notify, Reading, SaveButton, Status, useMe, useMobile, useNow, useWrite } from './ui'
import { GoalButton, TaskButton } from './WorkForm'

type Work = Goal | Task
type FirstItem = Work | Block
type Layout = ReturnType<typeof dayLayout>
type State = ReturnType<typeof useLoad<'GET /api/today'>>
const minute = hour / 60
const minDrawMinutes = 24
const dragType = 'application/x-ospa-task'

function byDue(a: Task, b: Task) {
  return (a.dueDate ?? '9999-12-31').localeCompare(b.dueDate ?? '9999-12-31')
    || Date.parse(a.createdAt) - Date.parse(b.createdAt)
}

function available(slots: FreeSlot[], now: number) {
  const from = Math.ceil(now / (5 * minute)) * 5 * minute
  return slots.flatMap(slot => {
    const start = Math.max(Date.parse(slot.start), from)
    const length = Date.parse(slot.end) - start
    return length >= 15 * minute ? [span(start, length)] : []
  })
}

function minutes(slot: FreeSlot) {
  return Math.floor((Date.parse(slot.end) - Date.parse(slot.start)) / minute)
}

function plannedLater(task: Task, date: string) {
  if (!task.nextBlockAt) return
  const day = shanghai(task.nextBlockAt).slice(0, 10)
  if (day > date) return '已排到' + dayName(day) + ' ' + time(task.nextBlockAt)
}

function goalFacts(goal: Goal, date: string, row = false) {
  const quadrant = quadrants[goal.quadrant]
  const progress = goal.tasks.total > 0 && '任务完成 ' + goal.tasks.done + '/' + goal.tasks.total
  const deadline = goal.dueDate && (goal.dueDate > date ? calendarDate(goal.dueDate, date) + '截止'
    : row ? <DueStatus item={goal} /> : dueText(goal))
  return row ? <><span>{quadrant}</span>{deadline}{progress && <span>{progress}</span>}</>
    : [quadrant, deadline, progress].filter(Boolean).join('，')
}

function firstGoal(item: FirstItem, lookup: Lookup) {
  if ('bucket' in item) return item
  const linked = 'busyOnly' in item && item.task && lookup[item.task.id]
  return linked && 'assignee' in linked ? linked.goal ?? item.goal : item.goal
}

function firstReason(item: FirstItem, lookup: Lookup, date: string, now: number) {
  if ('bucket' in item) return '今天最重要的目标。' + goalFacts(item, date) + '。'
  const link = firstGoal(item, lookup)
  const goal = link && lookup[link.id]
  const facts = goal && 'bucket' in goal ? goalFacts(goal, date) : ''
  const sameGoal = 'busyOnly' in item && !item.task && link?.title === titleOf(item)
  const belongs = sameGoal ? (facts && facts + '。')
    : link ? '属于「' + link.title + '」' + (facts ? '，' + facts : '') + '。' : ''
  if ('busyOnly' in item) return Date.parse(item.start) <= now
    ? belongs + '还剩 ' + duration(Math.ceil((Date.parse(item.end) - now) / minute)) + '。'
    : '今天 ' + time(item.start) + ' 开始。' + belongs
  const due = item.dueDate && item.dueDate < date
    ? calendarDate(item.dueDate, date) + '到期，已经逾期，所以排在最前面。' : '今天到期。'
  return due + belongs
}

function First({ item, lookup, date, now, slot, remember }: {
  item?: FirstItem, lookup: Lookup, date: string, now: number, slot?: FreeSlot, remember: (task: Task) => void
}) {
  const [editing, setEditing] = useState<Block>()
  const done = useDone(lookup)
  const schedule = usePlace()
  const block = item && 'busyOnly' in item ? item : undefined
  const work = item && !('busyOnly' in item) ? item : undefined
  const current = block && Date.parse(block.start) <= now
  const progress = current && (now - Date.parse(block.start)) / (Date.parse(block.end) - Date.parse(block.start))
  const later = work && 'assignee' in work && plannedLater(work, date)
  const quick = slot && work && !work.nextBlockAt &&
    span(Date.parse(slot.start), Math.min(minutes(slot), 'bucket' in work ? 60 : 30) * minute)
  return <section className="slab today-first" aria-label="先做这件">
    <div className="today-label">先做这件{current && '，正在进行 ' + range(block.start, block.end)}</div>
    <h2>{block ? titleOf(block) : !work ? '没有必须现在做的事'
      : 'bucket' in work ? <GoalButton goal={work} /> : <TaskButton task={work} />}</h2>
    <p>{item ? firstReason(item, lookup, date, now) : '可以从目标里挑一件往前推。'}{later && <span>{later}</span>}</p>
    {typeof progress === 'number' && <div className="prog" role="progressbar" aria-label="已用时间"
      aria-valuenow={Math.round(progress * 100)}><i style={{ width: progress * 100 + '%' }} /></div>}
    <div className="actions">
      {!item && <a className="btn primary" href="#goals">看本周的目标</a>}
      {item?.canEdit && <SaveButton className="btn primary" busy={done.busy} onClick={event => {
        if (event.detail > 1) return
        if ('assignee' in item) remember(item)
        void done.toggle(item, true)
      }}>完成</SaveButton>}
      {block && editable(block) && <button type="button" className="btn"
        onClick={() => setEditing(block)}>延长或改时间</button>}
      {work && (later && 'assignee' in work ? <TaskButton task={work} label="改时间" className="btn" withTitle />
        : <ScheduleButton item={work} className="btn" withTitle />)}
      {quick && <SaveButton className="btn" busy={schedule.busy} busyText="正在排期"
        onClick={() => schedule.place(work, quick)}>排到 {range(quick.start, quick.end)}</SaveButton>}
    </div>
    {done.feedback}
    {schedule.feedback}
    {editing && <ScheduleDialog block={editing} close={() => setEditing(undefined)} />}
  </section>
}

function TaskRow({ task, later, remember, draggable }: {
  task: Task, later?: string, remember?: (task: Task) => void, draggable?: boolean
}) {
  const me = useMe()
  const done = isDone(task)
  return <li className={done ? 'li done' : 'li'} draggable={draggable}
    onDragStart={event => event.dataTransfer.setData(dragType, task.id)}
    onChangeCapture={event => {
      const input = event.target
      if (input instanceof HTMLInputElement && input.type === 'checkbox' && input.checked &&
        event.currentTarget.contains(input)) remember?.(task)
    }}>
    <DoneCheck target={task} />
    <div className="bd">
      <div className="t"><TaskButton task={task} /></div>
      {!done && <div className="m">
        <DueStatus item={task} />
        {task.creator.id !== me.id && <span>{task.creator.name}指派给你</span>}
        {later && <span>{later}</span>}
      </div>}
    </div>
    {done ? <Status kind="good">已完成</Status> : later
      ? <TaskButton task={task} label="改时间" className="btn text" withTitle />
      : <ScheduleButton item={task} withTitle />}
  </li>
}

// 完成后任务从今日接口消失。先保留标题，等读到新版本才能取消完成。
function FinishedTask({ task }: { task: Task }) {
  const state = useLoad('GET /api/tasks/:id', { params: { id: task.id } })
  if (!state.data || state.error) return <li className="li done">
    <div className="bd"><div className="t">{task.title}</div></div>
    <Status kind="good">已完成</Status>
    {state.error && <Load state={state} what="任务状态" />}
  </li>
  return isDone(state.data) ? <TaskRow task={state.data} /> : null
}

function Next({ tasks, goals, later, timed, finished, date, remember, draggable }: {
  tasks: Task[], goals: Goal[], later: Task[], timed: number, finished: Task[], date: string,
  remember: (task: Task) => void, draggable: boolean
}) {
  const count = tasks.length + goals.length
  return <section className="panel today-next">
    <header className="sh"><h2>然后做，还没排时间</h2>{count > 0 && <span className="n">{count}</span>}</header>
    {count > 0 ? <ul>
      {tasks.map(task => <TaskRow key={task.id} task={task} remember={remember} draggable={draggable} />)}
      {goals.map(goal => <li className="li" key={goal.id}>
        <DoneCheck target={goal} />
        <div className="bd">
          <div className="t"><GoalButton goal={goal} /></div>
          <div className="m">{goalFacts(goal, date, true)}</div>
        </div>
        <ScheduleButton item={goal} withTitle />
      </li>)}
    </ul> : <Empty>
      <b>{timed ? timed + ' 件都排好时间了' : '没有要排的事'}</b>
      {timed ? '按今天的安排做就行。' : '可以看看本周的目标。'} <a href="#goals">看目标</a>
    </Empty>}
    {draggable && tasks.length > 0 && <p className="meta">也可以拖到今天的空档里，或者点一段空档。</p>}
    {later.length > 0 && <><h3>已排到其他日期</h3><ul>
      {later.map(task => <TaskRow key={task.id} task={task} later={plannedLater(task, date)} remember={remember} />)}
    </ul></>}
    {finished.length > 0 && <ul>{finished.map(task => <FinishedTask key={task.id} task={task} />)}</ul>}
  </section>
}

function usePlace(close?: () => void) {
  const notify = useContext(Notify)
  const { save, busy, feedback } = useWrite(close)
  function place(item: Work, slot: FreeSlot) {
    return save('POST /api/blocks', { body: { ...link(item), ...slot } }, undefined, block => {
      const sync = block.sync === 'pending' ? '，等待同步到飞书' : block.sync === 'failed' ? '，没有写进飞书' : ''
      const overlaps = block.overlaps.length ? '，与另外 ' + block.overlaps.length + ' 段安排重叠' : ''
      const key = crypto.randomUUID()
      notify('「' + item.title + '」已排到今天 ' + range(block.start, block.end) + sync + overlaps, async () => {
        await request('DELETE /api/blocks/:id', {
          params: { id: block.id }, query: { version: block.version },
        }, undefined, key)
        refresh()
      })
    })
  }
  return { place, busy, feedback }
}

function PlaceTask({ slot, scheduled, close }: { slot?: FreeSlot, scheduled: Set<string>, close: () => void }) {
  const me = useMe()
  const state = useLoad('GET /api/tasks', { query: { assignee: me.id, status: 'open' } })
  const { place, busy, feedback } = usePlace(close)
  const tasks = state.data?.items.filter(task => task.assignee.id === me.id &&
    (task.status === 'doing' || task.status === 'todo') && !task.nextBlockAt && !scheduled.has(task.id)).sort(byDue)
  const [duration, setDuration] = useState(30)
  const [id, setId] = useState<string>()
  if (!slot) return <Dialog side title="放任务" onClose={close} busy={busy}>
    <p role="alert">这段时间已经不够了，请重新选择空档。</p>
  </Dialog>
  const room = minutes(slot)
  const options = (room < 30 ? [15] : [30, 60, 90]).filter(n => n <= room).map(value => ({ value, label: hours(value) }))
  const length = duration <= room ? duration : options[0]!.value
  const chosen = id ? tasks?.find(t => t.id === id) : tasks?.[0]
  const plan = span(Date.parse(slot.start), length * minute)
  return <Dialog side title={time(slot.start) + ' 开始做哪件'} onClose={close} busy={busy}>
    <form onSubmit={event => {
      event.preventDefault()
      if (chosen && !busy && !state.error) void place(chosen, plan)
    }}>
      <fieldset disabled={busy} className="fields today-picker">
        <p className="meta">这段空档是 {range(slot.start, slot.end)}，共 {hours(room)}。</p>
        <Chips label="要多久" options={options} value={length} onChange={setDuration} />
        <Load state={state} what="任务" />
        {!state.error && tasks && (tasks.length ? <div role="radiogroup" aria-label="放哪件任务">
          <div className="chip-label">放哪件任务</div>
          <ul>{tasks.map(task => <li key={task.id}>
            <label className="li">
              <input type="radio" name="task" checked={chosen?.id === task.id} onChange={() => setId(task.id)} />
              <span className="bd"><span className="t">{task.title}</span><span className="m"><DueStatus item={task} /></span></span>
            </label>
          </li>)}</ul>
        </div> : <Empty>没有还没排时间的任务</Empty>)}
      </fieldset>
      <footer>
        {feedback}
        <div className="actions">
          <button type="button" className="btn" disabled={busy} onClick={close}>取消</button>
          {tasks && tasks.length > 0 && !state.error &&
            <SaveButton type="submit" className="btn primary" busy={busy} disabled={!chosen}>排到 {range(plan.start, plan.end)}</SaveButton>}
        </div>
      </footer>
    </form>
  </Dialog>
}

function syncFailure(actions: HTMLDivElement | null) {
  const entry = actions?.closest('.today-entry')
  if (!entry) return
  entry.setAttribute('data-sync-failed', '')
  return () => entry.removeAttribute('data-sync-failed')
}

function TimeItem({ block, lookup, date, now, short, style }: {
  block: Block, lookup: Lookup, date: string, now: number, short?: boolean, style?: CSSProperties
}) {
  const me = useMe()
  const own = block.owner.id === me.id && !block.busyOnly && block.source === 'app'
  const calendar = !block.busyOnly && block.source !== 'app' ? calendarNames[block.source] : null
  const timed = !block.allDay
  const done = (timed || own) && isDone(block, lookup)
  const past = timed && Date.parse(block.end) <= now
  const current = timed && !done && !past && Date.parse(block.start) <= now
  const task = block.task && lookup[block.task.id]
  const main = <div className="today-main">
    <BlockButton block={block} />
    <span className="today-time">{block.allDay ? '全天' : range(block.start, block.end)}</span>
  </div>
  const source = !block.busyOnly && <span>{calendar ?? (block.task ? '任务' : block.goal ? '给目标留的时间' : '我排的')}</span>
  const state = done ? <Status kind="good">已完成</Status>
    : timed && <span className="today-status">{past ? '已结束' : current ? '进行中' : '还没开始'}</span>
  const failure = timed && block.sync === 'failed' && <SyncFailure ref={syncFailure} />
  const due = timed && task && !done && task.dueDate && task.dueDate <= date && <DueStatus item={task} />
  const visibility = timed && block.visibility === 'private' && <span>仅自己可见</span>
  const pending = timed && block.sync === 'pending' && <Status kind="note">{short ? '待同步' : '待同步到飞书'}</Status>
  const classes = ['today-entry', calendar && 'today-import', current && 'today-current',
    (past || done) && 'today-past', done && 'done', short && 'today-short']
  return <li className={classes.filter(Boolean).join(' ')} style={style} aria-current={current ? 'time' : undefined}>
    {own && <DoneCheck target={block} lookup={lookup} />}
    {style ? <div className="today-details">
      {main}
      {[failure, due, state, source, visibility, pending].map((item, i) =>
        item && <div className="today-detail" key={i}>{item}</div>)}
    </div> : <>
      <div className="today-body">{main}{source}{due}{visibility}</div>
      {(pending || failure || state) && <div className="today-state">{pending}{failure}{state}</div>}
    </>}
  </li>
}

function totalTime({ events, midnight }: Layout) {
  let until = 0
  let total = 0
  for (const { top, block } of events) {
    const end = Math.min(24 * 60, (Date.parse(block.end) - midnight) / minute)
    total += Math.max(0, end - Math.max(top, until))
    until = Math.max(until, end)
  }
  return Math.round(total)
}

// 空档从前一段的绘制终点往下画。不够一行时，给后面的安排和刻度一起让出空间。
function drawGaps(slots: FreeSlot[], { midnight, events }: Layout) {
  return slots.map(gap => {
    const top = (Date.parse(gap.start) - midnight) / minute
    const room = minutes(gap)
    const drawTop = events.reduce((y, e) => e.top < top ? Math.max(y, e.top + e.height) : y, top)
    const remaining = top + room - drawTop
    const height = Math.max(minDrawMinutes, remaining)
    return { gap, top, room, drawTop, height, extra: height - remaining }
  })
}

function TimeLine({ layout, lookup, slots, tasks, scheduled, now, mobile }: {
  layout: Layout, lookup: Lookup, slots: FreeSlot[], tasks: Task[], scheduled: Set<string>, now: number, mobile: boolean
}) {
  const { calendar } = useMe()
  const [slotEnd, setSlotEnd] = useState<string>()
  const { place, busy, feedback } = usePlace()
  const { events, midnight, allDay, date } = layout
  const start = Math.min(9, ...events.map(e => Math.floor(e.top / 60)))
  const end = Math.min(24, Math.max(19, ...events.map(e => Math.ceil((e.top + e.height) / 60))))
  const ticks = Array.from({ length: end - start + 1 }, (_, i) => start + i)
  const gaps = drawGaps(slots, layout)
  const y = (m: number) => gaps.reduce((pos, g) => m >= g.top + g.room ? pos + g.extra : pos, m - start * 60)
  const axisMinutes = y(end * 60)
  const position = (m: number) => y(m) / axisMinutes * 100 + '%'
  const box = (top: number, height: number, lane = 0, width = 1) => mobile ? undefined : {
    top: position(top), height: 'calc(' + height / axisMinutes * 100 + '% - 2 * var(--os-bw))',
    left: lane / width * 100 + '%', width: 'calc(' + 100 / width + '% - 2 * var(--os-bw))',
  }
  const rows = events.map(({ block, top, height, lane, width }) => ({
    top, row: <TimeItem key={block.id} block={block} date={date} now={now} lookup={lookup}
      short={Math.round(height * minute) < 45 * minute} style={box(top, height, lane, width)} />,
  }))
  const clock = (now - midnight) / minute
  const inDay = clock >= 0 && clock < 24 * 60
  const offset = !inDay ? '' : clock < start * 60 ? 'today-before' : clock > end * 60 ? 'today-after' : ''
  if (inDay) {
    rows.push({ top: clock, row: <li key="now" className={'today-now ' + offset}
      style={mobile || offset ? undefined : { top: position(clock) }}>
      <span><span className="sr">现在 </span>{time(now)}</span>
    </li> })
  }
  for (const { gap, top, room, drawTop, height } of gaps) {
    rows.push({ top, row: <li className="today-gap" key={gap.start} style={box(drawTop, height)}>
      <button type="button" onClick={() => setSlotEnd(gap.end)} disabled={busy}
        onDragOver={event => {
          if (!busy && event.dataTransfer.types.includes(dragType)) event.preventDefault()
        }}
        onDrop={event => {
          event.preventDefault()
          const id = event.dataTransfer.getData(dragType)
          const task = tasks.find(t => t.id === id)
          if (task && !busy) void place(task, span(Date.parse(gap.start), Math.min(30, room) * minute))
        }}>
        <b>空 {hours(room)}</b>
        <span>{range(gap.start, gap.end)}</span>
        <span><Icon name="plus" />放任务</span>
      </button>
    </li> })
  }
  const total = totalTime(layout)
  return <section className="panel today-line">
    <h2>今天的安排</h2>
    {total > 0 && <span className="meta">安排了 {duration(total)}</span>}
    <a href="#cal">看整周</a>
    {(calendar.failing || calendar.status === 'expired') && <p className="note">
      飞书日历没有同步成功，空档可能不准。<a href="#settings/sync">检查日历连接</a>
    </p>}
    {feedback}
    {allDay.length > 0 && <ol className="today-all" aria-label="全天安排">
      {allDay.map(block => <TimeItem key={block.id} block={block} lookup={lookup} date={date} now={now} />)}
    </ol>}
    {!layout.active.length && !slots.length && <p className="meta">今天没有安排记录。</p>}
    <div className="today-axis" data-clock={offset} style={mobile ? undefined : { height: 'calc(' + axisMinutes / 60 + ' * var(--today-hour))' }}>
      {!mobile && ticks.map(n => <div className="today-tick" aria-hidden="true" key={n} style={{ top: position(n * 60) }}>
        <span>{n}:00</span>
      </div>)}
      <ol aria-label="今天的安排">{rows.sort((a, b) => a.top - b.top).map(entry => entry.row)}</ol>
    </div>
    {slotEnd && <PlaceTask slot={slots.find(s => s.end === slotEnd)} scheduled={scheduled} close={() => setSlotEnd(undefined)} />}
  </section>
}

function ResultRow({ result, visibility, days }: { result: KeyResult, visibility: Visibility, days: number }) {
  const [editing, setEditing] = useState(false)
  const unit = result.unit && ' ' + result.unit
  const value = result.metric === 'tasks'
    ? result.tasks.total ? result.tasks.done + ' / ' + result.tasks.total + ' 件' : '没有关联任务'
    : result.metric === 'done' ? (result.progress ? '已完成' : '还没完成')
    : result.startValue === 0 ? result.currentValue + ' / ' + result.targetValue + unit
    : '现在 ' + result.currentValue + unit + '，目标 ' + result.targetValue + unit
  return <li className="li">
    <div className="bd">
      <div className="t">{result.title}</div>
      <div className="m">
        {result.confidence !== 'on_track' && <Status kind={result.confidence === 'off_track' ? 'bad' : 'warn'}>
          {confidence[result.confidence]}
        </Status>}
        {days >= 14 && <Status kind="warn">{days} 天没更新</Status>}
        <span>关键结果，{value}</span>
      </div>
    </div>
    {result.canEdit && <button type="button" className="btn" aria-label={'更新：' + result.title}
      onClick={() => setEditing(true)}>更新</button>}
    {editing && <CheckinForm result={result} visibility={visibility} close={() => setEditing(false)} />}
  </li>
}

type WatchProps = { data: Day, now: number }

function ManagerWatch(props: WatchProps) {
  const date = props.data.date
  const from = monday(date)
  const team = useLoad('GET /api/team', { query: { from, to: addDays(from, 6), period: period(date) } })
  return <Watch {...props} team={team} />
}

function Watch({ data, now, team }: WatchProps & { team?: ReturnType<typeof useLoad<'GET /api/team'>> }) {
  const me = useMe()
  const cycle = period(data.date)
  const year = data.date.slice(0, 4)
  const objectives = useLoad('GET /api/objectives', { query: { owner: 'all', status: 'active' } })
  const rows: ReactNode[] = []
  if (team && !team.error) {
    for (const { member, busyMinutes, tasks } of team.data?.members ?? []) {
      if (member.id === me.id || busyMinutes <= weekLimit) continue
      rows.push(<li className="li" key={member.id}>
        <div className="bd">
          <div className="t">{member.name}本周排了 {hours(busyMinutes)}</div>
          <div className="m">
            <Status kind="bad">超出 {hours(busyMinutes - weekLimit)}</Status>
            {tasks.overdue > 0 && <span>{tasks.overdue} 件逾期</span>}
          </div>
        </div>
        <a className="btn small" href="#team">去分担</a>
      </li>)
    }
  }
  if (!objectives.error) {
    for (const objective of objectives.data?.items ?? []) {
      if (objective.period !== cycle && objective.period !== year) continue
      for (const result of objective.keyResults) {
        const days = Math.floor((now - Date.parse(result.lastCheckinAt ?? result.createdAt)) / (24 * hour))
        if (result.owner.id !== me.id || (result.confidence === 'on_track' && days < 14)) continue
        rows.push(<ResultRow key={result.id} result={result} visibility={objective.visibility} days={days} />)
      }
    }
  }
  for (const project of data.reviews) {
    rows.push(<li className="li" key={project.id}>
      <div className="bd">
        <div className="t">{project.title}</div>
        <div className="m"><Status kind="warn">{project.nextReview === data.date ? '项目今天该复盘' : '项目复盘已逾期'}</Status></div>
      </div>
      <ReviewButton project={project} withTitle />
    </li>)
  }
  const complete = objectives.data && !objectives.error && (!team || (team.data && !team.error))
  if (complete && !rows.length) return null
  return <section className="panel today-watch">
    <header className="sh"><h2>留意</h2>{complete && <span className="n">{rows.length}</span>}</header>
    {team && <Load state={team} what="团队安排" />}
    <Load state={objectives} what="关键结果" />
    {rows.length > 0 && <ul>{rows}</ul>}
  </section>
}

function useTodayLinks(data: Day, blocks: Block[]) {
  const { dueTasks, goals, focus } = data
  const { lookup, pending } = useLinkedState(blocks, [...dueTasks, ...goals, ...(focus ? [focus] : [])])
  const [waiting, setWaiting] = useState(pending)
  const [fallback, setFallback] = useState<{ data: Day, lookup: Lookup }>()
  // 超时后随下次今日刷新再展示迟到的记录，避免移动手指下的按钮。
  const showPartial = useEffectEvent(() => {
    setFallback({ data, lookup })
    setWaiting(false)
  })
  useEffect(() => {
    if (!waiting) return
    if (!pending) return setWaiting(false)
    const timer = setTimeout(showPartial, 1000)
    return () => clearTimeout(timer)
  }, [waiting, pending])
  if (waiting) return
  return fallback?.data === data ? fallback.lookup : lookup
}

function TodayContent({ data }: { data: Day }) {
  const me = useMe()
  const now = useNow()
  const mobile = useMobile()
  const [checked, setChecked] = useState<Task[]>([])
  function remember(task: Task) {
    setChecked(previous => [...previous.filter(t => t.id !== task.id), task])
  }
  const { date, focus, goals } = data
  const tasks = [...data.dueTasks].sort(byDue)
  // 以分钟分栏，短安排至少画 24 分钟。统计时仍按实际起止时间合并。
  const layout = dayLayout(date, data.blocks.filter(b => b.status !== 'cancelled'), 60, minDrawMinutes)
  const lookup = useTodayLinks(data, layout.active)
  if (!lookup) return <Reading />
  const slots = available(data.freeSlots, now)
  const mine = layout.active.filter(b => b.owner.id === me.id && !b.busyOnly && b.source === 'app')
  const coming = mine.filter(b => Date.parse(b.end) > now && !isDone(b, lookup))
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
  const late = tasks.filter(t => t.dueDate && t.dueDate < date)
  const first = coming.find(b => Date.parse(b.start) <= now) ?? late[0] ?? coming[0] ?? tasks[0] ?? focus ?? undefined
  const scheduled = new Set(coming.flatMap(b => b.task ? [b.task.id] : []))
  const todo: Task[] = []
  const later: Task[] = []
  let timed = 0
  for (const task of tasks) {
    if (task.id === first?.id) continue
    const next = task.nextBlockAt && shanghai(task.nextBlockAt).slice(0, 10)
    if (scheduled.has(task.id) || next === date) timed++
    else if (next && next > date) later.push(task)
    else todo.push(task)
  }
  const featured = first && firstGoal(first, lookup)
  const todayGoals = goals.filter(goal => goal.id !== featured?.id &&
    goal.status === 'open' && !mine.some(b => b.goal?.id === goal.id))
  const finished = checked.filter(({ id }) => !tasks.some(t => t.id === id) && !mine.some(b => b.task?.id === id))
  const close = <a href="#close" className="btn">结束今天</a>
  const Attention = me.role === 'manager' ? ManagerWatch : Watch
  return <>
    <header className="today-heading">
      <div>
        <h1>{tasks.length ? '今天还有 ' + tasks.length + ' 件任务' + (late.length ? '，' + late.length + ' 件已逾期' : '要做')
          : '今天到期的任务都做完了'}</h1>
        <p>{monthDay(date)}，{weekday(date)}{!slots.length && '。今天没有空档了'}</p>
      </div>
      {!mobile && close}
    </header>
    <div className="today-grid">
      <First item={first} date={date} now={now} slot={slots[0]} lookup={lookup} remember={remember} />
      {mobile && <div className="today-close"><span>下班前处理没做完的事</span>{close}</div>}
      <Next tasks={todo} goals={todayGoals} later={later} timed={timed}
        finished={finished} date={date} remember={remember} draggable={!mobile && slots.length > 0} />
      <TimeLine layout={layout} now={now} lookup={lookup} slots={slots} mobile={mobile} tasks={todo} scheduled={scheduled} />
      <Attention data={data} now={now} />
    </div>
  </>
}

export function Today({ state }: { state: State }) {
  if (!state.data) return <Load state={state} what="今日安排" />
  return <>
    <Load state={state} what="最新的今日安排，下面是上次读到的内容" />
    <TodayContent key={state.data.date} data={state.data} />
  </>
}
