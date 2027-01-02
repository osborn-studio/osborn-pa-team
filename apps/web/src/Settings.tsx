import { useEffect, useEffectEvent, useId, useRef, useState, type ReactNode } from 'react'
import type { Block, CliToken, Member } from '@ospa/contract'
import { useLoad, withLarkMeta } from './api'
import { Apps, Expiry, LastUse } from './Apps'
import { addDays, calendarDate, range, shanghai, time, today } from './dates'
import { Icon } from './icons'
import { BlockButton } from './Schedule'
import { session } from './storage'
import {
  Dialog, Empty, Load, managerNames, SaveButton, Segments, Status, useMe, useNow, useQuestion, useWrite,
} from './ui'

function CalendarLine() {
  const { status, failing } = useMe().calendar
  if (status === 'off') return '还没有连接'
  if (status === 'expired') return <Status kind="bad">授权已失效</Status>
  if (failing) return <Status kind="bad">上次同步没有成功</Status>
  return status === 'read' ? '只读' : '双向同步'
}

const parts = [
  { id: 'sync', title: '飞书日历同步', line: <CalendarLine />, page: <CalendarSettings /> },
  { id: 'visibility', title: '谁能看到我的内容', line: '默认可见范围和负责人名单', page: <Visibility /> },
  { id: 'members', title: '成员管理', line: '更改身份、停用或启用成员', managers: true, page: <Members /> },
  { id: 'apps', title: '对接其他产品', line: '管理对接权限和密钥', managers: true, page: <Apps onChange={refreshMe} /> },
  { id: 'cli', title: '命令行和 AI 工具', line: '电脑登录、安装说明', page: <CliSetup /> },
]

export function Back() {
  const agent = navigator.userAgent
  if (/(Lark|Feishu)\//i.test(agent) && /Android|iPhone|Mobile/i.test(agent)) return null
  return <a className="set-back" href="#more"><Icon name="left" />更多</a>
}

export function PageLink({ href, title, line, index }: {
  href: string, title: string, line: ReactNode, index?: boolean
}) {
  return <li><a href={href} className="li">
    <div className="bd">
      {index ? <h2 className="t">{title}</h2> : <span className="t">{title}</span>}
      <span className="m">{line}</span>
    </div>
    <Icon name="right" />
  </a></li>
}

export function SettingsLinks({ index }: { index?: boolean }) {
  const me = useMe()
  return <ul className="set-links">{parts.filter(p => !p.managers || me.role === 'manager').map(p =>
    <PageLink key={p.id} href={'#settings/' + p.id} title={p.title} line={p.line} index={index} />)}</ul>
}

export function Settings({ id }: { id?: string }) {
  const me = useMe()
  const part = parts.find(p => p.id === id)
  if (!part) return <>
    <Back />
    <header className="set-head"><div><h1>设置</h1><p>{me.name} · {me.orgName}</p></div></header>
    <section className="panel"><SettingsLinks index /></section>
  </>
  if (part.managers && me.role !== 'manager') return <>
    <Back />
    <header className="set-head"><div><h1>{part.title}</h1><p>没有权限查看，只有负责人能打开这一页</p></div></header>
  </>
  return <><Back />{part.page}</>
}

export function VisibilityGuide() {
  const me = useMe()
  const managers = managerNames(me)
  return <>
    <h2>谁能看到我的内容</h2>
    <p>目标、任务和安排默认对你和公司负责人{managers && '（' + managers + '）'}可见。任务的指派人和负责人也能看到任务。</p>
    <p>项目可见还包括项目负责人和参与人。OKR 默认全公司可见。选「仅自己可见」后，其他人只能看到忙碌时间，看不到标题。</p>
  </>
}

function refreshMe() {
  window.dispatchEvent(new Event('members-changed'))
}

function dateText(date: string) {
  const now = today()
  if (date === now) return '今天'
  if (date === addDays(now, -1)) return '昨天'
  if (date === addDays(now, 1)) return '明天'
  return calendarDate(date, now)
}

function Visibility() {
  const me = useMe()
  const viewers = me.canSeeMe.filter(person => person.id !== me.id)
  return <>
    <header className="set-head">
      <div><h1>任务、目标和安排默认上级可见</h1><p>每条内容都可以在编辑时单独改。</p></div>
    </header>
    <div className="two set-two">
      <section className="panel">
        <table className="set-visibility">
          <thead><tr><th scope="col">内容</th><th scope="col">默认谁能看到</th></tr></thead>
          <tbody>
            <tr><th scope="row">目标、任务、安排</th><td>你和公司负责人</td></tr>
            <tr><th scope="row">项目</th><td>还包括项目负责人和参与人</td></tr>
            <tr><th scope="row">OKR</th><td>全公司</td></tr>
          </tbody>
        </table>
        <p>任务的指派人和负责人也能看到任务。</p>
        <p>选「仅自己可见」后，其他人只能看到忙碌时间，看不到标题。</p>
        <p className="meta">关联项目的目标和任务默认项目可见。子任务优先沿用上级任务的可见范围，不能沿用时，默认上级可见。为任务或目标排的时间默认沿用它的可见范围。</p>
      </section>
      <aside className="panel">
        <header className="sh"><h2>能看到「上级可见」内容的人</h2></header>
        {viewers.length ? <ul>{viewers.map(person => <li className="li" key={person.id}>
          {person.app ? '应用 ' + person.name : person.name}
        </li>)}</ul> : <Empty>现在没有别的负责人</Empty>}
      </aside>
    </div>
  </>
}

type MemberAction = 'role' | 'active'

function MemberRow({ member, locked }: { member: Member, locked: boolean }) {
  const me = useMe()
  const reason = useId()
  const { busy, save, feedback } = useWrite()
  const [question, setQuestion] = useState<MemberAction>()
  const [pending, setPending] = useState<MemberAction>()
  const manager = member.role === 'manager'
  const role = manager ? '改为成员' : '设为负责人'
  const status = member.active ? '停用' : '启用'
  const identity = manager ? '负责人' : '成员'
  const changingRole = question === 'role'
  const action = changingRole ? '把' + member.name + role : status + member.name
  const effect = changingRole
    ? manager
      ? '将只能看到自己的、和自己有关的，以及全公司可见的内容，不能再管理成员和对接。已有内容不变。其他安排只显示忙碌时间。'
      : '将能查看同事除「仅自己可见」外的内容，修改其中的目标、任务、项目和 OKR，还能管理成员和对接，但不能修改别人的安排。'
    : member.active ? '停用后，网页和命令行会立即退出登录。' : '启用后，可以重新登录，原来的身份和内容不变。'

  function change() {
    if (!question || busy || locked) return
    setPending(question)
    setQuestion(undefined)
    return save('PATCH /api/members/:id', {
      params: { id: member.id },
      body: changingRole ? { role: manager ? 'member' : 'manager' } : { active: !member.active },
    }, '成员已更新', refreshMe)
  }

  function button(type: MemberAction, title: string) {
    return <SaveButton className="btn" busy={busy && pending === type} disabled={busy}
      aria-disabled={locked || undefined} aria-describedby={locked ? reason : undefined}
      onClick={() => { if (!locked) setQuestion(type) }}>{title}</SaveButton>
  }

  return <li className="li set-row">
    <span className="set-avatar" aria-hidden="true">{Array.from(member.name)[0]}</span>
    <div className="bd">
      <div className="t"><span>{member.name}</span>{me.id === member.id && <span className="tag">你</span>}</div>
      <div className="m">
        <span>{identity}</span>
        {member.lastActiveAt
          ? <time dateTime={member.lastActiveAt}>上次使用 {dateText(shanghai(member.lastActiveAt).slice(0, 10))}</time>
          : '没有使用记录'}
      </div>
      {locked && <div className="meta" id={reason}>至少要有一位负责人</div>}
      {feedback}
    </div>
    <div className="acts" role="group" aria-label={member.name}>
      {button('role', role)}
      {button('active', status)}
    </div>
    {question && <Dialog title={action + '？'} onClose={() => setQuestion(undefined)}>
      <table className="chg">
        <thead><tr><th scope="col">变更项</th><th scope="col">现在</th><th scope="col">之后</th></tr></thead>
        <tbody><tr>
          <th scope="row">{changingRole ? '身份' : '状态'}</th>
          <td>{changingRole ? identity : member.active ? '正常' : '已停用'}</td>
          <td>{changingRole ? manager ? '成员' : '负责人' : member.active ? '已停用' : '正常'}</td>
        </tr></tbody>
      </table>
      <p className="set-effect">{changingRole && !member.active && '启用后，'}{effect}</p>
      <footer className="actions">
        <button className="btn" onClick={() => setQuestion(undefined)}>先不修改</button>
        <button className="btn primary" onClick={change}>{action}</button>
      </footer>
    </Dialog>}
  </li>
}

function Members() {
  const members = useLoad('GET /api/members')
  const items = members.error ? undefined : members.data?.items
  const active = items?.filter(m => m.active)
  const inactive = items?.filter(m => !m.active)
  const managers = active?.filter(m => m.role === 'manager').length

  function row(member: Member) {
    const locked = member.active && member.role === 'manager' && managers === 1
    return <MemberRow key={member.id + member.role + locked} member={member} locked={locked} />
  }
  return <>
    <header className="set-head">
      <div>
        <h1>{active?.length ? active.length + ' 位成员，' + managers + ' 位负责人' : '成员管理'}</h1>
        <p>负责人可以看团队、给人指派任务。同事第一次登录后会出现在这里。</p>
      </div>
    </header>
    <Load state={members} what="成员列表" />
    {active && <div className="stack">
      <section className="panel">
        {active.length ? <ul>{active.map(row)}</ul> : <Empty>还没有在用的成员</Empty>}
      </section>
      {!!inactive?.length && <section className="panel">
        <header className="sh"><h2>已停用</h2><span className="n">{inactive.length}</span></header>
        <ul>{inactive.map(row)}</ul>
      </section>}
    </div>}
  </>
}

function Device({ token, heading }: { token: CliToken, heading: React.RefObject<HTMLHeadingElement | null> }) {
  const row = useRef<HTMLLIElement>(null)
  const { busy, save, feedback } = useWrite()
  const { ask, question } = useQuestion()

  function focusNext() {
    const next = row.current?.nextElementSibling?.querySelector<HTMLButtonElement>('button:enabled')
    const target = next ?? heading.current
    target?.focus()
  }

  return <li ref={row} className="li set-row">
    <div className="bd">
      <div className="t">{token.name}</div>
      <div className="m"><LastUse at={token.lastUsedAt} /><Expiry at={token.expiresAt} days={14} /></div>
      {feedback}
    </div>
    <SaveButton className="btn" busy={busy} busyText="正在撤销" onClick={() =>
      ask('撤销登录', '先不撤销', '撤销后，「' + token.name + '」需要重新登录才能继续使用。', () =>
        save('DELETE /api/cli/tokens/:id', { params: { id: token.id } }, '已撤销登录', focusNext))
    }>撤销登录</SaveButton>
    {question}
  </li>
}

function CliSetup() {
  const heading = useRef<HTMLHeadingElement>(null)
  const tokens = useLoad('GET /api/cli/tokens')
  const now = useNow()
  const items = tokens.error ? undefined : tokens.data?.items
  const count = items?.filter(token => Date.parse(token.expiresAt) > now).length
  return <>
    <header className="set-head">
      <div>
        <h1>{count === undefined ? '命令行和 AI 工具' : count ? count + ' 台电脑已登录' : '还没有登录的电脑'}</h1>
        <p>命令行和 AI 工具以你的身份查看、修改，只能做你自己能做的事。</p>
      </div>
    </header>
    <div className="two set-two">
      <section className="panel">
        <header className="sh"><h2 ref={heading} tabIndex={-1}>已登录的电脑</h2></header>
        <Load state={tokens} what="已登录的电脑" />
        {items && (items.length ? <ul>{items.map(token => <Device key={token.id} token={token} heading={heading} />)}</ul>
          : <Empty>在电脑上运行安装和登录命令，登录后就会显示在这里。</Empty>)}
      </section>
      <Installation />
    </div>
  </>
}

function Installation() {
  const [system, setSystem] = useState(() => /Windows/i.test(navigator.userAgent) ? 'Windows' : 'Mac 或 Linux')
  const terminal = system === 'Windows' ? ' PowerShell' : '终端'
  const url = location.origin + '/cli/ospa.mjs'
  const install = system === 'Windows'
    ? `curl.exe -fsSLo "$env:TEMP\\ospa.mjs" ${url}; if ($?) { node "$env:TEMP\\ospa.mjs" install }`
    : `curl -fsSLo "\${TMPDIR:-/tmp}/ospa.mjs" --compressed ${url} && node "\${TMPDIR:-/tmp}/ospa.mjs" install`
  return <aside className="panel">
    <header className="sh"><h2><span className="set-phone">在电脑上操作</span><span className="set-desktop">安装和登录</span></h2></header>
    <ol className="set-steps">
      <li>
        <p>请先安装 <a href="https://nodejs.org/zh-cn/download">Node.js 22 或更高版本</a>，再确认你的电脑系统。</p>
        <div role="group" aria-label="电脑系统">
          <Segments options={['Mac 或 Linux', 'Windows']} value={system} onChange={setSystem} />
        </div>
      </li>
      <li>
        <p>打开{terminal}，复制下面的命令，粘贴后按回车安装 ospa。以后再次运行这条命令就能更新。</p>
        <pre className="set-command" tabIndex={0}>{install}</pre>
      </li>
      <li>
        <p>重新打开{terminal}，运行下面的命令。用浏览器打开显示的网址，核对确认码并确认登录。</p>
        <pre className="set-command" tabIndex={0}>ospa login</pre>
      </li>
      <li>
        <p>安装时，Claude Code、Codex、Kimi Code、ZCode 等 AI 工具也会学会使用 ospa。登录后，你可以直接说「在 Osborn PA 团队版里看看我今天有什么安排」。</p>
        <p>请允许 Codex 在运行 ospa 时联网。</p>
        <p>如果 AI 工具没有终端，请在电脑的{terminal}里运行 <code>ospa mcp config</code>，把输出粘贴到工具的 MCP 设置里。</p>
      </li>
    </ol>
    <p className="note">AI 工具读取的内容会发送给该工具的模型提供商。</p>
  </aside>
}

function Disconnect({ close }: { close: () => void }) {
  const { busy, save, feedback } = useWrite(close)
  return <Dialog title="断开连接" onClose={close} busy={busy}>
    <p>断开后，飞书日程不再显示在这里，你排的时间也不再写入飞书。已写进飞书的日程会保留。</p>
    {feedback}
    <footer className="actions">
      <button className="btn" disabled={busy} onClick={close}>取消</button>
      <SaveButton className="btn primary" busy={busy} busyText="正在断开" onClick={() =>
        save('DELETE /api/calendar', {}, '已断开飞书日历', refreshMe)}>确认断开</SaveButton>
    </footer>
  </Dialog>
}

function CalendarSettings() {
  const { calendar } = useMe()
  const { status, lastSyncAt, failing } = calendar
  const writable = status === 'write'
  const active = status === 'read' || writable
  const { busy, save, feedback } = useWrite()
  const [connecting, setConnecting] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const [requested, setRequested] = useState<typeof calendar>()

  useEffect(() => {
    function restored(event: PageTransitionEvent) {
      if (event.persisted) setConnecting(false)
    }
    window.addEventListener('pageshow', restored)
    return () => window.removeEventListener('pageshow', restored)
  }, [])

  // A successful POST only queues the sync. Check again until the timestamp changes.
  useEffect(() => {
    if (!active || (lastSyncAt && lastSyncAt !== requested?.lastSyncAt)) return
    let timer = setTimeout(function check() {
      refreshMe()
      timer = setTimeout(check, 60000)
    }, 5000)
    return () => clearTimeout(timer)
  }, [active, lastSyncAt, requested])

  function sync(retry: boolean) {
    setRetrying(retry)
    return save('POST /api/calendar/sync', {}, '已开始同步', () => setRequested(calendar)).finally(refreshMe)
  }

  const actions = <>
    <div className="actions">
      {writable && <SaveButton className="btn primary" busy={busy && !retrying} busyText="正在同步"
        disabled={busy || connecting} onClick={() => sync(false)}>立即同步</SaveButton>}
      {(!writable || failing) && <SaveButton className={writable ? 'btn' : 'btn primary'} busy={connecting}
        busyText="正在连接" disabled={busy} onClick={() => {
          setConnecting(true)
          session.write('ospa.calendar', JSON.stringify({ status, failing }), 10)
          location.assign(withLarkMeta('/auth/feishu/calendar'))
        }}>{status === 'off' ? '连接飞书日历' : '重新授权'}</SaveButton>}
      {status !== 'off' && <button className="btn text" disabled={busy || connecting}
        onClick={() => setConfirming(true)}>断开连接</button>}
    </div>
    {feedback}
  </>
  return <>
    <div className="two set-two">
      <div className="stack">
        {writable ? <SyncQueue actions={actions} retry={
          <SaveButton className="btn small" busy={busy && retrying} busyText="正在重试"
            disabled={busy || connecting} onClick={() => sync(true)}>重试</SaveButton>
        } /> : <SyncHead actions={actions} />}
      </div>
      <aside className="panel">
        <header className="sh"><h2>同步规则</h2></header>
        <dl className="set-rules">
          <dt>你在这里排的时间</dt><dd>会写进飞书日历，两边都能改。</dd>
          <dt>飞书里的日程</dt><dd>会显示在这里，带锁，只能在飞书里改。</dd>
          <dt>同事在飞书里看到什么</dt><dd>只有设为「全公司可见」的安排会显示标题，其余显示忙碌。</dd>
          <dt>在这里谁能看到飞书日程</dt><dd>同事只看到你忙碌的时间。负责人能看到飞书日程的标题，飞书里设为私密的除外。标为空闲或已拒绝的日程不会显示。</dd>
          <dt>同步失败</dt><dd>安排不会丢，可以继续用，重试后再写进飞书。</dd>
        </dl>
      </aside>
    </div>
    {confirming && status !== 'off' && <Disconnect close={() => setConfirming(false)} />}
  </>
}

function SyncHead({ actions, failed }: { actions: ReactNode, failed?: number }) {
  const { status, lastSyncAt, failing } = useMe().calendar
  const error = (status === 'read' || status === 'write') && failing
  const titles = {
    off: '还没有连接飞书日历', expired: '飞书日历授权已失效', read: '飞书日程只能看，还不能写',
    write: lastSyncAt ? '已和飞书日历双向同步' : '正在进行第一次同步',
  }
  const title = failed ? failed + ' 段安排没有写进飞书' : error ? '上次同步没有成功' : titles[status]
  return <header className="set-sync">
    <h1>{failed || error || status === 'expired' ? <Status kind="bad">{title}</Status> : title}</h1>
    {status === 'off' && <p>连接后，飞书里的日程会显示在这里，你在这里排的时间也会写进飞书日历。</p>}
    {status === 'read' && <p>飞书日程已显示在日历里。重新授权后可双向同步，你排的时间也会写进飞书。</p>}
    {status === 'expired' && <p>请重新授权，同步会从上次的位置继续。不用先断开。</p>}
    {error && <>
      {!!failed && <Status kind="bad">上次同步没有成功</Status>}
      <p>系统会自动重试。如果一直不成功，请重新授权。</p>
    </>}
    {(status === 'read' || error || (status !== 'off' && lastSyncAt)) && <div className="actions meta">
      {error && <span className="tag">{status === 'read' ? '只读' : '双向同步'}</span>}
      {lastSyncAt ? <time dateTime={lastSyncAt}>
        上次成功同步 {dateText(shanghai(lastSyncAt).slice(0, 10))} {time(lastSyncAt)}
      </time> : <span>正在进行第一次同步</span>}
    </div>}
    {actions}
  </header>
}

function SyncQueue({ actions, retry }: { actions: ReactNode, retry: ReactNode }) {
  const me = useMe()
  const date = today()
  const from = addDays(date, -7)
  const to = addDays(date, 50)
  const blocks = useLoad('GET /api/blocks', { query: { from, to, user: me.id } }, { poll: true })
  const { lastSyncAt } = me.calendar
  const previous = useRef(lastSyncAt)
  const reload = useEffectEvent(blocks.retry)
  useEffect(() => {
    if (previous.current === lastSyncAt) return
    previous.current = lastSyncAt
    reload()
  }, [lastSyncAt])

  const mine = blocks.error ? undefined : blocks.data?.items.filter(b =>
    b.owner.id === me.id && !b.busyOnly && b.source === 'app')
  const failed = mine?.filter(b => b.sync === 'failed')
  const pending = mine?.filter(b => b.sync === 'pending')
  return <>
    <SyncHead actions={actions} failed={failed?.length} />
    <Load state={blocks} what="安排列表" />
    {mine && <div className="meta">检查范围：{dateText(from)} 至 {dateText(to)}</div>}
    {!!failed?.length && <QueueList blocks={failed} retry={retry} />}
    {!!pending?.length && <QueueList blocks={pending} />}
    {mine && !failed?.length && !pending?.length && <Empty>没有等待写进飞书的安排</Empty>}
  </>
}

function blockTime(block: Block) {
  const from = shanghai(block.start).slice(0, 10)
  const to = shanghai(block.end).slice(0, 10)
  const date = dateText(from)
  if (block.allDay) return date + ' 全天'
  if (from === to) return date + ' ' + range(block.start, block.end)
  return date + ' ' + time(block.start) + ' 至 ' + dateText(to) + ' ' + time(block.end)
}

function QueueList({ blocks, retry }: { blocks: Block[], retry?: ReactNode }) {
  return <section className="panel">
    <header className="sh">
      <h2>{retry ? '失败，可重试' : '待同步'}</h2><span className="n">{blocks.length}</span>
      {retry && <div className="actions">{retry}</div>}
    </header>
    <ul>{blocks.map(block => <li className="li" key={block.id}>
      <div className="bd">
        <div className="t"><BlockButton block={block} /></div>
        <div className="m">
          {retry ? <Status kind="bad">没有写进飞书</Status> : <Status kind="note">待同步到飞书</Status>}
          <span>{blockTime(block)}</span>
        </div>
      </div>
    </li>)}</ul>
  </section>
}
