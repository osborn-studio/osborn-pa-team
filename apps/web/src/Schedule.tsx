import { useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import type { Block, BlockWrite, CreateTask, FreeSlot, Goal, Task, TaskStatus, Visibility } from '@ospa/contract'
import { message, refresh, request, RequestError, useLoad } from './api'
import { Conflict, type Comparison } from './Conflict'
import { CloseFooter, Create, DateField, Draft, FormEditor, FormVisibility, TitleField, useCreated } from './Create'
import { addDays, calendarDate, dayName, hours, range, shanghai, time, today } from './dates'
import { DoneCheck, useLinked, useStatus } from './done'
import { Icon } from './icons'
import { hour } from './lanes'
import { DueStatus } from './status'
import { Chips, Dialog, Load, Notify, SaveButton, Status, useMe, useNow, useWrite, writeWithRetry } from './ui'

export type Work = Goal | Task
export type VisibleBlock = Extract<Block, { busyOnly: false }>
export type Appointment = { item?: Work, block?: Block, slot?: FreeSlot }

export const calendarNames = { feishu: '飞书日程', google: '谷歌日历' }

export function span(start: number, length = hour) {
  return { start: shanghai(start) + ':00+08:00', end: shanghai(start + length) + ':00+08:00' }
}

export function defaultSlot(date = today()) {
  const nine = Date.parse(date + 'T09:00:00+08:00')
  return span(date === today() ? Math.max(nine, Math.ceil(Date.now() / hour) * hour) : nine)
}

export function titleOf(block: Block) {
  if (block.busyOnly) return '忙碌'
  if (block.source !== 'app') return block.title ?? '无标题'
  return block.title || block.task?.title || block.goal?.title || '未命名安排'
}

export function editable(block: Block): block is VisibleBlock & { canEdit: true, source: 'app' } {
  return !block.busyOnly && block.canEdit && block.source === 'app'
}

export function link(item?: Work) {
  if (!item) return {}
  return 'bucket' in item ? { goalId: item.id } : { taskId: item.id }
}

export function SyncFailure() {
  const [queued, setQueued] = useState(false)
  const { busy, save, feedback } = useWrite()
  if (queued) return <div role="status"><Status kind="note">待同步到飞书</Status></div>
  return <div className="actions">
    <Status kind="bad">没有写进飞书</Status>
    <SaveButton className="btn" busy={busy} busyText="正在重试" onClick={() =>
      save('POST /api/calendar/sync', {}, '已开始同步', () => setQueued(true))}>重试</SaveButton>
    {feedback}
  </div>
}

const minute = 60_000
const quarter = 15 * minute
const dayOf = (instant: string) => shanghai(instant).slice(0, 10)
const lengthOf = ({ start, end }: FreeSlot) => Math.max(1, Math.round((Date.parse(end) - Date.parse(start)) / minute))
const slotText = ({ start, end }: FreeSlot) => dayName(dayOf(start)) + ' ' + range(start, end)
const withDate = (prefix: string, text: string) => prefix + (/^\d/.test(text) ? ' ' : '') + text

function overlaps(blocks: Block[]) {
  return blocks.length ? '和' + blocks.map(block => '「' + titleOf(block) + '」').join('、') + '时间重叠' : ''
}

function scheduled(prefix: string, slot: FreeSlot, result: BlockWrite) {
  return withDate(prefix, slotText(slot)) + (result.overlaps.length ? '，' + overlaps(result.overlaps) : '')
}

type Save = ReturnType<typeof useWrite>['save']
type QuickInput = { type: 'task' | 'block', title: string, slot: FreeSlot }
type Failed = { name: string, slot: FreeSlot, reason: string, retry: () => Promise<boolean>, skip: () => void }

// The first POST is complete even if the second request times out. Keep that exact
// block request (including its key) until the caller retries it or skips it.
export function useTimedCreation(close?: () => void) {
  const notify = useContext(Notify)
  const created = useCreated()
  const [failed, setFailed] = useState<Failed>()
  const [busy, setBusy] = useState(false)
  const pending = useRef<'writing' | 'retry' | null>(null)
  async function saveTask(write: Save, body: CreateTask, slot: FreeSlot) {
    if (pending.current) return false
    pending.current = 'writing'
    setBusy(true)
    let task: Task | undefined
    await write('POST /api/tasks', { body }, undefined, result => { task = result })
    if (!task) {
      pending.current = null
      setBusy(false)
      return false
    }
    const { id, ref, title } = task
    const key = crypto.randomUUID()
    const block = { taskId: id, start: slot.start, end: slot.end }
    function skip() {
      if (pending.current !== 'retry') return
      pending.current = null
      setFailed(undefined)
      created('task', ref)
      close?.()
    }
    async function schedule() {
      try {
        const answer = await request('POST /api/blocks', { body: block }, undefined, key)
        pending.current = null
        notify(scheduled('任务已建好，排在', block, answer))
        setFailed(undefined)
        close?.()
        refresh()
        return true
      } catch (error) {
        pending.current = 'retry'
        setFailed({ name: title, slot, reason: message(error), retry, skip })
        return false
      } finally {
        setBusy(false)
      }
    }
    function retry() {
      if (pending.current !== 'retry') return Promise.resolve(false)
      pending.current = 'writing'
      setBusy(true)
      return schedule()
    }
    return schedule()
  }
  return { saveTask, busy, failed }
}

export function useCreateWithTime() {
  const write = useWrite()
  const notify = useContext(Notify)
  const { saveTask, busy, failed } = useTimedCreation()
  async function save({ type, title, slot }: QuickInput) {
    if (busy || write.busy || failed) return false
    if (type === 'task') return saveTask(write.save, { title, dueDate: dayOf(slot.start) }, slot)
    let saved = false
    await write.save('POST /api/blocks', { body: { title, start: slot.start, end: slot.end } }, undefined, answer => {
      notify(scheduled('安排已建好，排在', slot, answer))
      saved = true
    })
    return saved
  }
  return { save, busy: busy || write.busy, feedback: write.feedback, failed }
}

export function TimeRetry({ title, name, slot, original, busy, reason, retry, skip, cancelling }: {
  name: string, slot?: FreeSlot, original?: FreeSlot, cancelling?: boolean,
  title: string, busy: boolean, reason: ReactNode, retry: () => void, skip: () => void,
}) {
  return <Dialog side title={title} busy={busy} onClose={skip}>
    {!cancelling && <>
      <p>「{name}」已经保存</p>
      <p>{original ? '还是原来的 ' + slotText(original) : slot && slotText(slot) + ' 没有排上'}</p>
    </>}
    {reason}
    <footer className="actions form-buttons">
      <button type="button" className="btn" onClick={skip} disabled={busy}>
        {cancelling ? '保留原排期' : original ? '保留原来的时间' : '先不排'}
      </button>
      <SaveButton className="btn primary" busy={busy} onClick={retry}>
        {cancelling ? '重新取消' : original ? '再改一次' : '再排一次'}
      </SaveButton>
    </footer>
  </Dialog>
}

type Timing = { mode: 'none' | 'unset' | 'slot' | 'other', date: string, clock: string, minutes: string, room?: number }

function initialTime(slot?: FreeSlot, length = 30, optional = false): Timing {
  return {
    mode: slot ? 'slot' : optional ? 'none' : 'unset',
    date: slot ? dayOf(slot.start) : today(),
    clock: slot ? time(slot.start) : '',
    minutes: String(slot ? lengthOf(slot) : length),
  }
}

function selection({ mode, date, clock, minutes }: Timing): FreeSlot | undefined {
  if (mode === 'none' || mode === 'unset' || !date || !clock || Number(minutes) <= 0) return
  const start = Date.parse(date + 'T' + clock + ':00+08:00')
  const length = Number(minutes) * minute
  if (Number.isFinite(new Date(start + length).getTime())) return span(start, length)
}

// Compare the three displayed fields. Imported timestamps may include seconds.
function unchangedTime(original: FreeSlot, value: Timing) {
  return dayOf(original.start) === value.date && time(original.start) === value.clock &&
    lengthOf(original) === Number(value.minutes)
}

function Overlap({ blocks, slot, exclude }: { blocks: Block[], slot: FreeSlot, exclude?: string }) {
  const known = blocks.filter(b => b.id !== exclude && b.status !== 'cancelled'
    && Date.parse(b.start) < Date.parse(slot.end) && Date.parse(b.end) > Date.parse(slot.start))
  if (!known.length) return null
  return <div className="form-warning"><Status kind="warn">{overlaps(known)}，仍然可以保存。</Status></div>
}

function OtherDay({ slot, exclude }: { slot: FreeSlot, exclude?: string }) {
  const read = useLoad('GET /api/today', { query: { date: dayOf(slot.start) } })
  return <>
    <Load state={read} what="当天的安排" />
    {read.data && <Overlap blocks={read.data.blocks} slot={slot} exclude={exclude} />}
  </>
}

type TimingProps = {
  value: Timing, onChange: (value: Timing) => void, initial?: FreeSlot, optional?: boolean,
  dueDate?: string | null, block?: VisibleBlock, editing?: boolean,
}

function ReadingSlots() {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 5000)
    return () => clearTimeout(timer)
  }, [])
  return <p className="meta" role="status">{slow ? '比平时慢，还在读取' : '正在读取空档'}</p>
}

function Slots({ value, onChange, initial, optional, block, children }: TimingProps & { children: ReactNode }) {
  const now = useNow()
  const day = today()
  const tomorrow = addDays(day, 1)
  const first = useLoad('GET /api/today', { query: { date: day } })
  const second = useLoad('GET /api/today', { query: { date: tomorrow } })
  const readings = [first, second]
  const [loadedDay, setLoadedDay] = useState<string>()
  const answered = readings.every(read => read.data || read.error)
  const waiting = !answered && loadedDay !== day
  useEffect(() => {
    if (answered) setLoadedDay(day)
  }, [answered, day])
  const length = Number(value.minutes) * minute
  const selected = selection(value)
  const available = new Map<number, number>()
  const initialStart = initial && Date.parse(initial.start)
  if (initial && length > 0 && (length <= 24 * hour || length === lengthOf(initial) * minute)) {
    available.set(Date.parse(initial.start), Infinity)
  }
  if (selected && value.mode === 'slot') available.set(Date.parse(selected.start), value.room ?? Infinity)
  for (const read of waiting ? [] : readings) {
    if (!read.data || length <= 0 || length > 24 * hour) continue
    for (const gap of read.data.freeSlots) {
      const start = Math.ceil(Math.max(now, Date.parse(gap.start)) / quarter) * quarter
      const room = (Date.parse(gap.end) - start) / minute
      if (room >= Number(value.minutes) && start !== initialStart) available.set(start, room)
    }
  }
  const options = [...available.keys()].map(start => ({ value: String(start), label: slotText(span(start, length)) }))
  if (optional) options.unshift({ value: 'none', label: '先不排' })
  options.push({ value: 'other', label: '别的时间' })
  const choice = selected && value.mode === 'slot' ? String(Date.parse(selected.start)) : value.mode
  const missing = value.mode === 'unset'
  const failed = readings.filter(read => read.error)
  const blocks = [...new Map(readings.flatMap(read => read.data?.blocks ?? []).map(b => [b.id, b])).values()]
  return <>
    <div data-required={missing ? '请选择一个时间。' : undefined}>
      <Chips label="什么时候做" options={options} value={choice} onChange={next => {
        if (next === 'other' && !value.clock) {
          const { start } = defaultSlot()
          onChange({ ...value, mode: next, date: dayOf(start), clock: time(start) })
        } else if (next === 'none' || next === 'other') onChange({ ...value, mode: next })
        else onChange({ ...initialTime(span(Number(next), length)), room: available.get(Number(next)) })
      }} />
      {waiting ? <ReadingSlots /> : failed.length ? <div role="alert" className="actions">
        <Status kind="bad">没有读到{failed.length === 2 ? '今天和明天' : first.error ? '今天' : '明天'}的空档，可以选别的时间。</Status>
        <button type="button" className="btn" onClick={() => failed.forEach(read => read.retry())}>重新读取</button>
      </div> : !available.size && <p className="meta">今天和明天没有这么长的空档，可以选别的时间。</p>}
    </div>
    {children}
    {!waiting && selected && (value.date === day || value.date === tomorrow
      ? <Overlap blocks={blocks} slot={selected} exclude={block?.id} />
      : <OtherDay slot={selected} exclude={block?.id} />)}
  </>
}

const quarterHours = Array.from({ length: 96 }, (_, i) =>
  String(Math.floor(i / 4)).padStart(2, '0') + ':' + String(i % 4 * 15).padStart(2, '0'))

export function ScheduleFields(props: TimingProps) {
  const { value, onChange, initial, optional, dueDate, editing, block } = props
  const [custom, setCustom] = useState(false)
  const selected = selection(value)
  const manual = editing || value.mode === 'other'
  const original = initial && time(initial.start)
  const clocks = original && !quarterHours.includes(original) ? [...quarterHours, original].sort() : quarterHours
  const lengths = new Set([30, 60, 90])
  if (initial) lengths.add(lengthOf(initial))
  const options = [...lengths].map(n => ({ value: String(n), label: hours(n) }))
  options.push({ value: 'other', label: '别的时长' })
  function changeLength(minutes: string) {
    onChange(value.mode === 'slot' && value.room !== undefined && Number(minutes) > value.room
      ? initialTime(undefined, Number(minutes)) : { ...value, minutes })
  }
  const unchanged = block && unchangedTime(block, value)
  const tooLong = !custom && !unchanged && Number(value.minutes) > 1440
  const fields = <>
    {manual && <div className="pair">
      <DateField label="哪天" name="date" required value={value.date} onChange={date => onChange({ ...value, date })} />
      <label>几点开始<select name="start" value={value.clock} onChange={e => onChange({ ...value, clock: e.target.value })}>
        {clocks.map(clock => <option key={clock}>{clock}</option>)}
      </select></label>
    </div>}
    {(!optional || value.mode !== 'none') && <>
      <div data-required={tooLong ? '请选择不超过 24 小时的时长。' : undefined}>
        <Chips label="要多久" value={custom ? 'other' : value.minutes} options={options} onChange={next => {
          setCustom(next === 'other')
          if (next !== 'other') changeLength(next)
        }} />
      </div>
      {custom && <div>
        <label>时长（分钟）<input type="number" name="minutes" min={1} max={unchanged ? undefined : 1440}
          required value={value.minutes} onChange={e => changeLength(e.target.value)} /></label>
      </div>}
    </>}
  </>
  return <>
    {editing ? fields : <Slots {...props}>{fields}</Slots>}
    {editing && selected && <OtherDay slot={selected} exclude={block?.id} />}
    {dueDate && selected && value.date > dueDate && <div className="form-warning">
      <Status kind="warn">这个时间在截止日期（{calendarDate(dueDate, today())}）之后。</Status>
    </div>}
  </>
}

// A conflict may have replaced a more recent time than the one originally opened.
function useMove() {
  const notify = useContext(Notify)
  return (block: VisibleBlock, slot: FreeSlot, save: Save, fields?: { title?: string, visibility?: Visibility }) =>
    save('PATCH /api/blocks/:id', {
      params: { id: block.id }, body: { ...fields, ...slot, version: block.version },
    }, undefined, (saved, replaced) => {
      const before = replaced && 'start' in replaced ? replaced : block
      const text = scheduled('已改到', slot, saved)
      if (Date.parse(before.end) - Date.parse(before.start) > 24 * hour) return notify(text + '，原时长超过 24 小时，不能撤回')
      notify(text, async () => {
        await request('PATCH /api/blocks/:id', { params: { id: saved.id },
          body: { version: saved.version, start: before.start, end: before.end } })
        refresh()
      })
    })
}

function useUpcoming(task?: Task) {
  const me = useMe()
  const [blocks, setBlocks] = useState<VisibleBlock[]>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const from = task?.nextBlockAt ? dayOf(task.nextBlockAt) : today()
  const to = addDays(from, 61)
  // Keep the opened version until save, even when another panel refreshes the page.
  useEffect(() => {
    if (!task) return
    const controller = new AbortController()
    const signal = controller.signal
    request('GET /api/blocks', { query: { from, to } }, signal).then(({ items }) => {
      if (signal.aborted) return
      setBlocks(items.filter(editable).filter(b => b.task?.id === task.id && b.owner.id === me.id &&
        b.status === 'planned' && Date.parse(b.start) >= Date.now())
        .sort((a, b) => Date.parse(a.start) - Date.parse(b.start)))
    }).catch(error => { if (!signal.aborted) setError(message(error)) })
    return () => controller.abort()
  }, [task?.id, from, to, me.id, attempt])
  function retry() {
    setError('')
    setAttempt(n => n + 1)
  }
  return { blocks, to, loading: task && !blocks && <Load state={{ data: blocks, error, retry }} what="已排时间" /> }
}

// useWrite refreshes lists on success. Here that would unmount the editor of a
// just-completed task before its time has been saved or the user can retry.
function useTaskPatch(close: () => void) {
  const notify = useContext(Notify)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState<Comparison>()
  async function patch(id: string, body: CreateTask & { version: number, status?: TaskStatus },
    form: HTMLFormElement, next: (saved: Task) => void) {
    setError('')
    setConflict(undefined)
    setBusy(true)
    try {
      const saved = await writeWithRetry('PATCH /api/tasks/:id', { params: { id }, body })
      next(saved)
    } catch (error) {
      const current = error instanceof RequestError && error.detail.code === 'conflict' && error.detail.current
      if (!current || !('assignee' in current)) return setError('任务没有保存，时间也没改。' + message(error))
      const labels = new Map(Array.from(form.querySelectorAll('option'), option => [option.value, option.text]))
      setConflict({
        current, mine: body, labels, deleting: false, cancel: () => setConflict(undefined),
        reload: () => {
          close()
          refresh()
          notify('已采用最新内容')
        },
        overwrite: () => patch(id, { ...body, version: current.version }, form, next),
      })
    } finally {
      setBusy(false)
    }
  }
  const feedback = <>
    {error && <div role="alert"><Status kind="bad">{error}</Status></div>}
    {conflict && <Dialog title="保存冲突" onClose={conflict.cancel}><Conflict {...conflict} /></Dialog>}
  </>
  return { patch, busy, feedback }
}

function TimeLimits({ block }: { block: VisibleBlock }) {
  return <>
    {block.allDay && <p className="meta">全天安排。修改时间后会变成定时安排，不能恢复为全天。</p>}
    {Date.parse(block.end) - Date.parse(block.start) > 24 * hour &&
      <p className="meta">原时长超过 24 小时，改时间后不能撤回。只改其他内容会保留原时间。</p>}
  </>
}

export function useTaskTime({ task, slot, close, enabled }: {
  task?: Task, slot?: FreeSlot, close: () => void, enabled: boolean,
}) {
  const draft = useContext(Draft)
  const created = useCreated()
  const notify = useContext(Notify)
  const upcoming = useUpcoming(enabled && task?.nextBlockAt ? task : undefined)
  const block = upcoming.blocks?.[0]
  const initial = block ?? slot
  const [chosen, setChosen] = useState<Timing>()
  const value = chosen ?? initialTime(initial, 30, true)
  const selected = enabled ? selection(value) : undefined
  const move = useMove()
  const update = useTaskPatch(close)
  const finished = useRef(false)
  function finish() {
    finished.current = true
    close()
  }
  const change = useWrite(finish)
  const cancel = useStatus(finish)
  const [failed, setFailed] = useState<{ name: string, retry: () => void }>()
  const busy = update.busy || change.busy || cancel.busy
  const feedback = <>{update.feedback}{change.feedback}{cancel.feedback}</>

  function fields(dueDate?: string | null) {
    if (!enabled) return null
    if (upcoming.loading) return upcoming.loading
    const count = upcoming.blocks?.length
    return <>
      {count && count > 1 ? <p className="meta">{withDate('到', dayName(upcoming.to))}已排 {count} 段，只改最近一段。</p> : null}
      {block && <TimeLimits block={block} />}
      <ScheduleFields value={value} onChange={setChosen} initial={initial} optional dueDate={dueDate} block={block} />
    </>
  }

  async function save(write: Save, form: HTMLFormElement, body: CreateTask & { status?: TaskStatus }) {
    if (!task) {
      if (draft && selected) {
        await draft.saveTask(write, body, selected)
        return
      }
      return write('POST /api/tasks', { body }, undefined, answer => {
        created('task', answer.ref)
        close()
      })
    }

    const { id, version } = task
    function saveTime() {
      if (block && value.mode === 'none') return cancel.abandon(block)
      if (block && selected) return move(block, selected, change.save)
      if (selected) return change.save('POST /api/blocks', { body: { taskId: id, ...selected } }, undefined,
        answer => notify(scheduled('任务已保存，排在', selected, answer)))
    }
    const changed = enabled && !!chosen && (block ? value.mode === 'none' || !unchangedTime(block, value) : !!selected)
    if (!changed) return write('PATCH /api/tasks/:id', { params: { id }, body: { ...body, version } }, '任务已保存')
    await update.patch(id, { ...body, version }, form, saved => {
      void saveTime()?.then(() => {
        if (!finished.current) setFailed({ name: saved.title, retry: saveTime })
      })
    })
  }
  const cancelling = value.mode === 'none'
  const partial = failed && <TimeRetry {...failed} slot={selected} original={block}
    title={cancelling ? '任务已保存，排期没取消' : block ? '任务已保存，时间没改' : '任务已保存，时间没排上'}
    reason={feedback} busy={busy} cancelling={cancelling} skip={() => {
      close()
      refresh()
    }} />
  const day = enabled && (value.mode === 'slot' || value.mode === 'other') && value.date || undefined
  return { day, fields, save, busy, feedback, partial }
}

function BlockFacts({ block, close }: { block: Block, close: () => void }) {
  const source = !block.busyOnly && block.source !== 'app' ? block.source : undefined
  const lastDay = shanghai(Date.parse(block.end) - 1).slice(0, 10)
  const calendar = source === 'feishu' ? '飞书' : '谷歌'
  return <Dialog side title={titleOf(block)} onClose={close}>
    <dl className="form-facts">
      <dt>时间</dt>
      <dd>{block.allDay ? <>
        <span>全天</span>　{dayName(dayOf(block.start))}
        {dayOf(block.start) !== lastDay && ' 至 ' + dayName(lastDay)}
      </> : dayOf(block.start) === dayOf(block.end) ? slotText(block)
        : dayName(dayOf(block.start)) + ' ' + time(block.start) + ' 至 ' + dayName(dayOf(block.end)) + ' ' + time(block.end)}</dd>
      {source && <><dt>来源</dt><dd>{calendarNames[source]}</dd></>}
    </dl>
    {!block.busyOnly && (source ? <>
      <p className="form-lock"><Icon name="lock" />这是{calendar}里的日程，这里只能看。要改时间或参会人，请到{calendar}日历。</p>
      {block.url && <a className="btn" href={block.url} target="_blank" rel="noopener">
        {source === 'feishu' ? '在飞书中修改' : '在谷歌日历中修改'}
      </a>}
    </> : <p className="meta"><Icon name="lock" /> 只有{block.owner.name}可以修改这段安排。</p>)}
    <CloseFooter close={close} />
  </Dialog>
}

function EditBlock({ block: opened, close }: { block: VisibleBlock, close: () => void }) {
  const [block, setBlock] = useState(opened)
  const notify = useContext(Notify)
  // A checkbox writes immediately. Refresh its status and version without replacing the draft.
  function refreshStatus() {
    const day = dayOf(block.start)
    void request('GET /api/blocks', { query: { from: day, to: day } }).then(({ items }) => {
      const updated = items.find(b => b.id === block.id)
      if (updated && editable(updated) && updated.version === block.version + 1 && updated.status !== block.status &&
          block.start === updated.start && block.end === updated.end && block.title === updated.title && block.visibility === updated.visibility) {
        setBlock(updated)
      }
    }).catch(() => notify('没有读到最新的完成状态，请重新打开这段安排。'))
  }
  useEffect(() => {
    // Dialog intercepts dirty navigation before this listener, including “继续编辑”.
    window.addEventListener('hashchange', close)
    return () => window.removeEventListener('hashchange', close)
  }, [close])
  const [value, setValue] = useState(() => initialTime(block))
  const [visibility, setVisibility] = useState(block.visibility)
  const lookup = useLinked([block])
  const cancel = useStatus(close)
  const move = useMove()
  const linked = block.task ?? block.goal
  const selected = selection(value)
  const moved = selected && !unchangedTime(block, value)
  return <FormEditor title={titleOf(block)} submit={linked ? '保存时间' : '保存安排'} onClose={close}
    busy={cancel.busy} feedback={cancel.feedback}
    deleteLabel="删除安排" deletePrompt={'「' + titleOf(block) + '」会从日历里删除。'}
    onDelete={linked ? undefined : save => save('DELETE /api/blocks/:id', {
      params: { id: block.id }, query: { version: block.version },
    }, '安排已删除')}
    onSave={(form, save) => {
      const fields = { ...!linked && { title: String(form.get('title')).trim() }, visibility }
      if (moved) return move(block, selected, save, fields)
      return save('PATCH /api/blocks/:id', { params: { id: block.id },
        body: { ...fields, version: block.version } }, '安排已更新')
    }}>
    <div className="form-linked">
      <Notify value={(text, undo) => {
        notify(text, undo)
        if (undo) refreshStatus()
      }}>
        <DoneCheck target={block} lookup={lookup} />
      </Notify>
      {linked ? <a className="who" href={(block.task ? '#tasks/' : '#goals/') + linked.ref}>
        {block.task ? '任务' : '目标'} · {linked.title}<Icon name="right" />
      </a> : <strong>{block.status === 'done' ? '已完成' : '还没完成'}</strong>}
    </div>
    {!linked && <TitleField label="安排名称" value={titleOf(block)} />}
    <TimeLimits block={block} />
    <ScheduleFields value={value} onChange={setValue} initial={block} block={block} editing
      dueDate={linked && lookup[linked.id]?.dueDate} />
    <FormVisibility value={visibility} onChange={setVisibility}
      project={block.visibility === 'project' || !!(linked && lookup[linked.id]?.project)} />
    {block.sync === 'pending' && <Status kind="note">待同步到飞书</Status>}
    {block.sync === 'synced' && <Status kind="good">已同步到飞书</Status>}
    {block.sync === 'failed' && <SyncFailure />}
    {linked && <SaveButton className="btn text danger form-delete" busy={cancel.busy} busyText="正在取消"
      onClick={() => cancel.abandon(block)}>取消排期</SaveButton>}
  </FormEditor>
}

function PlanTime({ item, slot, close }: Omit<Appointment, 'block'> & { close: () => void }) {
  const me = useMe()
  const notify = useContext(Notify)
  const [value, setValue] = useState(() => initialTime(slot, item && 'bucket' in item ? 60 : 30))
  const [visibility, setVisibility] = useState<Visibility>(item?.visibility ?? 'managers')
  const selected = selection(value)
  return <FormEditor title={item ? '排时间' : '新建安排'} onClose={close}
    submit={item ? selected ? withDate('排到', slotText(selected)) : '保存时间' : '保存安排'}
    onSave={(form, save) => {
      if (!selected) return
      const fields = item ? link(item) : { title: String(form.get('title')).trim() }
      return save('POST /api/blocks', { body: { ...fields, ...selected, visibility } }, undefined,
        answer => notify(scheduled(item ? '已排到' : '安排已建好，排在', selected, answer)))
    }}>
    {item ? <div><strong>{item.title}</strong><div><DueStatus item={item} /></div></div>
      : <TitleField label="安排名称" />}
    <ScheduleFields value={value} onChange={setValue} initial={slot} dueDate={item?.dueDate} />
    {item ? me.calendar.status === 'write' && <p className="meta">会写进飞书日历，截止日期不变。</p> :
      <details className="form-more">
        <summary>更多设置 <span className="meta">谁能看到</span></summary>
        <FormVisibility value={visibility} onChange={setVisibility} />
      </details>}
  </FormEditor>
}

export function ScheduleDialog({ item, block, slot, close }: Appointment & { close: () => void }) {
  const draft = useContext(Draft)
  if (!item && !block && !draft) return <Create type="block" slot={slot} close={close} />
  if (!block) return <PlanTime item={item} slot={slot} close={close} />
  return editable(block) ? <EditBlock block={block} close={close} /> : <BlockFacts block={block} close={close} />
}

export function ScheduleButton({ item, slot, label = '排时间', className = 'btn text', withTitle }:
  { item?: Work, slot?: FreeSlot, label?: string, className?: string, withTitle?: boolean }) {
  const [draft, setDraft] = useState<Appointment>()
  const { save, busy, feedback } = useWrite()
  const notify = useContext(Notify)
  const close = () => setDraft(undefined)
  return <>
    <SaveButton className={className} busy={busy} busyText="正在排期"
      aria-label={withTitle && item && !busy ? label + '：' + item.title : undefined} onClick={() => item && slot
      ? save('POST /api/blocks', { body: { ...slot, ...link(item) } }, undefined,
        answer => notify(scheduled('已排到', slot, answer)))
      : setDraft({ item, slot })}>{label}</SaveButton>
    {feedback}
    {draft && <ScheduleDialog {...draft} close={close} />}
  </>
}

export function BlockButton({ block }: { block: Block }) {
  const [draft, setDraft] = useState<Block>()
  return <>
    <button type="button" className="who" onClick={() => setDraft(block)}>{titleOf(block)}</button>
    {draft && <ScheduleDialog block={draft} close={() => setDraft(undefined)} />}
  </>
}
