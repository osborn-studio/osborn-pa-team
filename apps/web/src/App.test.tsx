import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { App } from './App'
import { today } from './dates'
import { fake, list, me, now, self } from './fake'
import { session } from './storage'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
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
  fake({ 'GET /api/blocks': () => list(first, entry) }, '')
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

async function click(name: string | RegExp) {
  fireEvent.click(await screen.findByRole('button', { name }))
}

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

it('飞书日历授权后优先回到同步设置，能看到连接结果', async () => {
  sessionStorage.setItem('ospa.calendar', 'pending')
  session.write('ospa.returnTo', '#tasks', 10)
  fake({}, '')
  render(<App />)
  expect(await screen.findByText('飞书日历已连接，正在同步。')).toBeTruthy()
  expect(location.hash).toBe('#settings/sync')
  expect(session.read('ospa.returnTo')).toBeNull()
  expect(screen.queryByRole('button', { name: '开始订阅' })).toBeNull()
  expect(sessionStorage.getItem('ospa.calendar')).toBeNull()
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
