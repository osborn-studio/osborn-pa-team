import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { App } from './App'
import { fake } from './fake'

afterEach(() => {
  cleanup()
  localStorage.clear()
  sessionStorage.clear()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function signedOut(search: string) {
  const replace = vi.fn()
  vi.stubGlobal('location', { search, replace })
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 401 })))
  return replace
}

it.each(['failed', 'cancelled'])('登录返回 %s 时等待手动重试', async login => {
  const replace = signedOut('?login=' + login)
  await act(async () => { render(<App />) })
  expect(screen.getByRole('button', { name: '重新登录' })).toBeTruthy()
  expect(replace).not.toHaveBeenCalled()
})

it('同一页只跳转一次，保留公司', async () => {
  const replace = signedOut('?org=dingmeng&extra=x')
  for (let n = 0; n < 2; n++) {
    await act(async () => { render(<StrictMode><App /></StrictMode>) })
    cleanup()
  }
  expect(replace).toHaveBeenCalledExactlyOnceWith('/auth/feishu/start?org=dingmeng')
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
  await click(label)
  await screen.findByText('已' + label + '登录')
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
  await screen.findByRole('button', { name: '允许' })
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  await click('重新读取')
  expect(load).toHaveBeenCalledTimes(3)
  expect(screen.queryByRole('button', { name: '允许' })).toBeNull()
})

it('飞书日历授权后回到设置页，能看到连接结果', async () => {
  sessionStorage.setItem('ospa.calendar', 'pending')
  fake({}, '')
  render(<App />)
  expect(await screen.findByText('飞书日历已连接，正在同步。')).toBeTruthy()
  expect(location.hash).toBe('#settings')
  expect(screen.queryByRole('button', { name: '开始订阅' })).toBeNull()
  expect(sessionStorage.getItem('ospa.calendar')).toBeNull()
})

it('无效或已过期的命令行请求不能批准', async () => {
  fake({
    'GET /api/cli/login/ABCD-EFGH': () => ({
      userCode: 'ABCD-EFGH', name: '旧电脑', expiresAt: new Date(Date.now() - 60000).toISOString(),
    }),
  }, '?cli=ABCD-EFGH')
  render(<App />)
  await screen.findByText(/重新运行 ospa login/)
  expect(screen.queryByRole('button', { name: '允许' })).toBeNull()
})
