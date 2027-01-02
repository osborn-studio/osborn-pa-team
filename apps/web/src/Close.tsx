import { useContext, useEffect, useRef, useState } from 'react'
import type { Block, BlockWrite, FreeSlot, Goal, Task, Today } from '@ospa/contract'
import { message, refresh, removeBlock, request, RequestError } from './api'
import { addDays, calendarDate, dayName, duration, range, shanghai, time } from './dates'
import { isDone, useLinked } from './done'
import { Icon } from './icons'
import { editable, SyncFailure, titleOf } from './Schedule'
import { DueStatus } from './status'
import { Load, Notify, Segments, Status, useMe, useMobile, useNow, usePageFlag, writeWithRetry } from './ui'

type Planned = Extract<Block, { busyOnly: false }>
type Item = { task: Task, block?: Planned }
type Answer = 'done' | 'cancelled' | 'skip' | FreeSlot
type Choice = { value: string, label: string, answer: Answer, note?: string }
type Job = Item & { answer: Answer, retryKey?: string }
type Result = Job & {
  saved?: BlockWrite
  undo?: () => Promise<Item>
  error?: string
  conflict?: boolean
  handled?: string
  undone?: boolean
}
const modes = ['一次处理全部', '逐件处理'] as const
const quarter = 15 * 60_000
const halfHour = 2 * quarter
const roundUp = (instant: number) => Math.ceil(instant / quarter) * quarter

function workdays(date: string) {
  // 接口没有节假日和调休信息，只按周一至周五排期。
  const days: string[] = []
  while (days.length < 3) {
    date = addDays(date, 1)
    if (![0, 6].includes(new Date(date).getUTCDay())) days.push(date)
  }
  return days
}

// 选择时保留同一份清单和空档，切回页面或逐件保存后的全局刷新都不重新分配时间。
function useDay(date: string) {
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<{ data?: Today, error: string }>({ error: '' })
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    request('GET /api/today', { query: { date } }, signal).then(data => {
      if (!signal.aborted) setState({ data, error: '' })
    }).catch(error => {
      if (!signal.aborted) setState({ error: message(error) })
    })
    return () => controller.abort()
  }, [date, attempt])
  function retry() {
    setState({ error: '' })
    setAttempt(n => n + 1)
  }
  const data = state.data?.date === date ? state.data : undefined
  return { data, error: state.error, retry, initialLoad: !attempt && !data && !state.error }
}

function dayOf(instant: string | number) {
  return shanghai(instant).slice(0, 10)
}

function when({ start, end }: FreeSlot) {
  return dayName(dayOf(start)) + ' ' + range(start, end)
}

function inlineDate(label: string) {
  return /^\d/.test(label) ? ' ' + label : label
}

type Stretch = { key: string, date: string, start: number, end: number }

// 已选的时间从空档里扣掉。逐件处理时已经写入和等待重试的时段也要保留。
function reserve(free: Stretch[], slot: FreeSlot) {
  const start = Date.parse(slot.start), end = Date.parse(slot.end)
  return free.flatMap(gap => {
    if (gap.start >= end || gap.end <= start) return [gap]
    const rest: Stretch[] = []
    // 对齐前的几分钟不能单独排期。保留原空档的编号，改前一件时仍能选中这一段。
    const split = roundUp(gap.start) < start
    if (split) rest.push({ ...gap, end: start })
    if (gap.end > end) rest.push({ ...gap, start: end, key: split ? slot.end : gap.key })
    return rest
  })
}

function dayChoices(date: string, free: Stretch[], length: number) {
  const full: Choice[] = [], short: Choice[] = []
  for (const gap of free) {
    if (gap.date !== date) continue
    const start = roundUp(gap.start)
    const room = gap.end - start
    if (room < Math.min(length, halfHour)) continue
    const size = room >= length ? length : halfHour
    const answer = { start: new Date(start).toISOString(), end: new Date(start + size).toISOString() }
    const label = when(answer)
    if (size === length) full.push({ value: gap.key, label, answer })
    else short.push({ value: gap.key, label: label + '（缩为 ' + duration(size / 60_000) + '）', answer })
  }
  if (!full.length && short.length) {
    const note = '原来 ' + duration(length / 60_000) + '，' + dayName(date) + '只放得下 ' + duration(halfHour / 60_000)
    for (const choice of short) choice.note = note
  }
  return full.concat(short)
}

function available(slots: FreeSlot[], results: Result[], now: number) {
  // 保留空档编号供已选答案匹配。当前一刻已经开始，向上对齐时要跳过它。
  let free = slots.map(s => ({
    key: s.start, date: dayOf(s.start), start: Math.max(Date.parse(s.start), now + 1), end: Date.parse(s.end),
  })).sort((a, b) => a.start - b.start)
  for (const result of results) {
    if (typeof result.answer === 'object' && !result.handled && !result.undone) free = reserve(free, result.answer)
  }
  return free
}

function lengthOf(block?: Planned) {
  return block ? Date.parse(block.end) - Date.parse(block.start) : halfHour
}

function plan(items: Item[], days: string[], slots: FreeSlot[], picks: Record<string, string>, results: Result[]) {
  const now = Date.now()
  let free = available(slots, results, now)
  return items.map(({ task, block }) => {
    if (block && Date.parse(block.start) <= now) block = undefined
    const length = lengthOf(block)
    const byDay = days.map(date => dayChoices(date, free, length))
    const first = byDay[0]?.[0]
    const options = byDay.flat()
    if (task.canEdit) options.push(
      { value: 'done', label: '今天做完了', answer: 'done' },
      { value: 'cancelled', label: '放弃', answer: 'cancelled' },
    )
    const skip: Choice = { value: 'skip', label: '先不排', answer: 'skip' }
    options.push(skip)
    const pick = picks[task.id]
    // 空档用完时只在原来选的那天重新分配。
    const dayIndex = pick && Number.isFinite(Date.parse(pick)) ? days.indexOf(dayOf(pick)) : 0
    const chosen = options.find(o => o.value === pick) ?? byDay[dayIndex]?.[0] ?? skip
    if (typeof chosen.answer === 'object') free = reserve(free, chosen.answer)
    return { task, block, options, chosen, first }
  })
}

type Row = ReturnType<typeof plan>[number]

function signedOut(e: unknown) {
  return e instanceof RequestError && e.detail.code === 'unauthorized'
}

async function write(job: Job, key: string): Promise<Result> {
  const { task, block, answer } = job
  if (answer === 'skip') return job
  const back = crypto.randomUUID()
  if (typeof answer === 'string') {
    const params = { id: task.id }
    const saved = await request('PATCH /api/tasks/:id', {
      params, body: { status: answer, version: task.version },
    }, undefined, key)
    if (!saved.canEdit || saved.assignee.id !== task.assignee.id) return job
    return { ...job, undo: async () => ({
      task: await writeWithRetry('PATCH /api/tasks/:id', {
        params, body: { status: task.status, version: saved.version },
      }, back, 'undo'), block,
    }) }
  }
  if (block) {
    const params = { id: block.id }
    const saved = await request('PATCH /api/blocks/:id', {
      params, body: { ...answer, version: block.version },
    }, undefined, key)
    if (!canUndo(saved, task)) return { ...job, saved }
    return { ...job, saved, undo: async () => ({
      task, block: await writeWithRetry('PATCH /api/blocks/:id', {
        params, body: { start: block.start, end: block.end, version: saved.version },
      }, back, 'undo'),
    }) }
  }
  const saved = await request('POST /api/blocks', { body: { taskId: task.id, ...answer } }, undefined, key)
  if (!canUndo(saved, task)) return { ...job, saved }
  return { ...job, saved, undo: async () => {
    await removeBlock(saved.id, saved.version, back)
    return { task }
  } }
}

function canUndo(saved: BlockWrite, task: Task) {
  return editable(saved) && saved.owner.id === task.assignee.id && saved.task?.id === task.id
}

function handledByOthers(task: Task, before: Task) {
  return isDone(task) || task.status === 'cancelled' || task.assignee.id !== before.assignee.id
}

async function process({ task, block, answer, retryKey }: Job, date: string, slots: FreeSlot[],
  reserved: Result[]): Promise<Result | undefined> {
  let job: Job = { task, block, answer }
  let key = retryKey
  const handled = '已经由别人处理，不用再做'
  const readTask = () => request('GET /api/tasks/:id', { params: { id: job.task.id } })
  try {
    // 目标时间一过，nextBlockAt 就不能证明上次移动是否成功。用原请求和原键取回答复。
    if (typeof answer === 'object' && block && Date.parse(block.start) <= Date.now() &&
        (!key || Date.parse(answer.start) > Date.now())) {
      const current = await readTask()
      if (handledByOthers(current, task)) return { ...job, handled }
      if (current.nextBlockAt && dayOf(current.nextBlockAt) > date) return { ...job, handled: '已经排好，不用再排' }
      if (!key) job = { task: current, answer }
    }
    if (!key && typeof answer === 'object') {
      // 逐件写入前再看时钟，前一件顺延后也不能占用同一段时间。
      const free = available(slots, reserved, Date.now())
      const start = Date.parse(answer.start), end = Date.parse(answer.end)
      if (!free.some(gap => gap.start <= start && gap.end >= end)) {
        const next = dayChoices(dayOf(answer.start), free, lengthOf(job.block))[0]
        if (!next) return
        job = { ...job, answer: next.answer }
      }
    }
    key ??= crypto.randomUUID()
    return await write(job, key)
  } catch (error) {
    if (signedOut(error)) throw error
    if (!(error instanceof RequestError && error.detail.code === 'conflict')) {
      const uncertain = !(error instanceof RequestError) || error.detail.code === 'internal'
      return { ...job, retryKey: uncertain ? key : retryKey, error: message(error) }
    }
    try {
      const task = await readTask()
      if (handledByOthers(task, job.task)) return { ...job, handled }
      const current = error.detail.current
      let block = job.block
      if (typeof job.answer === 'object' && block) {
        if (task.nextBlockAt && dayOf(task.nextBlockAt) > date) return { ...job, handled: '已经排好，不用再排' }
        block = current && 'busyOnly' in current && editable(current) && current.id === block.id &&
          current.owner.id === task.assignee.id && current.task?.id === task.id && current.status === 'planned' &&
          Date.parse(current.start) > Date.now() ? current : undefined
      }
      if (typeof job.answer === 'string' && !task.canEdit) return { ...job, error: '没有权限修改这件任务。' }
      return { task, block, answer: job.answer, error: '刚被改过，还没有处理', conflict: true }
    } catch (readError) {
      if (signedOut(readError)) throw readError
      return { ...job, error: message(readError) }
    }
  }
}

function summary(changes: Result[]) {
  const done = changes.filter(c => c.answer === 'done').length
  const planned = changes.filter(c => c.saved).length
  const dropped = changes.filter(c => c.answer === 'cancelled').length
  return [done && '完成 ' + done + ' 件', planned && '排到后面 ' + planned + ' 件，截止日期不变',
    dropped && '放弃 ' + dropped + ' 件'].filter(Boolean).join('，')
}

function useProcessing(initial: Item[], date: string, slots: FreeSlot[]) {
  const notify = useContext(Notify)
  const [items, setItems] = useState(initial)
  const [results, setResults] = useState<Result[]>([])
  const [progress, setProgress] = useState('')
  const running = useRef(false)

  async function run(jobs: Job[]) {
    if (running.current) return
    running.current = true
    const count = jobs.filter(j => j.answer !== 'skip').length
    const batch: Result[] = []
    const reserved = results.filter(r => !jobs.some(job => job.task.id === r.task.id))
    let index = 0
    try {
      for (const job of jobs) {
        const { task, block, answer } = job
        if (answer !== 'skip') setProgress('正在处理 ' + ++index + '/' + count)
        const result = await process(job, date, slots, reserved)
        if (!result) {
          if (results.some(r => r.task.id === task.id) && typeof answer === 'object') {
            batch.push({ task, block, answer, handled: dayName(dayOf(answer.start)) + '没有空档' })
          }
          break
        }
        batch.push(result)
        reserved.push(result)
      }
    } catch (error) {
      if (!signedOut(error)) throw error
      return
    } finally {
      setProgress('')
      running.current = false
    }
    const byId = new Map(batch.map(r => [r.task.id, r]))
    const previous = new Map(results.map(r => [r.task.id, r]))
    setResults(items.flatMap(({ task }) => byId.get(task.id) ?? previous.get(task.id) ?? []))
    if (count && batch.length) refresh()

    const changes = batch.filter(r => !r.error && !r.handled && r.answer !== 'skip')
    if (!changes.length) {
      if (!count) notify(jobs.length + results.length === items.length ? '今天已结束' : '这件先不排')
      else if (batch.some(r => r.error)) notify('有 ' + batch.filter(r => r.error).length + ' 件没有成功，请在结果里重试。')
      return
    }
    // 撤回不是事务。记录每次成功的反向写入和它返回的新版本，重试只处理余下的。
    const restored = new Map<string, Item>()
    const reverse = changes.slice().reverse()
    async function undo() {
      if (running.current) throw new Error('正在处理任务，请稍后重试。')
      running.current = true
      setProgress('正在撤回')
      try {
        for (const change of reverse) {
          const { id } = change.task
          if (restored.has(id)) continue
          try {
            restored.set(id, await change.undo!())
          } catch (error) {
            if (signedOut(error)) break
          }
        }
        setItems(old => old.map(item => restored.get(item.task.id) ?? item))
        const left = changes.filter(r => !restored.has(r.task.id))
        if (left.length) {
          setResults(old => old.map(r => restored.has(r.task.id) ? { ...r, undone: true } : r))
          throw new Error(left.map(r => '「' + r.task.title + '」').join('、') + '还没有撤回。')
        }
        setResults(old => old.filter(r => !byId.has(r.task.id) || r.handled))
      } finally {
        running.current = false
        setProgress('')
        refresh()
      }
    }
    notify(summary(changes), changes.every(c => c.undo) ? undo : undefined)
  }

  return { items, results, progress, run }
}

function Heading({ title, count }: { title: string, count: number }) {
  return <h2 className="close-heading">{title} <span>{count}</span></h2>
}

function Details({ task, block, chosen }: Row) {
  const me = useMe()
  return <div className="close-meta meta">
    <DueStatus item={task} />
    {task.creator.id !== me.id && <span>{task.creator.name}指派给你</span>}
    {block && typeof chosen.answer === 'object' &&
      <span>今天 {time(block.start)} 排的时间会改到{inlineDate(dayName(dayOf(chosen.answer.start)))}</span>}
    {chosen.note && <span>{chosen.note}</span>}
  </div>
}

function Step({ row, index, left, choose, noRoom }: {
  row: Row, index: number, left: number, choose: (option: Choice) => void, noRoom: string
}) {
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => { title.current?.focus() }, [row.task.id])
  return <section className="panel close-step">
    <p className="meta">{left ? `这是第 ${index} 件，后面还有 ${left} 件` : '最后一件'}</p>
    <h2 tabIndex={-1} ref={title}>{row.task.title}</h2>
    <Details {...row} />
    {!row.first && noRoom && <Status kind="note">{noRoom}</Status>}
    <div className="close-options">
      {row.options.map(option => <button key={option.value} type="button"
        className={option === row.first ? 'btn primary' : 'btn'} onClick={() => choose(option)}>
        {typeof option.answer === 'object' ? '排到' + inlineDate(option.label)
          : option.answer === 'cancelled' ? '放弃，以后可恢复' : option.label}
      </button>)}
    </div>
  </section>
}

function Bulk({ rows, change, noRoom }: {
  rows: Row[], change: (id: string, value: string) => void, noRoom: string
}) {
  const mobile = useMobile()
  return <section className="panel">
    <Heading title="没做完的任务" count={rows.length} />
    <ul>{rows.map(row => <li className="li close-row" key={row.task.id}>
      <div className="bd">
        <div className="t">{row.task.title}</div>
        <Details {...row} />
        {!row.first && noRoom && <Status kind="note">{noRoom}</Status>}
      </div>
      <select aria-label={'「' + row.task.title + '」怎么处理'} value={row.chosen.value}
        className={mobile && typeof row.chosen.answer === 'object' &&
          (!row.chosen.label.startsWith('明天') || row.chosen.label.includes('缩为')) ? 'close-long' : undefined}
        onChange={e => change(row.task.id, e.target.value)}>
        {row.options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </li>)}</ul>
  </section>
}

function Information({ goals, arranged }: { goals: Goal[], arranged: Task[] }) {
  return <>
    {goals.length > 0 && <section className="panel">
      <Heading title="没做完的目标" count={goals.length} />
      <ul>{goals.map(goal => <li className="li" key={goal.id}>
        <div className="bd"><div className="t">{goal.title}</div>
          <div className="m"><span>明天仍在「今天」里，不用处理</span><DueStatus item={goal} /></div>
        </div>
      </li>)}</ul>
    </section>}
    {arranged.length > 0 && <section className="panel">
      <Heading title="已经排好的" count={arranged.length} />
      <ul>{arranged.map(task => <li className="li" key={task.id}>
        <div className="bd"><div className="t">{task.title}</div>
          <div className="m">{dayName(dayOf(task.nextBlockAt!))} {time(task.nextBlockAt!)} 开始</div>
        </div>
      </li>)}</ul>
    </section>}
  </>
}

function Outcome({ item, retry }: { item: Result, retry: () => void }) {
  const { answer, error, saved } = item
  if (item.undone) return <>已撤回</>
  if (item.handled) return <>{item.handled}</>
  if (error) return <>
    <Status kind="bad">没有成功</Status>
    <span>{error}</span>
    <button type="button" className="btn small" onClick={retry}>{item.conflict ? '仍然处理' : '重试'}</button>
  </>
  if (answer === 'done') return <>已完成</>
  if (answer === 'cancelled') return <>已放弃，在任务的「已放弃」里可以恢复</>
  if (answer === 'skip') return <>先不排</>
  return <>
    排在{inlineDate(when(saved ?? answer))}
    {saved?.sync === 'pending' && '，待同步到飞书'}
    {saved?.sync === 'synced' && '，已同步到飞书'}
    {saved?.sync === 'failed' && <SyncFailure />}
    {saved?.overlaps.map(b => <Status key={b.id} kind="warn">和「{titleOf(b)}」时间重叠</Status>)}
  </>
}

function Receipt({ results, retry }: { results: Result[], retry: (job: Job) => void }) {
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => { title.current?.focus() }, [results])
  const failed = results.filter(r => r.error).length
  const success = results.filter(r => !r.error && !r.handled && !r.undone && r.answer !== 'skip')
  const planned = success.filter(r => r.saved).length
  const text = failed ? '处理好 ' + success.length + ' 件，' + failed + ' 件没有成功'
    : '今天结束了' + (planned ? '，' + planned + ' 件排到后面' : '')
  return <>
    <h1 ref={title} tabIndex={-1}>{text}</h1>
    <ul className="panel">{results.map(r => <li className="li close-result" key={r.task.id}>
      <div className="bd">「{r.task.title}」<Outcome item={r} retry={() => retry(r)} /></div>
    </li>)}</ul>
  </>
}

function finishLabel(rows: Row[]) {
  const actions = rows.filter(r => r.chosen.answer !== 'skip')
  if (!actions.length) return '结束今天'
  const allPlanned = actions.every(r => typeof r.chosen.answer === 'object')
  return (allPlanned ? '排好这 ' : '处理这 ') + actions.length + ' 件并结束今天'
}

function preview(rows: Row[]) {
  const dates = new Set(rows.flatMap(({ chosen }) =>
    typeof chosen.answer === 'object' ? [dayOf(chosen.answer.start)] : []))
  if (dates.size > 1) return '会按选好的时间排进日历。'
  const [date] = dates
  return date ? '会在' + inlineDate(dayName(date)) + '的日历里留出时间。' : ''
}

function Review({ initial, date, days, future, goals }: {
  initial: Item[], date: string, days: string[], future: ReturnType<typeof useDay>[], goals: Goal[]
}) {
  const me = useMe()
  const [mode, setMode] = useState<typeof modes[number]>(modes[0])
  const [picks, setPicks] = useState<Record<string, string>>({})
  const slots = future.flatMap(day => day.data?.freeSlots ?? [])
  const { items, results, progress, run } = useProcessing(initial, date, slots)
  // nextBlockAt 可能只指向今天尚未开始的一段，已读取的以后安排也要检查。
  const later = new Map<string, string>()
  for (const day of future) {
    for (const block of day.data?.blocks ?? []) {
      if (block.owner.id === me.id && block.source === 'app' && block.task && block.status === 'planned' &&
        dayOf(block.start) > date && !later.has(block.task.id)) later.set(block.task.id, block.start)
    }
  }
  const arranged: Task[] = []
  const pending: Item[] = []
  for (const item of items) {
    const { task } = item
    if (results.some(r => r.task.id === task.id)) continue
    const start = task.nextBlockAt && dayOf(task.nextBlockAt) > date ? task.nextBlockAt : later.get(task.id)
    if (start) arranged.push({ ...task, nextBlockAt: start })
    else pending.push(item)
  }
  const rows = plan(pending, days, slots, picks, results)
  const current = rows[0]
  const firstDay = dayName(days[0]!)
  const noRoom = future[0]?.data ? firstDay + '没有空档' : ''
  const bulk = mode === modes[0]
  usePageFlag('close-stick', !!current && bulk)
  const title = useRef<HTMLHeadingElement>(null)
  const previousCount = useRef(results.length)
  useEffect(() => {
    if (bulk && results.length < previousCount.current) title.current?.focus()
    previousCount.current = results.length
  }, [bulk, results.length])
  const change = (id: string, value: string) => setPicks(old => ({ ...old, [id]: value }))
  const done = !current && results.length > 0
  return <fieldset className="fields close-fields" disabled={!!progress} aria-busy={!!progress}>
    {done ? <Receipt results={results} retry={job => run([job])} /> : <>
      <div className="close-intro">
        <h1 ref={title} tabIndex={-1}>{current ? '还有 ' + rows.length + ' 件没做完' : '今天的任务都处理完了'}</h1>
        {current && <p>{bulk ? preview(rows) : '选好时间后，会在日历里留出这一段。'}截止日期不变，逾期记录会保留。</p>}
      </div>
      {current && <>
        <Segments options={modes} value={mode} onChange={setMode} />
        {future.map((day, i) => <Load key={days[i]} state={day} what={inlineDate(dayName(days[i]!)) + '的空档'} />)}
        {bulk ? <Bulk rows={rows} change={change} noRoom={noRoom} />
          : <Step row={current} index={results.length + 1} left={rows.length - 1} noRoom={noRoom} choose={option => {
            change(current.task.id, option.value)
            void run([{ task: current.task, block: current.block, answer: option.answer }])
          }} />}
      </>}
      <Information goals={goals} arranged={arranged} />
    </>}
    {current && bulk ? <div className="close-stick">
      <button type="button" className="btn primary" onClick={() =>
        run(rows.map(({ task, block, chosen }) => ({ task, block, answer: chosen.answer })))}>
        {progress ? <span role="status">{progress}</span> : finishLabel(rows)}
      </button>
    </div> : progress && <div role="status">{progress}</div>}
    {!current && <a href="#today" className="btn primary">回到今日</a>}
  </fieldset>
}

function CloseLoad(props: React.ComponentProps<typeof Load>) {
  return <><h1>结束今天</h1><Load {...props} /></>
}

// 拿到清单就结束关联读取，避免全局刷新令正在处理的记录消失。
function ReadItems({ data, ready }: { data: Today, ready: (items: Item[]) => void }) {
  const me = useMe()
  const blocks = data.blocks.filter((b): b is Planned =>
    !b.busyOnly && b.owner.id === me.id && b.source === 'app' && !!b.task && b.status !== 'cancelled')
  const lookup = useLinked(blocks, [...data.dueTasks, ...data.goals])
  const missing = blocks.some(b => !lookup[b.task!.id])
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!missing) return
    const timer = setTimeout(() => setSlow(true), 5000)
    return () => clearTimeout(timer)
  }, [missing])
  useEffect(() => {
    if (missing) return
    const tasks = Object.values(lookup).filter((t): t is Task =>
      !!t && 'assignee' in t && t.assignee.id === me.id && !isDone(t) && t.status !== 'cancelled')
    const overdue = (task: Task) => Number(!!task.dueDate && task.dueDate < data.date)
    ready(tasks.sort((a, b) => overdue(b) - overdue(a)).map(task => ({
      task,
      block: blocks.find(b => editable(b) && b.task?.id === task.id && b.status === 'planned' &&
        !b.allDay && Date.parse(b.start) > Date.now()),
    })))
  }, [missing, lookup, me.id, data.date, ready, blocks])
  return <CloseLoad state={{ error: slow && missing ? '请检查网络和查看权限。' : '', retry: refresh }} what="关联任务" />
}

function Prepare({ data }: { data: Today }) {
  const me = useMe()
  const days = workdays(data.date)
  const future = [useDay(days[0]!), useDay(days[1]!), useDay(days[2]!)]
  const [initial, ready] = useState<Item[]>()
  if (!initial) return <ReadItems data={data} ready={ready} />
  const loading = future.find(day => day.initialLoad)
  if (loading) return <CloseLoad state={loading} what="空档" />
  const goals = data.goals.filter(g => g.owner.id === me.id && g.status === 'open' && g.bucket === 'today')
  return <Review initial={initial} date={data.date} days={days} future={future} goals={goals} />
}

export function Close() {
  const current = dayOf(useNow())
  const [date] = useState(current)
  const state = useDay(date)
  return <div className="close-page">
    <a href="#today" className="close-back"><Icon name="left" />今日</a>
    {date !== current && <p className="meta" role="status">仍在处理 {calendarDate(date, current)}的任务。</p>}
    {state.data ? <Prepare data={state.data} />
      : <CloseLoad state={state} what="今天的安排和任务" />}
  </div>
}
