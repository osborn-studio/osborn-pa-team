import { useEffect, useState } from 'react'
import { UserCode, type CliToken, type Member } from '@ospa/contract'
import { endSession, message, useLoad } from './api'
import { Apps } from './Apps'
import { shanghai } from './dates'
import { showCliSetup, writeHint } from './entry'
import { Dialog, Empty, Load, managerNames, Segments, useMe, useWrite } from './ui'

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
  const manager = member.role === 'manager'
  const change = (action: 'role' | 'active') => {
    const label = action === 'role' ? (manager ? '设为成员' : '设为负责人') : (member.active ? '停用' : '启用')
    const warning = action === 'active' && member.active ? '停用后，网页和命令行会立即退出登录。' : ''
    if (!confirm('确定将「' + member.name + '」' + label + '吗？' + warning)) return
    return save('PATCH /api/members/:id', {
      params: { id: member.id },
      body: action === 'role' ? { role: manager ? 'member' : 'manager' } : { active: !member.active },
    }, '成员已更新', refreshMe)
  }
  return <div className="row wrap">
    <div className="grow">{member.name}<div className="meta">{manager ? '负责人' : '成员'} · {member.active ? '正常' : '已停用'}</div></div>
    <button className="btn" disabled={busy} onClick={() => change('role')}>{busy ? '更新中…' : manager ? '设为成员' : '设为负责人'}</button>
    <button className="btn" disabled={busy} onClick={() => change('active')}>{busy ? '更新中…' : member.active ? '停用' : '启用'}</button>
    {feedback}
  </div>
}

function Members() {
  const members = useLoad('GET /api/members')
  return <section className="panel">
    <h3>成员管理</h3>
    <Load state={members} />
    {members.data?.items.map(m => <MemberRow key={m.id} member={m} />)}
  </section>
}

function Device({ token }: { token: CliToken }) {
  const { busy, save, feedback } = useWrite()
  return <div className="row wrap">
    <div className="grow">{token.name}
      <div className="meta">{token.lastUsedAt ? '上次使用 ' + shanghai(token.lastUsedAt).replace('T', ' ') : '尚未使用'} · {shanghai(token.expiresAt).slice(0, 10)} 到期</div>
    </div>
    <button className="btn" disabled={busy} onClick={() => {
      if (confirm('撤销「' + token.name + '」的登录？这台电脑需要重新登录才能继续使用。')) {
        void save('DELETE /api/cli/tokens/:id', { params: { id: token.id } }, '已撤销登录')
      }
    }}>{busy ? '撤销中…' : '撤销登录'}</button>
    {feedback}
  </div>
}

function CliInstructions() {
  const [system, setSystem] = useState(() => /Windows/i.test(navigator.userAgent) ? 'Windows' : 'Mac 或 Linux')
  const terminal = system === 'Windows' ? ' PowerShell' : '终端'
  const url = location.origin + '/cli/ospa.mjs'
  const install = system === 'Windows'
    ? `curl.exe -fsSLo "$env:TEMP\\ospa.mjs" ${url}; if ($?) { node "$env:TEMP\\ospa.mjs" install }`
    : `curl -fsSLo "\${TMPDIR:-/tmp}/ospa.mjs" --compressed ${url} && node "\${TMPDIR:-/tmp}/ospa.mjs" install`
  return <>
    <p>请先安装 <a href="https://nodejs.org/zh-cn/download">Node.js 22 或更高版本</a>，再确认你的电脑系统。</p>
    <div role="group" aria-label="电脑系统">
      <Segments options={['Mac 或 Linux', 'Windows']} value={system} onChange={setSystem} />
    </div>
    <p><strong>命令 1</strong>　打开{terminal}，复制下面的命令，粘贴后按回车安装 ospa。以后再次运行命令 1 就能更新。</p>
    <pre style={{ whiteSpace: 'pre-wrap', userSelect: 'all' }}>{install}</pre>
    <p><strong>命令 2</strong>　重新打开{terminal}，运行下面的命令。用浏览器打开显示的网址，核对确认码并确认登录。</p>
    <pre style={{ userSelect: 'all' }}>ospa login --server {location.origin}</pre>
    <p>在支持 ospa 的 AI 工具中，请先核对团队版账号和授权范围，再查询今天的安排。</p>
    <p>请允许 Codex 在运行 ospa 时联网。</p>
    <p>如果 AI 工具没有终端，请在电脑的{terminal}里运行 <code>ospa mcp config</code>，把输出粘贴到工具的 MCP 设置里。</p>
  </>
}

function CliSetup() {
  const tokens = useLoad('GET /api/cli/tokens')
  const enabled = showCliSetup()
  return <section className="panel">
    <h3>命令行和 AI 工具</h3>
    <p>飞书登录不会自动授权 AI 工具。请只确认自己发起、确认码一致的设备登录。</p>
    {enabled ? <CliInstructions /> : <p>请联系管理员确认可用的命令行和 MCP 入口。你可以在此查看和撤销已登录的设备。</p>}
    <p className="note">AI 工具读取的内容可能会发送给该工具的模型提供商。</p>
    <h4>已登录的电脑</h4>
    <Load state={tokens} />
    {tokens.data?.items.length === 0 && <Empty>还没有登录的电脑。{enabled && '运行上面的命令开始登录。'}</Empty>}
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
        <button className="btn danger" disabled={busy} onClick={() =>
          save('DELETE /api/calendar', {}, '已断开飞书日历', refreshMe)}>{busy ? '断开中…' : '确认断开'}</button>
      </div>
    </footer>
  </Dialog>
}

function CalendarSettings() {
  const { calendar } = useMe()
  const { status, lastSyncAt, failing } = calendar
  const active = status === 'read' || status === 'write'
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
    <h3>飞书日历{tag && <>　<span className="tag">{tag}</span></>}</h3>
    {status === 'off' && <p>连接后，飞书里的日程会显示在这里，你在这里排的时间也会写进飞书日历。</p>}
    {status === 'read' && <p>飞书日程已显示在日历里。重新授权后可双向同步，你排的时间也会写进飞书。</p>}
    {status === 'expired' && <p>请确认飞书主日历读取权限并重新授权。待同步安排已保留，无需断开连接。</p>}
    {active && <p>{lastSyncAt ? '上次同步 ' + shanghai(lastSyncAt).replace('T', ' ') : '正在进行第一次同步'}</p>}
    {active && failing && <p className="late">上次同步没有成功，系统会自动重试。</p>}
    <p className="meta">同事只看到你忙碌的时间。负责人能看到飞书日程的标题，飞书里设为私密的除外。标为空闲或已拒绝的日程不会显示。</p>
    <div className="actions">
      {status === 'write' ? <button className="btn primary" disabled={busy} onClick={() =>
        save('POST /api/calendar/sync', {}, '已开始同步', () => {
          setRequested(calendar)
          refreshMe()
        })}>{busy ? '同步中…' : '立即同步'}</button>
        : <button className="btn primary" disabled={connecting} onClick={() => {
          setConnecting(true)
          writeHint('ospa.calendar', 'pending')
          location.assign('/auth/feishu/calendar')
        }}>{connecting ? '连接中…' : status === 'off' ? '连接日历' : '重新授权'}</button>}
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
      <button className="btn" disabled={busy} onClick={logout}>{busy ? '退出中…' : '退出登录'}</button>
    </div></header>
    {error && <p className="late" role="alert">{error}</p>}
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
        ? <Decision code={code} done={setDecision} /> : <p role="alert">确认码格式不正确，请在电脑上核对团队版地址并重新登录。</p>}
      <a href="/">返回今日</a>
    </div>
  </main>
}

function Decision({ code, done }: { code: string, done: (message: string) => void }) {
  const info = useLoad('GET /api/cli/login/:userCode', { params: { userCode: code } })
  const { busy, save, feedback } = useWrite()
  const login = info.data
  const valid = login && code === login.userCode && Date.parse(login.expiresAt) > Date.now()
  return <>
    <Load state={info} />
    {valid && !info.error ? <>
      <h3>允许「{login.name}」以你的身份登录吗？</h3>
      <p>请核对终端上的确认码。如果不是你本人发起，或确认码不同，请拒绝。</p>
      <strong className="score">{login.userCode}</strong>
      <p className="meta">确认码在上海时间 {shanghai(login.expiresAt).replace('T', ' ')} 失效。</p>
      <div className="actions">
        <button className="btn primary" disabled={busy} onClick={() => save('POST /api/cli/login/:userCode/approve',
          { params: { userCode: code } }, '已允许登录', () => done('已允许登录，请回到终端继续。'))}>{busy ? '处理中…' : '允许'}</button>
        <button className="btn" disabled={busy} onClick={() => save('POST /api/cli/login/:userCode/deny',
          { params: { userCode: code } }, '已拒绝登录', () => done('已拒绝登录，这台电脑无法访问你的内容。'))}>{busy ? '处理中…' : '拒绝'}</button>
      </div>
      {feedback}
    </> : (login || info.error) && <p>如果确认码失效，请核对获准的团队版地址，重新运行 ospa login --server URL。</p>}
  </>
}
