import { useEffect, useState } from 'react'
import { UserCode, type Me } from '@ospa/contract'
import { loginUrl, message, request, RequestError } from './api'
import { Account, Notify, Status, useNotice } from './ui'
import { Approval } from './Approval'
import { Shell } from './Shell'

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
  const { notify, toast } = useNotice()
  const [attempt, setAttempt] = useState(0)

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
          notify(failure || (connected ? '飞书日历已连接，正在同步。' : '日历未连接，请重新授权。'))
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
  }, [start, failure, attempt, cli, notify])

  if (!me) return <main>
    {failure && <p role="alert"><Status kind="bad">{failure}，请重新登录。</Status></p>}
    {error ? <p role="alert"><Status kind="bad">{error}</Status> <button className="btn" onClick={() => setAttempt(a => a + 1)}>重试</button></p>
      : me === undefined && <p>正在验证身份…</p>}
    {(failure || me === null) && <button className="btn primary" onClick={() => location.assign(start)}>重新登录</button>}
  </main>
  return <Account.Provider value={me}><Notify.Provider value={notify}>
    {cli !== null ? <Approval code={cli} /> : <Shell key={me.id} me={me} />}
    {toast}
  </Notify.Provider></Account.Provider>
}
