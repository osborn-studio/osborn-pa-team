import { useContext, useEffect, useState } from 'react'
import { Uuid, type Person, type Project } from '@ospa/contract'
import { listen } from './events'
import { message, request, RequestError, useLoad } from './api'
import { addDays, calendarDate, quadrants, shanghai, today } from './dates'
import { Icon } from './icons'
import { attention, attitudes, audience, lifecycle, ProjectButton, ProjectForm, ReviewButton } from './ProjectForm'
import { Empty, Load, Notify, Segments, Status, useMe } from './ui'
import { GoalTabs, LinkedWork, MoreRows, PageTitle, SectionHead } from './Work'

function projectDate(date: string | null) {
  if (!date) return '还没定'
  const now = today()
  if (date === now) return '今天'
  if (date === addDays(now, -1)) return '昨天'
  if (date === addDays(now, 1)) return '明天'
  return calendarDate(date, now)
}

function reviewDate(date: string | null) {
  if (!date) return <span>还没定复盘日期</span>
  const now = today()
  if (date === now) return <Status kind="warn">今天该复盘</Status>
  if (date > now) return <span>{projectDate(date)}复盘</span>
  const days = (Date.parse(now) - Date.parse(date)) / 86_400_000
  return <Status kind="warn">{projectDate(date)}该复盘，已过 {days} 天</Status>
}

function ended(p: Project) {
  return p.lifecycle === 'done' || p.lifecycle === 'cancelled' || p.attention === 'archived'
}

function ReviewState({ project }: { project: Project }) {
  const { tasks } = project
  return <>
    {!ended(project) && reviewDate(project.nextReview)}
    <span>{tasks.total ? `任务完成 ${tasks.done}/${tasks.total}` : '还没有关联任务'}</span>
  </>
}

function ProjectRow({ project: p }: { project: Project }) {
  const me = useMe()
  return <li className="li">
    <div className="bd" data-actions={p.canEdit}>
      <div className="t"><a href={'#projects/' + p.ref}>{p.title}</a></div>
      <div className="m">
        <ReviewState project={p} />
        <span>{p.owner.id === me.id ? '你' : p.owner.name}负责</span>
        <span>{quadrants[p.quadrant]}</span>
        {(p.pinnedTier || p.pinnedQuadrant) && <span>已置顶</span>}
        {p.attention !== 'active' && <span>{attention[p.attention]}</span>}
        {p.lifecycle === 'done' ? <Status kind="good">已完成</Status>
          : p.lifecycle !== 'active' && <span>{lifecycle[p.lifecycle]}</span>}
      </div>
    </div>
    {p.canEdit && <div className="acts"><ReviewButton project={p} withTitle /></div>}
  </li>
}

function Reviews({ project }: { project: Project }) {
  const me = useMe()
  const [limit, setLimit] = useState(100)
  const reviews = useLoad('GET /api/projects/:id/reviews', { params: { id: project.id }, query: {} })
  const items = reviews.data?.items.slice().sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
  return <section className="panel">
    <SectionHead title="复盘记录" count={items?.length} />
    <Load state={reviews} what="复盘记录" />
    {items && (items.length ? <>
      <ul className="goals-timeline">
        {items.slice(0, limit).map(r => <li key={r.id}>
          <time dateTime={r.createdAt}>{shanghai(r.createdAt).slice(0, 10)}</time>
          <div>
            <p>{r.conclusion}</p>
            <span className="meta">{r.person.id === me.id ? '你' : r.person.name}</span>
          </div>
        </li>)}
      </ul>
      <MoreRows total={items.length} limit={limit} setLimit={setLimit} />
    </> : <Empty><b>还没有复盘记录</b>{project.canEdit && '点「写复盘」记录进展和下一步怎么调整。'}</Empty>)}
  </section>
}

function ProjectFacts({ project: p }: { project: Project }) {
  const me = useMe()
  const name = (person: Person) => person.id === me.id ? '你' : person.name
  return <aside className="stack">
    <section className="panel">
      <h2>项目信息</h2>
      <dl className="goals-facts">
        <dt>预期成果</dt><dd>{p.outcome.trim() || '没有记录'}</dd>
        <dt>负责人</dt><dd>{name(p.owner)}</dd>
        <dt>参与人</dt><dd>{p.members.map(name).join('、') || '没有记录'}</dd>
        <dt>截止日期</dt><dd>{projectDate(p.dueDate)}</dd>
        <dt>下次复盘</dt><dd>{projectDate(p.nextReview)}</dd>
        <dt>复盘周期</dt><dd>{p.reviewCadenceDays ? p.reviewCadenceDays + ' 天' : '还没定'}</dd>
        <dt>状态</dt><dd>{lifecycle[p.lifecycle]}</dd>
        <dt>关注程度</dt><dd>{attention[p.attention]}</dd>
        <dt>谁能看到</dt><dd>{audience[p.visibility]}</dd>
        <dt>相关人</dt>
        <dd>{p.stakeholders.length ? <ul className="goals-list">{p.stakeholders.map(s =>
          <li key={s.id}>{s.label}
            <div className="meta">影响力 {s.influence} · 态度{s.sentiment ? attitudes[s.sentiment] : '还没定'} · 下次沟通{projectDate(s.nextTouchpoint)}</div>
          </li>)}</ul> : '没有记录'}</dd>
      </dl>
    </section>
    <section className="panel">
      <h2>为什么排在这里</h2>
      <dl className="goals-facts">
        <dt>分数</dt><dd>{p.score}</dd>
        <dt>优先级</dt><dd>{p.tier}</dd>
        <dt>轻重缓急</dt><dd>{quadrants[p.quadrant]}</dd>
        <dt>截止压力</dt><dd>{p.reasons.deadline}</dd>
        <dt>复盘逾期</dt><dd>{p.reasons.staleReview}</dd>
        <dt>相关人关注</dt><dd>{p.reasons.stakeholders}</dd>
        <dt>降温</dt><dd>{p.reasons.cooldown ? '−' + p.reasons.cooldown : 0}</dd>
        <dt>置顶理由</dt><dd>{p.pinReason?.trim() || '没有记录'}</dd>
      </dl>
    </section>
  </aside>
}

function ProjectDetails({ project: p }: { project: Project }) {
  const [editing, setEditing] = useState<Project>()
  const notify = useContext(Notify)
  const address = location.hash
  return <>
    <header className="goals-project-head">
      <div>
        <h1>{p.title}</h1>
        <p className="actions"><ReviewState project={p} /></p>
      </div>
      {p.canEdit && <div className="end">
        <ReviewButton project={p} />
        <button type="button" className="btn" onClick={() => setEditing(p)}>编辑项目</button>
      </div>}
    </header>
    <div className="goals-project-detail">
      <div className="stack">
        <Reviews project={p} />
        <LinkedWork project={p.id} />
      </div>
      <ProjectFacts project={p} />
    </div>
    {/* ProjectForm 的 close 不区分保存、取消和删除，只有删除成功才离开详情。 */}
    {editing && p.canEdit && <Notify.Provider value={(text, undo) => {
      notify(text, undo)
      if (text !== '项目已删除' || location.hash !== address) return
      // 等编辑侧栏退回详情，再替换详情地址。
      function leave() {
        if (location.hash === address) location.replace('#projects')
      }
      if (history.state?.ospaPanel?.path === location.href) window.addEventListener('popstate', leave, { once: true })
      else leave()
    }}>
      <ProjectForm project={editing} close={() => setEditing(undefined)} />
    </Notify.Provider>}
  </>
}

function ProjectPage({ id }: { id: string }) {
  // useLoad 只保留报错文字，详情需要用错误码区分不可见和暂时读取失败。
  const [state, setState] = useState<{ data?: Project | null, error: string }>({ error: '' })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!/^P-[1-9]\d*$/.test(id) && !Uuid.safeParse(id).success) {
      setState({ data: null, error: '' })
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    request('GET /api/projects/:id', { params: { id } }, signal).then(data => {
      if (!signal.aborted) setState({ data, error: '' })
    }).catch(error => {
      if (signal.aborted) return
      if (error instanceof RequestError && ['forbidden', 'not_found'].includes(error.detail.code)) {
        setState({ data: null, error: '' })
      } else setState(old => ({ data: old.data ?? undefined, error: message(error) }))
    })
    const refresh = () => setAttempt(n => n + 1)
    listen(window, 'data-changed', refresh, { signal })
    listen(document, 'visibilitychange', () => {
      if (document.visibilityState === 'visible') refresh()
    }, { signal })
    return () => controller.abort()
  }, [id, attempt])
  function retry() {
    setState(old => ({ ...old, error: '' }))
    setAttempt(n => n + 1)
  }
  return <section className="goals-page">
    <a className="goals-back" href="#projects"><Icon name="left" />项目</a>
    {state.data === null ? <>
      <header className="goals-title"><h1>没有找到这个项目</h1></header>
      <Empty><span>可能已经删除，或者你没有权限查看。</span><br /><a className="btn" href="#projects">看全部项目</a></Empty>
    </> : <>
      {!state.data && <h1>{state.error ? '没有读到项目' : '项目'}</h1>}
      <Load state={{ ...state, retry }} what="项目" />
      {state.data && <ProjectDetails project={state.data} />}
    </>}
  </section>
}

function conclusion(items: Project[]) {
  if (!items.length) return '还没有项目'
  const now = today()
  const due = items.filter(p => !ended(p) && p.nextReview && p.nextReview <= now)
  if (!due.length) return '没有到复盘日期的项目'
  return `「${due[0]!.title}」该复盘了` + (due.length > 1 ? `，共 ${due.length} 个` : '')
}

function ProjectList() {
  const list = useLoad('GET /api/projects', { query: { owner: 'all' } })
  const [view, setView] = useState('进行中')
  const [limit, setLimit] = useState(100)
  const items = list.data?.items.filter(p => view === '全部' || ended(p) === (view === '已结束'))
  return <section className="goals-page">
    <PageTitle name="项目" state={list} conclusion={conclusion(items ?? [])}
      line="按轻重缓急排序，分数每天更新。到复盘日期会出现在今日。" />
    <GoalTabs current="projects" />
    <div className="actions goals-filters">
      <Segments options={['进行中', '已结束', '全部']} value={view} onChange={next => {
        setView(next)
        setLimit(100)
      }} />
      <ProjectButton />
    </div>
    <Load state={list} what="项目" />
    {items && <section className="panel">
      <SectionHead title="项目" count={items.length} />
      {items.length ? <>
        <ul className="goals-list">{items.slice(0, limit).map(p => <ProjectRow key={p.id} project={p} />)}</ul>
        <MoreRows total={items.length} limit={limit} setLimit={setLimit} />
      </> : <Empty>{list.data?.items.length ? <>
        <b>没有符合条件的项目</b>
        <button type="button" className="btn" onClick={() => setView('全部')}>看全部项目</button>
      </> : '把相关的任务放在一起，按时复盘。'}</Empty>}
    </section>}
  </section>
}

export function Projects({ id }: { id?: string }) {
  if (!id) return <ProjectList />
  return <ProjectPage key={id} id={/^p-/i.test(id) ? id.toUpperCase() : id.toLowerCase()} />
}
