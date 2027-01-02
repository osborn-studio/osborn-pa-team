import { useLayoutEffect, useRef, useState } from 'react'
import { Id, Uuid, type Me } from '@ospa/contract'
import { useLoad } from './api'
import { Calendar } from './Calendar'
import { Close } from './Close'
import { Create } from './Create'
import { Find } from './Find'
import { Icon } from './icons'
import { Mine, Systems } from './Mine'
import { More } from './More'
import { Okr } from './Okr'
import { Projects } from './Projects'
import { Record } from './Record'
import { Settings, VisibilityGuide } from './Settings'
import { local } from './storage'
import { Team } from './Team'
import { Today } from './Today'
import { useMobile, usePageFlag } from './ui'
import { Goals, Tasks } from './Work'

const pages = {
  today: '今日', close: '结束今天', cal: '排期', okr: 'OKR', goals: '目标', tasks: '任务',
  projects: '项目', team: '团队', more: '更多', settings: '设置',
}
type PageName = keyof typeof pages
const links = [
  ['today', '今日', 'today'], ['cal', '排期', 'plan'], ['okr', '目标', 'goal'],
  ['team', '团队', 'team'], ['more', '更多', 'more'],
] as const
const panels = { Find, Create, Mine, Systems }
const findLabel = '查找任务、目标、项目'

function isPage(name?: string): name is PageName {
  return !!name && Object.hasOwn(pages, name)
}

function parseAddress(hash: string) {
  const [page, id, extra] = hash.slice(1).split('/')
  if (!hash.startsWith('#') || !isPage(page) || extra !== undefined) return
  if (id === undefined || page === 'settings' || page === 'team') return { page, id }
  if (page !== 'goals' && page !== 'tasks' && page !== 'projects' && page !== 'okr') return
  if (Uuid.safeParse(id).success || (id[0]?.toLowerCase() === page[0] && Id.safeParse(id).success)) return { page, id }
}

export function isPageAddress(hash: string) {
  const route = parseAddress(hash)
  if (!route) return false
  const { page, id } = route
  if (id !== undefined && page === 'settings') return ['sync', 'visibility', 'members', 'cli', 'apps'].includes(id)
  if (id !== undefined && page === 'team') return Uuid.safeParse(id).success
  return true
}

function section(page: PageName) {
  switch (page) {
    case 'close': return 'today'
    case 'goals': case 'tasks': case 'projects': return 'okr'
    case 'settings': return 'more'
    default: return page
  }
}

function Page({ name, id, state }: {
  name: PageName, id?: string, state: ReturnType<typeof useLoad<'GET /api/today'>>
}) {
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
    case 'today': return <Today state={state} />
  }
}

export function Shell({ me }: { me: Me }) {
  usePageFlag('shell')
  const [hash, setHash] = useState(location.hash)
  const { page: current = 'today', id } = parseAddress(hash) ?? {}
  const [panel, setPanel] = useState<keyof typeof panels>()
  const Panel = panel && panels[panel]
  const key = 'ospa.visibility.' + me.id
  const [welcome, setWelcome] = useState(() => !local.read(key))
  const mobile = useMobile()
  const main = useRef<HTMLElement>(null)
  const shownHash = useRef(hash)
  const state = useLoad('GET /api/today', undefined, { poll: true })
  const due = !state.error && state.data?.dueTasks.length
  const role = me.role === 'manager' ? '负责人' : '成员'

  useLayoutEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    function navigate() {
      // Dialog may restore the current address later in the same hashchange.
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (location.hash === shownHash.current) return
        setPanel(undefined)
        setHash(location.hash)
      }, 0)
    }
    function shortcut(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k' || document.querySelector('dialog[open]')) return
      event.preventDefault()
      setPanel('Find')
    }
    window.addEventListener('hashchange', navigate)
    window.addEventListener('keydown', shortcut)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('hashchange', navigate)
      window.removeEventListener('keydown', shortcut)
    }
  }, [])

  useLayoutEffect(() => {
    document.title = pages[current] + ' · Osborn PA 团队版'
    if (shownHash.current === hash) return
    shownHash.current = hash
    document.documentElement.scrollTop = 0
    if (!document.querySelector('dialog[open]')) main.current?.focus({ preventScroll: true })
  }, [current, hash])

  const nav = <nav className="shell-nav" aria-label="主导航">
    {links.map(([name, label, icon]) => {
      const count = name === 'today' && due
      return <a key={name} href={'#' + name} aria-current={section(current) === name ? 'page' : undefined}
        aria-label={count ? '今日，' + count + ' 件任务到期' : undefined}>
        {mobile && <Icon name={icon} />}
        <span>{label}{!!count && <span className="shell-count">{count}</span>}</span>
      </a>
    })}
  </nav>

  return <>
    <a className="shell-skip" href="#main" onClick={event => {
      event.preventDefault()
      main.current?.focus()
    }}>跳到正文</a>
    <header className="shell-top" aria-label="Osborn PA">
      <button className="shell-switch" aria-label="切换系统，现在是 Osborn PA" onClick={() => setPanel('Systems')}>
        <span className="shell-seal" aria-hidden="true">程</span>
        {!mobile && <b>Osborn PA</b>}<Icon name="down" />
      </button>
      {!mobile && nav}
      <button className="shell-find" aria-label={findLabel} aria-keyshortcuts="Meta+K Control+K" onClick={() => setPanel('Find')}>
        <Icon name="search" /><span>{findLabel}</span>
        {!mobile && <kbd>{/Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘K' : 'Ctrl K'}</kbd>}
      </button>
      <button className="btn small shell-new" aria-label="新建" onClick={() => setPanel('Create')}>
        <Icon name="plus" />{!mobile && <span>新建</span>}
      </button>
      <button className="shell-who" aria-label={'我的，' + me.name + '，' + role} onClick={() => setPanel('Mine')}>
        {mobile ? <span className="shell-avatar" aria-hidden="true">{Array.from(me.name)[0]}</span>
          : <><span className="shell-identity"><span>{me.name}</span><span className="shell-role">，{role}</span></span><Icon name="down" /></>}
      </button>
    </header>
    <main className="shell-main" id="main" tabIndex={-1} ref={main}>
      {welcome && current !== 'settings' && <aside className="note">
        <VisibilityGuide />
        <button className="btn" onClick={() => { local.write(key, '1'); setWelcome(false) }}>知道了</button>
      </aside>}
      <Page name={current} id={id} state={state} />
    </main>
    {mobile && nav}
    {Panel && <Panel close={() => setPanel(undefined)} />}
    {id && (current === 'tasks' || current === 'goals' || current === 'okr') &&
      <Record key={hash} page={current} id={id} />}
  </>
}
