import { useEffect, useState } from 'react'
import { UserCode, type Me } from '@ospa/contract'
import { loginUrl, message, request, RequestError } from './api'
import { Account, Notify } from './ui'
import { Today } from './Today'
import { Calendar } from './Calendar'
import { Okr } from './Okr'
import { Goals, Tasks } from './Work'
import { Projects } from './Projects'
import { Team } from './Team'
import { Approval, Settings, VisibilityGuide } from './Settings'

const pages = {
  today: '今日', cal: '日历', okr: 'OKR', goals: '目标', tasks: '任务', projects: '项目', team: '团队', settings: '设置',
}
const desktop = ['okr', 'projects', 'team', 'settings']
const routes = [...Object.keys(pages), 'more']
const pageTitle = (page: string) => page === 'more' ? '更多' : pages[page as keyof typeof pages]

function Page({ name, id }: { name: string, id?: string }) {
  switch (name) {
    case 'cal': return <Calendar />
    case 'okr': return <Okr />
    case 'goals': return <Goals />
    case 'tasks': return <Tasks />
    case 'projects': return <Projects />
    case 'team': return <Team id={id} />
    case 'settings': return <Settings />
    case 'more': return <>
      <header><h2>更多</h2></header>
      <div className="panel">{desktop.map(p => <div className="row" key={p}>
        <button className="btn text" onClick={() => { location.hash = p }}>{pageTitle(p)}</button>
      </div>)}</div>
    </>
    default: return <Today />
  }
}

function Shell({ me }: { me: Me }) {
  const [hash, setHash] = useState(location.hash)
  const [page, id] = hash.slice(1).split('/')
  const current = page && routes.includes(page) ? page : 'today'
  const key = 'ospa.visibility.' + me.id
  const [welcome, setWelcome] = useState(() => !localStorage.getItem(key))
  useEffect(() => {
    function navigate() {
      setHash(location.hash)
      document.documentElement.scrollTop = 0
    }
    window.addEventListener('hashchange', navigate)
    return () => window.removeEventListener('hashchange', navigate)
  }, [])
  return <div className="app">
    <nav aria-label="主导航">
      <h1>Osborn PA</h1>
      {routes.map(p => <button key={p}
        className={desktop.includes(p) ? 'wide' : p === 'more' ? 'more' : ''}
        aria-current={current === p ? 'page' : undefined}
        onClick={() => { location.hash = p }}>{pageTitle(p)}</button>)}
      <div className="me">{me.name} · {me.role === 'manager' ? '负责人' : '成员'}<br />{me.orgName}</div>
    </nav>
    <main>
      {welcome && current !== 'settings' && <aside className="note">
        <VisibilityGuide />
        <button className="btn" onClick={() => { localStorage.setItem(key, '1'); setWelcome(false) }}>知道了</button>
      </aside>}
      <Page name={current} id={id} />
    </main>
  </div>
}

let redirected = false
const pending = 'ospa.pendingCli'

export function App() {
  const params = new URLSearchParams(location.search)
  const login = params.get('login')
  const failure = login === 'failed' ? '登录失败' : login === 'cancelled' ? '你取消了授权' : ''
  const start = loginUrl(params)
  const [cli] = useState(() => params.get('cli') ?? sessionStorage.getItem(pending))
  const [me, setMe] = useState<Me | null>()
  const [error, setError] = useState('')
  const [toast, setToast] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(''), 4500)
    return () => clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    let active: AbortController | undefined
    let signedIn = false
    function signOut() {
      active?.abort()
      signedIn = false
      setMe(null)
      setError('')
    }
    async function check() {
      active?.abort()
      const controller = active = new AbortController()
      try {
        const user = await request('GET /api/me', {}, controller.signal)
        if (controller.signal.aborted) return
        if (!signedIn && sessionStorage.getItem('ospa.calendar')) {
          sessionStorage.removeItem('ospa.calendar')
          history.replaceState(null, '', '/#settings')
          const connected = user.calendar.status === 'read' || user.calendar.status === 'write'
          setToast(failure || (connected ? '飞书日历已连接，正在同步。' : '日历未连接，请重新授权。'))
        }
        signedIn = true
        sessionStorage.removeItem(pending)
        setError('')
        setMe(user)
      } catch (err) {
        if (controller.signal.aborted) return
        if (!(err instanceof RequestError && err.detail.code === 'unauthorized')) return setError(message(err))
        const initial = !signedIn
        signOut()
        if (cli && UserCode.safeParse(cli).success) sessionStorage.setItem(pending, cli)
        if (initial && !failure && !redirected) {
          redirected = true
          location.replace(start)
        }
      }
    }
    function refreshUser() {
      if (signedIn && document.visibilityState === 'visible') void check()
    }
    void check()
    window.addEventListener('signed-out', signOut)
    window.addEventListener('members-changed', refreshUser)
    document.addEventListener('visibilitychange', refreshUser)
    return () => {
      active?.abort()
      window.removeEventListener('signed-out', signOut)
      window.removeEventListener('members-changed', refreshUser)
      document.removeEventListener('visibilitychange', refreshUser)
    }
  }, [start, failure, attempt, cli])

  if (!me) return <main>
    {failure && <p role="alert">{failure}，请重新登录。</p>}
    {error ? <p role="alert">{error} <button className="btn" onClick={() => setAttempt(a => a + 1)}>重试</button></p>
      : me === undefined && <p>正在验证身份…</p>}
    {(failure || me === null) && <button className="btn primary" onClick={() => location.assign(start)}>重新登录</button>}
  </main>
  return <Account.Provider value={me}><Notify.Provider value={setToast}>
    {cli !== null ? <Approval code={cli} /> : <Shell key={me.id} me={me} />}
    {toast && <div role="status" className="toast">{toast}</div>}
  </Notify.Provider></Account.Provider>
}
