import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { App } from './App'
import { showCliSetup } from './entry'
import { fake, list, now } from './fake'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  sessionStorage.clear()
  localStorage.clear()
})

async function guest(path: string) {
  cleanup()
  vi.unstubAllGlobals()
  history.replaceState(null, '', '/' + path)
  const replace = vi.fn()
  const assign = vi.fn()
  vi.stubGlobal('location', { search: location.search, hash: location.hash, replace, assign })
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 401 })))
  await act(async () => { render(<StrictMode><App /></StrictMode>) })
  return { replace, assign }
}

function afterLogin() {
  cleanup()
  vi.unstubAllGlobals()
  fake({}, '')
  render(<App />)
}

it('飞书日历链接首次登录后恢复日历，只保留时间块编号，不转发其他参数', async () => {
  const block = crypto.randomUUID()
  const { replace } = await guest('?org=test&block=' + block + '&extra=discard-me#cal')
  expect(replace).toHaveBeenCalledExactlyOnceWith('/auth/feishu/start?org=test')
  expect(JSON.stringify(sessionStorage)).not.toContain('discard-me')
  afterLogin()
  expect(await screen.findByRole('region', { name: '日历' })).toBeTruthy()
  expect(location.search + location.hash).toBe('?block=' + block + '#cal')
  expect(sessionStorage.length).toBe(0)
})

it('回调后仍未获得会话时停止自动跳转，保留手动登录', async () => {
  const first = await guest('?org=test')
  expect(first.replace).toHaveBeenCalledOnce()
  const second = await guest('')
  expect(second.replace).not.toHaveBeenCalled()
  expect(screen.getByRole('alert').textContent).toContain('登录状态')
  fireEvent.click(screen.getByRole('button', { name: '重新登录' }))
  expect(second.assign).toHaveBeenCalledExactlyOnceWith('/auth/feishu/start')
})

it('回跳只接受本地页面名和有效日历编号', async () => {
  await guest('?block=discard-me&code=discard-me#cal')
  expect(JSON.stringify(sessionStorage)).not.toContain('discard-me')
  afterLogin()
  await screen.findByRole('region', { name: '日历' })
  expect(location.search + location.hash).toBe('#cal')
  await guest('#https://discard-me.example/')
  expect(JSON.stringify(sessionStorage)).not.toContain('discard-me')
  afterLogin()
  await screen.findByRole('navigation')
  expect(location.search + location.hash).toBe('')
})

it('飞书回调后仍须本人核对设备并明确批准，页面不会自动确认', async () => {
  const code = 'ABCD-EFGH'
  const { replace } = await guest('?cli=' + code)
  expect(replace).toHaveBeenCalledExactlyOnceWith('/auth/feishu/start')
  cleanup()
  vi.unstubAllGlobals()
  const route = '/api/cli/login/' + code
  const approve = vi.fn(() => undefined)
  fake({
    ['GET ' + route]: () => ({ name: '示例电脑', userCode: code, expiresAt: new Date(Date.now() + 60_000).toISOString() }),
    ['POST ' + route + '/approve']: approve,
  }, '')
  render(<App />)
  const button = await screen.findByRole('button', { name: '允许' })
  expect(screen.getByText(code)).toBeTruthy()
  expect(approve).not.toHaveBeenCalled()
  expect(sessionStorage.length).toBe(0)
  fireEvent.click(button)
  await screen.findByText('已允许登录，请回到终端继续。')
  expect(approve).toHaveBeenCalledOnce()
})

it('过期的登录尝试不阻止重新登录，不恢复旧链接', async () => {
  const time = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(time)
  expect((await guest('#cal')).replace).toHaveBeenCalledOnce()
  clock.mockReturnValue(time + 600_001)
  expect((await guest('?org=test')).replace).toHaveBeenCalledExactlyOnceWith('/auth/feishu/start?org=test')
  afterLogin()
  await screen.findByRole('navigation')
  expect(location.hash).toBe('')
})

it('内嵌页禁用存储时保留手动登录，已登录成员可以正常使用和关闭引导', async () => {
  const denied = () => { throw new DOMException('denied', 'SecurityError') }
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(denied)
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(denied)
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(denied)
  const { replace } = await guest('?org=test')
  expect(replace).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: '重新登录' })).toBeTruthy()
  afterLogin()
  fireEvent.click(await screen.findByRole('button', { name: '知道了' }))
  expect(screen.queryByRole('button', { name: '知道了' })).toBeNull()
  expect(screen.getByRole('navigation')).toBeTruthy()
})

it('受限入口不推荐不可用的安装和对接路径，已有设备仍可撤销', async () => {
  vi.stubEnv('VITE_OSPA_CLI_ORIGIN', 'https://restricted.example')
  const id = crypto.randomUUID()
  fake({ 'GET /api/cli/tokens': () => list({ id, name: '示例电脑', createdAt: now, lastUsedAt: null, expiresAt: now }) }, '#settings')
  render(<App />)
  expect(await screen.findByRole('button', { name: '撤销登录' })).toBeTruthy()
  expect(screen.queryByText(/^curl/)).toBeNull()
  expect(screen.queryByText(/^ospa login/)).toBeNull()
  expect(screen.queryByText(/把这个地址发给/)).toBeNull()
  expect(screen.getByText(/飞书登录不会自动授权/)).toBeTruthy()
})

it('生产环境仅在构建时明确配置的 HTTPS 同源页面显示 CLI 安装说明', () => {
  vi.stubEnv('DEV', false)
  vi.stubEnv('VITE_OSPA_CLI_ORIGIN', '')
  const origin = 'https://team.example'
  vi.stubGlobal('location', { origin })
  expect(showCliSetup()).toBe(false)
  vi.stubEnv('VITE_OSPA_CLI_ORIGIN', origin)
  expect(showCliSetup()).toBe(true)
  vi.stubEnv('VITE_OSPA_CLI_ORIGIN', origin + '/test')
  expect(showCliSetup()).toBe(false)
  vi.stubGlobal('location', { origin: 'http://team.example' })
  vi.stubEnv('VITE_OSPA_CLI_ORIGIN', location.origin)
  expect(showCliSetup()).toBe(false)
})
