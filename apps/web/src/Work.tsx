import {
  useContext, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type ReactNode, type RefObject, type SyntheticEvent,
} from 'react'
import { Bucket, GoalStatus, Quadrant, TaskStatus, type Goal, type Task } from '@ospa/contract'
import { refresh, request, RequestError, useLoad } from './api'
import { buckets, dateLabel, quadrants, shanghai, time, today } from './dates'
import { DoneCheck, useStatus } from './done'
import { ScheduleButton } from './Schedule'
import { DueStatus } from './status'
import { Empty, Load, Notify, SaveButton, Segments, Status, useMe, useMobile, useWrite } from './ui'
import { GoalButton, TaskButton } from './WorkForm'

const tabs = { okr: 'OKR', goals: '目标', tasks: '任务', projects: '项目' }
export function GoalTabs({ current }: { current: keyof typeof tabs }) {
  return <nav className="tabs goals-tabs" aria-label="目标的几种看法">
    {Object.entries(tabs).map(([key, label]) => <a key={key} href={'#' + key}
      aria-current={current === key ? 'page' : undefined}>{label}</a>)}
  </nav>
}

export function PageTitle({ name, state, conclusion, line }: {
  name: string, state: { data?: unknown, error: string }, conclusion: string, line: ReactNode,
}) {
  const title = state.error ? (state.data ? name : '没有读到' + name) : state.data ? conclusion : name
  return <header className="goals-title"><h1>{title}</h1><p>{line}</p></header>
}

export function SectionHead({ title, count }: { title: string, count?: number }) {
  return <header className="sh"><h2>{title}{count !== undefined && <> <span className="n">{count}</span></>}</h2></header>
}

export function MoreRows({ total, limit, setLimit }: {
  total: number, limit: number, setLimit: (next: number) => void,
}) {
  if (total <= limit) return null
  return <button className="btn goals-more" onClick={() => setLimit(limit + 100)}>
    再显示 {Math.min(100, total - limit)} 件
  </button>
}

type Work = Task | Goal
type ReadItem<T> = (id: string, signal: AbortSignal) => Promise<T>
const readTask: ReadItem<Task> = (id, signal) => request('GET /api/tasks/:id', { params: { id } }, signal)
const readGoal: ReadItem<Goal> = async (id, signal) => {
  const { tasks, children, blocks, ...goal } = await request('GET /api/goals/:id', { params: { id } }, signal)
  const active = tasks.filter(t => t.status !== 'cancelled')
  return { ...goal, tasks: { done: active.filter(t => t.status === 'done').length, total: active.length } }
}

function pageRows<T>(items: T[], limit: number, group?: (item: T) => string) {
  if (!group || items.length <= limit) return items.slice(0, limit)
  // Reserve one place per group, then fill the page in the server's latest-change order.
  const unseen = new Set(items.map(group))
  const rows: T[] = []
  for (const item of items) {
    const first = unseen.delete(group(item))
    if (first || rows.length + unseen.size < limit) rows.push(item)
    if (rows.length === limit) break
  }
  return rows
}

// Keep the keyed checkbox mounted while verifying why a visible row left the open list.
// Only the original list is used for counts. Switching filters remounts the list.
function useRows<T extends Work>(items: T[], read?: ReadItem<T>, group?: (item: T) => string) {
  const [limit, setLimit] = useState(100)
  const [previous, setPrevious] = useState(items)
  const [retained, setRetained] = useState<Set<string>>()
  const rows = read ? previous : items
  // A checked goal doesn't take an open goal's place, even while its detail is loading.
  const paged = retained ? rows.filter(item => !retained.has(item.id)) : rows
  let visible = pageRows(paged, limit, group)
  if (retained) {
    const page = new Set(visible)
    visible = rows.filter(item => retained.has(item.id) || page.has(item))
  }
  useLayoutEffect(() => {
    if (!read || previous === items) return
    const ids = new Set(items.map(item => item.id))
    const next = [...items]
    const missing: T[] = []
    visible.forEach((item, index) => {
      if (ids.has(item.id)) return
      next.splice(index, 0, item)
      missing.push(item)
    })
    if (group) setRetained(missing.length ? new Set(missing.map(item => item.id)) : undefined)
    setPrevious(next)
    const controller = new AbortController()
    const { signal } = controller
    const queue = missing.values()
    async function check(load: ReadItem<T>) {
      for (const item of queue) {
        const { id } = item
        const fresh = await load(id, signal).catch(error => {
          if (error instanceof RequestError && ['forbidden', 'not_found'].includes(error.detail.code)) return
          if (item.status === 'done') return item
        })
        if (signal.aborted) return
        setPrevious(rows => fresh?.status === 'done'
          ? rows.map(row => row.id === id ? fresh : row)
          : rows.filter(row => row.id !== id))
      }
    }
    for (let i = 0; i < Math.min(6, missing.length); i++) void check(read)
    return () => controller.abort()
  }, [items, read])
  return { rows: visible, more: <MoreRows limit={limit} setLimit={setLimit} total={paged.length} /> }
}

// Browsers can drop keyboard focus when DoneCheck disables the input during a write.
function useCheckFocus(item: Work) {
  const check = useRef<HTMLInputElement | null>(null)
  useLayoutEffect(() => {
    if (document.activeElement === document.body) check.current?.focus()
    check.current = null
  }, [item.status])
  return (event: SyntheticEvent<HTMLLIElement>) => {
    const input = event.target
    if (input instanceof HTMLInputElement && input.type === 'checkbox' && input === document.activeElement) {
      check.current = input
    }
  }
}

function Restore({ item }: { item: Work }) {
  const { restore, busy, feedback } = useStatus()
  return <>
    <SaveButton className="btn" busy={busy} aria-label={busy ? undefined : '恢复：' + item.title}
      onClick={() => restore(item)}>恢复</SaveButton>
    {feedback}
  </>
}

function scheduled(prefix: '已排' | '已留', instant: string) {
  const day = dateLabel(shanghai(instant).slice(0, 10))
  return prefix + (/^\d/.test(day) ? ' ' : '') + day + ' ' + time(instant)
}

const statusText = {
  open: '没做完的', todo: '未开始', doing: '进行中', done: '已完成', cancelled: '已放弃', all: '全部',
}
const scopes = ['我负责的', '我指派的', '全部', '已放弃'] as const
type Scope = typeof scopes[number]
type TaskFilter = TaskStatus | 'open' | 'all'
type GoalFilter = GoalStatus | 'all'

function taskTitle(tasks: Task[], status: TaskFilter) {
  if (status !== 'open') return statusText[status] + ' ' + tasks.length + ' 件任务'
  const date = today()
  const late = tasks.filter(t => t.dueDate && t.dueDate < date).length
  const due = tasks.filter(t => t.dueDate === date).length
  return [late && late + ' 件已逾期', due && due + ' 件今天到期'].filter(Boolean).join('，')
    || (tasks.length ? tasks.length + ' 件任务在做' : '没有没做完的任务')
}

function taskOrder(a: Task, b: Task) {
  return Number(a.status === 'done') - Number(b.status === 'done')
    || Number(!a.dueDate) - Number(!b.dueDate)
    || (a.dueDate ?? '').localeCompare(b.dueDate ?? '')
    || Number(a.ref.slice(2)) - Number(b.ref.slice(2))
}

type TaskView = 'list' | 'person' | 'project'

function TaskRow({ task: t, view }: { task: Task, view: TaskView }) {
  const me = useMe()
  const rememberCheck = useCheckFocus(t)
  const own = t.assignee.id === me.id
  const cancelled = t.status === 'cancelled'
  const done = t.status === 'done'
  const canSchedule = view === 'list' && t.canEdit && own && !done && !cancelled
  return <li className={done ? 'li done' : 'li'} onChangeCapture={rememberCheck}>
    <DoneCheck target={t} />
    <div className="bd" data-actions={canSchedule || cancelled && t.canEdit}>
      <div className="t"><TaskButton task={t} /></div>
      <div className="m">
        {t.dueDate && <span><DueStatus item={t} /></span>}
        {t.status === 'doing' && <span>进行中</span>}
        {view !== 'person' && (!own || cancelled) && <span>{own ? '你' : t.assignee.name}负责</span>}
        {!cancelled && <>
          {own && t.creator.id !== me.id && <span>{t.creator.name}指派</span>}
          {t.nextBlockAt && <span>{scheduled('已排', t.nextBlockAt)}</span>}
          {t.goal && <span>目标「{t.goal.title}」</span>}
          {t.parent && <span>上级任务「{t.parent.title}」</span>}
          {t.subtasks.total > 0 && <span>子任务 {t.subtasks.done}/{t.subtasks.total}</span>}
          {t.visibility === 'private' && <span>仅自己可见</span>}
          {done && <Status kind="good">已完成</Status>}
        </>}
      </div>
    </div>
    {cancelled && t.canEdit && <div className="acts"><Restore item={t} /></div>}
    {canSchedule && <div className="acts">{t.nextBlockAt
      ? <TaskButton task={t} label="改时间" className="btn" withTitle />
      : <ScheduleButton item={t} className="btn" withTitle />}</div>}
  </li>
}

function NoTasks({ scope, status, reset }: { scope: Scope, status: TaskFilter, reset: () => void }) {
  if (scope === '已放弃') return <Empty><b>没有放弃的任务</b>放弃的任务会留在这里，随时可以恢复。</Empty>
  if (status !== 'open') return <Empty><b>没有符合条件的任务</b><button className="btn" onClick={reset}>看没做完的</button></Empty>
  if (scope === '我指派的') return <Empty><b>你还没有指派过任务</b>在新建任务里把负责人改成同事，就会出现在这里。</Empty>
  if (scope === '全部') return <Empty>没有你能看到的任务</Empty>
  return <Empty><b>没有你负责的任务</b>点上面的「新建任务」加一件。</Empty>
}

function TaskList({ items, keep, view, empty }: {
  items: Task[], keep: boolean, view: TaskView, empty: ReactNode,
}) {
  const { rows, more } = useRows(items, keep ? readTask : undefined)
  return rows.length ? <>
    <ul className="goals-list">{rows.map(t => <TaskRow key={t.id} task={t} view={view} />)}</ul>
    {more}
  </> : empty
}

export function Tasks({ assignee }: { assignee?: string, id?: string }) {
  const me = useMe()
  const [scope, setScope] = useState<Scope>('我负责的')
  const [filter, setFilter] = useState<TaskFilter>('open')
  const status = scope === '已放弃' ? 'cancelled' : filter
  const tasks = useLoad('GET /api/tasks', { query: {
    assignee: scope === '我负责的' ? assignee : 'all', creator: scope === '我指派的' ? me.id : undefined,
    status: status === 'open' ? undefined : status,
  } }, { poll: true })
  const items = useMemo(() => tasks.data?.items.filter(t =>
    (scope !== '我指派的' || t.assignee.id !== me.id)
    && (status === 'all' ? t.status !== 'cancelled' : status === 'open' ? t.status === 'todo' || t.status === 'doing'
      : t.status === status)).sort(taskOrder), [tasks.data, scope, status, me.id])
  return <section className="goals-page">
    {!assignee && <>
      <PageTitle name="任务" state={tasks} conclusion={taskTitle(items ?? [], status)}
        line="点任务名称可以改内容，点「排时间」留一段时间做。" />
      <GoalTabs current="tasks" />
      <div className="actions goals-filters">
        <Segments options={scopes} value={scope} onChange={next => {
          setScope(next)
          if (next === '已放弃') setFilter('open')
        }} />
        {scope !== '已放弃' && <select aria-label="任务状态" value={filter} onChange={e => {
          const value = e.target.value
          setFilter(value === 'all' || value === 'open' ? value : TaskStatus.parse(value))
        }}>
          {(['open', 'todo', 'doing', 'done', 'all'] as const).map(s => <option key={s} value={s}>{statusText[s]}</option>)}
        </select>}
        {scope === '我负责的' && <TaskButton />}
      </div>
    </>}
    <div className="panel">
      <SectionHead title={assignee ? '任务' : scope} count={assignee ? items?.length || undefined : items?.length} />
      <Load state={tasks} what="任务" />
      {items && <TaskList key={assignee ?? scope + status} items={items} view={assignee ? 'person' : 'list'}
        keep={status === 'open' || status === 'doing' || status === 'todo'}
        empty={assignee ? <Empty>没有你能看到的没做完的任务</Empty>
          : <NoTasks scope={scope} status={status} reset={() => setFilter('open')} />} />}
      {assignee && <p className="meta goals-foot">只列出你有权限看到的内容。</p>}
    </div>
    {!assignee && scope === '全部' && me.role !== 'manager' &&
      <p className="meta goals-foot">只列出你有权限看到的任务。</p>}
  </section>
}

const times: Bucket[] = [
  'today', 'tomorrow', 'this_week', 'next_week', 'this_month', 'next_month', 'this_year', 'lifetime', 'inbox',
]

function goalTitle(items: Goal[], status: GoalFilter) {
  if (status !== 'open') return statusText[status] + ' ' + items.length + ' 个目标'
  const count = items.filter(g => g.bucket === 'today').length
  if (count) return count + ' 个目标今天要推进'
  return items.length ? items.length + ' 个目标在进行' : '没有进行中的目标'
}

type Move = (bucket: Bucket) => void
type GoalFocus = Pick<Goal, 'id' | 'bucket'>
type GoalMoves = {
  drag?: RefObject<Move | null>, endDrag?: () => void, focus: RefObject<GoalFocus | null>,
}

function GoalRow({ goal: g, view, moves }: {
  goal: Goal, view: 'time' | 'priority' | 'person' | 'project', moves?: GoalMoves,
}) {
  const me = useMe()
  const notify = useContext(Notify)
  const { save, busy, feedback } = useWrite()
  const rememberCheck = useCheckFocus(g)
  const own = g.owner.id === me.id
  const editable = g.canEdit && g.status === 'open'
  const draggable = editable && !busy && !!moves?.drag

  function move(bucket: Bucket) {
    if (!editable || busy || bucket === g.bucket) return
    const params = { id: g.id }
    void save('PATCH /api/goals/:id', { params, body: { bucket, version: g.version } }, undefined, (saved, replaced) => {
      const before = replaced && 'bucket' in replaced ? replaced.bucket : g.bucket
      const key = crypto.randomUUID()
      if (moves) moves.focus.current = { id: g.id, bucket }
      notify('「' + saved.title + '」改到' + buckets[saved.bucket], async () => {
        await request('PATCH /api/goals/:id', { params, body: { version: saved.version, bucket: before } }, undefined, key)
        refresh()
      })
    })
  }

  return <li className={g.status === 'done' ? 'li done' : 'li'} draggable={draggable} onChangeCapture={rememberCheck}
    onDragStart={e => {
      if (!draggable || !moves?.drag) return
      moves.drag.current = move
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('text/plain', g.ref)
      }
    }} onDragEnd={moves?.endDrag}>
    <DoneCheck target={g} />
    <div className="bd" data-actions={view !== 'project'}>
      <div className="t"><GoalButton goal={g} /></div>
      <div className="m">
        {view !== 'priority' && <span>{quadrants[g.quadrant]}</span>}
        {view === 'project' && <span>{buckets[g.bucket]}</span>}
        {g.tasks.total > 0 && <span>任务 {g.tasks.done}/{g.tasks.total}</span>}
        <DueStatus item={g} />
        {g.project && view !== 'project' && <span>项目「{g.project.title}」</span>}
        {g.nextBlockAt && <span>{scheduled('已留', g.nextBlockAt)}</span>}
        {view !== 'person' && !own && <span>{g.owner.name}负责</span>}
        {g.visibility === 'private' && <span>仅自己可见</span>}
        {g.status === 'done' && <Status kind="good">已完成</Status>}
        {g.status === 'cancelled' && <span>已放弃</span>}
        {editable && own && (view === 'time' || view === 'priority') &&
          <ScheduleButton item={g} withTitle />}
      </div>
      {feedback}
    </div>
    {view !== 'project' && <div className="acts">
      {g.status === 'cancelled' && g.canEdit ? <Restore item={g} />
        : !editable ? <span className="meta">{buckets[g.bucket]}</span>
          : <select aria-label={'「' + g.title + '」计划什么时候做'} value={g.bucket} disabled={busy} aria-busy={busy}
            ref={element => {
              const pending = moves?.focus.current
              if (element && !busy && moves && pending?.id === g.id && pending.bucket === g.bucket) {
                moves.focus.current = null
                element.focus()
              }
            }}
            onChange={e => move(Bucket.parse(e.target.value))}>
            {times.map(bucket => <option key={bucket} value={bucket}>{buckets[bucket]}</option>)}
          </select>}
    </div>}
  </li>
}

function GoalGroups({ items, byTime, status, reset }: {
  items: Goal[], byTime: boolean, status: GoalFilter, reset: () => void,
}) {
  const mobile = useMobile()
  const drag = useRef<Move | null>(null)
  const focus = useRef<GoalFocus | null>(null)
  const [target, setTarget] = useState<Bucket>()
  function endDrag() {
    drag.current = null
    setTarget(undefined)
  }
  const moves = { drag: byTime && !mobile ? drag : undefined, endDrag, focus }
  function dropZone(bucket: Bucket) {
    if (!moves.drag) return
    return {
      'data-drop': target === bucket || undefined,
      onDragOver(e: DragEvent) {
        if (!drag.current) return
        e.preventDefault()
        setTarget(bucket)
      },
      onDrop(e: DragEvent) {
        if (!drag.current) return
        e.preventDefault()
        drag.current(bucket)
        endDrag()
      },
    }
  }

  const { rows, more } = useRows(items, status === 'open' ? readGoal : undefined, g => byTime ? g.bucket : g.quadrant)
  if (!rows.length) return status === 'open'
    ? <Empty><b>还没有要做的目标</b>点「新建目标」，写下你想完成的事。</Empty>
    : <Empty><b>没有符合条件的目标</b><button className="btn" onClick={reset}>看没做完的</button></Empty>

  const groups = byTime ? times.map(bucket => ({
    name: buckets[bucket], match: (g: Goal) => g.bucket === bucket, zone: dropZone(bucket),
  })) : Quadrant.options.map(q => ({
    name: quadrants[q], match: (g: Goal) => g.quadrant === q, zone: undefined,
  }))
  const empty = times.filter(bucket => !items.some(g => g.bucket === bucket) && !rows.some(g => g.bucket === bucket))
  return <div className="stack">
    {groups.map(({ name, match, zone }) => {
      const visible = rows.filter(match)
      return visible.length > 0 && <section key={name} className="panel" {...zone}>
        <SectionHead title={name} count={items.filter(match).length} />
        <ul className="goals-list">{visible.map(g =>
          <GoalRow key={g.id} goal={g} view={byTime ? 'time' : 'priority'} moves={moves} />)}</ul>
      </section>
    })}
    {more}
    {byTime && empty.length > 0 && <p className="meta goals-times">这些时间还没有目标：
      {empty.map((bucket, index) => <span key={bucket}>{index > 0 && '、'}<span className="goals-time"
        {...dropZone(bucket)}>{buckets[bucket]}</span></span>)}。</p>}
  </div>
}

function FlatGoals({ items, view }: { items: Goal[], view: 'person' | 'project' }) {
  const focus = useRef<GoalFocus | null>(null)
  const moves = view === 'person' ? { focus } : undefined
  const { rows, more } = useRows(items, view === 'person' ? readGoal : undefined)
  if (!rows.length) return <Empty>{view === 'person' ? '没有你能看到的没做完的目标' : '还没有关联目标'}</Empty>
  return <>
    <ul className="goals-list">{rows.map(g => <GoalRow key={g.id} goal={g} view={view} moves={moves} />)}</ul>
    {more}
  </>
}

export function Goals({ owner }: { owner?: string, id?: string }) {
  const [view, setView] = useState('按时间')
  const [status, setStatus] = useState<GoalFilter>('open')
  const goals = useLoad('GET /api/goals', { query: { owner, status: status === 'open' ? undefined : status } }, { poll: true })
  const byTime = view === '按时间'
  const items = useMemo(() => goals.data?.items.filter(g => status === 'all' || g.status === status), [goals.data, status])

  if (owner) return <section className="panel goals-page">
    <SectionHead title="目标" count={items?.length || undefined} />
    <Load state={goals} what="目标" />
    {items && <FlatGoals key={owner} items={items} view="person" />}
    <p className="meta goals-foot">只列出你有权限看到的内容。</p>
  </section>

  return <section className="goals-page">
    <PageTitle name="目标" state={goals} conclusion={goalTitle(items ?? [], status)}
      line="到期没做完会自动顺延，截止日期不变。" />
    <GoalTabs current="goals" />
    <div className="actions goals-filters">
      <Segments options={['按时间', '按轻重缓急']} value={view} onChange={setView} />
      <select aria-label="目标状态" value={status}
        onChange={e => setStatus(e.target.value === 'all' ? 'all' : GoalStatus.parse(e.target.value))}>
        {([...GoalStatus.options, 'all'] as const).map(s => <option key={s} value={s}>{statusText[s]}</option>)}
      </select>
      <GoalButton />
    </div>
    <Load state={goals} what="目标" />
    {items && <GoalGroups key={view + status} items={items} byTime={byTime} status={status} reset={() => setStatus('open')} />}
  </section>
}

export function LinkedWork({ project }: { project: string }) {
  const goals = useLoad('GET /api/goals', { query: { owner: 'all', status: 'all', project } })
  const tasks = useLoad('GET /api/tasks', { query: { assignee: 'all', status: 'all', project } })
  const linkedGoals = goals.data?.items.filter(g => g.status !== 'cancelled')
  const linkedTasks = tasks.data?.items.filter(t => t.status !== 'cancelled').sort(taskOrder)
  return <>
    <section className="panel">
      <SectionHead title="关联的目标" count={linkedGoals?.length} />
      <Load state={goals} what="关联的目标" />
      {linkedGoals && <FlatGoals items={linkedGoals} view="project" />}
    </section>
    <section className="panel">
      <SectionHead title="关联的任务" count={linkedTasks?.length} />
      <Load state={tasks} what="关联的任务" />
      {linkedTasks && <TaskList items={linkedTasks} view="project" keep={false} empty={<Empty>还没有关联任务</Empty>} />}
    </section>
  </>
}
