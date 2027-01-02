import { useEffect, useState } from 'react'
import { UserCode, type CliToken, type Member } from '@ospa/contract'
import { endSession, message, useLoad } from './api'
import { Apps } from './Apps'
import { shanghai } from './dates'
import { Dialog, Empty, Load, managerNames, SaveButton, Segments, Status, useMe, useQuestion, useWrite } from './ui'

export function VisibilityGuide() {
  const me = useMe()
  const managers = managerNames(me)
  return <>
    <h3>谁能看到我的内容</h3>
    <p>目标、任务和安排默认对你和公司负责人{managers && '（' + managers + '）'}可见。任务的指派人和负责人也能看到任务。</p>
    <p>项目可见还包括项目负责人和参与人。OKR 默认全公司可见。选「仅自己可见」后，其他人只能看到忙碌时间，看不到标题。</p>
  </>
}

function refreshMe() {
  window.dispatchEvent(new Event('members-changed'))
}

function MemberRow({ member }: { member: Member }) {
  const { busy, save, feedback } = useWrite()
  const { ask, question } = useQuestion()
  const [pending, setPending] = useState<'role' | 'active'>()
  const manager = member.role === 'manager'
  const role = manager ? '设为成员' : '设为负责人'
  const active = member.active ? '停用' : '启用'
  const change = (action: 'role' | 'active') => {
    const label = action === 'role' ? role : active + '成员'
    const description = action === 'role' ? '将「' + member.name + '」' + role : active + '「' + member.name + '」'
    const warning = action === 'active' && member.active ? '停用后，网页和命令行会立即退出登录。' : ''
    ask(label, '先不修改', description + '吗？' + warning, () => {
      setPending(action)
      return save('PATCH /api/members/:id', {
        params: { id: member.id },
        body: action === 'role' ? { role: manager ? 'member' : 'manager' } : { active: !member.active },
      }, '成员已更新', refreshMe)
    })
  }
  return <div className="row wrap">
    <div className="grow">{member.name}<div className="meta">{manager ? '负责人' : '成员'} · {member.active ? '正常' : '已停用'}</div></div>
    <SaveButton className="btn" busy={busy && pending === 'role'} disabled={busy} onClick={() => change('role')}>{role}</SaveButton>
    <SaveButton className="btn" busy={busy && pending === 'active'} disabled={busy} onClick={() => change('active')}>{active}</SaveButton>
    {question}
    {feedback}
  </div>
}

function Members() {
  const members = useLoad('GET /api/members')
  return <section className="panel">
    <h3>成员管理</h3>
    <Load state={members} what="成员列表" />
    {members.data?.items.map(m => <MemberRow key={m.id} member={m} />)}
  </section>
}

function Device({ token }: { token: CliToken }) {
  const { busy, save, feedback } = useWrite()
  const { ask, question } = useQuestion()
  return <div className="row wrap">
    <div className="grow">{token.name}
      <div className="meta">{token.lastUsedAt ? '上次使用 ' + shanghai(token.lastUsedAt).replace('T', ' ') : '尚未使用'} · {shanghai(token.expiresAt).slice(0, 10)} 到期</div>
    </div>
    <SaveButton className="btn" busy={busy} busyText="正在撤销" onClick={() =>
      ask('撤销登录', '先不撤销', '撤销后，「' + token.name + '」需要重新登录才能继续使用。', () =>
        save('DELETE /api/cli/tokens/:id', { params: { id: token.id } }, '已撤销登录'))
    }>撤销登录</SaveButton>
    {question}
    {feedback}
  </div>
}

function CliSetup() {
  const tokens = useLoad('GET /api/cli/tokens')
  const [system, setSystem] = useState(() => /Windows/i.test(navigator.userAgent) ? 'Windows' : 'Mac 或 Linux')
  const terminal = system === 'Windows' ? ' PowerShell' : '终端'
  const url = location.origin + '/cli/ospa.mjs'
  const install = system === 'Windows'
    ? `curl.exe -fsSLo "$env:TEMP\\ospa.mjs" ${url}; if ($?) { node "$env:TEMP\\ospa.mjs" install }`
    : `curl -fsSLo "\${TMPDIR:-/tmp}/ospa.mjs" --compressed ${url} && node "\${TMPDIR:-/tmp}/ospa.mjs" install`
  return <section className="panel">
    <h3>命令行和 AI 工具</h3>
    <p>请先安装 <a href="https://nodejs.org/zh-cn/download">Node.js 22 或更高版本</a>，再确认你的电脑系统。</p>
    <div role="group" aria-label="电脑系统">
      <Segments options={['Mac 或 Linux', 'Windows']} value={system} onChange={setSystem} />
    </div>
    <p><strong>命令 1</strong>　打开{terminal}，复制下面的命令，粘贴后按回车安装 ospa。以后再次运行命令 1 就能更新。</p>
    <pre>{install}</pre>
    <p><strong>命令 2</strong>　重新打开{terminal}，运行下面的命令。用浏览器打开显示的网址，核对确认码并确认登录。</p>
    <pre>ospa login</pre>
    <p>安装时，Claude Code、Codex、Kimi Code、ZCode 等 AI 工具也会学会使用 ospa。登录后，你可以直接说「在 Osborn PA 团队版里看看我今天有什么安排」。</p>
    <p>请允许 Codex 在运行 ospa 时联网。</p>
    <p>如果 AI 工具没有终端，请在电脑的{terminal}里运行 <code>ospa mcp config</code>，把输出粘贴到工具的 MCP 设置里。</p>
    <p className="note">AI 工具读取的内容会发送给该工具的模型提供商。</p>
    <h4>已登录的电脑</h4>
    <Load state={tokens} what="已登录的电脑" />
    {tokens.data?.items.length === 0 && <Empty>还没有登录的电脑。运行上面的命令开始登录。</Empty>}
    {tokens.data?.items.map(token => <Device key={token.id} token={token} />)}
  </section>
}

function Disconnect({ close }: { close: () => void }) {
  const { busy, save, feedback } = useWrite(close)
  return <Dialog title="断开连接" onClose={close} busy={busy}>
    <p>断开后，飞书日程不再显示在这里，你排的时间也不再写入飞书。已写进飞书的日程会保留。</p>
    <footer>
      {feedback}
      <div className="actions">
        <button className="btn" disabled={busy} onClick={close}>取消</button>
        <SaveButton className="btn danger" busy={busy} busyText="正在断开" onClick={() =>
          save('DELETE /api/calendar', {}, '已断开飞书日历', refreshMe)}>确认断开</SaveButton>
      </div>
    </footer>
  </Dialog>
}

function CalendarSettings() {
  const { calendar } = useMe()
  const { status, lastSyncAt, failing } = calendar
  const writable = status === 'write'
  const active = status === 'read' || writable
  const tag = { off: '', read: '只读', write: '双向同步', expired: '授权已失效' }[status]
  const { busy, save, feedback } = useWrite()
  const [connecting, setConnecting] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [requested, setRequested] = useState<typeof calendar>()

  // A successful POST only queues the sync. Check again until the timestamp changes.
  useEffect(() => {
    if (!active || (lastSyncAt && lastSyncAt !== requested?.lastSyncAt)) return
    let timer = setTimeout(function check() {
      refreshMe()
      timer = setTimeout(check, 60000)
    }, 5000)
    return () => clearTimeout(timer)
  }, [active, lastSyncAt, requested])

  return <section className="panel">
    <h3>飞书日历{tag && <>　{status === 'expired' ? <Status kind="bad">{tag}</Status> : <span className="tag">{tag}</span>}</>}</h3>
    {status === 'off' && <p>连接后，飞书里的日程会显示在这里，你在这里排的时间也会写进飞书日历。</p>}
    {status === 'read' && <p>飞书日程已显示在日历里。重新授权后可双向同步，你排的时间也会写进飞书。</p>}
    {status === 'expired' && <p>请重新授权，同步会从上次的位置继续。</p>}
    {active && <p>{lastSyncAt ? '上次同步 ' + shanghai(lastSyncAt).replace('T', ' ') : '正在进行第一次同步'}</p>}
    {active && failing && <p><Status kind="bad">上次同步没有成功，系统会自动重试。如果一直不成功，请重新授权。</Status></p>}
    <p className="meta">同事只看到你忙碌的时间。负责人能看到飞书日程的标题，飞书里设为私密的除外。标为空闲或已拒绝的日程不会显示。</p>
    <div className="actions">
      {writable && <SaveButton className="btn primary" busy={busy} busyText="正在同步" disabled={connecting} onClick={() =>
        save('POST /api/calendar/sync', {}, '已开始同步', () => setRequested(calendar)).finally(refreshMe)
      }>立即同步</SaveButton>}
      {(!writable || failing) && <SaveButton className={writable ? 'btn' : 'btn primary'} busy={connecting} busyText="正在连接" disabled={busy} onClick={() => {
        setConnecting(true)
        sessionStorage.setItem('ospa.calendar', 'pending')
        location.assign('/auth/feishu/calendar')
      }}>{status === 'off' ? '连接日历' : '重新授权'}</SaveButton>}
      {status !== 'off' && <button className="btn" disabled={busy || connecting} onClick={() => setConfirming(true)}>断开连接</button>}
    </div>
    {feedback}
    {confirming && <Disconnect close={() => setConfirming(false)} />}
  </section>
}

export function Settings() {
  const me = useMe()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function logout() {
    setBusy(true)
    setError('')
    try {
      await endSession()
      window.dispatchEvent(new Event('signed-out'))
    } catch (err) {
      setError(message(err))
    } finally {
      setBusy(false)
    }
  }
  return <>
    <header><h2>设置</h2><p>{me.name} · {me.orgName}</p><div className="end">
      <SaveButton className="btn" busy={busy} busyText="正在退出" onClick={logout}>退出登录</SaveButton>
    </div></header>
    {error && <p role="alert"><Status kind="bad">{error}</Status></p>}
    <div className="two">
      <div className="stack">
        <CalendarSettings />
        <section className="panel"><VisibilityGuide /></section>
        {me.role === 'manager' && <>
          <Members />
          <Apps onChange={refreshMe} />
        </>}
      </div>
      <CliSetup />
    </div>
  </>
}

export function Approval({ code }: { code: string }) {
  const [decision, setDecision] = useState('')
  const me = useMe()
  return <main className="approval">
    <header><h2>命令行登录</h2><p>{me.name} · {me.orgName}</p></header>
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
      <h3>允许「{login.name}」以你的身份登录吗？</h3>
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
