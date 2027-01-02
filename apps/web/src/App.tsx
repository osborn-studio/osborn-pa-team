import { useEffect, useLayoutEffect, useState } from 'react'
import { CalendarState, UserCode, Uuid, type Me } from '@ospa/contract'
import { loginUrl, message, refresh, request, RequestError, withLarkMeta } from './api'
import { session } from './storage'
import { Account, Dialog, Notify, Status, useNotice } from './ui'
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
  if (location.hash || !address) return
  const block = /^\?block=([^#]+)#cal$/.exec(address)
  if (isPageAddress(address) || (block && Uuid.safeParse(block[1]).success)) return address
}

const calendarBefore = CalendarState.pick({ status: true, failing: true })

function takeCalendar() {
  const value = session.read('ospa.calendar')
  session.remove('ospa.calendar')
  if (!value) return
  try {
    return calendarBefore.parse(JSON.parse(value))
  } catch {
    // Older markers have no information about the previous authorisation.
    return
  }
}

function calendarResult(before: Pick<CalendarState, 'status' | 'failing'>, { status, failing }: CalendarState) {
  if (status === 'off' || status === 'expired') return '日历未连接，请重新授权。'
  if (failing) return '飞书日历还没有恢复同步，请重新授权。'
  if (status !== before.status || before.failing) return '飞书日历已连接，正在同步。'
  if (status === 'read') return '飞书日历还是只读。要双向同步，请重新授权。'
}

export function App() {
  const [params] = useState(() => new URLSearchParams(location.search))
  const login = params.get('login')
  const failure = login === 'failed' ? '登录失败' : login === 'cancelled' ? '你取消了授权' : ''
  const start = loginUrl(params)
  const [cli] = useState(() => params.get('cli') ?? session.read(pending))
  const [me, setMe] = useState<Me | null>()
  const [showExpired, setShowExpired] = useState(false)
  const [error, setError] = useState('')
  const { notify, toast } = useNotice()
  const [attempt, setAttempt] = useState(0)

  useLayoutEffect(() => {
    if (!me || cli !== null) document.title = (me ? '命令行登录' : '登录') + ' · Osborn PA 团队版'
  }, [me, cli])

  useEffect(() => {
    // A sign-in redirect can drop the fragment before the next successful check.
    if (location.hash && location.hash !== '#settings/sync') session.remove('ospa.calendar')
    let active: AbortController | undefined
    let signedIn: string | undefined
    // Closing the prompt to copy the draft still leaves the session to recover.
    let interrupted = false
    function signOut(event?: Event) {
      active?.abort()
      const expired = event instanceof CustomEvent && event.detail === 'expired'
      if (expired && signedIn && document.querySelector('dialog[open][data-unsaved]')) {
        interrupted = true
        setShowExpired(true)
        return
      }
      if (cli && UserCode.safeParse(cli).success) session.write(pending, cli)
      signedIn = undefined
      interrupted = false
      setShowExpired(false)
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
          const before = takeCalendar()
          if (cli !== null) {
            if (!params.has('cli') && UserCode.safeParse(cli).success) {
              history.replaceState(null, '', withLarkMeta('/?cli=' + cli))
            }
          } else if (before) {
            history.replaceState(null, '', withLarkMeta('/#settings/sync'))
            const result = failure || calendarResult(before, user.calendar)
            if (result) notify(result)
          } else if (address) {
            history.replaceState(null, '', withLarkMeta('/' + address))
          }
          session.remove(pending)
        } else if (interrupted) {
          interrupted = false
          setShowExpired(false)
          if (signedIn === user.id) refresh()
        }
        signedIn = user.id
        setError('')
        setMe(user)
      } catch (err) {
        if (controller.signal.aborted) return
        if (!(err instanceof RequestError && err.detail.code === 'unauthorized')) return setError(message(err))
        if (signedIn) {
          window.dispatchEvent(new CustomEvent('signed-out', { detail: 'expired' }))
          return
        }
        signOut()
        if (!failure && !redirected) {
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
    window.addEventListener('focus', refreshUser)
    document.addEventListener('visibilitychange', refreshUser)
    return () => {
      active?.abort()
      window.removeEventListener('signed-out', signOut)
      window.removeEventListener('members-changed', refreshUser)
      window.removeEventListener('focus', refreshUser)
      document.removeEventListener('visibilitychange', refreshUser)
    }
  }, [start, failure, attempt, cli, notify, params])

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
    {showExpired && <Dialog title="登录已过期" onClose={() => setShowExpired(false)}>
      <p>你写的内容还在这一页。请在新窗口登录，再回到这里保存。</p>
      <footer className="actions">
        <a className="btn primary" href={start} target="_blank" rel="noopener">在新窗口登录</a>
        <button className="btn" onClick={() => window.dispatchEvent(new Event('signed-out'))}>放弃修改并重新登录</button>
      </footer>
    </Dialog>}
  </Notify.Provider></Account.Provider>
}
