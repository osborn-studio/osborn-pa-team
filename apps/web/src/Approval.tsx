import { useState } from 'react'
import { UserCode } from '@ospa/contract'
import { useLoad } from './api'
import { shanghai } from './dates'
import { Load, SaveButton, Status, useMe, useWrite } from './ui'

export function Approval({ code }: { code: string }) {
  const [decision, setDecision] = useState('')
  const me = useMe()
  return <main className="approval">
    <header><h1>命令行登录</h1><p>{me.name} · {me.orgName}</p></header>
    <div className="panel">
      {decision ? <p>{decision}</p> : UserCode.safeParse(code).success
        ? <Decision code={code} done={setDecision} /> : <p role="alert"><Status kind="bad">确认码格式不正确，请在电脑上重新运行 ospa login。</Status></p>}
      <a href="/">返回今日</a>
    </div>
  </main>
}

function Decision({ code, done }: { code: string, done: (message: string) => void }) {
  const info = useLoad('GET /api/cli/login/:userCode', { params: { userCode: code } })
  const { busy, save, feedback } = useWrite()
  const [approving, setApproving] = useState(false)
  const login = info.data
  const valid = login && code === login.userCode && Date.parse(login.expiresAt) > Date.now()
  return <>
    <Load state={info} what="登录请求" />
    {valid && !info.error ? <>
      <h2>允许「{login.name}」以你的身份登录吗？</h2>
      <p>请核对终端上的确认码。如果不是你本人发起，或确认码不同，请拒绝。</p>
      <strong className="score">{login.userCode}</strong>
      <p className="meta">确认码在上海时间 {shanghai(login.expiresAt).replace('T', ' ')} 失效。</p>
      <div className="actions">
        <SaveButton className="btn primary" disabled={busy} busy={busy && approving} onClick={() => {
          setApproving(true)
          return save('POST /api/cli/login/:userCode/approve',
            { params: { userCode: code } }, '已允许登录', () => done('已允许登录，请回到终端继续。'))
        }}>允许</SaveButton>
        <SaveButton className="btn" disabled={busy} busy={busy && !approving} onClick={() => {
          setApproving(false)
          return save('POST /api/cli/login/:userCode/deny',
            { params: { userCode: code } }, '已拒绝登录', () => done('已拒绝登录，这台电脑无法访问你的内容。'))
        }}>拒绝</SaveButton>
      </div>
      {feedback}
    </> : (login || info.error) && <p>如果确认码失效，请在电脑上重新运行 ospa login。</p>}
  </>
}
