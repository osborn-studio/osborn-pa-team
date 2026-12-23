import { useContext, useState } from 'react'
import { UserCode, type CliToken, type Member } from '@ospa/contract'
import { useLoad, message, sessionAction } from './api'
import { shanghai } from './dates'
import { Empty, Load, managerNames, Notify, Segments, useMe, useWrite } from './ui'

export function VisibilityGuide() {
  const me = useMe()
  const managers = managerNames(me)
  return <>
    <h3>谁能看到我的内容</h3>
    <p>目标、任务和安排默认对你和公司负责人{managers && '（' + managers + '）'}可见。任务的指派人和负责人也能看到任务。</p>
    <p>项目可见还包括项目负责人和参与人。OKR 默认全公司可见。选「仅自己可见」后，其他人只能看到忙碌时间，看不到标题。</p>
  </>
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
    }, '成员已更新', () => window.dispatchEvent(new Event('members-changed')))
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
    <pre style={{ whiteSpace: 'pre-wrap', userSelect: 'all' }}>{install}</pre>
    <p><strong>命令 2</strong>　重新打开{terminal}，运行下面的命令。用浏览器打开显示的网址，核对确认码并确认登录。</p>
    <pre style={{ userSelect: 'all' }}>ospa login</pre>
    <p>安装时，Claude Code、Codex、Kimi Code、ZCode 等 AI 工具也会学会使用 ospa。登录后，你可以直接说「在 Osborn PA 团队版里看看我今天有什么安排」。</p>
    <p>请允许 Codex 在运行 ospa 时联网。</p>
    <p className="note">AI 工具读取的内容会发送给该工具的模型提供商。</p>
    <h4>已登录的电脑</h4>
    <Load state={tokens} />
    {tokens.data?.items.length === 0 && <Empty>还没有登录的电脑。运行上面的命令开始登录。</Empty>}
    {tokens.data?.items.map(token => <Device key={token.id} token={token} />)}
  </section>
}

export function Settings() {
  const me = useMe()
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const notify = useContext(Notify)
  async function act(action: 'subscribe' | 'logout') {
    setBusy(action)
    setError('')
    try {
      await sessionAction(action === 'logout' ? '/auth/logout' : '/api/probe/subscribe')
      if (action === 'logout') window.dispatchEvent(new Event('signed-out'))
      else notify('订阅成功')
    } catch (err) {
      setError(message(err))
    } finally {
      setBusy('')
    }
  }
  return <>
    <header><h2>设置</h2><p>{me.name} · {me.orgName}</p><div className="end">
      <button className="btn" disabled={!!busy} onClick={() => act('logout')}>{busy === 'logout' ? '退出中…' : '退出登录'}</button>
    </div></header>
    {error && <p className="late" role="alert">{error}</p>}
    <div className="two">
      <div className="stack">
        <section className="panel">
          <h3>飞书日历　<span className="tag">{me.calendarConnected ? '已连接' : '未连接'}</span></h3>
          <p>先授权日历，再订阅飞书日程变更。</p>
          <div className="actions">
            <button className="btn" disabled={!!busy} onClick={() => {
              setBusy('connect')
              sessionStorage.setItem('ospa.calendar', 'pending')
              location.assign('/auth/feishu/calendar')
            }}>
              {busy === 'connect' ? '连接中…' : me.calendarConnected ? '重新授权' : '连接日历'}</button>
            <button className="btn primary" disabled={!me.calendarConnected || !!busy} onClick={() => act('subscribe')}>
              {busy === 'subscribe' ? '订阅中…' : '开始订阅'}</button>
          </div>
        </section>
        <section className="panel"><VisibilityGuide /></section>
        {me.role === 'manager' && <Members />}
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
        ? <Decision code={code} done={setDecision} /> : <p role="alert">确认码格式不正确，请在电脑上重新运行 ospa login。</p>}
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
    </> : (login || info.error) && <p>如果确认码失效，请在电脑上重新运行 ospa login。</p>}
  </>
}
