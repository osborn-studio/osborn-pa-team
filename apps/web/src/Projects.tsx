import { useState } from 'react'
import type { Project } from '@ospa/contract'
import { useLoad } from './api'
import { dateLabel, quadrants, shanghai, today } from './dates'
import { attention, attitudes, audience, lifecycle, ProjectButton, ProjectForm, ReviewButton } from './ProjectForm'
import { Empty, Load } from './ui'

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
    <h2>复盘记录</h2>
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
      <h2>{p.title}</h2>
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

export function Projects(_props: { id?: string }) {
  const list = useLoad('GET /api/projects', { query: { owner: 'all' } })
  return <section>
    <header><h1>项目</h1><p>按要事为先排序，分数每天更新</p>
      <div className="end"><ProjectButton /></div>
    </header>
    <Load state={list} what="项目" />
    {list.data?.items.length === 0 && <Empty>还没有可见的项目。点「新建项目」写下预期成果，邀请同事参与。</Empty>}
    <div className="stack">{list.data?.items.map(p => <ProjectCard key={p.id} project={p} />)}</div>
  </section>
}
