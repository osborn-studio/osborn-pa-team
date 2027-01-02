import { useState } from 'react'
import {
  Confidence, Metric, ObjectiveStatus,
  type KeyResult, type Objective, type Visibility,
} from '@ospa/contract'
import { useLoad } from './api'
import { period, today } from './dates'
import { Editor, Load, PersonPicker, useMe, VisibilityPicker } from './ui'

export const visibilityText = { private: '仅自己可见', managers: '上级可见', org: '全公司可见', project: '项目可见' }
export const statuses = { active: '进行中', done: '已完成', dropped: '已放弃' }
export const confidence = { on_track: '进展正常', at_risk: '有风险', off_track: '已偏离' }
export const metrics = { number: '数字', done: '是否完成', tasks: '按任务自动计算' }

export function PeriodPicker({ value, onChange }: { value: string, onChange: (value: string) => void }) {
  const year = Number(value.slice(0, 4))
  return <select className="btn" aria-label="OKR 周期" value={value} onChange={e => onChange(e.target.value)}>
    {[year - 2, year - 1, year, year + 1, year + 2].map(y => <optgroup key={y} label={String(y)}>
      <option value={y}>{y} 全年</option>
      {[1, 2, 3, 4].map(q => <option key={q} value={y + 'Q' + q}>{y} Q{q}</option>)}
    </optgroup>)}
  </select>
}

type OnSaved = (cycle: string, visibility: Visibility, owner: string) => void

export function ObjectiveForm({ initial, cycle, close, onSaved }: {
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

export function ResultForm({ objective, initial, close }: { objective: Objective, initial?: KeyResult, close: () => void }) {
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

export function CheckinForm({ result, visibility, close }: { result: KeyResult, visibility: Visibility, close: () => void }) {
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
