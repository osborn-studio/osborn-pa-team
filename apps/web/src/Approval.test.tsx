import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { App } from './App'
import { Approval } from './Approval'
import { fake, me } from './fake'
import { Account } from './ui'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const code = 'ABCD-EFGH'
const path = '/api/cli/login/' + code
const read = 'GET ' + path
const login = () => ({ name: '办公电脑', userCode: code, expiresAt: new Date(Date.now() + 60_000).toISOString() })
const page = (value = code) => <Account.Provider value={me}><Approval code={value} /></Account.Provider>
const buttons = () => screen.queryAllByRole<HTMLButtonElement>('button')
const expired = '确认码已失效，请在电脑上重新运行 ospa login。'

it('格式不正确时不发请求，仍显示系统和登录人', () => {
  const fetcher = fake({})
  render(page('WRONG'))
  expect(screen.getByRole('alert').textContent).toBe('确认码格式不正确，请在电脑上重新运行 ospa login。')
  expect(screen.getByText('程')).toBeTruthy()
  expect(screen.getByText('Osborn PA 团队版')).toBeTruthy()
  expect(screen.getByText(me.name + ' · ' + me.orgName)).toBeTruthy()
  expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
  expect(buttons()).toHaveLength(0)
  expect(fetcher).not.toHaveBeenCalled()
})

it('长设备名按原文显示，核对信息齐全，默认无焦点，回车不会批准', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime('2027-01-05T08:59:00+08:00')
  const name = '<button>允许登录</button>' + 'x'.repeat(150)
  const fetcher = fake({ [read]: () => ({ ...login(), name }) })
  render(page())
  expect(screen.getByText('正在读取')).toBeTruthy()
  expect(buttons()).toHaveLength(0)
  await screen.findByText(code)
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('允许「' + name + '」以你的身份登录吗？')
  expect(screen.getByText('请核对终端上的确认码。如果不是你本人发起，或确认码不同，请拒绝。')).toBeTruthy()
  expect(screen.getByText('允许后，这台电脑可以用你的身份查看和修改你能看到的内容。之后可以在「命令行和 AI 工具」里撤销。')).toBeTruthy()
  expect(screen.getByText('确认码在上海时间 今天 9:00 失效。')).toBeTruthy()
  expect(buttons().map(button => button.textContent)).toEqual(['拒绝登录', '允许登录'])
  expect(buttons()).not.toContain(document.activeElement)
  fireEvent.keyDown(document.body, { key: 'Enter' })
  expect(fetcher).toHaveBeenCalledOnce()
})

it.each(['internal', 'forbidden'])('刷新时立即停用旧请求，读取失败（%s）可重新读取', async error => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  let finish!: (response: Response) => void
  const load = vi.fn().mockResolvedValueOnce(login())
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    .mockResolvedValueOnce({ ...login(), name: '新电脑' })
  fake({ [read]: load }, '?cli=' + code)
  render(<App />)
  await screen.findByText(code)
  fireEvent(document, new Event('visibilitychange'))
  expect(buttons()).toHaveLength(0)
  expect(screen.queryByText(code)).toBeNull()
  await act(async () => finish(Response.json({ error: { code: error, message: '无法查看这次登录' } },
    { status: error === 'forbidden' ? 403 : 500 })))
  expect(screen.getByText('无法查看这次登录')).toBeTruthy()
  expect(screen.getByText(/重新运行 ospa login/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '重新读取' }))
  expect(buttons()).toHaveLength(0)
  await screen.findByRole('heading', { level: 1, name: /新电脑/ })
  expect(load).toHaveBeenCalledTimes(3)
})

it('返回了另一份请求时不能批准', async () => {
  fake({ [read]: () => ({ ...login(), userCode: 'JKLM-NPQR' }) })
  render(page())
  await screen.findByText(/重新运行 ospa login/)
  expect(screen.queryByText(/办公电脑/)).toBeNull()
  expect(screen.queryByRole('button', { name: '允许登录' })).toBeNull()
})

it.each([-1, 1700])('确认码过期后不再提供操作（剩余 %i 毫秒）', async remaining => {
  vi.useFakeTimers()
  fake({ [read]: () => ({ ...login(), expiresAt: new Date(Date.now() + remaining).toISOString() }) })
  await act(async () => { render(page()) })
  if (remaining > 0) {
    act(() => vi.advanceTimersByTime(remaining - 1))
    expect(buttons()).toHaveLength(2)
    act(() => vi.advanceTimersByTime(1))
  }
  expect(screen.getByText(expired)).toBeTruthy()
  expect(buttons()).toHaveLength(0)
})

it.each([
  ['允许登录', 'approve', '已允许登录，请回到终端继续。'],
  ['拒绝登录', 'deny', '已拒绝登录，这台电脑无法访问你的内容。'],
])('%s只发一次，保存时禁用两个按钮，完成后焦点在结果上', async (label, action, result) => {
  let finish!: () => void
  const post = vi.fn(() => new Promise<void>(resolve => { finish = resolve }))
  const fetcher = fake({ [read]: login, ['POST ' + path + '/' + action]: post }, '?cli=' + code)
  render(<App />)
  const pressed = await screen.findByRole('button', { name: label })
  expect(screen.getByText(code)).toBeTruthy()
  expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('办公电脑')
  expect(post).not.toHaveBeenCalled()
  fireEvent.click(pressed)
  expect(buttons().every(button => button.disabled)).toBe(true)
  expect(screen.getByRole('button', { name: '正在保存' })).toBe(pressed)
  buttons().forEach(button => fireEvent.click(button))
  expect(post).toHaveBeenCalledOnce()
  await act(async () => finish())
  const status = screen.getByRole('status')
  expect(status.textContent).toBe(result)
  expect(document.activeElement).toBe(status)
  expect(screen.getByRole('link', { name: '返回今日' }).getAttribute('href')).toBe('/')
  expect(buttons()).toHaveLength(0)
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['/api/me', path, path + '/' + action])
})

it('保存失败保留错误，未过期可以重试同一操作，沿用防重复编号', async () => {
  const post = vi.fn().mockResolvedValueOnce(Response.json({
    error: { code: 'internal', message: '没有保存，请稍后重试。' },
  }, { status: 500 })).mockResolvedValueOnce(undefined)
  const fetcher = fake({ [read]: login, ['POST ' + path + '/approve']: post })
  render(page())
  fireEvent.click(await screen.findByRole('button', { name: '允许登录' }))
  expect((await screen.findByRole('alert')).textContent).toContain('没有保存，请稍后重试。')
  expect(buttons().map(button => button.disabled)).toEqual([false, false])
  fireEvent.click(screen.getByRole('button', { name: '允许登录' }))
  await screen.findByText('已允许登录，请回到终端继续。')
  const keys = fetcher.mock.calls.slice(1).map(([, init]) => new Headers(init?.headers).get('Idempotency-Key'))
  expect(keys[0]).toBeTruthy()
  expect(keys).toEqual([keys[0], keys[0]])
})

it('保存期间过期，失败后不能再用这份请求', async () => {
  vi.useFakeTimers()
  let finish!: (response: Response) => void
  fake({ [read]: login, ['POST ' + path + '/deny']: () => new Promise(resolve => { finish = resolve }) })
  await act(async () => { render(page()) })
  fireEvent.click(screen.getByRole('button', { name: '拒绝登录' }))
  act(() => vi.advanceTimersByTime(60_000))
  expect(buttons()).toHaveLength(0)
  await act(async () => finish(Response.json({ error: { code: 'expired', message: '请求已过期。' } }, { status: 410 })))
  expect(screen.getByText(expired)).toBeTruthy()
  expect(buttons()).toHaveLength(0)
})

it('换确认码时清除旧结果，不能用旧请求作决定', async () => {
  const next = 'JKLM-NPQR'
  fake({
    [read]: login,
    ['POST ' + path + '/deny']: () => undefined,
    ['GET /api/cli/login/' + next]: () => ({ ...login(), userCode: next, name: '新电脑' }),
  })
  const { rerender } = render(page())
  fireEvent.click(await screen.findByRole('button', { name: '拒绝登录' }))
  await screen.findByText('已拒绝登录，这台电脑无法访问你的内容。')
  rerender(page(next))
  expect(screen.queryByText(/已拒绝登录/)).toBeNull()
  expect(buttons()).toHaveLength(0)
  await screen.findByText(next)
  expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('新电脑')
})
