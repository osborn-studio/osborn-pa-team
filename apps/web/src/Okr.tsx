import { useState } from 'react'
import {
  Confidence, Metric, ObjectiveStatus,
  type KeyResult, type Objective, type Visibility,
} from '@ospa/contract'
import { useLoad } from './api'
import { dateLabel, period, shanghai, today } from './dates'
import { Icon } from './icons'
import { Dialog, Editor, Empty, Load, PersonPicker, Segments, Status, useMe, VisibilityPicker } from './ui'
import { GoalButton, TaskButton } from './Work'

const visibilityText = { private: '仅自己可见', managers: '上级可见', org: '全公司可见', project: '项目可见' }
const statuses = { active: '进行中', done: '已完成', dropped: '已放弃' }
const confidence = { on_track: '进展正常', at_risk: '有风险', off_track: '已偏离' }
const metrics = { number: '数字', done: '是否完成', tasks: '按任务自动计算' }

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

function PeriodPicker({ value, onChange }: { value: string, onChange: (value: string) => void }) {
  const year = Number(value.slice(0, 4))
  return <select className="btn" aria-label="OKR 周期" value={value} onChange={e => onChange(e.target.value)}>
    {[year - 2, year - 1, year, year + 1, year + 2].map(y => <optgroup key={y} label={String(y)}>
      <option value={y}>{y} 全年</option>
      {[1, 2, 3, 4].map(q => <option key={q} value={y + 'Q' + q}>{y} Q{q}</option>)}
    </optgroup>)}
  </select>
}

type OnSaved = (cycle: string, visibility: Visibility, owner: string) => void

function ObjectiveForm({ initial, cycle, close, onSaved }: {
  initial?: Objective, cycle: string, close: () => void, onSaved?: OnSaved
}) {
  const me = useMe()
  const [owner, setOwner] = useState(initial?.owner ?? me)
  const [visibility, setVisibility] = useState<Visibility>(initial?.visibility ?? 'org')
  const [value, setValue] = useState(cycle)
  const [parent, setParent] = useState(initial?.parent?.id ?? '')
  const alignment = useLoad('GET /api/objectives', { query: { owner: 'all' } })
  const choices = alignment.data?.items.filter(o => o.id !== initial?.id).flatMap(o => [o, ...o.keyResults]) ?? []
  const current = initial?.parent
  return <Editor title={initial ? '编辑 OKR' : '新建 OKR'} onClose={close}
    deleteLabel="删除 OKR"
    onDelete={initial && (save => save('DELETE /api/objectives/:id', {
      params: { id: initial.id }, query: { version: initial.version },
    }, 'OKR 已删除'))}
    deletePrompt="删除这个 OKR 和所有关键结果？已关联的目标和任务将保留。"
    onSave={(form, save) => {
      const body = {
        title: String(form.get('title')), note: String(form.get('note')), period: value,
        ownerId: owner.id, visibility,
        // A hidden parent is returned as null. Do not detach it on an unrelated edit.
        parentId: parent === (current?.id ?? '') ? undefined : parent || null,
      }
      if (initial) return save('PATCH /api/objectives/:id', {
        params: { id: initial.id }, body: { ...body, status: ObjectiveStatus.parse(form.get('status')), version: initial.version },
      }, 'OKR 已保存')
      return save('POST /api/objectives', { body }, 'OKR 已创建，可以添加关键结果了', () => onSaved?.(value, visibility, owner.id))
    }}>
    <label>目标名称<input name="title" required maxLength={200} defaultValue={initial?.title} /></label>
    <div className="pair">
      <label>周期<PeriodPicker value={value} onChange={setValue} /></label>
      {me.role === 'manager' && visibility !== 'private' &&
        <PersonPicker name="ownerId" value={owner.id} label="负责人" onChange={(_, person) => setOwner(person)} />}
      {initial && <label>状态<select name="status" defaultValue={initial.status}>
        {ObjectiveStatus.options.map(s => <option key={s} value={s}>{statuses[s]}</option>)}
      </select></label>}
    </div>
    <label>对齐上级目标或关键结果<select value={parent} onChange={e => setParent(e.target.value)}>
      <option value="">不对齐</option>
      {current && !choices.some(c => c.id === current.id) && <option value={current.id}>{current.title}</option>}
      {choices.map(item => <option key={item.id} value={item.id}>{item.ref} · {item.title}</option>)}
    </select></label>
    <Load state={alignment} what="上级目标和关键结果" />
    <label>备注<textarea name="note" maxLength={10000} defaultValue={initial?.note} /></label>
    <VisibilityPicker value={visibility} onChange={setVisibility} person={owner} project={initial?.visibility === 'project'}
      privateAllowed={owner.id === me.id && !initial?.keyResults.some(kr => kr.owner.id !== owner.id)} />
  </Editor>
}

export function OkrButton({ cycle = period(today()), onSaved }: { cycle?: string, onSaved?: OnSaved }) {
  const [open, setOpen] = useState(false)
  return <>
    <button className="btn primary" onClick={() => setOpen(true)}>新建 OKR</button>
    {open && <ObjectiveForm cycle={cycle} close={() => setOpen(false)} onSaved={onSaved} />}
  </>
}

function ResultForm({ objective, initial, close }: { objective: Objective, initial?: KeyResult, close: () => void }) {
  const [owner, setOwner] = useState(initial?.owner.id ?? objective.owner.id)
  const [metric, setMetric] = useState<Metric>(initial?.metric ?? 'number')
  return <Editor title={initial ? '编辑关键结果' : '添加关键结果'} onClose={close}
    deleteLabel="删除关键结果"
    onDelete={initial && (save => save('DELETE /api/key-results/:id', {
      params: { id: initial.id }, query: { version: initial.version },
    }, '关键结果已删除'))}
    onSave={(form, save) => {
      const body = {
        title: String(form.get('title')), ownerId: owner, metric, dueDate: String(form.get('dueDate')) || null,
        ...(metric === 'number' && {
          startValue: Number(form.get('startValue')), targetValue: Number(form.get('targetValue')), unit: String(form.get('unit')),
        }),
      }
      if (initial) return save('PATCH /api/key-results/:id', {
        params: { id: initial.id }, body: { ...body, version: initial.version },
      }, '关键结果已保存')
      return save('POST /api/objectives/:id/key-results', { params: { id: objective.id }, body }, '关键结果已添加')
    }}>
    <span className="meta">与「{objective.title}」的可见范围相同，{visibilityText[objective.visibility]}。</span>
    <label>关键结果名称<input name="title" required maxLength={200} defaultValue={initial?.title} /></label>
    <label>衡量方式<select value={metric} onChange={e => setMetric(Metric.parse(e.target.value))}>
      {Metric.options.map(m => <option key={m} value={m}>{metrics[m]}</option>)}
    </select></label>
    {metric === 'number' && <div className="pair">
      <label>起始值<input name="startValue" type="number" step="any" defaultValue={initial?.startValue ?? 0} required /></label>
      <label>目标值<input name="targetValue" type="number" step="any" defaultValue={initial?.targetValue} required /></label>
      <label>单位<input name="unit" placeholder="例如，家" defaultValue={initial?.unit} /></label>
    </div>}
    <div className="pair">
      {objective.visibility === 'private'
        ? <span>负责人为 {objective.owner.name}</span>
        : <PersonPicker name="ownerId" label="负责人" value={owner} onChange={setOwner} />}
      <label>截止日期<input type="date" name="dueDate" defaultValue={initial?.dueDate ?? ''} /></label>
    </div>
  </Editor>
}

function CheckinForm({ result, visibility, close }: { result: KeyResult, visibility: Visibility, close: () => void }) {
  return <Editor title="更新关键结果" onClose={close} submit="保存进展"
    onSave={(form, save) => save('POST /api/key-results/:id/checkins', {
      params: { id: result.id },
      body: {
        ...(result.metric !== 'tasks' && { value: Number(form.get('value')) }),
        confidence: Confidence.parse(form.get('confidence')), note: String(form.get('note')),
      },
    }, '进展已更新')}>
    <b>{result.title}</b>
    {result.metric === 'number' && <label>当前值（目标 {result.targetValue} {result.unit}）
      <input type="number" name="value" required step="any" defaultValue={result.currentValue} /></label>}
    {result.metric === 'done' && <label>完成情况<select name="value" defaultValue={result.progress}>
      <option value="0">未完成</option><option value="1">已完成</option>
    </select></label>}
    {result.metric === 'tasks' && <span>已完成 {result.tasks.done} / {result.tasks.total} 项任务，进度自动计算。</span>}
    <label>信心<select name="confidence" defaultValue={result.confidence}>
      {Confidence.options.map(c => <option key={c} value={c}>{confidence[c]}</option>)}
    </select></label>
    <label>进展说明<textarea name="note" maxLength={10000} /></label>
    <span className="meta">与 OKR 的可见范围相同，{visibilityText[visibility]}。</span>
  </Editor>
}

function ResultDetail({ result, edit }: { result: KeyResult, edit: () => void }) {
  const goals = useLoad('GET /api/goals', { query: { keyResult: result.id, owner: 'all', status: 'all' } })
  const tasks = useLoad('GET /api/tasks', { query: { keyResult: result.id, assignee: 'all', status: 'all' } })
  const checkins = useLoad('GET /api/key-results/:id/checkins', { params: { id: result.id }, query: {} })
  return <ul className="kids">
    <li><b>{result.ref} · 关联的目标和任务</b>{result.canEdit && <button className="btn text" onClick={edit}>编辑关键结果</button>}
      <Load state={goals} what="目标" /><Load state={tasks} what="任务" /></li>
    {goals.data?.items.length === 0 && tasks.data?.items.length === 0 &&
      <li className="meta">还没有关联项，可在目标或任务中选择这项关键结果。</li>}
    {goals.data?.items.map(g => <li key={g.id}><GoalButton goal={g} /><span className="meta">目标 · {g.owner.name} · {g.tasks.done}/{g.tasks.total} 任务</span></li>)}
    {tasks.data?.items.map(t => <li key={t.id}><TaskButton task={t} /><span className="meta">任务 · {t.assignee.name} · {t.status === 'done' ? '已完成' : dateLabel(t.dueDate)}</span></li>)}
    <li><b>更新记录</b><Load state={checkins} what="更新记录" />
      {checkins.data?.items.length === 0 && <span className="meta">还没有更新记录。</span>}</li>
    {checkins.data?.items.map(c => <li key={c.id}>
      <span className="meta">{shanghai(c.createdAt).replace('T', ' ')} · {c.person.name} · {confidence[c.confidence]}</span>
      {c.value !== null && <b>{result.metric === 'done' ? (c.value ? '已完成' : '未完成') : c.value + result.unit}</b>}{c.note}
    </li>)}
  </ul>
}

function Reminder({ result, days }: { result: KeyResult, days: number }) {
  const [open, setOpen] = useState(false)
  const [status, setStatus] = useState('')
  const text = result.owner.name + '，关键结果「' + result.title + '」已有 ' + days + ' 天没更新，请更新一下进展和信心。'
  return <>
    <button className="btn text" onClick={() => { setStatus(''); setOpen(true) }}>提醒</button>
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

function ResultRow({ result, objective }: { result: KeyResult, objective: Objective }) {
  const me = useMe()
  const [expanded, setExpanded] = useState(false)
  const [editing, setEditing] = useState<KeyResult>()
  const [checkin, setCheckin] = useState<KeyResult>()
  const days = Math.floor((Date.now() - Date.parse(result.lastCheckinAt ?? result.createdAt)) / 86400000)
  const risk = result.confidence !== 'on_track'
  return <>
    <div className="kr">
      <div>
        <button className="who" title="查看关联项和更新记录" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {result.title} <Icon name={expanded ? 'down' : 'right'} />
        </button>
        <div className="meta">{result.owner.name}{result.dueDate && ' · ' + dateLabel(result.dueDate) + '截止'}
          {result.metric === 'tasks' && ' · 按任务自动计算'}
          {days >= 14 && <Status kind="note">{days} 天没更新</Status>}
          {days >= 14 && me.id !== result.owner.id && <Reminder result={result} days={days} />}</div>
      </div>
      <div><span className="num">{result.metric === 'tasks' ? result.tasks.done + ' / ' + result.tasks.total + ' 任务'
        : result.metric === 'done' ? (result.progress ? <Status kind="good">已完成</Status> : '未完成')
          : result.currentValue + (result.startValue > result.targetValue ? ' → ' : ' / ') + result.targetValue + ' ' + result.unit}</span>
        <div className={risk ? 'bar risk' : 'bar'} role="progressbar" aria-label={result.title}
          aria-valuenow={Math.round(result.progress * 100)}><i style={{ width: result.progress * 100 + '%' }} /></div>
      </div>
      <Status kind={risk ? 'bad' : 'good'}>{confidence[result.confidence]}</Status>
      {result.canEdit ? <button className="btn" onClick={() => setCheckin(result)}>更新</button>
        : <button className="btn" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? '收起' : '查看'}</button>}
    </div>
    {expanded && <ResultDetail result={result} edit={() => setEditing(result)} />}
    {editing && <ResultForm initial={editing} objective={objective} close={() => setEditing(undefined)} />}
    {checkin && <CheckinForm result={checkin} visibility={objective.visibility} close={() => setCheckin(undefined)} />}
  </>
}

function ObjectiveCard({ objective: o, compact }: { objective: Objective, compact: boolean }) {
  const [editing, setEditing] = useState<Objective>()
  const [adding, setAdding] = useState(false)
  return <article className={compact ? 'panel okr compact' : 'panel okr'}>
    <header>
      <div><strong>{o.title}</strong>
        <span className="meta">{o.owner.name}负责 · {visibilityText[o.visibility]}
          {o.parent && ' · 对齐「' + o.parent.title + '」'}{o.status !== 'active' &&
            <Status kind={o.status === 'done' ? 'good' : 'note'}>{statuses[o.status]}</Status>}</span>
        {o.note && <p>{o.note}</p>}
        {o.canEdit && <div className="actions">
          <button className="btn text" onClick={() => setAdding(true)}>添加关键结果</button>
          <button className="btn text" onClick={() => setEditing(o)}>编辑 OKR</button>
        </div>}
      </div>
      <span className="pct">{o.progress === null ? '没有记录' : Math.round(o.progress * 100) + '%'}</span>
    </header>
    {o.keyResults.map(result => <ResultRow key={result.id} result={result} objective={o} />)}
    {adding && <ResultForm objective={o} close={() => setAdding(false)} />}
    {editing && <ObjectiveForm initial={editing} cycle={editing.period} close={() => setEditing(undefined)} />}
  </article>
}

export function Okr({ owner }: { owner?: string }) {
  const me = useMe()
  const [cycle, setCycle] = useState(period(today()))
  const [view, setView] = useState('公司')
  const list = useLoad('GET /api/objectives', { query: { period: cycle, owner: owner ?? (view === '我的' ? me.id : 'all') } })
  const items = list.data?.items.filter(o => owner || view !== '公司' || o.visibility === 'org')
  return <section>
    <header>
      {owner ? <h3>OKR</h3> : <h2>OKR</h2>}
      {!owner && <p>{cycleLabel(cycle)}</p>}
      <div className="end">
        {!owner && <Segments options={['公司', '我的', '全部']} value={view} onChange={setView} />}
        <PeriodPicker value={cycle} onChange={setCycle} />
        {!owner && <OkrButton cycle={cycle} onSaved={(newCycle, visibility, person) => {
          setCycle(newCycle)
          if ((view === '公司' && visibility !== 'org') || (view === '我的' && person !== me.id)) setView('全部')
        }} />}
      </div>
    </header>
    <Load state={list} what="OKR" />
    {items?.length === 0 && <Empty>{owner ? '这个周期暂无可见的 OKR，可切换周期查看。' : '这个周期暂无符合条件的 OKR。点「新建 OKR」写下目标，再添加关键结果。'}</Empty>}
    <div className="stack">{items?.map(o => <ObjectiveCard key={o.id} objective={o} compact={!!owner} />)}</div>
  </section>
}
