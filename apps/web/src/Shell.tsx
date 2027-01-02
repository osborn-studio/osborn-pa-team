import { useEffect, useState } from 'react'
import type { Me } from '@ospa/contract'
import { Calendar } from './Calendar'
import { Close } from './Close'
import { More, morePages } from './More'
import { Okr } from './Okr'
import { Projects } from './Projects'
import { Settings, VisibilityGuide } from './Settings'
import { Team } from './Team'
import { Today } from './Today'
import { Goals, Tasks } from './Work'

const { okr, projects, team, settings } = morePages
const pages = { today: '今日', cal: '日历', okr, goals: '目标', tasks: '任务', projects, team, settings, more: '更多' }

function Page({ name, id }: { name: string, id?: string }) {
  switch (name) {
    case 'close': return <Close />
    case 'cal': return <Calendar />
    case 'okr': return <Okr id={id} />
    case 'goals': return <Goals id={id} />
    case 'tasks': return <Tasks id={id} />
    case 'projects': return <Projects id={id} />
    case 'team': return <Team id={id} />
    case 'settings': return <Settings id={id} />
    case 'more': return <More />
    default: return <Today />
  }
}

export function Shell({ me }: { me: Me }) {
  const [hash, setHash] = useState(location.hash)
  const [page, id] = hash.slice(1).split('/')
  const current = page && (page === 'close' || Object.hasOwn(pages, page)) ? page : 'today'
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
      <strong className="shell-brand">Osborn PA</strong>
      {Object.entries(pages).map(([p, title]) => <button key={p}
        className={Object.hasOwn(morePages, p) ? 'wide' : p === 'more' ? 'more' : ''}
        aria-current={(current === 'close' ? 'today' : current) === p ? 'page' : undefined}
        onClick={() => { location.hash = p }}>{title}</button>)}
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
