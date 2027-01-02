import { useState } from 'react'
import {
  Confidence, Metric, ObjectiveStatus,
  type KeyResult, type Link, type Objective, type Visibility,
} from '@ospa/contract'
import { useLoad } from './api'
import { Choice, CloseFooter, Create, DateField, FormEditor, FormVisibility, TitleField, useCreated } from './Create'
import { period, today } from './dates'
import { Dialog, Load, PersonPicker, useMe } from './ui'

export const visibilityText = { private: '仅自己可见', managers: '上级可见', org: '全公司可见', project: '项目成员可见' }
export const statuses = { active: '进行中', done: '已完成', dropped: '已放弃' }
export const confidence = { on_track: '正常', at_risk: '有风险', off_track: '已偏离' }
export const metrics = { number: '按数字', done: '是否完成', tasks: '按关联任务' }

function periodLabel(cycle: string) {
  return cycle.includes('Q') ? cycle.replace('Q', ' 年第 ') + ' 季度' : cycle + ' 全年'
}

export function PeriodPicker({ value, onChange, field }: { value: string, onChange: (value: string) => void, field?: boolean }) {
  const year = Number(value.slice(0, 4))
  return <select className={field ? undefined : 'btn'} aria-label="OKR 周期" value={value} onChange={e => onChange(e.target.value)}>
    {[year - 2, year - 1, year, year + 1, year + 2].map(y => <optgroup key={y} label={String(y)}>
      <option value={y}>{y} 全年</option>
      {[1, 2, 3, 4].map(q => <option key={q} value={y + 'Q' + q}>{periodLabel(y + 'Q' + q)}</option>)}
    </optgroup>)}
  </select>
}

function ResultFields({ initial, optional }: { initial?: KeyResult, optional?: boolean }) {
  const [title, setTitle] = useState(initial?.title ?? '')
  const [metric, setMetric] = useState<Metric>(initial?.metric ?? 'number')
  const [start, setStart] = useState(String(initial?.startValue ?? 0))
  const [target, setTarget] = useState(String(initial?.targetValue ?? ''))
  const [unit, setUnit] = useState(initial?.unit ?? '')
  const required = !optional || !!title.trim() || metric === 'number' && (start !== '0' || !!target || !!unit)
  const equal = start && target && Number(start) === Number(target)
  return <>
    <label>{optional ? '关键结果' : '关键结果名称'}
      <input name={optional ? 'resultTitle' : 'title'} required={required} maxLength={200} value={title}
        placeholder={optional ? '选填，也可以以后再加' : undefined} onChange={e => setTitle(e.target.value)} />
    </label>
    <Choice label="怎么算完成" name="metric" value={metric} onChange={value => setMetric(Metric.parse(value))}
      options={Metric.options.map(value => ({ value, label: metrics[value] }))} />
    {metric === 'number' ? <div className="form-numbers">
      <label>从<input name="startValue" type="number" step="any" value={start} required={required}
        onChange={e => setStart(e.target.value)} /></label>
      <label>到<input name="targetValue" type="number" step="any" value={target} required={required}
        ref={input => input?.setCustomValidity(equal ? '目标数要和起始值不同。' : '')}
        onChange={e => setTarget(e.target.value)} /></label>
      <label>单位<input name="unit" placeholder="例如，家" value={unit} onChange={e => setUnit(e.target.value)} /></label>
    </div> : <p className="meta">{metric === 'tasks' ? '完成度按关联的任务自动计算。' : '更新进展时选择是否完成。'}</p>}
  </>
}

function resultData(form: FormData) {
  const metric = Metric.parse(form.get('metric'))
  return {
    metric,
    ...(metric === 'number' && {
      startValue: Number(form.get('startValue')), targetValue: Number(form.get('targetValue')), unit: String(form.get('unit')),
    }),
  }
}

function Alignment({ initial }: { initial?: Objective }) {
  const [parent, setParent] = useState(initial?.parent ?? null)
  const alignment = useLoad('GET /api/objectives', { query: { owner: 'all' } })
  const choices: Link[] = alignment.data?.items.filter(o => o.id !== initial?.id).flatMap(o => [o, ...o.keyResults]) ?? []
  for (const item of [initial?.parent, parent]) {
    if (item && !choices.some(c => c.id === item.id)) choices.unshift(item)
  }
  const options = choices.map(item => ({ value: item.id, label: item.ref + ' · ' + item.title }))
  return <>
    <Choice asSelect label="对齐上级目标或关键结果" name="parentId" value={parent?.id ?? ''}
      options={[{ value: '', label: '不对齐' }, ...options]}
      onChange={id => setParent(choices.find(item => item.id === id) ?? null)} />
    <Load state={alignment} what="上级目标和关键结果" />
  </>
}

type OnSaved = (cycle: string, visibility: Visibility, owner: string) => void

export function ObjectiveForm({ initial, cycle, close, onSaved }: {
  initial?: Objective, cycle: string, close: () => void, onSaved?: OnSaved
}) {
  const me = useMe()
  const created = useCreated()
  const [owner, setOwner] = useState(initial?.owner ?? me)
  const [visibility, setVisibility] = useState<Visibility>(initial?.visibility ?? 'org')
  const [value, setValue] = useState(cycle)
  if (initial && !initial.canEdit) return <Dialog side existing title={initial.title} onClose={close}>
    <dl className="form-facts">
      <dt>负责人</dt><dd>{owner.id === me.id ? '你' : owner.name}</dd>
      <dt>周期</dt><dd>{periodLabel(initial.period)}</dd>
      <dt>状态</dt><dd>{statuses[initial.status]}</dd>
      {initial.parent && <><dt>对齐</dt><dd>{initial.parent.title}</dd></>}
      {!!initial.keyResults.length && <><dt>关键结果</dt>
        <dd><ul>{initial.keyResults.map(kr => <li key={kr.id}>{kr.title}</li>)}</ul></dd></>}
      {initial.note && <><dt>备注</dt><dd>{initial.note}</dd></>}
    </dl>
    <p className="meta">如需修改，请联系负责人。</p>
    <CloseFooter close={close} />
  </Dialog>
  return <FormEditor existing={!!initial} title={initial ? '编辑 OKR' : '新建 OKR'} onClose={close} submit="保存 OKR"
    deleteLabel="删除 OKR"
    onDelete={initial && (save => save('DELETE /api/objectives/:id', {
      params: { id: initial.id }, query: { version: initial.version },
    }, 'OKR 已删除'))}
    deletePrompt="所有关键结果会一起删除，已关联的目标和任务会保留。"
    onSave={(form, save) => {
      const parent = String(form.get('parentId') ?? '')
      const body = {
        title: String(form.get('title')), note: String(form.get('note')), period: value,
        ownerId: owner.id, visibility,
        // A hidden parent is returned as null. Do not detach it on an unrelated edit.
        parentId: parent === (initial?.parent?.id ?? '') ? undefined : parent || null,
      }
      if (initial) return save('PATCH /api/objectives/:id', {
        params: { id: initial.id }, body: { ...body, status: ObjectiveStatus.parse(form.get('status')), version: initial.version },
      }, 'OKR 已保存')
      const title = String(form.get('resultTitle')).trim()
      const keyResults = title ? [{ title, ...resultData(form) }] : undefined
      return save('POST /api/objectives', { body: { ...body, keyResults } }, undefined, answer => {
        onSaved?.(value, visibility, owner.id)
        created('okr', answer.ref)
      })
    }}>
    <TitleField label="目标名称" value={initial?.title} />
    <label>周期<PeriodPicker field value={value} onChange={setValue} /></label>
    {!initial && <ResultFields optional />}
    <details className="form-more">
      <summary>更多设置 <span className="meta">负责人、对齐、谁能看到、备注{initial && '、状态'}</span></summary>
      <div className="fields">
        {me.role === 'manager' && visibility !== 'private'
          ? <PersonPicker name="ownerId" value={owner.id} label="负责人" onChange={(_, person) => setOwner(person)} />
          : <p>负责人　{owner.id === me.id ? '你' : owner.name}</p>}
        <Alignment initial={initial} />
        <FormVisibility value={visibility} onChange={setVisibility} person={owner} project={initial?.visibility === 'project'}
          privateAllowed={owner.id === me.id && !initial?.keyResults.some(kr => kr.owner.id !== owner.id)} />
        <label>备注<textarea name="note" maxLength={10000} defaultValue={initial?.note} /></label>
        {initial && <Choice label="状态" name="status" defaultValue={initial.status}
          options={ObjectiveStatus.options.map(value => ({ value, label: statuses[value] }))} />}
      </div>
    </details>
  </FormEditor>
}

export function OkrButton({ objective, label, className, cycle = period(today()), onSaved }: {
  objective?: Objective, label?: string, className?: string, cycle?: string, onSaved?: OnSaved
}) {
  const [draft, setDraft] = useState<Objective | null>()
  const close = () => setDraft(undefined)
  return <>
    <button type="button" className={className ?? (objective ? 'who' : 'btn primary')}
      onClick={() => setDraft(objective ?? null)}>{label ?? objective?.title ?? '新建 OKR'}</button>
    {draft === null ? <Create type="okr" cycle={cycle} close={close} onSaved={onSaved} />
      : draft && <ObjectiveForm initial={draft} cycle={draft.period} close={close} onSaved={onSaved} />}
  </>
}

export function ResultForm({ objective, initial, close }: { objective: Objective, initial?: KeyResult, close: () => void }) {
  const [owner, setOwner] = useState(initial?.owner.id ?? objective.owner.id)
  return <FormEditor existing={!!initial} title={initial ? '编辑关键结果' : '添加关键结果'} onClose={close} submit="保存关键结果"
    deleteLabel="删除关键结果"
    deletePrompt="已关联的目标和任务会保留。"
    onDelete={initial && (save => save('DELETE /api/key-results/:id', {
      params: { id: initial.id }, query: { version: initial.version },
    }, '关键结果已删除'))}
    onSave={(form, save) => {
      const body = {
        title: String(form.get('title')), ownerId: owner, ...resultData(form), dueDate: String(form.get('dueDate')) || null,
      }
      if (initial) return save('PATCH /api/key-results/:id', {
        params: { id: initial.id }, body: { ...body, version: initial.version },
      }, '关键结果已保存')
      return save('POST /api/objectives/:id/key-results', { params: { id: objective.id }, body }, '关键结果已添加')
    }}>
    <ResultFields initial={initial} />
    <span className="meta">与「{objective.title}」的可见范围相同，{visibilityText[objective.visibility]}。</span>
    <details className="form-more">
      <summary>更多设置 <span className="meta">负责人、截止日期</span></summary>
      <div className="pair">
        {objective.visibility === 'private'
          ? <span>负责人为 {objective.owner.name}</span>
          : <PersonPicker name="ownerId" label="负责人" value={owner} onChange={setOwner} />}
        <DateField label="截止日期" name="dueDate" defaultValue={initial?.dueDate ?? ''} />
      </div>
    </details>
  </FormEditor>
}

export function CheckinForm({ result, visibility, close }: { result: KeyResult, visibility: Visibility, close: () => void }) {
  return <FormEditor title="更新关键结果" onClose={close} submit="保存进展"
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
    {result.metric === 'done' && <Choice label="完成情况" name="value" defaultValue={String(result.progress)}
      options={[{ value: '0', label: '未完成' }, { value: '1', label: '已完成' }]} />}
    {result.metric === 'tasks' && <span>已完成 {result.tasks.done} / {result.tasks.total} 项任务，进度自动计算。</span>}
    <Choice label="信心" name="confidence" defaultValue={result.confidence}
      options={Confidence.options.map(value => ({ value, label: confidence[value] }))} />
    <label>进展说明<textarea name="note" maxLength={10000} /></label>
    <span className="meta">与 OKR 的可见范围相同，{visibilityText[visibility]}。</span>
  </FormEditor>
}
