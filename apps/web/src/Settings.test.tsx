import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { UpdateMember, type Me, type Member } from '@ospa/contract'
import { App } from './App'
import { fake, list, me, now, other } from './fake'

afterEach(() => {
  cleanup()
  localStorage.clear()
  sessionStorage.clear()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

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
  fake({}, '#settings')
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
    'GET /api/members': () => list(colleague),
    ['PATCH /api/members/' + other.id]: patch,
    'GET /api/cli/tokens': () => list({ id, name: '测试电脑', createdAt: now, lastUsedAt: null, expiresAt: now }),
    ['DELETE /api/cli/tokens/' + id]: revoke,
  }, '#settings')
  render(<App />)
  await click('设为成员')
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '设为成员' }))
  await waitFor(() => expect(patch).toHaveBeenCalledOnce())
  expect(patch.mock.calls[0]?.[0]).toEqual({ role: 'member' })
  await click('撤销登录')
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '撤销登录' }))
  await screen.findByText('已撤销登录')
  expect(revoke).toHaveBeenCalledOnce()
})

const syncWarning = '上次同步没有成功，系统会自动重试。如果一直不成功，请重新授权。'

it.each([
  ['off', '', '连接日历', '连接后，飞书里的日程会显示在这里，你在这里排的时间也会写进飞书日历。'],
  ['read', '只读', '重新授权', '飞书日程已显示在日历里。重新授权后可双向同步，你排的时间也会写进飞书。'],
  ['write', '双向同步', '重新授权', '上次同步 2026-12-23 09:00'],
  ['expired', '授权已失效', '重新授权', '请重新授权，同步会从上次的位置继续。'],
] as const)('飞书日历 %s 显示授权入口和可见范围', async (status, tag, action, description) => {
  const failing = status === 'read' || status === 'write'
  fake({}, '#settings', { ...member, calendar: { status, lastSyncAt: status === 'write' ? now : null, failing } })
  const assign = vi.fn()
  vi.stubGlobal('location', { hash: '#settings', search: '', href: location.href, assign })
  render(<App />)
  const button = await screen.findByRole('button', { name: action })
  if (tag) expect(screen.getByText(tag)).toBeTruthy()
  expect(screen.getByText(description)).toBeTruthy()
  expect(screen.getByText('同事只看到你忙碌的时间。负责人能看到飞书日程的标题，飞书里设为私密的除外。标为空闲或已拒绝的日程不会显示。')).toBeTruthy()
  expect(!!screen.queryByRole('button', { name: '断开连接' })).toBe(status !== 'off')
  expect(!!screen.queryByRole('button', { name: '立即同步' })).toBe(status === 'write')
  expect(!!screen.queryByText('正在进行第一次同步')).toBe(status === 'read')
  expect(!!screen.queryByText(syncWarning)).toBe(failing)
  expect(button.classList.contains('primary')).toBe(status !== 'write')
  fireEvent.click(button)
  expect(assign).toHaveBeenCalledExactlyOnceWith('/auth/feishu/calendar')
  expect(sessionStorage.getItem('ospa.calendar')).toBe('pending')
})

it.each([0, 60000])('立即同步后飞书日历延迟 %i 毫秒更新，自动刷新至新时间', async delay => {
  let calendar = { ...me.calendar, failing: true }
  const load = vi.fn(() => ({ ...me, calendar }))
  const sync = vi.fn(() => undefined)
  fake({ 'GET /api/me': load, 'POST /api/calendar/sync': sync }, '#settings')
  render(<App />)
  const button = await screen.findByRole('button', { name: '立即同步' })
  expect(screen.getByText('双向同步')).toBeTruthy()
  expect(screen.getByText('上次同步 2026-12-23 09:00')).toBeTruthy()
  expect(screen.getByText(syncWarning)).toBeTruthy()
  vi.useFakeTimers()
  await act(async () => { fireEvent.click(button) })
  expect(sync).toHaveBeenCalledOnce()
  expect(load).toHaveBeenCalledTimes(2)
  await act(async () => { await vi.advanceTimersByTimeAsync(delay) })
  calendar = { ...calendar, lastSyncAt: '2026-12-23T02:00:00Z', failing: false }
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(screen.getByText('上次同步 2026-12-23 10:00')).toBeTruthy()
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
  }, '#settings')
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
  fake({ 'GET /api/me': () => ({ ...me, calendar }), 'DELETE /api/calendar': disconnect }, '#settings')
  render(<App />)
  await click('断开连接')
  const dialog = within(screen.getByRole('dialog', { name: '断开连接' }))
  expect(dialog.getByText('断开后，飞书日程不再显示在这里，你排的时间也不再写入飞书。已写进飞书的日程会保留。')).toBeTruthy()
  await click('取消')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(disconnect).not.toHaveBeenCalled()
  await click('断开连接')
  await click('确认断开')
  await screen.findByRole('button', { name: '连接日历' })
  expect(disconnect).toHaveBeenCalledOnce()
  expect(screen.queryByRole('dialog')).toBeNull()
})
