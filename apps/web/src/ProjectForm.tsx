import { useId, useState } from 'react'
import {
  Attention, Lifecycle, Quadrant, Sentiment, Tier,
  type Person, type Project, type Stakeholder, type Visibility,
} from '@ospa/contract'
import { useLoad } from './api'
import { Choice, CloseFooter, Create, DateField, FormEditor, FormVisibility, TitleField, useCreated } from './Create'
import { addDays, dateLabel, dayName, quadrants, today } from './dates'
import { Icon } from './icons'
import { Chips, Dialog, Load, PersonPicker, useMe } from './ui'

export const lifecycle = { not_started: '未开始', active: '进行中', done: '已完成', cancelled: '已取消' }
export const attention = { active: '重点推进', watch: '持续关注', parked: '暂缓', archived: '已归档' }
export const attitudes = { supportive: '支持', neutral: '中立', blocked: '有阻力' }
export const audience = {
  private: '仅项目负责人可见', managers: '项目参与人和公司负责人可见',
  project: '项目参与人和公司负责人可见', org: '全公司可见',
}

function nextMonth(day: string) {
  const date = new Date(day)
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 2, 0))
  last.setUTCDate(Math.min(last.getUTCDate(), date.getUTCDate()))
  return last.toISOString().slice(0, 10)
}

function ReviewDate({ initial }: { initial?: string | null }) {
  const [day] = useState(today)
  const options = [
    { value: addDays(day, 7), label: '一周后' }, { value: addDays(day, 14), label: '两周后' },
    { value: nextMonth(day), label: '一个月后' }, { value: '', label: '先不定' }, { value: 'custom', label: '选择日期' },
  ]
  const [choice, setChoice] = useState(initial && !options.some(o => o.value === initial) ? 'custom'
    : initial === null ? '' : initial)
  const [custom, setCustom] = useState(initial ?? '')
  return <>
    <Chips label="下次复盘" value={choice} onChange={setChoice} options={options} />
    {choice === 'custom'
      ? <DateField label="下次复盘日期" name="nextReview" required value={custom} onChange={setCustom} />
      : choice !== undefined && <input type="hidden" name="nextReview" value={choice} />}
    {choice && choice !== 'custom' && <span className="meta">{dayName(choice)}在「今日」提醒你复盘。</span>}
  </>
}

export function ReviewButton({ project, withTitle }: { project: Project, withTitle?: boolean }) {
  const [open, setOpen] = useState(false)
  if (!project.canEdit) return null
  return <>
    <button type="button" className="btn" aria-label={withTitle ? '写复盘：' + project.title : undefined}
      onClick={() => setOpen(true)}>写复盘</button>
    {open && <FormEditor title="写复盘" submit="保存复盘" onClose={() => setOpen(false)}
      onSave={(form, save) => save('POST /api/projects/:id/reviews', {
        params: { id: project.id },
        body: {
          conclusion: String(form.get('conclusion')),
          nextReview: form.has('nextReview') ? String(form.get('nextReview')) || null : undefined,
        },
      }, '复盘已保存')}>
      <b>{project.title}</b>
      <label>复盘结论<textarea name="conclusion" required maxLength={10000} placeholder="有什么进展？下一步做什么？" /></label>
      <ReviewDate initial={project.reviewCadenceDays ? undefined
        : project.nextReview && project.nextReview > today() ? project.nextReview : null} />
      {project.reviewCadenceDays && <span className="meta">不选日期时，按 {project.reviewCadenceDays} 天的周期安排。</span>}
      <span className="meta">复盘和项目的可见范围相同，{audience[project.visibility]}。</span>
    </FormEditor>}
  </>
}

function Members({ owner, selected, setSelected, visibility }: {
  owner: Person, selected: Person[], setSelected: (people: Person[]) => void,
  visibility: Visibility,
}) {
  const me = useMe()
  const privateHint = useId()
  const members = useLoad('GET /api/members')
  const people = members.data?.items.filter(m => m.active && m.id !== owner.id) ?? []
  const locked = visibility === 'private'
  const name = (person: Person) => person.id === me.id ? '你' : person.name
  const included = (person: Person) => selected.some(m => m.id === person.id)
  const remove = (person: Person) => setSelected(selected.filter(m => m.id !== person.id))
  const small = people.length <= 5
  return <>
    <Load state={members} what="成员名单" />
    {small ? <div role="group" aria-label="参与人">
      <div className="chip-label">参与人</div>
      <div className="chips">
        {people.map(person => <button type="button" className="chip" key={person.id} aria-pressed={included(person)}
          data-dirty disabled={locked} aria-describedby={locked ? privateHint : undefined}
          onClick={() => included(person) ? remove(person) : setSelected([...selected, person])}>
          {included(person) && <Icon name="good" />}{name(person)}
        </button>)}
        {members.data && !people.length && <span className="meta">没有其他可选成员。</span>}
      </div>
    </div> : <label>添加参与人<select value="" disabled={locked} aria-describedby={locked ? privateHint : undefined}
      onChange={e => {
        const person = people.find(m => m.id === e.target.value)
        if (person) setSelected([...selected, person])
      }}>
      <option value="">选择同事</option>
      {people.map(m => <option key={m.id} value={m.id} disabled={included(m)}>{name(m)}</option>)}
    </select></label>}
    {selected.filter(m => !small || !people.some(p => p.id === m.id)).map(m =>
      <button className="btn" type="button" data-dirty key={m.id} onClick={() => remove(m)}>移除 {name(m)}</button>)}
    {locked && <span id={privateHint} className="meta">要添加参与人，请先更改可见范围。</span>}
  </>
}

export function ProjectForm({ project, close }: { project?: Project, close: () => void }) {
  const me = useMe()
  const created = useCreated()
  const [owner, setOwner] = useState(project?.owner ?? me)
  const [selected, setSelected] = useState(project?.members ?? [])
  const [visibility, setVisibility] = useState<Visibility>(project?.visibility ?? 'project')
  const [people, setPeople] = useState<{ key: string, person?: Stakeholder }[]>(
    project?.stakeholders.map(person => ({ key: person.id, person })) ?? [])
  if (project && !project.canEdit) return <Dialog side existing title={project.title} onClose={close}>
    <dl className="form-facts">
      <dt>负责人</dt><dd>{owner.id === me.id ? '你' : owner.name}</dd>
      <dt>截止日期</dt><dd>{dateLabel(project.dueDate)}</dd>
      <dt>下次复盘</dt><dd>{dateLabel(project.nextReview)}</dd>
      <dt>状态</dt><dd>{lifecycle[project.lifecycle]}</dd>
      {!!selected.length && <><dt>参与人</dt><dd>{selected.map(m => m.id === me.id ? '你' : m.name).join('、')}</dd></>}
      {project.outcome && <><dt>预期成果</dt><dd>{project.outcome}</dd></>}
    </dl>
    <p className="meta">如需修改，请联系负责人。</p>
    <CloseFooter close={close} />
  </Dialog>
  return <FormEditor existing={!!project} title={project ? '编辑项目' : '新建项目'} onClose={close} submit="保存项目"
    deleteLabel="删除项目"
    deletePrompt="已关联的目标和任务会保留。"
    onDelete={project && (save => save('DELETE /api/projects/:id', {
      params: { id: project.id }, query: { version: project.version },
    }, '项目已删除'))}
    onSave={(form, save) => {
      const text = (name: string) => String(form.get(name) ?? '')
      const body = {
        title: text('title'), outcome: text('outcome'), ownerId: owner.id, visibility,
        memberIds: selected.map(m => m.id), dueDate: text('dueDate') || null,
        nextReview: text('nextReview') || null, reviewCadenceDays: Number(text('reviewCadenceDays')) || null,
        lifecycle: Lifecycle.parse(text('lifecycle')), attention: Attention.parse(text('attention')),
        importance: Number(text('importance')), urgency: Number(text('urgency')),
        importanceReason: text('importanceReason') || null, urgencyReason: text('urgencyReason') || null,
        pinnedQuadrant: text('pinnedQuadrant') ? Quadrant.parse(text('pinnedQuadrant')) : null,
        pinnedTier: text('pinnedTier') ? Tier.parse(text('pinnedTier')) : null,
        pinReason: text('pinReason') || null,
        stakeholders: people.map(({ key, person }) => ({
          id: person?.id, label: text(key + 'label'), influence: Number(text(key + 'influence')),
          sentiment: text(key + 'sentiment') ? Sentiment.parse(text(key + 'sentiment')) : null,
          nextTouchpoint: text(key + 'nextTouchpoint') || null,
        })),
      }
      if (project) return save('PATCH /api/projects/:id', {
        params: { id: project.id }, body: { ...body, version: project.version },
      }, '项目已保存')
      return save('POST /api/projects', { body }, undefined, answer => created('project', answer.ref))
    }}>
    <TitleField label="项目名称" value={project?.title} />
    <ReviewDate initial={project ? project.nextReview : addDays(today(), 7)} />
    <details className="form-more">
      <summary>更多设置 <span className="meta">成果、截止、成员、谁能看到、状态、优先级、相关人</span></summary>
      <div className="fields">
        <label>预期成果<textarea name="outcome" maxLength={10000} defaultValue={project?.outcome} /></label>
        <div className="pair">
          {me.role === 'manager' && visibility !== 'private'
            ? <PersonPicker name="ownerId" value={owner.id} label="负责人" onChange={(id, person) => {
              setOwner(person)
              setSelected(selected.filter(m => m.id !== id))
            }} />
            : <p>负责人　{owner.id === me.id ? '你' : owner.name}</p>}
          <DateField label="截止日期" name="dueDate" defaultValue={project?.dueDate ?? ''} />
        </div>
        <Members owner={owner} selected={selected} setSelected={setSelected} visibility={visibility} />
        <FormVisibility value={visibility} onChange={setVisibility} person={owner} project
          privateAllowed={owner.id === me.id && !selected.length}>
          {selected.length > 0 && visibility === 'managers' && '项目参与人也能查看本项目。'}
        </FormVisibility>
        <details>
          <summary>状态和复盘周期</summary>
          <div className="fields">
            <Choice name="lifecycle" label="状态" defaultValue={project?.lifecycle ?? 'active'}
              options={Lifecycle.options.map(value => ({ value, label: lifecycle[value] }))} />
            <Choice name="attention" label="关注程度" defaultValue={project?.attention ?? 'active'}
              options={Attention.options.map(value => ({ value, label: attention[value] }))} />
            <label>复盘周期（天）<input type="number" min={1} max={365} name="reviewCadenceDays" defaultValue={project?.reviewCadenceDays ?? ''} /></label>
          </div>
        </details>
        <details>
          <summary>轻重缓急和置顶</summary>
          <div className="fields">
            <div className="pair">
              <label>重要程度（0–100）<input type="number" min={0} max={100} required name="importance" defaultValue={project?.importance ?? 50} /></label>
              <label>紧急程度（0–100）<input type="number" min={0} max={100} required name="urgency" defaultValue={project?.urgency ?? 35} /></label>
              <label>为什么重要<input name="importanceReason" maxLength={10000} defaultValue={project?.importanceReason ?? ''} /></label>
              <label>为什么紧急<input name="urgencyReason" maxLength={10000} defaultValue={project?.urgencyReason ?? ''} /></label>
            </div>
            <Choice name="pinnedQuadrant" label="固定象限" defaultValue={project?.pinnedQuadrant ?? ''}
              options={[{ value: '', label: '自动计算' }, ...Quadrant.options.map(value => ({ value, label: quadrants[value] }))]} />
            <Choice name="pinnedTier" label="固定优先级" defaultValue={project?.pinnedTier ?? ''}
              options={[{ value: '', label: '自动计算' }, ...Tier.options.map(value => ({ value, label: value }))]} />
            <label>置顶理由<input name="pinReason" maxLength={10000} defaultValue={project?.pinReason ?? ''} /></label>
          </div>
        </details>
        <details>
          <summary>相关人（{people.length}）</summary>
          {people.map(({ key, person }) => <div className="panel" key={key}>
            <div className="pair">
              <label>姓名或组织<input required maxLength={200} name={key + 'label'} defaultValue={person?.label} /></label>
              <label>影响力（0–100）<input required type="number" min={0} max={100} name={key + 'influence'} defaultValue={person?.influence ?? 50} /></label>
            </div>
            <Choice label="态度" name={key + 'sentiment'} defaultValue={person?.sentiment ?? ''}
              options={[{ value: '', label: '未确定' }, ...Sentiment.options.map(value => ({ value, label: attitudes[value] }))]} />
            <DateField label="下次沟通" name={key + 'nextTouchpoint'} defaultValue={person?.nextTouchpoint ?? ''} />
            <button type="button" data-dirty className="btn text form-delete" onClick={() => setPeople(people.filter(p => p.key !== key))}>移除相关人</button>
          </div>)}
          <button className="btn" type="button" data-dirty onClick={() => setPeople([...people, { key: crypto.randomUUID() }])}>添加相关人</button>
        </details>
      </div>
    </details>
  </FormEditor>
}

export function ProjectButton({ project, label, className }: { project?: Project, label?: string, className?: string }) {
  const [draft, setDraft] = useState<Project | null>()
  const close = () => setDraft(undefined)
  return <>
    <button type="button" className={className ?? (project ? 'who' : 'btn primary')}
      onClick={() => setDraft(project ?? null)}>{label ?? project?.title ?? '新建项目'}</button>
    {draft === null ? <Create type="project" close={close} /> : draft && <ProjectForm project={draft} close={close} />}
  </>
}
