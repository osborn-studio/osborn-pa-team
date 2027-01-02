import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { UpdateMember, type Block, type Me, type Member } from '@ospa/contract'
import { App } from './App'
import { addDays, today } from './dates'
import { Back, Settings, VisibilityGuide } from './Settings'
import { session } from './storage'
import { Account } from './ui'
import { fake, list, me, now, other, self } from './fake'

afterEach(() => {
  cleanup()
  localStorage.clear()
  sessionStorage.clear()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const admin: Member = { ...self, active: true, lastActiveAt: now, role: 'manager' }
const member: Me = { ...me, role: 'member', canSeeMe: [{ ...other, app: false }] }
const colleague: Member = { ...other, active: true, lastActiveAt: null, role: 'manager' }

async function click(name: string | RegExp) {
  fireEvent.click(await screen.findByRole('button', { name }))
}

it.each([
  ['Macintosh', 'Mac 或 Linux', 'Windows'],
  ['Windows NT 10.0', 'Windows', 'Mac 或 Linux'],
] as const)('设置页根据 %s 预选安装命令，也能切换系统', async (agent, initial, next) => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent)
  fake({}, '#settings/cli')
  render(<App />)
  const url = location.origin + '/cli/ospa.mjs'
  const commands = {
    'Mac 或 Linux': 'curl -fsSLo "${TMPDIR:-/tmp}/ospa.mjs" --compressed ' + url + ' && node "${TMPDIR:-/tmp}/ospa.mjs" install',
    Windows: 'curl.exe -fsSLo "$env:TEMP\\ospa.mjs" ' + url + '; if ($?) { node "$env:TEMP\\ospa.mjs" install }',
  }
  await screen.findByRole('button', { name: initial, pressed: true })
  expect(screen.getByText(/^curl/).textContent).toBe(commands[initial])
  expect(screen.getByRole('link', { name: /Node.js 22/ }).getAttribute('href')).toBe('https://nodejs.org/zh-cn/download')
  await click(next)
  expect(screen.getByRole('button', { name: next, pressed: true })).toBeTruthy()
  expect(screen.getByText(/^curl/).textContent).toBe(commands[next])
  expect(screen.getByText('ospa login')).toBeTruthy()
})

it('负责人可以调整角色并撤销命令行登录', async () => {
  const id = crypto.randomUUID()
  const patch = vi.fn((body: unknown) => ({ ...colleague, ...UpdateMember.parse(body) }))
  const revoke = vi.fn(() => undefined)
  fake({
    'GET /api/members': () => list(colleague, admin),
    ['PATCH /api/members/' + other.id]: patch,
    'GET /api/cli/tokens': () => list({ id, name: '测试电脑', createdAt: now, lastUsedAt: null, expiresAt: now }),
    ['DELETE /api/cli/tokens/' + id]: revoke,
  }, '#settings/members')
  render(<App />)
  const row = within((await screen.findByText(other.name)).closest('li')!)
  fireEvent.click(row.getByRole('button', { name: '改为成员' }))
  expect(patch).not.toHaveBeenCalled()
  const dialog = within(screen.getByRole('dialog'))
  expect(dialog.getByRole('table').textContent).toContain('身份负责人成员')
  expect(dialog.getByText(/不能再管理成员和对接。已有内容不变/)).toBeTruthy()
  fireEvent.click(dialog.getByRole('button', { name: '把周航改为成员' }))
  await waitFor(() => expect(patch).toHaveBeenCalledOnce())
  expect(patch.mock.calls[0]?.[0]).toEqual({ role: 'member' })
  await act(async () => {
    history.replaceState(null, '', '#settings/cli')
    window.dispatchEvent(new HashChangeEvent('hashchange'))
  })
  await click('撤销登录')
  expect(revoke).not.toHaveBeenCalled()
  expect(screen.getByText('撤销后，「测试电脑」需要重新登录才能继续使用。')).toBeTruthy()
  await click('先不撤销')
  expect(revoke).not.toHaveBeenCalled()
  await click('撤销登录')
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '撤销登录' }))
  await screen.findByText('已撤销登录')
  expect(revoke).toHaveBeenCalledOnce()
})

it.each([
  [['甲', '乙', '丙'], '乙', '丙'],
  [['甲', '乙'], '乙', null],
  [['甲'], '甲', null],
] as const)('撤销电脑 %s 中的 %s 后，焦点移到下一台电脑的按钮或列表标题', async (names, removed, next) => {
  let devices = names.map(name => ({
    name, id: crypto.randomUUID(), createdAt: now, lastUsedAt: null, expiresAt: now,
  }))
  const id = devices.find(device => device.name === removed)!.id
  fake({
    'GET /api/cli/tokens': () => list(...devices),
    ['DELETE /api/cli/tokens/' + id]: () => { devices = devices.filter(device => device.id !== id) },
  }, '#settings/cli')
  render(<App />)
  const row = (await screen.findByText(removed)).closest('li')!
  const revoke = within(row).getByRole('button', { name: '撤销登录' })
  revoke.focus()
  fireEvent.click(revoke)
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '撤销登录' }))
  await waitFor(() => expect(row.isConnected).toBe(false))
  const target = next ? within(screen.getByText(next).closest('li')!).getByRole('button', { name: '撤销登录' })
    : screen.getByRole('heading', { name: '已登录的电脑' })
  expect(document.activeElement).toBe(target)
})

const syncWarning = '系统会自动重试。如果一直不成功，请重新授权。'

it.each([
  ['off', '', '连接飞书日历', '连接后，飞书里的日程会显示在这里，你在这里排的时间也会写进飞书日历。'],
  ['read', '只读', '重新授权', '飞书日程已显示在日历里。重新授权后可双向同步，你排的时间也会写进飞书。'],
  ['write', '双向同步', '重新授权', '上次成功同步 2026-12-23 09:00'],
  ['expired', '授权已失效', '重新授权', '请重新授权，同步会从上次的位置继续。不用先断开。'],
] as const)('飞书日历 %s 显示授权入口和可见范围', async (status, tag, action, description) => {
  vi.setSystemTime('2027-01-03T12:00:00+08:00')
  const failing = status === 'read' || status === 'write'
  fake({}, '#settings/sync', { ...member, calendar: { status, lastSyncAt: status === 'write' ? now : null, failing } })
  const assign = vi.fn()
  vi.stubGlobal('location', { hash: '#settings/sync', search: '', href: location.href, assign })
  render(<App />)
  const button = await screen.findByRole('button', { name: action })
  const headline = failing ? '上次同步没有成功' : status === 'off' ? '还没有连接飞书日历' : '飞书日历授权已失效'
  expect(screen.getByRole('heading', { level: 1, name: headline })).toBeTruthy()
  if (failing) expect(screen.getByText(headline).closest('.st.bad')).toBeTruthy()
  if (tag) expect(screen.getByText(tag, { exact: status !== 'expired' })).toBeTruthy()
  expect(screen.getByText(description)).toBeTruthy()
  expect(screen.getByText('同事只看到你忙碌的时间。负责人能看到飞书日程的标题，飞书里设为私密的除外。标为空闲或已拒绝的日程不会显示。')).toBeTruthy()
  expect(!!screen.queryByRole('button', { name: '断开连接' })).toBe(status !== 'off')
  expect(!!screen.queryByRole('button', { name: '立即同步' })).toBe(status === 'write')
  expect(!!screen.queryByText('正在进行第一次同步')).toBe(status === 'read')
  expect(!!screen.queryByText(syncWarning)).toBe(failing)
  expect(button.classList.contains('primary')).toBe(status !== 'write')
  fireEvent.click(button)
  expect(assign).toHaveBeenCalledExactlyOnceWith('/auth/feishu/calendar')
  const started = Date.now()
  vi.setSystemTime(started + 10 * 60_000 - 1)
  expect(JSON.parse(session.read('ospa.calendar')!)).toEqual({ status, failing })
  vi.setSystemTime(started + 10 * 60_000)
  expect(session.read('ospa.calendar')).toBeNull()
})

it('从飞书后退恢复缓存页时解除正在连接，允许重新授权和断开连接', async () => {
  fake({}, '#settings/sync', { ...me, calendar: { status: 'read', lastSyncAt: now, failing: false } })
  vi.stubGlobal('location', { hash: '#settings/sync', search: '', href: location.href, assign: vi.fn() })
  render(<App />)
  await click('重新授权')
  fireEvent(window, new PageTransitionEvent('pageshow', { persisted: false }))
  expect(screen.getByRole('button', { name: '正在连接' }).matches(':disabled')).toBe(true)
  fireEvent(window, new PageTransitionEvent('pageshow', { persisted: true }))
  expect(screen.getByRole('button', { name: '重新授权' }).matches(':disabled')).toBe(false)
  expect(screen.getByRole('button', { name: '断开连接' }).matches(':disabled')).toBe(false)
})

it.each([0, 60000])('立即同步后飞书日历延迟 %i 毫秒更新，自动刷新至新时间', async delay => {
  vi.setSystemTime('2027-01-03T12:00:00+08:00')
  let calendar = { ...me.calendar, failing: true }
  const load = vi.fn(() => ({ ...me, calendar }))
  const sync = vi.fn(() => undefined)
  fake({ 'GET /api/me': load, 'POST /api/calendar/sync': sync }, '#settings/sync')
  render(<App />)
  const button = await screen.findByRole('button', { name: '立即同步' })
  expect(screen.getByText('双向同步')).toBeTruthy()
  expect(screen.getByText('上次成功同步 2026-12-23 09:00')).toBeTruthy()
  expect(screen.getByText(syncWarning)).toBeTruthy()
  vi.useFakeTimers()
  await act(async () => { fireEvent.click(button) })
  expect(sync).toHaveBeenCalledOnce()
  expect(load).toHaveBeenCalledTimes(2)
  await act(async () => { await vi.advanceTimersByTimeAsync(delay) })
  calendar = { ...calendar, lastSyncAt: '2026-12-23T02:00:00Z', failing: false }
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(screen.getByText('上次成功同步 2026-12-23 10:00')).toBeTruthy()
  expect(screen.queryByText(syncWarning)).toBeNull()
  expect(screen.queryByRole('button', { name: '重新授权' })).toBeNull()
  const calls = load.mock.calls.length
  await act(async () => { await vi.advanceTimersByTimeAsync(60000) })
  expect(load).toHaveBeenCalledTimes(calls)
})

it.each(['expired', 'read'] as const)('立即同步被拒后刷新授权状态为 %s，保留错误且不轮询', async status => {
  let calendar = me.calendar
  const load = vi.fn(() => ({ ...me, calendar }))
  const message = '请重新授权飞书日历。'
  fake({
    'GET /api/me': load,
    'POST /api/calendar/sync': () => Response.json({ error: { code: 'forbidden', message } }, { status: 403 }),
  }, '#settings/sync')
  render(<App />)
  const button = await screen.findByRole('button', { name: '立即同步' })
  calendar = { ...calendar, status }
  vi.useFakeTimers()
  await act(async () => { fireEvent.click(button) })
  expect(screen.getByRole('button', { name: '重新授权' })).toBeTruthy()
  expect(screen.queryByText('双向同步')).toBeNull()
  expect(screen.getByRole('alert').textContent).toContain(message)
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(load).toHaveBeenCalledTimes(2)
})

it('断开飞书日历先在页面内确认，取消不提交，确认后更新连接状态', async () => {
  let calendar = me.calendar
  const disconnect = vi.fn(() => { calendar = { status: 'off', lastSyncAt: null, failing: false } })
  fake({ 'GET /api/me': () => ({ ...me, calendar }), 'DELETE /api/calendar': disconnect }, '#settings/sync')
  render(<App />)
  await click('断开连接')
  const dialog = within(screen.getByRole('dialog', { name: '断开连接' }))
  expect(dialog.getByText('断开后，飞书日程不再显示在这里，你排的时间也不再写入飞书。已写进飞书的日程会保留。')).toBeTruthy()
  expect(dialog.getByRole('button', { name: '确认断开' }).matches('footer.actions > .primary')).toBe(true)
  await click('取消')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(disconnect).not.toHaveBeenCalled()
  await click('断开连接')
  await click('确认断开')
  await screen.findByRole('button', { name: '连接飞书日历' })
  expect(disconnect).toHaveBeenCalledOnce()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it.each(['#settings', '#settings/missing'])('%s 打开同一份设置目录，不加载子页', async path => {
  const fetcher = fake({}, path)
  render(<App />)
  await screen.findByRole('heading', { level: 1, name: '设置' })
  expect(screen.getByText('电脑登录、安装说明')).toBeTruthy()
  expect(screen.queryByText('ospa mcp config')).toBeNull()
  expect(screen.getAllByRole('link').map(link => link.getAttribute('href')).filter(href => href?.startsWith('#settings/')))
    .toEqual(['#settings/sync', '#settings/visibility', '#settings/members', '#settings/apps', '#settings/cli'])
  expect(fetcher.mock.calls.map(([url, init]) => `${init?.method} ${url}`))
    .toEqual(['GET /api/me', 'GET /api/today'])
})

it.each([
  ['sync', '已和飞书日历双向同步', '/api/blocks'],
  ['visibility', '任务、目标和安排默认上级可见', null],
  ['members', '2 位成员，2 位负责人', '/api/members'],
  ['apps', '还没有对接其他产品', '/api/apps'],
  ['cli', '还没有登录的电脑', '/api/cli/tokens'],
] as const)('#settings/%s 只加载本页数据，有返回更多的链接', async (part, title, url) => {
  const fetcher = fake({}, '#settings/' + part)
  render(<App />)
  await screen.findByRole('heading', { name: title, level: 1 })
  const main = within(screen.getByRole('main'))
  expect(main.getByRole('link', { name: '更多' }).getAttribute('href')).toBe('#more')
  expect(fetcher.mock.calls.map(([path, init]) => `${init?.method} ${path.split('?')[0]}`))
    .toEqual(['GET /api/me', ...(url ? ['GET ' + url] : []), 'GET /api/today'])
})

it.each([['members', '成员管理'], ['apps', '对接其他产品']] as const)('成员直接打开 %s 不发送请求', (id, title) => {
  const fetcher = fake({})
  render(<Account value={member}><Settings id={id} /></Account>)
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(title)
  expect(screen.getByText('没有权限查看，只有负责人能打开这一页')).toBeTruthy()
  expect(screen.getByRole('link', { name: '更多' }).getAttribute('href')).toBe('#more')
  expect(fetcher).not.toHaveBeenCalled()
})

it.each([
  ['iPhone Lark/7.11', false], ['Feishu/7.12 Android', false], ['Mobile Feishu/8', false],
  ['Macintosh Lark/8', true], ['Windows NT Feishu/8', true], ['Feishu/', true], ['Android', true], ['', true],
] as const)('返回链接按飞书手机标记显示或隐藏 %s', (agent, visible) => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent)
  render(<Back />)
  expect(!!screen.queryByRole('link', { name: '更多' })).toBe(visible)
})

it('可见范围列出默认值、例外和其他负责人，首次登录说明仍然可用', () => {
  const viewer = { ...other, id: crypto.randomUUID(), app: true, name: '自动汇总' }
  const user = { ...me, canSeeMe: [...me.canSeeMe, viewer] }
  const view = render(<Account value={user}><Settings id="visibility" /></Account>)
  expect(screen.getAllByRole('row').slice(1).map(row => row.textContent)).toEqual([
    '目标、任务、安排你和公司负责人', '项目还包括项目负责人和参与人', 'OKR全公司',
  ])
  expect(screen.getByText(/任务的指派人和负责人也能看到任务/)).toBeTruthy()
  expect(screen.getByText(/子任务.*不能沿用时，默认上级可见/)).toBeTruthy()
  expect(screen.getByText(/仅自己可见.*忙碌时间，看不到标题/)).toBeTruthy()
  expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual(['周航', '应用 自动汇总'])
  view.rerender(<Account value={{ ...me, canSeeMe: [me.canSeeMe[0]!] }}><Settings id="visibility" /></Account>)
  expect(screen.getByText('现在没有别的负责人')).toBeTruthy()
  view.rerender(<Account value={user}><VisibilityGuide /></Account>)
  expect(screen.getByRole('heading', { name: '谁能看到我的内容', level: 2 })).toBeTruthy()
  expect(screen.getByText(/你和公司负责人（周航、应用 自动汇总）可见/)).toBeTruthy()
})

it('只读模式说明权限，显示昨天的成功时间，不读安排，无法写入会话标记也能跳转', () => {
  const fetcher = fake({})
  const assign = vi.fn()
  vi.stubGlobal('location', { assign })
  const lastSyncAt = addDays(today(), -1) + 'T10:20:00Z'
  const user: Me = { ...member, calendar: { status: 'read', lastSyncAt, failing: false } }
  render(<Account value={user}><Settings id="sync" /></Account>)
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('飞书日程只能看，还不能写')
  expect(screen.getByText('上次成功同步 昨天 18:20')).toBeTruthy()
  expect(screen.queryByText('立即同步')).toBeNull()
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error() })
  fireEvent.click(screen.getByRole('button', { name: '重新授权' }))
  expect(assign).toHaveBeenCalledExactlyOnceWith('/auth/feishu/calendar')
  expect(fetcher).not.toHaveBeenCalled()
})

it('连接后轮询至第一次成功，空清单和同步规则如实显示', async () => {
  let calendar = { ...me.calendar, lastSyncAt: null as string | null }
  const load = vi.fn(() => ({ ...me, calendar }))
  fake({ 'GET /api/me': load, 'GET /api/blocks': () => list() }, '#settings/sync')
  vi.useFakeTimers()
  await act(async () => { render(<App />) })
  expect(screen.getByText('没有等待写进飞书的安排')).toBeTruthy()
  expect(screen.getByRole('heading', { name: '正在进行第一次同步', level: 1 })).toBeTruthy()
  expect(screen.getByText('只有设为「全公司可见」的安排会显示标题，其余显示忙碌。')).toBeTruthy()
  expect(screen.queryByText('重试')).toBeNull()
  calendar = { ...calendar, lastSyncAt: now }
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('已和飞书日历双向同步')
  await act(async () => { await vi.advanceTimersByTimeAsync(60000) })
  expect(load).toHaveBeenCalledTimes(2)
})

const block: Block = {
  id: crypto.randomUUID(), title: '需要重试的安排', version: 1, createdAt: now, updatedAt: now, canEdit: true,
  busyOnly: false, source: 'app', owner: self, sync: 'failed', goal: null, task: null, url: null,
  start: today() + 'T11:30:00+08:00', end: today() + 'T12:30:00+08:00', allDay: false,
  status: 'planned', visibility: 'managers',
}

it('只统计本人在范围内的失败和待同步安排，可查看详情，按组重试', async () => {
  const sync = vi.fn(() => undefined)
  const fetcher = fake({
    'GET /api/blocks': () => list(block, { ...block, id: crypto.randomUUID(), title: '排队中', sync: 'pending' },
      { ...block, id: crypto.randomUUID(), title: '同事的安排', owner: other },
      { ...block, id: crypto.randomUUID(), title: '已写入', sync: 'synced' }),
    'POST /api/calendar/sync': sync,
  }, '#settings/sync')
  render(<App />)
  await screen.findByRole('heading', { level: 1, name: '1 段安排没有写进飞书' })
  const params = new URL(fetcher.mock.calls.find(([path]) => path.startsWith('/api/blocks'))![0], location.href).searchParams
  expect(Object.fromEntries(params)).toEqual({ from: addDays(today(), -7), to: addDays(today(), 50), user: me.id })
  expect(screen.getByText('失败，可重试').closest('header')?.textContent).toContain('1')
  expect(screen.getByText('待同步').closest('header')?.textContent).toContain('1')
  expect(screen.getByText('没有写进飞书').closest('.st.bad')).toBeTruthy()
  expect(screen.getByText('待同步到飞书').closest('.st')).toBeTruthy()
  expect(screen.getAllByText('今天 11:30–12:30')).toHaveLength(2)
  expect(screen.queryByText('同事的安排')).toBeNull()
  expect(screen.queryByText('已写入')).toBeNull()
  await click('排队中')
  expect(screen.getByRole('dialog')).toBeTruthy()
  await click('关闭')
  await click('重试')
  await waitFor(() => expect(sync).toHaveBeenCalledOnce())
})

it('安排列表刷新失败时去掉旧数量和重试操作，重新读取后恢复', async () => {
  vi.setSystemTime('2027-01-05T12:00:00+08:00')
  const scope = '检查范围：2026-12-29 至 2 月 24 日'
  const blocks = vi.fn().mockReturnValueOnce(list(block)).mockRejectedValueOnce(new Error()).mockReturnValue(list())
  fake({ 'GET /api/blocks': blocks }, '#settings/sync')
  render(<App />)
  await screen.findByText('1 段安排没有写进飞书')
  expect(screen.getByText('失败，可重试').closest('section')?.previousElementSibling).toBe(screen.getByText(scope))
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(screen.getByRole('alert').textContent).toContain('没有读到')
  expect(screen.queryByText(scope)).toBeNull()
  expect(screen.queryByText(/段安排没有写进飞书/)).toBeNull()
  expect(screen.queryByText('重试')).toBeNull()
  expect(screen.queryByText('没有等待写进飞书的安排')).toBeNull()
  await click('重新读取')
  const empty = await screen.findByText('没有等待写进飞书的安排')
  expect(empty.previousElementSibling).toBe(screen.getByText(scope))
})

it('只有一位在职负责人时两项操作都注明原因，停用的负责人不计入', async () => {
  const fetcher = fake({ 'GET /api/members': () => list(admin, { ...colleague, active: false }) }, '#settings/members')
  render(<App />)
  await screen.findByRole('heading', { level: 1, name: '1 位成员，1 位负责人' })
  const reason = screen.getByText('至少要有一位负责人')
  const row = within(reason.closest('li')!)
  expect(reason.id).toBeTruthy()
  for (const name of ['停用', '改为成员']) {
    const button = row.getByRole('button', { name })
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(button.getAttribute('aria-describedby')).toBe(reason.id)
    fireEvent.click(button)
    expect(screen.queryByRole('dialog')).toBeNull()
  }
  expect(screen.getByText('你')).toBeTruthy()
  expect(screen.getByText('没有使用记录')).toBeTruthy()
  expect(screen.getByText('已停用').closest('header')?.textContent).toContain('1')
  expect(screen.getByRole('button', { name: '启用' })).toBeTruthy()
  expect(fetcher.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true)
})

it.each([
  ['设为负责人', '把周航设为负责人', true, '身份成员负责人', '不能修改别人的安排', { role: 'manager' }],
  ['停用', '停用周航', true, '状态正常已停用', '停用后，网页和命令行会立即退出登录。', { active: false }],
  ['启用', '启用周航', false, '状态已停用正常', '登录', { active: true }],
] as const)('%s 先显示变化和影响，取消不提交', async (action, label, active, change, effect, body) => {
  const person: Member = { ...colleague, role: 'member', active }
  const patch = vi.fn((body: unknown) => ({ ...person, ...UpdateMember.parse(body) }))
  fake({ 'GET /api/members': () => list(admin, person), ['PATCH /api/members/' + other.id]: patch }, '#settings/members')
  render(<App />)
  const row = within((await screen.findByText(other.name)).closest('li')!)
  fireEvent.click(row.getByRole('button', { name: action }))
  const dialog = within(screen.getByRole('dialog'))
  expect(dialog.getByRole('table').textContent).toContain('现在之后')
  expect(dialog.getByRole('table').textContent).toContain(change)
  expect(dialog.getByRole('button', { name: label }).classList.contains('primary')).toBe(true)
  expect(screen.getByRole('dialog').textContent).toContain(effect)
  await click('先不修改')
  expect(patch).not.toHaveBeenCalled()
  fireEvent.click(row.getByRole('button', { name: action }))
  expect(patch).not.toHaveBeenCalled()
  await click(label)
  await waitFor(() => expect(patch).toHaveBeenCalledOnce())
  expect(patch.mock.calls[0]?.[0]).toEqual(body)
})

it('服务端拒绝降级时显示原因，自己降级成功后立即离开管理清单', async () => {
  const message = '企业必须至少保留一名在职管理者。'
  let user = me
  const patch = vi.fn().mockReturnValueOnce(Response.json({ error: { code: 'invalid', message } }, { status: 400 }))
    .mockImplementation(() => {
      user = member
      return { ...admin, role: 'member' }
    })
  fake({ 'GET /api/me': () => user, ['PATCH /api/members/' + self.id]: patch }, '#settings/members')
  render(<App />)
  await screen.findByRole('heading', { level: 1, name: '2 位成员，2 位负责人' })
  const main = within(screen.getByRole('main'))
  const row = within(main.getByText(self.name).closest('li')!)
  async function change() {
    fireEvent.click(row.getByRole('button', { name: '改为成员' }))
    await click('把林晓改为成员')
  }
  await change()
  expect((await screen.findByRole('alert')).textContent).toContain(message)
  await change()
  await screen.findByText('没有权限查看，只有负责人能打开这一页')
  expect(screen.queryByRole('list')).toBeNull()
})

it('电脑计数排除到期的登录，提示临近到期，保留安装和 AI 说明', async () => {
  const tokens = [-1, 14, 15].map(days => ({
    name: '办公电脑' + days, createdAt: now, lastUsedAt: null, id: crypto.randomUUID(),
    expiresAt: new Date(Date.now() + days * 86400000).toISOString(),
  }))
  fake({ 'GET /api/cli/tokens': () => list(...tokens) }, '#settings/cli')
  render(<App />)
  await screen.findByRole('heading', { name: '2 台电脑已登录', level: 1 })
  expect(screen.getByText('办公电脑-1').closest('li')?.querySelector('.st.bad')).toBeTruthy()
  expect(screen.getByText('办公电脑14').closest('li')?.querySelector('.st.warn')).toBeTruthy()
  expect(screen.getByText('办公电脑15').closest('li')?.querySelector('.st')).toBeNull()
  expect(screen.getByText('ospa login').closest('ol')).toBeTruthy()
  expect(screen.queryByText(/^命令 [12]/)).toBeNull()
  for (const text of ['以后再次运行这条命令就能更新。', 'Claude Code、Codex、Kimi Code、ZCode',
    '在 Osborn PA 团队版里看看我今天有什么安排', '请允许 Codex 在运行 ospa 时联网', 'ospa mcp config',
    '把输出粘贴到工具的 MCP 设置里', 'AI 工具读取的内容会发送给该工具的模型提供商。']) {
    expect(document.body.textContent).toContain(text)
  }
})

it('重试后在首次轮询确认同步成功时更新安排列表，不保留旧失败数', async () => {
  vi.useFakeTimers()
  let calendar = me.calendar
  let items = list(block)
  fake({
    'GET /api/me': () => ({ ...me, calendar }),
    'GET /api/blocks': () => items,
    'POST /api/calendar/sync': () => undefined,
  }, '#settings/sync')
  await act(async () => { render(<App />) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重试' })) })
  expect(screen.getByText('1 段安排没有写进飞书')).toBeTruthy()
  items = list()
  calendar = { ...calendar, lastSyncAt: '2026-12-23T02:00:00Z' }
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(screen.queryByText('1 段安排没有写进飞书')).toBeNull()
  expect(screen.getByText('没有等待写进飞书的安排')).toBeTruthy()
})

it.each(['expired', 'off'] as const)('日历 %s 不请求安排，仅失效时保留上次成功时间', status => {
  const fetcher = fake({})
  const user: Me = { ...member, calendar: { status, lastSyncAt: now, failing: true } }
  render(<Account value={user}><Settings id="sync" /></Account>)
  expect(!!screen.queryByText(/上次成功同步/)).toBe(status === 'expired')
  expect(screen.queryByText('上次同步没有成功')).toBeNull()
  expect(fetcher).not.toHaveBeenCalled()
})

it('已停用的负责人可先改为成员，无需先恢复负责人权限', async () => {
  const inactive = { ...colleague, active: false }
  const patch = vi.fn((body: unknown) => ({ ...inactive, ...UpdateMember.parse(body) }))
  fake({ 'GET /api/members': () => list(admin, inactive), ['PATCH /api/members/' + other.id]: patch }, '#settings/members')
  render(<App />)
  const row = within((await screen.findByText(other.name)).closest('li')!)
  fireEvent.click(row.getByRole('button', { name: '改为成员' }))
  expect(screen.getByRole('dialog').textContent).toContain('启用后')
  expect(patch).not.toHaveBeenCalled()
  await click('把周航改为成员')
  await waitFor(() => expect(patch).toHaveBeenCalledOnce())
  expect(patch.mock.calls[0]?.[0]).toEqual({ role: 'member' })
})
