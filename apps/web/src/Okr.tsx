import { useContext, useState } from 'react'
import type { KeyResult, Objective } from '@ospa/contract'
import { refresh, request, useLoad } from './api'
import { dateLabel, period, shanghai, time, today } from './dates'
import { Icon } from './icons'
import {
  CheckinForm, confidence, ObjectiveForm, OkrButton, PeriodPicker, ResultForm, statuses, visibilityText,
} from './OkrForm'
import { DueStatus } from './status'
import { Dialog, Empty, Load, Notify, SaveButton, Segments, Status, useMe, useNow, useWrite } from './ui'
import { GoalTabs, MoreRows, PageTitle, SectionHead } from './Work'
import { GoalButton, TaskButton } from './WorkForm'

function cycleLabel(cycle: string) {
  const year = Number(cycle.slice(0, 4))
  const quarter = Number(cycle.slice(5))
  const now = Date.parse(today())
  const start = Date.UTC(year, quarter ? (quarter - 1) * 3 : 0)
  const end = Date.UTC(year, quarter ? quarter * 3 : 12)
  const label = quarter ? '第 ' + quarter + ' 季度' : year + ' 年度'
  if (now < start) return label + '，还有 ' + (start - now) / 86400000 + ' 天开始'
  if (now >= end) return label + '，已结束'
  return label + '，还剩 ' + (end - now) / 86400000 + ' 天'
}

function daysSinceUpdate(result: KeyResult, now: number) {
  return Math.floor((now - Date.parse(result.lastCheckinAt ?? result.createdAt)) / 86400000)
}

function conclusion(items: Objective[], now: number) {
  if (!items.some(o => o.status !== 'dropped')) return '这个周期还没有 OKR'
  const active = items.filter(o => o.status === 'active')
  if (!active.length) return '这个周期的目标都完成了'
  const results = active.flatMap(o => o.keyResults)
  if (!results.length) return '还没有关键结果'
  const off = results.filter(k => k.confidence === 'off_track').length
  const risk = results.filter(k => k.confidence === 'at_risk').length
  const stale = results.map(k => daysSinceUpdate(k, now)).filter(days => days >= 14)
  return [
    off && off + ' 项已偏离',
    risk && risk + ' 项有风险',
    stale.length === 1 ? '1 项 ' + stale[0] + ' 天没更新' : stale.length && stale.length + ' 项超过 14 天没更新',
  ].filter(Boolean).join('，') || '关键结果都正常'
}

function ResultDetail({ result, edit }: { result: KeyResult, edit: () => void }) {
  const me = useMe()
  const [limit, setLimit] = useState(100)
  const [showAll, setShowAll] = useState(false)
  const goals = useLoad('GET /api/goals', { query: { keyResult: result.id, owner: 'all', status: 'all' } })
  const tasks = useLoad('GET /api/tasks', { query: { keyResult: result.id, assignee: 'all', status: 'all' } })
  const checkins = useLoad('GET /api/key-results/:id/checkins', { params: { id: result.id }, query: {} })
  const linked = [...(goals.data?.items ?? []), ...(tasks.data?.items ?? [])]
  const records = checkins.data?.items.slice().sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
  return <div className="goals-details">
    <header className="sh">
      <b>{result.ref} · 关联的目标和任务</b>
      {result.canEdit && <div className="actions">
        <button className="btn text" aria-label={'编辑关键结果：' + result.title} onClick={edit}>编辑关键结果</button>
      </div>}
    </header>
    <Load state={goals} what="目标" />
    <Load state={tasks} what="任务" />
    {goals.data && tasks.data && !linked.length &&
      <p className="meta">还没有关联项，可以在目标或任务中选择这项关键结果。</p>}
    <ul className="goals-list">{linked.slice(0, limit).map(item => {
      const person = 'bucket' in item ? item.owner : item.assignee
      return <li className="li" key={item.id}>
        <div className="bd">
          <div className="t">{'bucket' in item ? <GoalButton goal={item} /> : <TaskButton task={item} />}</div>
          <div className="m">
            <span>{'bucket' in item ? '目标' : '任务'}</span>
            <span>{person.id === me.id ? '你' : person.name}负责</span>
            {'bucket' in item && item.tasks.total > 0 && <span>任务 {item.tasks.done}/{item.tasks.total}</span>}
            <DueStatus item={item} />
            {item.status === 'done' && <Status kind="good">已完成</Status>}
            {item.status === 'cancelled' && <span>已放弃</span>}
          </div>
        </div>
      </li>
    })}</ul>
    <MoreRows total={linked.length} limit={limit} setLimit={setLimit} />
    <b>更新记录</b>
    <Load state={checkins} what="更新记录" />
    {records?.length === 0 && <p className="meta">还没有更新记录。</p>}
    <ul className="goals-list">{records?.slice(0, showAll ? undefined : 10).map(c => <li className="li" key={c.id}>
      <div className="bd">
        <div className="m">
          <time dateTime={c.createdAt}>{shanghai(c.createdAt).slice(0, 10)} {time(c.createdAt)}</time>
          <span>{c.person.id === me.id ? '你' : c.person.name}</span>
          <span>{confidence[c.confidence]}</span>
          {c.value !== null && <b>{result.metric === 'done' ? (c.value ? '已完成' : '还没完成') : c.value + result.unit}</b>}
        </div>
        {c.note && <p>{c.note}</p>}
      </div>
    </li>)}</ul>
    {records && records.length > 10 && !showAll && <button className="btn text" aria-label={'看全部：' + result.title}
      onClick={() => setShowAll(true)}>看全部</button>}
  </div>
}

function Reminder({ result, days }: { result: KeyResult, days: number }) {
  const [open, setOpen] = useState(false)
  const [status, setStatus] = useState('')
  const text = result.owner.name + '，关键结果「' + result.title + '」已有 ' + days + ' 天没更新，请更新一下进展和信心。'
  return <>
    <button className="btn text" aria-label={'提醒：' + result.title} onClick={() => { setStatus(''); setOpen(true) }}>提醒</button>
    {open && <Dialog title="提醒负责人" onClose={() => setOpen(false)}>
      <p>复制这段话，发给{result.owner.name}。</p>
      <textarea readOnly aria-label="提醒内容" value={text} onFocus={e => e.currentTarget.select()} />
      <div className="actions">
        <button className="btn primary" disabled={status === '复制中…'} onClick={async () => {
          setStatus('复制中…')
          try {
            await navigator.clipboard.writeText(text)
            setStatus('已复制，可以粘贴到飞书。')
          } catch {
            setStatus('无法自动复制，请选中上面的内容手动复制。')
          }
        }}>复制提醒</button>
        <span role="status">{status}</span>
      </div>
    </Dialog>}
  </>
}

const tones = { on_track: 'good', at_risk: 'warn', off_track: 'bad' } as const

function ResultValue({ result: k }: { result: KeyResult }) {
  if (k.metric === 'tasks') return <>
    <span>{k.tasks.total ? k.tasks.done + ' / ' + k.tasks.total + ' 件' : '还没有关联任务'}</span>
    <span>按关联任务算</span>
  </>
  if (k.metric === 'done') return <><span>{k.progress ? '已完成' : '还没完成'}</span><span>按是否完成算</span></>
  const unit = k.unit ? ' ' + k.unit : ''
  return <>
    <span>{k.startValue > k.targetValue
      ? '现在 ' + k.currentValue + unit + '，目标 ' + k.targetValue + unit
      : k.currentValue + ' / ' + k.targetValue + unit}</span>
    <span>按数字算</span>
  </>
}

function ResultRow({ result: k, objective, now }: { result: KeyResult, objective: Objective, now: number }) {
  const me = useMe()
  const [expanded, setExpanded] = useState(false)
  const [editing, setEditing] = useState<KeyResult>()
  const [checkin, setCheckin] = useState<KeyResult>()
  const days = daysSinceUpdate(k, now)
  const percent = Math.round(k.progress * 100)
  const toggle = expanded ? '收起' : '查看'
  return <li className="li goals-result">
    <div className="bd">
      <div className="t">
        <button className="who" title="查看关联项和更新记录" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {k.title} <Icon name={expanded ? 'down' : 'right'} />
        </button>
      </div>
      <div className="m">
        <ResultValue result={k} />
        {k.owner.id !== objective.owner.id && <span>{k.owner.id === me.id ? '你' : k.owner.name}负责</span>}
        {k.dueDate && <span>{dateLabel(k.dueDate)}截止</span>}
        {!k.lastCheckinAt && k.confidence === 'on_track'
          ? <Status kind="note">还没有更新过</Status>
          : <Status kind={tones[k.confidence]}>{confidence[k.confidence]}</Status>}
        {objective.status === 'active' && days >= 14 && <>
          <Status kind="warn">{days} 天没更新</Status>
          {me.id !== k.owner.id && <Reminder result={k} days={days} />}
        </>}
      </div>
    </div>
    {(k.metric !== 'tasks' || k.tasks.total > 0) && <div className="goals-progress meta">
      <div className="pg" role="progressbar" aria-label={k.title} aria-valuenow={percent}>
        <i style={{ width: percent + '%' }} />
      </div>
      <span>{percent}%</span>
    </div>}
    {k.canEdit ? <button className="btn" aria-label={'更新：' + k.title} onClick={() => setCheckin(k)}>更新</button>
      : <button className="btn" aria-label={toggle + '：' + k.title} aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}>{toggle}</button>}
    {expanded && <ResultDetail result={k} edit={() => setEditing(k)} />}
    {editing && <ResultForm initial={editing} objective={objective} close={() => setEditing(undefined)} />}
    {checkin && <CheckinForm result={checkin} visibility={objective.visibility} close={() => setCheckin(undefined)} />}
  </li>
}

function ObjectiveCard({ objective: o, compact, limit, now }: {
  objective: Objective, compact: boolean, limit: number, now: number
}) {
  const me = useMe()
  const [editing, setEditing] = useState<Objective>()
  const [adding, setAdding] = useState(false)
  const Heading = compact ? 'h3' : 'h2'
  return <li className="panel goals-objective">
    <header className="sh">
      <Heading>{o.title}</Heading>
      <span className="n meta">{o.progress === null ? '还没有关键结果' : '完成 ' + Math.round(o.progress * 100) + '%'}</span>
      {o.canEdit && <div className="actions">
        <button className="btn text small" aria-label={'加关键结果：' + o.title} onClick={() => setAdding(true)}>加关键结果</button>
        <button className="btn text small" aria-label={'编辑 OKR：' + o.title} onClick={() => setEditing(o)}>编辑 OKR</button>
      </div>}
    </header>
    <p className="meta actions">
      <span>{o.owner.id === me.id ? '你' : o.owner.name}负责</span>
      <span>{visibilityText[o.visibility]}</span>
      {o.parent && <span>对齐「{o.parent.title}」</span>}
      {o.status === 'done' && <Status kind="good">{statuses[o.status]}</Status>}
    </p>
    {o.note && <p>{o.note}</p>}
    <ul className="goals-list">{o.keyResults.slice(0, limit).map(k => <ResultRow key={k.id} result={k} objective={o} now={now} />)}</ul>
    {adding && <ResultForm objective={o} close={() => setAdding(false)} />}
    {editing && <ObjectiveForm initial={editing} cycle={editing.period} close={() => setEditing(undefined)} />}
  </li>
}

function DroppedRow({ objective }: { objective: Objective }) {
  const { save, busy, feedback } = useWrite()
  const notify = useContext(Notify)
  function restore() {
    const params = { id: objective.id }
    void save('PATCH /api/objectives/:id', { params, body: { version: objective.version, status: 'active' } }, undefined, saved => {
      const key = crypto.randomUUID()
      notify('已恢复「' + saved.title + '」', async () => {
        await request('PATCH /api/objectives/:id', { params, body: { version: saved.version, status: 'dropped' } }, undefined, key)
        refresh()
      })
    })
  }
  return <li className="li">
    <div className="bd"><div className="t">{objective.title}</div>{feedback}</div>
    {objective.canEdit && <SaveButton className="btn" busy={busy} aria-label={busy ? undefined : '恢复：' + objective.title}
      onClick={restore}>恢复</SaveButton>}
  </li>
}

function Objectives({ items, compact, now }: { items: Objective[], compact: boolean, now: number }) {
  const [limit, setLimit] = useState(100)
  const [droppedLimit, setDroppedLimit] = useState(100)
  const dropped = items.filter(o => o.status === 'dropped')
  // 一张卡片可能有很多关键结果，按行限制渲染数量。还未添加结果的卡片也占一行。
  let rows = 0
  const cards = items.filter(o => o.status !== 'dropped').map(o => {
    const remaining = limit - rows
    rows += Math.max(1, o.keyResults.length)
    return remaining > 0 && <ObjectiveCard key={o.id} objective={o} compact={compact} limit={remaining} now={now} />
  })
  return <div className="stack">
    {rows > 0 && <ul className="stack goals-objectives">{cards}</ul>}
    <MoreRows total={rows} limit={limit} setLimit={setLimit} />
    {dropped.length > 0 && <details className="panel">
      <summary>已放弃 {dropped.length}</summary>
      <ul className="goals-list">{dropped.slice(0, droppedLimit).map(o => <DroppedRow key={o.id} objective={o} />)}</ul>
      <MoreRows total={dropped.length} limit={droppedLimit} setLimit={setDroppedLimit} />
    </details>}
  </div>
}

export function Okr({ owner }: { owner?: string, id?: string }) {
  const me = useMe()
  const now = useNow()
  const [cycle, setCycle] = useState(period(today()))
  const [view, setView] = useState('公司')
  const list = useLoad('GET /api/objectives', { query: { period: cycle, owner: owner ?? (view === '我的' ? me.id : 'all') } })
  const items = list.data?.items.filter(o => owner ? o.status === 'active' : view !== '公司' || o.visibility === 'org') ?? []
  const empty = list.data && !list.error && !items.length
  const filtered = view === '我的' || (view === '公司' && !!list.data?.items.length)
  const emptyCycle = empty && !filtered
  return <section className={owner ? 'goals-page panel goals-compact' : 'goals-page'}>
    {owner ? <SectionHead title="OKR" count={items.length || undefined} /> : <>
      <PageTitle name="OKR" state={list} conclusion={conclusion(items, now)}
        line={<>季度或年度要达到的结果，14 天没更新会提醒。<span>{cycleLabel(cycle)}</span></>} />
      <GoalTabs current="okr" />
    </>}
    <div className="actions goals-filters">
      <PeriodPicker value={cycle} onChange={setCycle} />
      {!owner && <Segments options={['公司', '我的', '全部']} value={view} onChange={setView} />}
      {!owner && <div className={emptyCycle ? 'goals-okr-create meta empty' : 'goals-okr-create'}>
        {emptyCycle && <>
          <b>这个周期还没有 OKR</b>
          <p>写下这段时间最想达到的结果，再定怎么算完成。</p>
        </>}
        <OkrButton cycle={cycle} onSaved={(newCycle, visibility, person) => {
          setCycle(newCycle)
          if ((view === '公司' && visibility !== 'org') || (view === '我的' && person !== me.id)) setView('全部')
        }} />
      </div>}
    </div>
    {owner && <p className="meta">只列出你有权限看到的内容。</p>}
    <Load state={list} what="OKR" />
    {empty && owner && <Empty>没有你能看到的没做完的 OKR</Empty>}
    {empty && !owner && filtered && <Empty>
      <b>没有符合条件的 OKR</b>
      <button className="btn" onClick={() => setView('全部')}>看全部</button>
    </Empty>}
    {items.length > 0 && <Objectives key={cycle + (owner ?? view)} items={items} compact={!!owner} now={now} />}
  </section>
}
