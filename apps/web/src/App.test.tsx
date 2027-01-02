import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { App } from './App'
import { refresh } from './api'
import { today } from './dates'
import { fake, list, me, now, other, self } from './fake'
import { session } from './storage'

afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  await waitFor(() => expect(history.state?.ospaPanel).toBeUndefined())
})

function signedOut(search: string, hash = '') {
  const replace = vi.fn()
  vi.stubGlobal('location', { search, hash, replace, assign: vi.fn() })
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 401 })))
  return replace
}

it.each(['failed', 'cancelled'])('登录返回 %s 时等待手动重试', async login => {
  const replace = signedOut('?login=' + login)
  await act(async () => { render(<App />) })
  expect(screen.getByRole('button', { name: '重新登录' })).toBeTruthy()
  expect(replace).not.toHaveBeenCalled()
})

it('同一页只跳转一次，保留公司，登录后只还原项目地址', async () => {
  const replace = signedOut('?org=dingmeng&extra=x', '#projects/p-2')
  for (let n = 0; n < 2; n++) {
    await act(async () => { render(<StrictMode><App /></StrictMode>) })
    cleanup()
  }
  expect(replace).toHaveBeenCalledExactlyOnceWith('/auth/feishu/start?org=dingmeng')
  expect(session.read('ospa.returnTo')).toBe('#projects/p-2')
  vi.unstubAllGlobals()
  fake({}, '')
  await act(async () => { render(<App />) })
  expect(location.hash).toBe('#projects/p-2')
  expect(location.search).toBe('')
  expect(session.read('ospa.returnTo')).toBeNull()
})

const block = crypto.randomUUID()
it.each([
  ['#tasks/T-23', '#tasks/T-23'], ['#goals/g-5', '#goals/g-5'], ['#okr/' + block, '#okr/' + block],
  ['#team/' + me.id, '#team/' + me.id], ['#settings/visibility', '#settings/visibility'],
  ['#cal', '?block=' + block + '#cal'], ['#close', '#close'],
  ['#unknown', null], ['#tasks/abc', null], ['#tasks/G-2', null], ['#settings/unknown', null],
  ['#goals/G-1/more', null], ['#more?token=x', null],
] as const)('手动登录只记住允许返回的地址 %s', async (hash, expected) => {
  signedOut('?login=failed&block=' + block + '&extra=x', hash)
  await act(async () => { render(<App />) })
  fireEvent.click(screen.getByRole('button', { name: '重新登录' }))
  expect(location.assign).toHaveBeenCalledWith('/auth/feishu/start')
  expect(session.read('ospa.returnTo')).toBe(expected)
})

it.each([599_999, 600_000])('登录前的安排链接只保留十分钟（%i 毫秒）', async elapsed => {
  vi.useFakeTimers()
  signedOut('?login=cancelled&block=' + block + '&other=value', '#cal')
  await act(async () => { render(<App />) })
  fireEvent.click(screen.getByRole('button', { name: '重新登录' }))
  expect(session.read('ospa.returnTo')).toBe('?block=' + block + '#cal')
  cleanup()
  vi.unstubAllGlobals()
  vi.advanceTimersByTime(elapsed)
  const date = today()
  const entry = {
    id: block, owner: self, title: '签约前复核', busyOnly: false, allDay: false,
    status: 'planned', canEdit: true, version: 1, createdAt: now, updatedAt: now,
    start: date + 'T10:00:00+08:00', end: date + 'T11:00:00+08:00',
    goal: null, task: null, visibility: 'managers', source: 'app', sync: 'synced', url: null,
  }
  const first = { ...entry, id: crypto.randomUUID(), title: '早会', start: date + 'T09:00:00+08:00', end: entry.start }
  fake({ 'GET /api/blocks': () => list(first, entry), ['GET /api/blocks/' + block]: () => entry }, '')
  await act(async () => { render(<App />) })
  if (elapsed < 600_000) {
    const dialog = within(screen.getByRole('dialog', { name: entry.title }))
    expect(dialog.getByRole<HTMLInputElement>('textbox', { name: '安排名称' }).value).toBe(entry.title)
    expect(location.search + location.hash).toBe('#cal')
  } else {
    expect(screen.getByRole('heading', { name: '今天的安排' })).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(location.search + location.hash).toBe('')
  }
  expect(session.read('ospa.returnTo')).toBeNull()
})

it.each(['//example.com/#tasks', '?block=123#cal', '?block=' + block + '&extra=x#cal', '#tasks/T-3/other', '#other'])(
  '登录后再次验证保存的地址，忽略并清除 %s', async path => {
    session.write('ospa.returnTo', path, 10)
    fake({}, '')
    await act(async () => { render(<App />) })
    expect(location.search + location.hash).toBe('')
    expect(session.read('ospa.returnTo')).toBeNull()
  },
)

it('不能访问存储时仍可登录和关闭首次提示', async () => {
  fake({})
  for (const area of ['sessionStorage', 'localStorage'] as const) {
    vi.spyOn(window, area, 'get').mockImplementation(() => { throw new DOMException('禁止访问') })
  }
  render(<App />)
  await click('知道了')
  expect(screen.queryByText('知道了')).toBeNull()
  expect(screen.getByRole('navigation')).toBeTruthy()
})

it('启动失败后能重新读取，账号刷新时保留当前页面', async () => {
  const account = vi.fn().mockRejectedValueOnce(new Error('暂时无法读取')).mockResolvedValueOnce(me)
    .mockResolvedValue({ ...me, name: '新名字' })
  fake({ 'GET /api/me': account }, '#more')
  render(<App />)
  await click('重试')
  await screen.findByRole('navigation')
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  await act(async () => { window.dispatchEvent(new Event('members-changed')) })
  expect(screen.getByRole('button', { name: /我的，新名字/ })).toBeTruthy()
  expect(location.hash).toBe('#more')
})

const expired = () => Response.json({ error: { code: 'unauthorized', message: '请登录' } }, { status: 401 })
const loginPrompt = { name: '登录已过期' }

async function editObjective() {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  await act(async () => { render(<App />) })
  await click('新建 OKR')
  const field = screen.getByLabelText('目标名称')
  field.focus()
  fireEvent.change(field, { target: { value: '写了一半的目标' } })
  return field
}

it('列表读取遇到 401 时只提示一次，关闭可继续写，再次过期后可在新窗口登录并刷新列表', async () => {
  const objectives = vi.fn(() => list())
  let expiredSession = false
  fake({ 'GET /api/objectives': (_, url) => {
    if (expiredSession) return expired()
    // The editor also reads possible parents, without the list's period filter.
    return url.searchParams.has('period') ? objectives() : list()
  } }, '?org=team#okr')
  const field = await editObjective()
  await waitFor(() => expect(within(screen.getByRole('dialog')).queryAllByText('正在读取')).toHaveLength(0))
  expiredSession = true
  await act(async () => refresh())
  const dialog = screen.getByRole('dialog', loginPrompt)
  expect(within(dialog).getByText('你写的内容还在这一页。请在新窗口登录，再回到这里保存。')).toBeTruthy()
  const link = within(dialog).getByRole<HTMLAnchorElement>('link', { name: '在新窗口登录' })
  expect([link.getAttribute('href'), link.target, link.rel]).toEqual(['/auth/feishu/start?org=team', '_blank', 'noopener'])
  await act(async () => refresh())
  expect(screen.getByRole('dialog', loginPrompt)).toBe(dialog)
  fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }))
  expect(document.activeElement).toBe(field)
  fireEvent.change(field, { target: { value: '补充后的目标' } })
  await act(async () => refresh())
  expect(screen.getByRole('dialog', loginPrompt)).not.toBe(dialog)
  expect(screen.getByText('没有读到上级目标和关键结果')).toBeTruthy()
  objectives.mockClear()
  expiredSession = false
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  expect(screen.queryByRole('dialog', loginPrompt)).toBeNull()
  expect(screen.getByDisplayValue('补充后的目标')).toBe(field)
  expect(objectives).toHaveBeenCalledOnce()
  expect(screen.queryByText('没有读到上级目标和关键结果')).toBeNull()
  expect(screen.getByText('没有读到OKR')).toBeTruthy()
  await click('取消')
  await click('放弃修改')
  expect(screen.queryByText('没有读到OKR')).toBeNull()
  expect(objectives).toHaveBeenCalledOnce()
})

function chromeWindowOrder() {
  // When window is the target, Chrome runs listeners in registration order even for capture.
  function options(type: string, value?: boolean | AddEventListenerOptions) {
    if (!['signed-out', 'hashchange', 'popstate'].includes(type)) return value
    return typeof value === 'object' ? { ...value, capture: false } : false
  }
  const add = window.addEventListener.bind(window)
  const remove = window.removeEventListener.bind(window)
  vi.spyOn(window, 'addEventListener').mockImplementation((type, listener, opts) =>
    add(type, listener, options(type, opts)))
  vi.spyOn(window, 'removeEventListener').mockImplementation((type, listener, opts) =>
    remove(type, listener, options(type, opts)))
}

it('按 Chrome 的监听顺序，保存任务遇到 401 时保留原表单和草稿', async () => {
  chromeWindowOrder()
  fake({ 'POST /api/tasks': expired }, '#tasks')
  render(<App />)
  await click('新建任务')
  const field = screen.getByLabelText('任务名称')
  fireEvent.change(field, { target: { value: '写了一半的任务' } })
  await click('保存任务')
  const prompt = await screen.findByRole('dialog', loginPrompt)
  fireEvent.click(within(prompt).getByRole('button', { name: '关闭' }))
  expect(screen.getByDisplayValue('写了一半的任务')).toBe(field)
  expect(document.activeElement).toBe(field)
})

it.each(['本人', '另一人'])('验身遇到 401 也保护草稿，页面再次可见时按身份恢复（%s）', async who => {
  chromeWindowOrder()
  let account: typeof me | null = me
  fake({ 'GET /api/me': () => account ?? expired() }, '#okr')
  const field = await editObjective()
  const visible = () => act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  const signedOut = vi.fn()
  window.addEventListener('signed-out', signedOut, { once: true })
  account = null
  await visible()
  expect(signedOut).toHaveBeenCalledOnce()
  expect(screen.getByRole('dialog', loginPrompt)).toBeTruthy()
  expect(screen.getByDisplayValue('写了一半的目标')).toBe(field)
  account = who === '本人' ? me : { ...me, ...other }
  await visible()
  expect(screen.queryByRole('dialog', loginPrompt)).toBeNull()
  if (who === '本人') {
    expect(screen.getByDisplayValue('写了一半的目标')).toBe(field)
  } else {
    expect(screen.getByRole('button', { name: new RegExp('我的，' + other.name) })).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(field.isConnected).toBe(false)
  }
})

it('登录过期后可以主动放弃修改回到登录页', async () => {
  chromeWindowOrder()
  const read = vi.fn().mockReturnValue(list())
  fake({ 'GET /api/objectives': read }, '#okr')
  await editObjective()
  read.mockImplementation(expired)
  await act(async () => refresh())
  await click('放弃修改并重新登录')
  expect(screen.getByRole('button', { name: '重新登录' })).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByDisplayValue('写了一半的目标')).toBeNull()
})

it('未写入内容的表单不拦截登录过期', async () => {
  const read = vi.fn().mockReturnValue(list())
  fake({ 'GET /api/objectives': read }, '#okr')
  render(<App />)
  await click('新建 OKR')
  expect(screen.getByLabelText('目标名称')).toBeTruthy()
  read.mockImplementation(expired)
  await act(async () => refresh())
  expect(screen.getByRole('button', { name: '重新登录' })).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
})

async function click(name: string | RegExp) {
  fireEvent.click(await screen.findByRole('button', { name }))
}

it.each([
  { open: '新建', label: '任务名称' },
  { open: /^整理反馈/, label: '安排名称' },
])('按 Chrome 的监听顺序，跨页和同页后退后继续编辑保留侧栏、草稿和焦点（$label）', async ({ open, label }) => {
  chromeWindowOrder()
  fake({}, '#more')
  history.pushState(null, '', '#cal')
  render(<App />)
  await click(open)
  const panel = screen.getByRole('dialog')
  const entry = history.state
  expect(entry.ospaPanel).toBeTruthy()
  const field = within(panel).getByLabelText(label)
  field.focus()
  fireEvent.change(field, { target: { value: '未完成的草稿' } })
  for (const steps of [2, 1]) {
    history.go(-steps)
    const stay = await screen.findByRole('button', { name: '继续编辑' })
    // Let Shell's deferred hashchange handler run while the question is still open.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(location.hash).toBe('#cal')
    expect(document.activeElement).toBe(stay)
    fireEvent.click(stay)
    expect(location.hash).toBe('#cal')
    expect(history.state).toEqual(entry)
    expect(screen.getByRole('link', { name: '排期', current: 'page' })).toBeTruthy()
    expect(screen.getByRole('dialog')).toBe(panel)
    expect(screen.getByDisplayValue('未完成的草稿')).toBe(field)
    expect(document.activeElement).toBe(field)
  }
})

it.each(['允许', '拒绝'])('命令行确认码和设备名称核对后可%s登录', async label => {
  const code = 'ABCD-EFGH'
  const path = '/api/cli/login/' + code
  const post = vi.fn(() => undefined)
  const fetcher = fake({
    ['GET ' + path]: () => ({ name: '办公室电脑', userCode: code, expiresAt: new Date(Date.now() + 60000).toISOString() }),
    ['POST ' + path + (label === '允许' ? '/approve' : '/deny')]: post,
  }, '?cli=' + code)
  render(<App />)
  await screen.findByText(/办公室电脑/)
  expect(screen.getByText(code)).toBeTruthy()
  expect(post).not.toHaveBeenCalled()
  await click(label + '登录')
  await screen.findByText(label === '允许' ? '已允许登录，请回到终端继续。' : '已拒绝登录，这台电脑无法访问你的内容。')
  expect(post).toHaveBeenCalledOnce()
  expect(fetcher.mock.calls.some(([path]) => path === '/api/today')).toBe(false)
})

it('登录请求刷新失败，重新读取期间不能用上一次的内容批准登录', async () => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const login = { name: '测试电脑', userCode: 'ABCD-EFGH', expiresAt: new Date(Date.now() + 60000).toISOString() }
  const load = vi.fn().mockResolvedValueOnce(login)
    .mockResolvedValueOnce(Response.json({ error: { code: 'internal', message: '暂时无法读取' } }, { status: 500 }))
    .mockImplementationOnce(() => new Promise(() => {}))
  fake({ 'GET /api/cli/login/ABCD-EFGH': load }, '?cli=ABCD-EFGH')
  render(<App />)
  await screen.findByRole('button', { name: '允许登录' })
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  await click('重新读取')
  expect(load).toHaveBeenCalledTimes(3)
  expect(screen.queryByRole('button', { name: '允许登录' })).toBeNull()
})

it('打开带页内地址的链接时清除旧的登录返回地址，保留当前页面', async () => {
  session.write('ospa.returnTo', '#projects', 10)
  fake({}, '#settings/cli')
  render(<App />)
  await screen.findByRole('heading', { name: '已登录的电脑' })
  expect(location.hash).toBe('#settings/cli')
  expect(session.read('ospa.returnTo')).toBeNull()
})

it('飞书日历授权后优先回到同步设置，能看到连接结果', async () => {
  session.write('ospa.calendar', JSON.stringify({ status: 'off', failing: false }), 10)
  session.write('ospa.returnTo', '#tasks', 10)
  fake({}, '')
  render(<App />)
  expect(await screen.findByText('飞书日历已连接，正在同步。')).toBeTruthy()
  expect(location.hash).toBe('#settings/sync')
  expect(session.read('ospa.returnTo')).toBeNull()
  expect(screen.queryByRole('button', { name: '开始订阅' })).toBeNull()
  expect(sessionStorage.getItem('ospa.calendar')).toBeNull()
})

const connected = '飞书日历已连接，正在同步。'
const disconnected = '日历未连接，请重新授权。'
const stillFailing = '飞书日历还没有恢复同步，请重新授权。'
it.each([
  ['read', false, 'read', false, '飞书日历还是只读。要双向同步，请重新授权。'],
  ['read', false, 'write', false, connected],
  ['off', false, 'read', false, connected],
  ['read', true, 'read', false, connected],
  ['write', true, 'write', false, connected],
  ['read', true, 'read', true, stillFailing],
  ['write', true, 'write', true, stillFailing],
  ['read', false, 'off', false, disconnected],
  ['write', true, 'expired', true, disconnected],
] as const)('日历授权返回时比对原状态 %s（失败 %s）与现状 %s（失败 %s）', async (before, failed, status, failing, text) => {
  session.write('ospa.calendar', JSON.stringify({ status: before, failing: failed }), 10)
  fake({}, '#settings/sync', { ...me, calendar: { status, failing, lastSyncAt: now } })
  await act(async () => { render(<App />) })
  expect(screen.getByRole('status').textContent).toBe(text)
  expect(session.read('ospa.calendar')).toBeNull()
})

it.each([['failed', '登录失败'], ['cancelled', '你取消了授权']])('日历授权返回 %s 时优先显示地址中的结果', async (login, text) => {
  session.write('ospa.calendar', JSON.stringify({ status: 'read', failing: false }), 10)
  fake({}, '?login=' + login)
  await act(async () => { render(<App />) })
  expect(screen.getByRole('status').textContent).toBe(text)
  expect(location.search + location.hash).toBe('#settings/sync')
})

it.each(['另一个页面', '已过十分钟', '旧标记', '损坏的标记'])('忽略并清除无关的日历授权记录（%s）', async reason => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const path = reason === '另一个页面' ? '#okr' : ''
  const marker = reason === '旧标记' ? 'pending' : reason === '损坏的标记' ? '{' : JSON.stringify({ status: 'read', failing: false })
  session.write('ospa.calendar', marker, 10)
  if (reason === '已过十分钟') vi.setSystemTime(Date.now() + 600_000)
  fake({}, path)
  await act(async () => { render(<App />) })
  expect(screen.getByRole('navigation', { name: '主导航' })).toBeTruthy()
  expect(location.hash).toBe(path)
  expect(screen.queryByText(connected)).toBeNull()
  expect(sessionStorage.getItem('ospa.calendar')).toBeNull()
})

it('从其他页面重新登录前就移除日历标记，登录后仍能回到用户打开的地址', async () => {
  session.write('ospa.calendar', JSON.stringify({ status: 'read', failing: false }), 10)
  signedOut('?login=cancelled', '#tasks')
  await act(async () => { render(<App />) })
  await click('重新登录')
  expect(session.read('ospa.calendar')).toBeNull()
  expect(session.read('ospa.returnTo')).toBe('#tasks')
})

it('待批准的命令行登录优先于普通返回地址', async () => {
  session.write('ospa.pendingCli', 'ABCD-EFGH')
  session.write('ospa.returnTo', '#cal', 10)
  fake({ 'GET /api/cli/login/ABCD-EFGH': () => ({
    userCode: 'ABCD-EFGH', name: '工作电脑', expiresAt: new Date(Date.now() + 60000).toISOString(),
  }) }, '')
  render(<App />)
  await screen.findByText(/工作电脑/)
  expect(document.title).toBe('命令行登录 · Osborn PA 团队版')
  expect(location.hash).toBe('')
  expect(session.read('ospa.returnTo')).toBeNull()
  expect(session.read('ospa.pendingCli')).toBeNull()
  expect(location.search).toBe('?cli=ABCD-EFGH')
  cleanup()
  render(<App />)
  await screen.findByRole('heading', { name: /工作电脑/ })
  expect(screen.getByText('ABCD-EFGH')).toBeTruthy()
})

it('存储中的确认码不合法时不写入地址，也不请求批准信息', async () => {
  session.write('ospa.pendingCli', 'BAD&org=other')
  const fetcher = fake({}, '')
  render(<App />)
  await screen.findByRole('alert')
  expect(location.search).toBe('')
  expect(session.read('ospa.pendingCli')).toBeNull()
  expect(fetcher.mock.calls.map(([path]) => path)).toEqual(['/api/me'])
})

it('读取命令行请求时登录过期，重新登录后仍能核对原请求', async () => {
  const code = 'ABCD-EFGH'
  const path = 'GET /api/cli/login/' + code
  fake({ [path]: () => Response.json({ error: { code: 'unauthorized', message: '登录已过期' } }, { status: 401 }) }, '?cli=' + code)
  render(<App />)
  await screen.findByRole('button', { name: '重新登录' })
  expect(session.read('ospa.pendingCli')).toBe(code)
  cleanup()
  fake({ [path]: () => ({ userCode: code, name: '原来的电脑', expiresAt: new Date(Date.now() + 60000).toISOString() }) }, '')
  render(<App />)
  await screen.findByText(/原来的电脑/)
  expect(session.read('ospa.pendingCli')).toBeNull()
})

it('从我的退出登录后，标签页标题和正文都回到登录', async () => {
  const api = fake({}, '#more')
  render(<App />)
  await click(/^我的，/)
  api.mockResolvedValueOnce(new Response(null, { status: 204 }))
  await click('退出登录')
  await screen.findByRole('button', { name: '重新登录' })
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('登录')
  expect(document.title).toBe('登录 · Osborn PA 团队版')
})

it('无效或已过期的命令行请求不能批准', async () => {
  fake({
    'GET /api/cli/login/ABCD-EFGH': () => ({
      userCode: 'ABCD-EFGH', name: '旧电脑', expiresAt: new Date(Date.now() - 60000).toISOString(),
    }),
  }, '?cli=ABCD-EFGH')
  render(<App />)
  await screen.findByText(/重新运行 ospa login/)
  expect(screen.queryByRole('button', { name: '允许登录' })).toBeNull()
})
