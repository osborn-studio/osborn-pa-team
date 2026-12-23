import { useEffect, useState } from 'react'
import * as api from './api'

const status = { connected: '已连接', connecting: '连接中', down: '已断开' }
const changes: Record<string, string> = {
  create: '新增日程', update: '修改日程', delete: '删除日程',
}

function Events({ lastEvents }: Pick<api.Probe, 'lastEvents'>) {
  if (!lastEvents.length) return <p>暂无推送，试试修改日程。</p>
  return <ol>{lastEvents.map((event, index) => {
    const { received, delay, kind } = event
    return <li key={index}>
      <div>{Object.hasOwn(changes, kind) ? changes[kind] : '日程变更'}
        {Number.isFinite(received.getTime()) && <small>{received.toLocaleString('zh-CN', { hour12: false })}</small>}
      </div>
      {Number.isFinite(delay) ? '延迟 ' + delay.toFixed(2) + ' 秒' : '延迟未知'}
    </li>
  })}</ol>
}

function Dashboard({ user, signOut }: { user: api.User, signOut: () => void }) {
  const [data, setData] = useState<api.Probe>()
  const [offline, setOffline] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  useEffect(() => {
    let timer: number | undefined
    let active: AbortController | undefined
    async function poll() {
      if (document.visibilityState !== 'visible' || active) return
      const controller = active = new AbortController()
      try {
        const result = await api.probe(controller.signal)
        if (controller.signal.aborted) return
        if (!result) return signOut()
        setData(result)
        setOffline(false)
      } catch {
        if (!controller.signal.aborted) setOffline(true)
      } finally {
        if (active === controller) active = undefined
      }
    }
    function stop() {
      window.clearInterval(timer)
      active?.abort()
      active = undefined
    }
    function refresh() {
      stop()
      if (document.visibilityState === 'visible') {
        void poll()
        timer = window.setInterval(poll, 3000)
      }
    }
    refresh()
    document.addEventListener('visibilitychange', refresh)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [signOut])

  async function act(action: 'subscribe' | 'logout') {
    setBusy(true)
    setMessage('')
    try {
      if (!await api[action]() || action === 'logout') return signOut()
      setMessage('订阅成功')
    } catch {
      setMessage('操作失败，请重试。')
    } finally {
      setBusy(false)
    }
  }

  return <>
    <header>
      {user.avatarUrl && <img src={user.avatarUrl} alt="" />}
      <div><strong>{user.name}</strong><small>{user.orgName}</small></div>
      <button className="quiet" disabled={busy} onClick={() => act('logout')}>退出</button>
    </header>
    <section>
      <h1>日历推送</h1>
      <p>飞书连接　{offline ? '获取失败，正在重试' : data ? status[data.connection] : '检查中'}</p>
      <p>个人日历　{user.calendarConnected ? '已授权' : '未授权'}</p>
      <div className="actions">
        <a href={api.calendarUrl}>连接日历</a>
        <button disabled={!user.calendarConnected || busy} onClick={() => act('subscribe')}>开始订阅</button>
      </div>
      {message && <p role="status">{message}</p>}
    </section>
    <section><h2>最近推送</h2>{data && <Events lastEvents={data.lastEvents} />}</section>
  </>
}

let redirected = false

export function App() {
  const params = new URLSearchParams(location.search)
  const login = params.get('login')
  const failure = login === 'failed' ? '登录失败' : login === 'cancelled' ? '你取消了授权' : ''
  const start = api.loginUrl(params)

  const [user, setUser] = useState<api.User | null>()
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    api.me(controller.signal).then(result => {
      if (controller.signal.aborted) return
      setUser(result)
      if (!result && !failure && !redirected) {
        redirected = true
        location.replace(start)
      }
    }).catch(() => {
      if (!controller.signal.aborted) setError('无法获取用户信息，请刷新。')
    })
    return () => controller.abort()
  }, [failure, start])

  return <main>
    {failure && <p role="alert">{failure}</p>}
    {user ? <Dashboard user={user} signOut={() => setUser(null)} /> :
      error ? <p>{error}</p> : user === undefined ? <p>正在验证身份…</p> : null}
    {(failure || user === null) && <button onClick={() => location.assign(start)}>重新登录</button>}
  </main>
}
