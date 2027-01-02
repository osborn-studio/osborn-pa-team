import { useEffect, useRef, useState } from 'react'
import { UserCode, type CliLoginInfo } from '@ospa/contract'
import { message, request, withLarkMeta } from './api'
import { dayName, shanghai, time } from './dates'
import { Load, SaveButton, Status, useMe, useWrite } from './ui'

export function Approval({ code }: { code: string }) {
  const me = useMe()
  return <main className="set-approval stack">
    <div className="set-brand"><span aria-hidden="true">程</span>Osborn PA 团队版</div>
    <div className="panel stack">
      {UserCode.safeParse(code).success ? <Decision key={me.id + code} code={code} /> : <>
        <Heading />
        <p role="alert"><Status kind="bad">确认码格式不正确，请在电脑上重新运行 ospa login。</Status></p>
      </>}
      <a className="lk" href={withLarkMeta('/')}>返回今日</a>
    </div>
  </main>
}

function Heading({ name }: { name?: string }) {
  const me = useMe()
  return <div>
    <h1>{name ? '允许「' + name + '」以你的身份登录吗？' : '命令行登录'}</h1>
    <p className="meta">{me.name} · {me.orgName}</p>
  </div>
}

// Unlike a list, a login request must disappear as soon as a refresh begins.
function useLogin(code: string, paused: boolean) {
  const [state, setState] = useState<{ data?: CliLoginInfo, error: string, expired?: boolean }>({ error: '' })
  const [attempt, setAttempt] = useState(0)
  const retry = () => setAttempt(n => n + 1)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let timer: ReturnType<typeof setTimeout>
    setState({ error: '' })
    request('GET /api/cli/login/:userCode', { params: { userCode: code } }, signal).then(data => {
      if (signal.aborted) return
      if (data.userCode !== code) return setState({ error: '确认码不一致。' })
      const delay = Date.parse(data.expiresAt) - Date.now()
      const expire = () => setState({ error: '', expired: true })
      if (delay <= 0) return expire()
      timer = setTimeout(expire, delay)
      setState({ data, error: '' })
    }).catch(error => {
      if (!signal.aborted) setState({ error: message(error) })
    })
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [code, attempt])

  useEffect(() => {
    if (paused || state.expired) return
    function visible() {
      if (document.visibilityState === 'visible') retry()
    }
    document.addEventListener('visibilitychange', visible)
    window.addEventListener('data-changed', retry)
    return () => {
      document.removeEventListener('visibilitychange', visible)
      window.removeEventListener('data-changed', retry)
    }
  }, [paused, state.expired])
  return { ...state, retry }
}

function Decision({ code }: { code: string }) {
  const { busy, save, feedback } = useWrite()
  const [approving, setApproving] = useState(false)
  const [result, setResult] = useState('')
  const status = useRef<HTMLParagraphElement>(null)
  const info = useLogin(code, busy || !!result)
  const login = info.data
  useEffect(() => { status.current?.focus() }, [result])

  function decide(allow: boolean) {
    if (busy || !login || Date.parse(login.expiresAt) <= Date.now()) return
    setApproving(allow)
    return save(allow ? 'POST /api/cli/login/:userCode/approve' : 'POST /api/cli/login/:userCode/deny',
      { params: { userCode: code } }, undefined, () => setResult(allow
        ? '已允许登录，请回到终端继续。' : '已拒绝登录，这台电脑无法访问你的内容。'))
  }

  if (result) return <><Heading /><p role="status" tabIndex={-1} ref={status}>{result}</p></>
  if (info.expired) return <>
    <Heading />
    <p role="alert"><Status kind="bad">确认码已失效，请在电脑上重新运行 ospa login。</Status></p>
  </>
  if (!login) return <>
    <Heading />
    <Load state={info} what="登录请求" />
    {info.error && <p>请在电脑上重新运行 ospa login。</p>}
  </>
  return <>
    <Heading name={login.name} />
    <strong className="set-code">{login.userCode}</strong>
    <div>
      <p>请核对终端上的确认码。如果不是你本人发起，或确认码不同，请拒绝。</p>
      <p>允许后，这台电脑可以用你的身份查看和修改你能看到的内容。之后可以在「命令行和 AI 工具」里撤销。</p>
      <p className="meta">确认码在上海时间 {dayName(shanghai(login.expiresAt).slice(0, 10))} {time(login.expiresAt)} 失效。</p>
    </div>
    <div className="actions set-decisions">
      <SaveButton className="btn" disabled={busy} busy={busy && !approving} onClick={() => decide(false)}>拒绝登录</SaveButton>
      <SaveButton className="btn primary" disabled={busy} busy={busy && approving} onClick={() => decide(true)}>允许登录</SaveButton>
    </div>
    {feedback}
  </>
}
