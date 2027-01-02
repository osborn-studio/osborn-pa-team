import { useContext, useEffect, useRef, useState } from 'react'
import type { Block, Task, TeamRow } from '@ospa/contract'
import { refresh, request, RequestError, useLoad } from './api'
import { Calendar } from './Calendar'
import { addDays, hours, monday, monthDay, period, range, shanghai, today, weekday } from './dates'
import { isDone } from './done'
import { Icon } from './icons'
import { dayLimit, weekLimit } from './limits'
import { Okr } from './Okr'
import { titleOf } from './Schedule'
import { DueStatus, dueText } from './status'
import { Chips, Dialog, Empty, Load, Notify, SaveButton, Segments, Status, useMe, useNotice, useNow, useWrite } from './ui'
import { Goals, Tasks } from './Work'
import { TaskButton } from './WorkForm'

const spans = ['今天', '本周', '本月'] as const
type Span = typeof spans[number]
const nameOf = (row: TeamRow, me: string) => row.member.id === me ? '你' : row.member.name
const isFree = (minutes: number, limit: number) => minutes > 0 && minutes <= limit / 2

function dates(span: Span, date: string) {
  const from = span === '本月' ? date.slice(0, 8) + '01' : span === '本周' ? monday(date) : date
  const to = span === '本月' ? addDays(addDays(from, 32).slice(0, 8) + '01', -1)
    : span === '本周' ? addDays(from, 6) : date
  return { from, to, period: period(date) }
}

function headline(rows: TeamRow[], span: Span, limit: number, me: string) {
  if (span === '本月') {
    const total = rows.reduce((sum, row) => sum + row.busyMinutes, 0)
    return total ? '本月一共排了 ' + hours(total) : '本月没有安排记录'
  }
  const over = rows.filter(r => r.busyMinutes > limit)
  const free = rows.filter(r => isFree(r.busyMinutes, limit)).at(-1)
  const amount = over.length === 1 ? over[0]!.busyMinutes - limit : limit
  const who = over.length > 2 ? over.length + ' 个人' : over.map(r => nameOf(r, me)).join('、')
  const main = over.length ? who + span + (over.length === 2 ? '都超出 ' : '超出 ') + hours(amount)
    : span + '没有人超出 ' + hours(limit)
  return main + (free ? '，' + nameOf(free, me) + '最有空' : '')
}

function capacity(minutes: number, limit = weekLimit) {
  if (!minutes) return '没有安排记录'
  if (minutes > limit) return '超出 ' + hours(minutes - limit)
  if (minutes === limit) return '已排满'
  return (isFree(minutes, limit) ? '有空，' : '') + '还能排 ' + hours(limit - minutes)
}

function LoadBar({ minutes, limit, max, label }: { minutes: number, limit: number, max: number, label: string }) {
  const percent = (n: number) => n / max * 100 + '%'
  const used = hours(minutes)
  const number = limit ? used.replace(/ 小时$/, '') : used
  return <div className="team-load">
    <span className="meta"><b>{number}</b>{!!limit && ' / ' + hours(limit)}</span>
    {!!limit && <span role="img" className="team-bar"
      aria-label={label + '已排 ' + used + '，' + capacity(minutes, limit) + '，上限 ' + hours(limit)}>
      <i className="team-used" style={{ width: percent(Math.min(minutes, limit)) }} />
      {minutes !== limit && <i className={minutes > limit ? 'team-extra' : 'team-rest'}
        style={{ width: percent(Math.abs(minutes - limit)) }} />}
      <i className="team-mark" style={{ left: percent(limit) }} />
    </span>}
  </div>
}

function Facts({ row, limited, span }: { row: TeamRow, limited: boolean, span: Span }) {
  const { tasks, okr } = row
  const counts = []
  if (!limited || tasks.open) counts.push('未完成 ' + tasks.open + ' 件')
  if (!limited || tasks.done) counts.push(span + '完成 ' + tasks.done + ' 件')
  return <div className="team-facts meta">
    {tasks.overdue ? <Status kind="bad">{tasks.overdue} 件逾期</Status>
      : <span>{limited ? '逾期：没有权限查看全部' : '没有逾期'}</span>}
    {counts.length > 0 && <span>{limited && '能看到'}{counts.join('，')}</span>}
    {okr.keyResults ? <div>
      <span>关键结果{okr.progress !== null && ' ' + Math.round(okr.progress * 100) + '%'}</span>
      {okr.atRisk > 0 && <Status kind="warn">{okr.atRisk} 项有风险或已偏离</Status>}
      {okr.stale > 0 && <Status kind="note">{okr.stale} 项两周没更新</Status>}
      {!okr.atRisk && !okr.stale && <Status kind="good">正常</Status>}
    </div> : <span>{limited ? '没有可以看到的关键结果' : '没有关键结果'}</span>}
  </div>
}

function PersonRow({ row, rows, span, limit, date }: {
  row: TeamRow, rows: TeamRow[], span: Span, limit: number, date: string
}) {
  const me = useMe()
  const [open, setOpen] = useState(false)
  const { member, busyMinutes: minutes } = row
  const own = member.id === me.id
  const { name } = member
  const over = limit > 0 && minutes > limit
  const share = me.role === 'manager' && !own && over && span === '本周'
  const close = () => setOpen(false)
  return <li className={'team-row' + (over ? ' team-over' : '')}>
    <div className="team-person">
      <span className="team-avatar" aria-hidden="true">{Array.from(name)[0]}</span>
      <div>
        <h2><a href={'#team/' + member.id}>{name}</a></h2>
        {over ? <Status kind="bad">{capacity(minutes, limit)}</Status>
          : limit > 0 && minutes > 0 && <span className={isFree(minutes, limit) ? 'team-free' : 'meta'}>{capacity(minutes, limit)}</span>}
      </div>
    </div>
    {minutes ? <LoadBar minutes={minutes} limit={limit} max={Math.max(limit * 1.2, rows[0]!.busyMinutes)}
      label={name + span} /> : <span className="meta">没有安排记录</span>}
    <Facts row={row} limited={me.role === 'member' && !own} span={span} />
    <button type="button" className={'btn small' + (share ? ' primary' : '')}
      onClick={() => setOpen(true)}>{share ? '分担任务' : '看安排'}</button>
    {open && (share ? <Share row={row} rows={rows} close={close} />
      : <Dialog side title={nameOf(row, me.id) + '的本周安排'} onClose={close}>
        {span === '本周' ? <Schedule row={row} date={date} /> : <ThisWeek id={member.id} date={date} />}
      </Dialog>)}
  </li>
}

function ManualCopy({ text, close }: { text: string, close: () => void }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { ref.current?.select() }, [])
  return <Dialog title="没能自动复制，请手动选中" onClose={close}>
    <textarea aria-label="提醒内容" ref={ref} value={text} readOnly rows={5} />
    <footer className="actions"><button type="button" className="btn primary" onClick={close}>复制好了</button></footer>
  </Dialog>
}

function openTasks(tasks: Task[], row: TeamRow) {
  return tasks.filter(t => t.assignee.id === row.member.id && !isDone(t) && t.status !== 'cancelled')
    .sort((a, b) => (a.dueDate ?? '9999-12-31').localeCompare(b.dueDate ?? '9999-12-31'))
}

function overdue(tasks: Task[]) {
  const now = today()
  return tasks.filter(task => task.dueDate && task.dueDate < now)
}

function Reminder({ row, late, short }: { row: TeamRow, late: Task[], short?: boolean }) {
  const [manual, setManual] = useState('')
  const [busy, setBusy] = useState(false)
  const notify = useContext(Notify)
  // 原生对话框打开时，页面上的提示在遮罩后面。
  const panel = useNotice()
  const { member, busyMinutes } = row
  async function copy() {
    const facts = []
    if (busyMinutes > weekLimit) facts.push('这周排了 ' + hours(busyMinutes))
    if (late.length) {
      const titles = late.slice(0, 3).map(t => '「' + t.title + '」').join('、')
      facts.push(titles + (late.length > 3 ? '等 ' + late.length + ' 件' : '') + '已经逾期')
    }
    const text = member.name + '，' + facts.join('，') + '。看看哪件可以先放一放，或者告诉我需要谁帮忙。'
    setBusy(true)
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([navigator.clipboard.writeText(text), new Promise((_, reject) => {
        timer = setTimeout(reject, 800)
      })])
      const publish = short ? notify : panel.notify
      publish('提醒已复制，可以粘贴到飞书')
    } catch {
      setManual(text)
    } finally {
      clearTimeout(timer)
      setBusy(false)
    }
  }
  return <>
    <SaveButton className={short ? 'btn' : 'btn text team-copy'} busy={busy} busyText="正在复制" onClick={copy}>
      <Icon name="copy" />{short ? '复制提醒' : '复制一段提醒发给' + member.name}
    </SaveButton>
    {manual && <ManualCopy text={manual} close={() => setManual('')} />}
    {panel.toast}
  </>
}

function Overdue({ row, short }: { row: TeamRow, short?: boolean }) {
  const state = useLoad('GET /api/tasks', { query: { assignee: row.member.id, due: 'overdue' } })
  if (!state.data || state.error) return <Load state={state} what="逾期任务" />
  const tasks = overdue(openTasks(state.data.items, row))
  if (short) return tasks.length || row.busyMinutes > weekLimit ? <Reminder row={row} late={tasks} short /> : null
  return tasks.length ? <section>
    <h3>逾期任务 {tasks.length}</h3>
    <ul>{tasks.map(task => <li key={task.id} className="li">
      <div className="bd"><TaskButton task={task} /><div className="m"><DueStatus item={task} /></div></div>
    </li>)}</ul>
    <Reminder row={row} late={tasks} />
  </section> : null
}

function Day({ date, blocks, weekend }: { date: string, blocks: Block[], weekend: boolean }) {
  const midnight = Date.parse(date + 'T00:00:00+08:00')
  const next = midnight + 86_400_000
  const entries = blocks.filter(b => b.status !== 'cancelled' && Date.parse(b.start) < next && Date.parse(b.end) > midnight)
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
  if (!entries.length && weekend) return null
  // 与服务端一样，先求区间并集，再把总时长折成整分钟。
  let until = midnight
  let total = 0
  const items = entries.map(block => {
    const start = Math.max(midnight, Date.parse(block.start))
    const end = Math.min(next, Date.parse(block.end))
    let label = '全天'
    if (!block.allDay) {
      total += Math.max(0, end - Math.max(until, start))
      until = Math.max(until, end)
      label = range(new Date(start).toISOString(), new Date(end).toISOString())
      if (end === next) label = label.replace('–00:00', '–24:00')
    }
    return <li key={block.id}><span>{label}</span><span>{titleOf(block)}</span></li>
  })
  const minutes = Math.floor(total / 60_000)
  return <section className="team-day">
    <header className="sh">
      <h3>{weekday(date)}，{monthDay(date)}</h3>
      {minutes > dayLimit ? <Status kind="bad">{hours(minutes)}，超过 {hours(dayLimit)}</Status>
        : minutes > 0 && <span className="meta">{hours(minutes)}</span>}
    </header>
    {items.length ? <ul className="meta">{items}</ul> : <p className="meta">没有安排</p>}
  </section>
}

function weekText(row: TeamRow, panel = false) {
  if (!row.busyMinutes) return panel ? '没有安排记录。' : '本周没有安排记录。'
  return (panel ? '已排 ' : '本周 ') + hours(row.busyMinutes) + '，' + capacity(row.busyMinutes) + '。'
}

function ThisWeek({ id, date }: { id: string, date: string }) {
  const state = useLoad('GET /api/team', { query: dates('本周', date) })
  if (!state.data || state.error) return <Load state={state} what="本周时长" />
  const row = state.data.members.find(r => r.member.id === id)
  return row ? <Schedule row={row} date={date} /> : <p>找不到这位同事</p>
}

function Schedule({ row, date }: { row: TeamRow, date: string }) {
  const me = useMe()
  const own = me.id === row.member.id
  const manager = me.role === 'manager'
  const { from, to } = dates('本周', date)
  const blocks = useLoad('GET /api/blocks', { query: { user: row.member.id, from, to } })
  const name = nameOf(row, me.id)
  const entries = blocks.error ? undefined : blocks.data?.items
  return <>
    <p>{weekText(row, true)}</p>
    {!own && <p className="note team-lock">
      <Icon name="lock" /><span>没有给你看内容的安排只显示「忙碌」。{!manager && '你是成员，只能看，不能改' + name + '的安排。'}</span>
    </p>}
    <Load state={blocks} what="本周安排" />
    {entries && Array.from({ length: 7 }, (_, i) =>
      <Day key={i} date={addDays(from, i)} blocks={entries} weekend={i >= 5} />)}
    {manager && !own && <Overdue row={row} />}
    <footer className="actions">
      {own ? <a href="#cal" className="btn primary">去排期</a> : <>
        <a href={'#team/' + row.member.id}>看全部日程、任务和目标</a>
        {manager && <TaskButton assignee={row.member} label={'给' + name + '指派任务'} />}
      </>}
    </footer>
  </>
}

function TaskChoices({ tasks, selected, choose }: { tasks: Task[], selected?: Task, choose: (id: string) => void }) {
  const [expanded, setExpanded] = useState(false)
  return <section className="team-choose">
    <h3 className="chip-label">改派哪一件</h3>
    <ul aria-label="改派哪一件">
      {(expanded ? tasks : tasks.slice(0, 5)).map(t => <li key={t.id}>
        <label className="team-task">
          <input type="radio" name="task" value={t.id} checked={selected?.id === t.id} onChange={() => choose(t.id)}
            aria-label={[t.title, dueText(t)].filter(Boolean).join('，')} />
          <span>{t.title}<span className="meta"><DueStatus item={t} /></span></span>
        </label>
      </li>)}
    </ul>
    {!expanded && tasks.length > 5 && <button type="button" className="btn text"
      onClick={() => setExpanded(true)}>显示其余 {tasks.length - 5} 件</button>}
  </section>
}

function Recipients({ people, full, selected, choose }: {
  people: TeamRow[], full: boolean, selected?: string, choose: (id: string) => void
}) {
  const me = useMe()
  if (!people.length) return <p>没有其他在用的成员可以接手。</p>
  const options = people.map(r => ({
    value: r.member.id, label: nameOf(r, me.id) + '，' + (r.busyMinutes && r.busyMinutes < weekLimit
      ? '空余 ' + hours(weekLimit - r.busyMinutes) : capacity(r.busyMinutes)),
  }))
  if (!full && options.length <= 5) return <Chips label="交给谁" options={options} value={selected} onChange={choose} />
  return <div>
    {full && <p className="meta">本周没有查到有空余时间的同事，可以从所有其他成员中选择。</p>}
    <label>交给谁<select value={selected ?? ''} onChange={e => choose(e.target.value)}>
      {!selected && <option value="">请选择负责人</option>}
      {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select></label>
  </div>
}

function Share({ row, rows, close }: { row: TeamRow, rows: TeamRow[], close: () => void }) {
  const me = useMe()
  const form = useRef<HTMLFormElement>(null)
  const { save, busy, feedback } = useWrite(close, form)
  const notify = useContext(Notify)
  const [taskId, setTaskId] = useState<string | null>()
  const [person, setPerson] = useState<{ id?: string, name: string }>()
  const state = useLoad('GET /api/tasks', { query: { assignee: row.member.id } })
  const open = state.data && !state.error ? openTasks(state.data.items, row) : undefined
  const editable = open?.filter(t => t.canEdit) ?? []
  const task = editable.find(t => t.id === taskId)
  const others = rows.filter(r => r.member.active && r.member.id !== row.member.id)
    .sort((a, b) => (a.busyMinutes || Infinity) - (b.busyMinutes || Infinity))
  const room = others.filter(r => r.busyMinutes < weekLimit)
  const full = !room[0]?.busyMinutes
  const choices = full ? others : room
  const target = choices.find(r => r.member.id === person?.id)
  const name = target ? nameOf(target, me.id) : ''
  // 只在第一次展示时预选。失效后清除编号，候选恢复也要等本人重新选择。
  if (taskId === undefined && editable[0]) {
    setTaskId(editable[0].id)
    if (!full) setPerson(choices[0]?.member)
  }
  if (open && taskId && !task) setTaskId(null)
  if (person?.id && !target) setPerson({ name: person.name })

  function confirm() {
    if (busy || !task || !target) return
    const params = { id: task.id }
    const body = { version: task.version, assigneeId: target.member.id }
    void save('PATCH /api/tasks/:id', { params, body }, undefined, (answer, replaced) => {
      const assigneeId = replaced && 'assignee' in replaced ? replaced.assignee.id : task.assignee.id
      const key = crypto.randomUUID()
      notify('「' + answer.title + '」已交给' + name, async () => {
        try {
          await request('PATCH /api/tasks/:id', { params, body: { assigneeId, version: answer.version } }, undefined, key)
        } catch (e) {
          const current = e instanceof RequestError && e.detail.code === 'conflict' && e.detail.current
          if (!current || current.id !== task.id || !('assignee' in current) || current.assignee.id !== assigneeId) throw e
        }
        refresh()
      })
    })
  }
  return <Dialog side title={'分担' + row.member.name + '的任务'} onClose={close} busy={busy}>
    <form ref={form} onSubmit={event => { event.preventDefault(); confirm() }}>
      <fieldset className="fields" disabled={busy}>
        <p className="meta">{weekText(row)}</p>
        <Load state={state} what="可改派的任务" />
        {open && <>
          {taskId === null && <p role="alert">这件任务已不能改派，请重新选择。</p>}
          {person && !target && <p role="alert">{person.name}现在不能选了，请重新选择</p>}
          {editable.length ? <>
            <TaskChoices tasks={editable} selected={task} choose={setTaskId} />
            <Recipients people={choices} full={full} selected={target?.member.id}
              choose={id => setPerson(choices.find(r => r.member.id === id)?.member)} />
            {task && target && <div>
              {/* useWrite 从表单的选项里读取冲突对照表中的人名。 */}
              <datalist><option value={target.member.id}>{name}</option></datalist>
              <table className="chg team-change" aria-label="改派前后">
                <thead><tr><th scope="col">字段</th><th scope="col">现在</th><th scope="col">之后</th></tr></thead>
                <tbody><tr>
                  <th scope="row">负责人</th><td>{row.member.name}</td><td>{name}</td>
                </tr></tbody>
              </table>
              <div className="meta team-keep">
                <p>只改「{task.title}」。截止日期、备注和关联不变。</p>
                {task.nextBlockAt && <p>{row.member.name}已经排好的时间不会自动取消，要自己改。</p>}
              </div>
            </div>}
          </> : <Empty><b>没有可以改派的任务</b>可以发提醒，请对方自己调整安排。</Empty>}
          <Reminder row={row} late={overdue(open)} />
        </>}
      </fieldset>
      <footer>
        {feedback}
        <div className="actions">
          <button type="button" className="btn" disabled={busy} onClick={close}>取消</button>
          {taskId !== undefined && <SaveButton type="submit" className="btn primary" busy={busy}
            disabled={!task || !target}>确认改派</SaveButton>}
        </div>
      </footer>
    </form>
  </Dialog>
}

function Colleague({ row, rows }: { row: TeamRow, rows: TeamRow[] }) {
  const me = useMe()
  const [sharing, setSharing] = useState(false)
  const { member } = row
  const over = row.busyMinutes > weekLimit
  const canManage = me.role === 'manager' && member.id !== me.id
  return <>
    <header className="team-head">
      <div><h1>{member.name}</h1><p>{weekText(row)}</p></div>
      {canManage && <div className="end">
        <TaskButton assignee={member} label="指派任务" className={over ? 'btn' : 'btn primary'} />
        {row.tasks.overdue ? <Overdue row={row} short /> : over && <Reminder row={row} late={[]} short />}
        {over && <button type="button" className="btn primary" onClick={() => setSharing(true)}>分担任务</button>}
      </div>}
    </header>
    <div className="two detail">
      <Calendar user={member.id} />
      <div className="stack">
        <Tasks assignee={member.id} />
        <Goals owner={member.id} />
        <Okr owner={member.id} />
      </div>
    </div>
    {sharing && canManage && over && <Share row={row} rows={rows} close={() => setSharing(false)} />}
  </>
}

export function Team({ id }: { id?: string }) {
  const me = useMe()
  const [selected, setSelected] = useState<Span>('本周')
  const span = id ? '本周' : selected
  const date = shanghai(useNow()).slice(0, 10)
  const limit = span === '本周' ? weekLimit : span === '今天' ? dayLimit : 0
  const team = useLoad('GET /api/team', { query: dates(span, date) })
  const rows = team.error ? undefined : team.data?.members.slice().sort((a, b) => b.busyMinutes - a.busyMinutes)
  const row = rows?.find(r => r.member.id === id)
  if (id) return <>
    <a className="team-back" href="#team"><Icon name="left" />团队</a>
    <Load state={team} what="团队数据" />
    {rows && (row ? <Colleague key={id} row={row} rows={rows} /> : <h1>找不到这位同事</h1>)}
  </>
  // 不要加 id="team"，否则关闭侧栏回到 #team 时，浏览器会移走按钮焦点。
  return <section>
    <header className="team-head">
      <div>
        <h1>{rows?.length ? headline(rows, span, limit, me.id) : '团队'}</h1>
        <p>{!!limit && '按每人' + (span === '今天' ? '一天' : '每周') + ' ' + hours(limit) + '算。'}
          {me.role === 'member' && '你是成员，只能看忙闲，不能改同事的安排。'}</p>
      </div>
      <div className="end"><Segments options={spans} value={span} onChange={setSelected} /></div>
    </header>
    <Load state={team} what="团队数据" />
    {rows && (rows.length === 0 ? <Empty>还没有在用的成员。请联系公司负责人确认成员状态。</Empty> : <>
      <ul aria-label="团队忙闲" className="panel team-list">
        {rows.map(r => <PersonRow key={r.member.id} row={r} rows={rows} span={span} limit={limit} date={date} />)}
      </ul>
      <p className="meta">同事设为仅自己可见的安排只计入时长，内容显示为「忙碌」。仅自己可见的任务和目标不计入数量。</p>
    </>)}
  </section>
}
