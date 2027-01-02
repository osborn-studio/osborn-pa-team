import { useId, useState } from 'react'
import {
  Attention, Lifecycle, Quadrant, Sentiment, Tier,
  type Project, type Stakeholder, type Visibility,
} from '@ospa/contract'
import { useLoad } from './api'
import { dateLabel, quadrants, shanghai, today } from './dates'
import { Editor, Empty, Load, useMe, VisibilityPicker } from './ui'

const lifecycle = { not_started: '未开始', active: '进行中', done: '已完成', cancelled: '已取消' }
const attention = { active: '重点推进', watch: '持续关注', parked: '暂缓', archived: '已归档' }
const attitudes = { supportive: '支持', neutral: '中立', blocked: '有阻力' }
const audience = {
  private: '仅项目负责人可见', managers: '项目参与人和公司负责人可见',
  project: '项目参与人和公司负责人可见', org: '全公司可见',
}

export function ReviewButton({ project }: { project: Project }) {
  const [open, setOpen] = useState(false)
  if (!project.canEdit) return null
  return <>
    <button className="btn" onClick={() => setOpen(true)}>写复盘</button>
    {open && <Editor title="写复盘" submit="保存复盘" onClose={() => setOpen(false)}
      onSave={(form, save) => save('POST /api/projects/:id/reviews', {
        params: { id: project.id },
        body: { conclusion: String(form.get('conclusion')), nextReview: String(form.get('nextReview')) || undefined },
      }, '复盘已保存')}>
      <b>{project.title}</b>
      <label>复盘结论<textarea name="conclusion" required maxLength={10000} placeholder="有什么进展？下一步做什么？" /></label>
      <label>下次复盘日期<input name="nextReview" type="date" /></label>
      {project.reviewCadenceDays && <span className="meta">日期留空时，按 {project.reviewCadenceDays} 天的周期安排。</span>}
      <span className="meta">复盘和项目的可见范围相同，{audience[project.visibility]}。</span>
    </Editor>}
  </>
}

function ProjectForm({ project, close }: { project?: Project, close: () => void }) {
  const privateHint = useId()
  const me = useMe()
  const members = useLoad('GET /api/members')
  const [owner, setOwner] = useState(project?.owner ?? me)
  const [selected, setSelected] = useState(project?.members ?? [])
  const [visibility, setVisibility] = useState<Visibility>(project?.visibility ?? 'project')
  const [people, setPeople] = useState<{ key: string, person?: Stakeholder }[]>(
    project?.stakeholders.map(person => ({ key: person.id, person })) ?? [])
  const choices = members.data?.items.filter(m => m.active) ?? []
  return <Editor title={project ? '编辑项目' : '新建项目'} onClose={close}
    deleteLabel="删除项目"
    deletePrompt="删除这个项目？已关联的目标和任务将保留。"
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
      return save('POST /api/projects', { body }, '项目已创建')
    }}>
    <label>项目名称<input name="title" required maxLength={200} defaultValue={project?.title} /></label>
    <label>预期成果<textarea name="outcome" maxLength={10000} defaultValue={project?.outcome} /></label>
    <div className="pair">
      <label>截止日期<input type="date" name="dueDate" defaultValue={project?.dueDate ?? ''} /></label>
      {me.role === 'manager' && visibility !== 'private' && <label>负责人<select value={owner.id} onChange={e => {
        const person = choices.find(m => m.id === e.target.value)
        if (person) {
          setOwner(person)
          setSelected(selected.filter(m => m.id !== person.id))
        }
      }}>
        {!choices.some(m => m.id === owner.id) && <option value={owner.id}>{owner.name}</option>}
        {choices.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
      </select></label>}
    </div>
    <div className="actions">
      <label>添加参与人<select value="" disabled={visibility === 'private'}
        aria-describedby={visibility === 'private' ? privateHint : undefined} onChange={e => {
          const person = choices.find(m => m.id === e.target.value)
          if (person) setSelected([...selected, person])
        }}>
        <option value="">选择同事</option>
        {choices.filter(m => m.id !== owner.id).map(m =>
          <option key={m.id} value={m.id} disabled={selected.some(s => s.id === m.id)}>{m.name}</option>)}
      </select></label>
      {selected.map(m => <button className="btn" type="button" data-dirty key={m.id}
        onClick={() => setSelected(selected.filter(s => s.id !== m.id))}>移除 {m.name}</button>)}
      {visibility === 'private' && <span id={privateHint} className="meta">要添加参与人，请先更改可见范围。</span>}
    </div>
    <Load state={members} what="成员名单" />
    <VisibilityPicker value={visibility} onChange={setVisibility} person={owner} project privateAllowed={owner.id === me.id && !selected.length} />
    {selected.length > 0 && visibility === 'managers' && <span className="meta">项目参与人也能查看本项目。</span>}
    <details>
      <summary>状态和复盘周期</summary>
      <div className="pair">
        <label>状态<select name="lifecycle" defaultValue={project?.lifecycle ?? 'active'}>
          {Lifecycle.options.map(v => <option key={v} value={v}>{lifecycle[v]}</option>)}
        </select></label>
        <label>关注程度<select name="attention" defaultValue={project?.attention ?? 'active'}>
          {Attention.options.map(v => <option key={v} value={v}>{attention[v]}</option>)}
        </select></label>
        <label>下次复盘日期<input type="date" name="nextReview" defaultValue={project?.nextReview ?? ''} /></label>
        <label>复盘周期（天）<input type="number" min={1} max={365} name="reviewCadenceDays" defaultValue={project?.reviewCadenceDays ?? ''} /></label>
      </div>
    </details>
    <details>
      <summary>轻重缓急和置顶</summary>
      <div className="pair">
        <label>重要程度（0–100）<input type="number" min={0} max={100} required name="importance" defaultValue={project?.importance ?? 50} /></label>
        <label>紧急程度（0–100）<input type="number" min={0} max={100} required name="urgency" defaultValue={project?.urgency ?? 35} /></label>
        <label>为什么重要<input name="importanceReason" maxLength={10000} defaultValue={project?.importanceReason ?? ''} /></label>
        <label>为什么紧急<input name="urgencyReason" maxLength={10000} defaultValue={project?.urgencyReason ?? ''} /></label>
        <label>固定象限<select name="pinnedQuadrant" defaultValue={project?.pinnedQuadrant ?? ''}>
          <option value="">自动计算</option>
          {Quadrant.options.map(v => <option key={v} value={v}>{quadrants[v]}</option>)}
        </select></label>
        <label>固定优先级<select name="pinnedTier" defaultValue={project?.pinnedTier ?? ''}>
          <option value="">自动计算</option>
          {Tier.options.map(v => <option key={v}>{v}</option>)}
        </select></label>
      </div>
      <label>置顶理由<input name="pinReason" maxLength={10000} defaultValue={project?.pinReason ?? ''} /></label>
    </details>
    <details>
      <summary>相关人（{people.length}）</summary>
      {people.map(({ key, person }) => <div className="panel" key={key}>
        <div className="pair">
          <label>姓名或组织<input required maxLength={200} name={key + 'label'} defaultValue={person?.label} /></label>
          <label>影响力（0–100）<input required type="number" min={0} max={100} name={key + 'influence'} defaultValue={person?.influence ?? 50} /></label>
          <label>态度<select name={key + 'sentiment'} defaultValue={person?.sentiment ?? ''}>
            <option value="">未确定</option>
            {Sentiment.options.map(s => <option key={s} value={s}>{attitudes[s]}</option>)}
          </select></label>
          <label>下次沟通<input type="date" name={key + 'nextTouchpoint'} defaultValue={person?.nextTouchpoint ?? ''} /></label>
        </div>
        <button type="button" data-dirty className="btn text" onClick={() => setPeople(people.filter(p => p.key !== key))}>移除相关人</button>
      </div>)}
      <button className="btn" type="button" data-dirty onClick={() => setPeople([...people, { key: crypto.randomUUID() }])}>添加相关人</button>
    </details>
  </Editor>
}

export function ProjectButton() {
  const [open, setOpen] = useState(false)
  return <>
    <button className="btn primary" onClick={() => setOpen(true)}>新建项目</button>
    {open && <ProjectForm close={() => setOpen(false)} />}
  </>
}

function ProjectDetails({ project: p }: { project: Project }) {
  const reviews = useLoad('GET /api/projects/:id/reviews', { params: { id: p.id }, query: {} })
  return <div>
    <p>{p.outcome || '暂未填写预期成果'}</p>
    <p className="meta">{p.ref} · {lifecycle[p.lifecycle]} · {attention[p.attention]} · {p.tier} · {audience[p.visibility]}</p>
    <p>已完成 {p.tasks.done} / {p.tasks.total} 项任务 · 下次复盘{dateLabel(p.nextReview)}</p>
    {p.members.length > 0 && <p>参与人　{p.members.map(m => m.name).join('、')}</p>}
    {p.stakeholders.map(s => <div key={s.id} className="row">
      <div className="grow">{s.label}<div className="meta">影响力 {s.influence} · {s.sentiment ? attitudes[s.sentiment] : '态度未确定'} · 下次沟通{dateLabel(s.nextTouchpoint)}</div></div>
    </div>)}
    <h3>复盘记录</h3>
    <Load state={reviews} what="复盘记录" />
    {reviews.data?.items.length === 0 && <span className="meta">暂无复盘记录。{p.canEdit && '点「写复盘」记录项目进展。'}</span>}
    {reviews.data?.items.map(r => <div className="row" key={r.id}>
      <div className="grow">{r.conclusion}<div className="meta">{r.person.name} · {shanghai(r.createdAt).slice(0, 10)}</div></div>
    </div>)}
  </div>
}

function ProjectCard({ project: p }: { project: Project }) {
  const [expanded, setExpanded] = useState(false)
  const [editing, setEditing] = useState<Project>()
  const pinned = p.pinnedTier || p.pinnedQuadrant
  return <article className="panel proj">
    <div><div className="score">{p.score}</div><span className="meta">{pinned ? '已置顶' : quadrants[p.quadrant]}</span></div>
    <div>
      <h3>{p.title}</h3>
      <div className="meta">{p.owner.name}负责{p.members.length > 0 && ' · ' + p.members.length + ' 人参与'} · {p.dueDate ? '截止 ' + dateLabel(p.dueDate) : '没有截止日期'}
        {pinned && p.pinReason && ' · 置顶理由为' + p.pinReason}</div>
      <div className="why">
        <span>截止压力 <b>{p.reasons.deadline}</b></span>
        <span>复盘逾期 <b>{p.reasons.staleReview}</b></span>
        <span>相关人关注 <b>{p.reasons.stakeholders}</b></span>
        {p.reasons.cooldown > 0 && <span>降温 <b>−{p.reasons.cooldown}</b></span>}
      </div>
      {expanded && <ProjectDetails project={p} />}
    </div>
    <div className="actions">
      <button className="btn" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? '收起' : '打开'}</button>
      {(expanded || (p.nextReview && p.nextReview <= today())) && <ReviewButton project={p} />}
      {expanded && p.canEdit && <button className="btn" onClick={() => setEditing(p)}>编辑项目</button>}
    </div>
    {editing && <ProjectForm project={editing} close={() => setEditing(undefined)} />}
  </article>
}

export function Projects() {
  const list = useLoad('GET /api/projects', { query: { owner: 'all' } })
  return <section>
    <header><h2>项目</h2><p>按要事为先排序，分数每天更新</p>
      <div className="end"><ProjectButton /></div>
    </header>
    <Load state={list} what="项目" />
    {list.data?.items.length === 0 && <Empty>还没有可见的项目。点「新建项目」写下预期成果，邀请同事参与。</Empty>}
    <div className="stack">{list.data?.items.map(p => <ProjectCard key={p.id} project={p} />)}</div>
  </section>
}
