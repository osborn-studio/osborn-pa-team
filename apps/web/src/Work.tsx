import { useRef, useState } from 'react'
import { Bucket, GoalStatus, Quadrant, TaskStatus, type Goal, type Task } from '@ospa/contract'
import { useLoad } from './api'
import { ScheduleButton } from './Calendar'
import { buckets, dateLabel, quadrants, shanghai, time, today } from './dates'
import { Icon } from './icons'
import { Empty, Load, SaveButton, Segments, Status, useMe, useWrite } from './ui'
import { GoalButton, statuses, TaskButton } from './WorkForm'

export { GoalButton, TaskButton }

export function Due({ item, date = today() }: { item: Task | Goal, date?: string }) {
  const label = dateLabel(item.dueDate)
  const active = item.status !== 'cancelled' && item.status !== 'done'
  if (active && item.dueDate && item.dueDate < date) return <Status kind="bad">{label}到期，已逾期</Status>
  if (active && item.dueDate === date) return <Status kind="warn">今天到期</Status>
  return <span className="meta">{label}{item.dueDate && '到期'}</span>
}

function WorkStatus({ status }: { status: GoalStatus | TaskStatus }) {
  return status === 'done' ? <Status kind="good">已完成</Status> : <span className="tag">{statuses[status]}</span>
}

function scheduled(instant: string) {
  const date = shanghai(instant).slice(0, 10)
  return '已排' + (date === today() ? '' : dateLabel(date)) + ' ' + time(instant)
}

function GoalCard({ goal, byTime, moving, move }: {
  goal: Goal, byTime: boolean, moving: boolean, move: (goal: Goal, bucket: Bucket) => void
}) {
  return <>
    <GoalButton goal={goal} />
    <div className="meta">
      {goal.status !== 'open' && <WorkStatus status={goal.status} />}
      {byTime ? <span className="tag">{quadrants[goal.quadrant]}</span>
        : <span>{buckets[goal.bucket]}</span>}
      {goal.visibility === 'private' && <span className="tag">仅自己可见</span>}
      {goal.project?.title}
      {goal.tasks.total > 0 && <span>{goal.tasks.done}/{goal.tasks.total} 任务</span>}
      {goal.dueDate && <Due item={goal} />}
      {goal.nextBlockAt && <span>{scheduled(goal.nextBlockAt)}</span>}
    </div>
    {goal.canEdit && goal.status === 'open' && <div className="actions">
      <select className="btn text" aria-label={`移动「${goal.title}」到`} value="" disabled={moving}
        onChange={e => move(goal, Bucket.parse(e.target.value))}>
        <option value="" disabled>{moving ? '移动中…' : '移动到'}</option>
        {Bucket.options.filter(b => b !== goal.bucket).map(b => <option key={b} value={b}>{buckets[b]}</option>)}
      </select>
      <ScheduleButton item={goal} className="btn text" />
    </div>}
  </>
}

const board: Bucket[] = ['today', 'this_week', 'this_month', 'inbox', 'tomorrow', 'next_week', 'next_month', 'this_year', 'lifetime']

function GoalBoard({ goals, byTime }: { goals: Goal[], byTime: boolean }) {
  const dragged = useRef<Goal | null>(null)
  const [target, setTarget] = useState<Bucket>()
  const [moving, setMoving] = useState('')
  const { busy, save, feedback } = useWrite()

  function move(goal: Goal, bucket: Bucket) {
    if (busy || !goal.canEdit || goal.bucket === bucket) return
    setMoving(goal.id)
    void save('PATCH /api/goals/:id', { params: { id: goal.id }, body: { bucket, version: goal.version } },
      '目标已移到' + buckets[bucket])
  }
  function card(goal: Goal) {
    return <div className="goal" key={goal.id} draggable={byTime && goal.canEdit && !busy && goal.status === 'open'}
      onDragStart={e => {
        if (!e.currentTarget.draggable) return
        dragged.current = goal
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('text/plain', goal.ref)
        }
      }}
      onDragEnd={() => {
        dragged.current = null
        setTarget(undefined)
      }}>
      <GoalCard goal={goal} byTime={byTime} moving={busy && moving === goal.id} move={move} />
    </div>
  }

  return <>
    {feedback}
    {byTime ? <div className="board">
      {board.map(bucket => {
        const items = goals.filter(g => g.bucket === bucket)
        return <div key={bucket} className={target === bucket ? 'col drop' : 'col'}
          onDragOver={e => {
            if (!dragged.current) return
            e.preventDefault()
            setTarget(bucket)
          }}
          onDrop={e => {
            if (!dragged.current) return
            e.preventDefault()
            move(dragged.current, bucket)
            dragged.current = null
            setTarget(undefined)
          }}>
          <h3>{buckets[bucket]} <span className="meta">{items.length}</span></h3>
          {items.map(card)}
        </div>
      })}
    </div> : <div className="quad">
      {Quadrant.options.map(q => <div key={q} className="col">
        <h3>{quadrants[q]}</h3>{goals.filter(g => g.quadrant === q).map(card)}
      </div>)}
    </div>}
  </>
}

export function Goals({ owner }: { owner?: string }) {
  const [view, setView] = useState('按时间')
  const [status, setStatus] = useState<GoalStatus | 'all'>('open')
  const goals = useLoad('GET /api/goals', { query: { owner, status: status === 'open' ? undefined : status } })
  if (owner) return <div className="panel">
    <h3>目标</h3><Load state={goals} what="目标" />
    {goals.data?.items.length === 0 && <Empty>没有你可见的未完成目标。</Empty>}
    {goals.data?.items.map(g => <div key={g.id} className="row">
      <div className="grow"><GoalButton goal={g} /></div><span className="tag">{buckets[g.bucket]}</span>
    </div>)}
  </div>

  return <section id="goals">
    <header><h2>目标</h2>
      <div className="end">
        <Segments options={['按时间', '轻重缓急']} value={view} onChange={setView} />
        <select className="btn" aria-label="目标状态" value={status}
          onChange={e => setStatus(e.target.value === 'all' ? 'all' : GoalStatus.parse(e.target.value))}>
          {[...GoalStatus.options, 'all' as const].map(s => <option key={s} value={s}>{statuses[s]}</option>)}
        </select>
        <GoalButton />
      </div>
    </header>
    <Load state={goals} what="目标" />
    {goals.data && (goals.data.items.length ? <GoalBoard goals={goals.data.items} byTime={view === '按时间'} />
      : <Empty>{status === 'open' ? '还没有要做的目标。点「新建目标」，写下你想完成的事。' : '没有符合条件的目标。试试切换目标状态。'}</Empty>)}
  </section>
}

export function TaskCheck({ task }: { task: Task }) {
  const { save, busy, feedback } = useWrite()
  const done = task.status === 'done'
  if (!task.canEdit || task.status === 'cancelled') return null
  return <>
    <SaveButton className="check" role="checkbox" aria-checked={done} busy={busy} busyText=""
      aria-label={(done ? '重新打开 ' : '完成 ') + task.title}
      onClick={() => save('PATCH /api/tasks/:id', { params: { id: task.id },
        body: { version: task.version, status: done ? 'todo' : 'done' } }, done ? '已重新打开任务' : '任务已完成')}>
      {done && <Icon name="good" />}
    </SaveButton>
    {feedback}
  </>
}

export function Tasks({ assignee }: { assignee?: string }) {
  const me = useMe()
  const [view, setView] = useState('我负责的')
  const [status, setStatus] = useState<TaskStatus | 'all' | 'open'>('open')
  const tasks = useLoad('GET /api/tasks', { query: {
    assignee: view === '我负责的' ? assignee : 'all', creator: view === '我指派的' ? me.id : undefined,
    status: status === 'open' ? undefined : status,
  } })
  if (assignee) return <div className="panel">
    <h3>任务</h3><Load state={tasks} what="任务" />
    {tasks.data?.items.length === 0 && <Empty>没有你可见的未完成任务。</Empty>}
    {tasks.data?.items.map(t => <div className="row" key={t.id}>
      <div className="grow"><TaskButton task={t} />
        {t.dueDate && <div><Due item={t} /></div>}
      </div>
      <WorkStatus status={t.status} />
    </div>)}
  </div>

  return <section id="tasks">
    <header><h2>任务</h2>
      <div className="end">
        <Segments options={['我负责的', '我指派的', '全部']} value={view} onChange={setView} />
        <select className="btn" aria-label="任务状态" value={status}
          onChange={e => setStatus(e.target.value === 'open' || e.target.value === 'all' ? e.target.value : TaskStatus.parse(e.target.value))}>
          {Object.entries(statuses).map(([s, label]) => <option key={s} value={s}>{label}</option>)}
        </select>
        <TaskButton />
      </div>
    </header>
    <Load state={tasks} what="任务" />
    {tasks.data?.items.length === 0 && <Empty>{status === 'open' ? '这里还没有待办。点「新建任务」，安排下一步。' : '没有符合条件的任务。试试切换任务状态。'}</Empty>}
    {!!tasks.data?.items.length && <div className="panel scroll">
      <table>
        <thead><tr><th aria-label="完成" /><th>任务</th><th>所属目标</th><th>负责人</th><th>截止</th><th aria-label="排期" /></tr></thead>
        <tbody>{tasks.data.items.map(t => <tr key={t.id} className={t.status === 'done' ? 'done' : ''}>
          <td><TaskCheck task={t} /></td>
          <td><TaskButton task={t} />
            {(t.status !== 'todo' || !t.canEdit) && <WorkStatus status={t.status} />}
            {t.parent && <div className="meta">上级任务 · {t.parent.title}</div>}
            {t.subtasks.total > 0 && <div className="meta">{t.subtasks.done}/{t.subtasks.total} 子任务</div>}
          </td>
          <td className="meta">{t.goal?.title ?? '无'}</td>
          <td>{t.assignee.name}</td>
          <td><Due item={t} /></td>
          <td>{t.nextBlockAt ? <span className="meta">{scheduled(t.nextBlockAt)}</span>
            : t.canEdit && (t.status === 'doing' || t.status === 'todo') && <ScheduleButton item={t} className="btn text" />}</td>
        </tr>)}</tbody>
      </table>
    </div>}
  </section>
}
