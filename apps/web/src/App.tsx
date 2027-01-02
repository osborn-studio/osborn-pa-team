import { useEffect, useState } from 'react'
import { UserCode, Uuid, type Me } from '@ospa/contract'
import { loginUrl, message, request, RequestError } from './api'
import { session } from './storage'
import { Account, Notify, Status, useNotice } from './ui'
import { Approval } from './Approval'
import { isPageAddress, Shell } from './Shell'

let redirected = false
const pending = 'ospa.pendingCli'
const returnTo = 'ospa.returnTo'

function rememberAddress() {
  const { hash, search } = location
  // A cancelled sign-in can return without the original hash. Keep its existing expiry.
  if (!hash) return
  if (!isPageAddress(hash)) return session.remove(returnTo)
  const block = new URLSearchParams(search).get('block')
  const address = hash === '#cal' && Uuid.safeParse(block).success ? '?block=' + block + hash : hash
  session.write(returnTo, address, 10)
}

function takeAddress() {
  const address = session.read(returnTo)
  session.remove(returnTo)
  if (!address) return
  const block = /^\?block=([^#]+)#cal$/.exec(address)
  if (isPageAddress(address) || (block && Uuid.safeParse(block[1]).success)) return address
}

export function App() {
  const params = new URLSearchParams(location.search)
  const login = params.get('login')
  const failure = login === 'failed' ? '登录失败' : login === 'cancelled' ? '你取消了授权' : ''
  const start = loginUrl(params)
  const [cli] = useState(() => params.get('cli') ?? session.read(pending))
  const [me, setMe] = useState<Me | null>()
  const [error, setError] = useState('')
  const { notify, toast } = useNotice()
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!me || cli !== null) document.title = (me ? '命令行登录' : '登录') + ' · Osborn PA 团队版'
  }, [me, cli])

  useEffect(() => {
    let active: AbortController | undefined
    let signedIn = false
    function signOut() {
      active?.abort()
      if (cli && UserCode.safeParse(cli).success) session.write(pending, cli)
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
        if (!signedIn) {
          const address = takeAddress()
          if (session.read('ospa.calendar')) {
            session.remove('ospa.calendar')
            history.replaceState(null, '', '/#settings/sync')
            const connected = user.calendar.status === 'read' || user.calendar.status === 'write'
            notify(failure || (connected ? '飞书日历已连接，正在同步。' : '日历未连接，请重新授权。'))
          } else if (cli === null && address) {
            history.replaceState(null, '', '/' + address)
          }
          session.remove(pending)
        }
        signedIn = true
        setError('')
        setMe(user)
      } catch (err) {
        if (controller.signal.aborted) return
        if (!(err instanceof RequestError && err.detail.code === 'unauthorized')) return setError(message(err))
        const initial = !signedIn
        signOut()
        if (initial && !failure && !redirected) {
          redirected = true
          rememberAddress()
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
    <h1 className="sr">登录</h1>
    {failure && <p role="alert"><Status kind="bad">{failure}，请重新登录。</Status></p>}
    {error ? <p role="alert"><Status kind="bad">{error}</Status> <button className="btn" onClick={() => setAttempt(a => a + 1)}>重试</button></p>
      : me === undefined && <p>正在验证身份…</p>}
    {(failure || me === null) && <button className="btn primary" onClick={() => {
      rememberAddress()
      location.assign(start)
    }}>重新登录</button>}
  </main>
  return <Account.Provider value={me}><Notify.Provider value={notify}>
    {cli !== null ? <Approval code={cli} /> : <Shell key={me.id} me={me} />}
    {toast}
  </Notify.Provider></Account.Provider>
}
