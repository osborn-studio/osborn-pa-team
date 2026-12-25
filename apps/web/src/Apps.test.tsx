import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CreateApp, UpdateApp, type App as Integration } from '@ospa/contract'
import { App } from './App'
import { fake, me, now, other } from './fake'
import { shanghai } from './dates'

afterEach(() => {
  cleanup()
  sessionStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const expires = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString()
const app: Integration = {
  id: crypto.randomUUID(), name: '日报助手', role: 'member', access: 'read', active: true,
  createdAt: now, lastUsedAt: null, expiresAt: expires(30),
}
const token = 'ospa_' + 'x'.repeat(43)
const viewer = { id: app.id, name: app.name, avatarUrl: null, app: true }

async function click(name: string) {
  fireEvent.click(await screen.findByRole('button', { name }))
}

function checkHeaders(fetcher: ReturnType<typeof fake>) {
  for (const [path, init] of fetcher.mock.calls) {
    if (path.startsWith('/api/apps')) expect(new Headers(init?.headers).has('Idempotency-Key')).toBe(false)
  }
}

it('负责人在成员下方看到对接、上次使用时间、到期提醒和说明地址', async () => {
  const second = { ...app, id: crypto.randomUUID(), name: '项目看板', role: 'manager', access: 'write',
    lastUsedAt: now, expiresAt: expires(31), active: false }
  const fetcher = fake({ 'GET /api/apps': () => [app, second] }, '#settings')
  render(<App />)
  await screen.findByText(app.name)
  expect(screen.getAllByRole('heading', { level: 3 }).map(h => h.textContent)).toEqual([
    expect.stringMatching(/^飞书日历/), '谁能看到我的内容', '成员管理', '对接其他产品', '命令行和 AI 工具',
  ])
  expect(screen.getByText(/只读.*全公司可见的内容/)).toBeTruthy()
  expect(screen.getByText(/可读写.*负责人能看到的内容/)).toBeTruthy()
  expect(screen.getByText(/尚未使用/)).toBeTruthy()
  expect(screen.getByText(/上次使用 2026-12-23 09:00/)).toBeTruthy()
  for (const item of [app, second]) {
    const expiry = screen.getByText(shanghai(item.expiresAt).slice(0, 10) + ' 到期')
    expect(expiry.classList.contains('late')).toBe(item === app)
  }
  expect(screen.getByRole('link', { name: '对接说明' }).getAttribute('href')).toBe('/api/guide')
  expect(screen.getByText(location.origin + '/api/guide')).toBeTruthy()
  expect(screen.getByText(/把这个地址发给开发的同事或 AI 工具/)).toBeTruthy()
  checkHeaders(fetcher)
})

it('新建对接默认只读和全公司可见，复制后关闭不再显示密钥', async () => {
  let created: CreateApp | undefined
  const fetcher = fake({
    'GET /api/apps': () => created ? [app] : [],
    'POST /api/apps': body => {
      created = CreateApp.parse(body)
      return { app, token }
    },
  }, '#settings')
  const writeText = vi.fn(async () => {}).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error())
  vi.stubGlobal('navigator', { userAgent: navigator.userAgent, clipboard: { writeText } })
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  render(<App />)
  const launch = await screen.findByRole('button', { name: '新建对接' })
  launch.focus()
  fireEvent.click(launch)
  const dialog = within(screen.getByRole('dialog'))
  expect(document.activeElement).toBe(dialog.getByLabelText('名称'))
  for (const [name, choice] of [['能做什么', '只读'], ['能看到什么', '全公司可见的内容']]) {
    const group = within(dialog.getByRole('group', { name }))
    expect(group.getByRole('button', { name: choice, pressed: true })).toBeTruthy()
  }
  expect(dialog.queryByText(/所有标题/)).toBeNull()
  fireEvent.change(dialog.getByLabelText('名称'), { target: { value: app.name } })
  await click('创建')
  const field = await screen.findByLabelText<HTMLTextAreaElement>('密钥')
  expect(document.activeElement).toBe(field)
  expect(field).toBe(screen.getByDisplayValue(token))
  expect([field.selectionStart, field.selectionEnd]).toEqual([0, token.length])
  const copy = screen.getByRole('button', { name: '复制密钥' })
  copy.focus()
  fireEvent.keyDown(copy, { key: 'Tab' })
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '关闭' }))
  expect(created).toEqual({ name: app.name, role: 'member', access: 'read' })
  expect(screen.getByText(/关闭后无法再次查看/)).toBeTruthy()
  expect(location.href.includes(token) || JSON.stringify(sessionStorage).includes(token)).toBe(false)
  await click('复制密钥')
  await screen.findByText('已复制')
  expect(writeText).toHaveBeenCalledExactlyOnceWith(token)
  await click('已复制')
  await screen.findByRole('alert')
  expect(screen.queryByText('已复制')).toBeNull()
  await click('复制密钥')
  await screen.findByText('已复制')
  await click('关闭')
  expect(confirm).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(launch)
  expect(screen.queryByRole('dialog')).toBeNull()
  await screen.findByText(app.name)
  await click('新建对接')
  expect(screen.queryByDisplayValue(token)).toBeNull()
  expect(document.body.textContent?.includes(token)).toBe(false)
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
  checkHeaders(fetcher)
})

it('选择负责人范围时解释可见性，新建后在谁能看到我的内容中标明应用', async () => {
  let created: CreateApp | undefined
  fake({
    'GET /api/me': () => created ? { ...me, canSeeMe: [...me.canSeeMe, viewer] } : me,
    'POST /api/apps': body => {
      created = CreateApp.parse(body)
      return { app: { ...app, ...created }, token }
    },
  }, '#settings')
  render(<App />)
  await click('新建对接')
  fireEvent.change(screen.getByLabelText('名称'), { target: { value: app.name } })
  await click('可读写')
  await click('负责人能看到的内容')
  expect(screen.getByText(/私密.*所有标题.*所有人.*谁能看到我的内容.*应用名/)).toBeTruthy()
  await click('创建')
  await screen.findByLabelText('密钥')
  expect(created).toEqual({ name: app.name, role: 'manager', access: 'write' })
  expect(await screen.findByText(/公司负责人（周航、应用 日报助手）可见/)).toBeTruthy()
})

it('重新生成密钥先确认，复制失败时按 Escape 或点背景都只询问一次', async () => {
  const longName: Integration = { ...app, name: '应用'.repeat(100), role: 'manager' }
  const renew = vi.fn(() => ({ app: longName, token }))
  const load = vi.fn(() => [longName])
  const fetcher = fake({
    'GET /api/apps': load,
    'GET /api/me': () => renew.mock.calls.length ? { ...me, canSeeMe: [...me.canSeeMe, { ...viewer, name: longName.name }] } : me,
    ['POST /api/apps/' + app.id + '/key']: renew,
  }, '#settings')
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    .mockReturnValueOnce(false).mockReturnValueOnce(true)
  vi.stubGlobal('navigator', { userAgent: navigator.userAgent, clipboard: { writeText: async () => { throw new Error() } } })
  render(<App />)
  await click('重新生成密钥')
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('旧密钥会立刻失效，正在使用它的产品需要换上新密钥。'))
  expect(renew).not.toHaveBeenCalled()
  await click('重新生成密钥')
  const field = await screen.findByDisplayValue(token)
  const dialog = within(screen.getByRole('dialog', { name: '对接密钥' }))
  expect(dialog.getByText(longName.name)).toBeTruthy()
  expect(renew).toHaveBeenCalledOnce()
  await screen.findByText('应用 ' + longName.name, { exact: false })
  load.mockReturnValue([])
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(screen.queryByText('重新生成密钥')).toBeNull()
  expect(screen.getByDisplayValue(token)).toBe(field)
  await click('复制密钥')
  expect((await screen.findByRole('alert')).textContent).toContain('手动复制')
  fireEvent.keyDown(field, { key: 'Escape' })
  expect(confirm).toHaveBeenCalledTimes(3)
  expect(screen.getByLabelText('密钥')).toBe(field)
  fireEvent.click(screen.getByRole('dialog'))
  expect(confirm).toHaveBeenCalledTimes(4)
  expect(screen.queryByDisplayValue(token)).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
  checkHeaders(fetcher)
})

it('停用前确认，停用和启用后同步更新应用和可见范围', async () => {
  let current: Integration = { ...app, role: 'manager' }
  const update = vi.fn((body: unknown) => current = { ...current, ...UpdateApp.parse(body) })
  const fetcher = fake({
    'GET /api/apps': () => [current],
    'GET /api/me': () => current.active ? { ...me, canSeeMe: [...me.canSeeMe, viewer] } : me,
    ['PATCH /api/apps/' + app.id]: update,
  }, '#settings')
  vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true)
  render(<App />)
  const panel = within((await screen.findByText('对接其他产品')).closest('section')!)
  const disable = await panel.findByRole('button', { name: '停用' })
  fireEvent.click(disable)
  expect(update).not.toHaveBeenCalled()
  fireEvent.click(disable)
  const enable = await panel.findByRole('button', { name: '启用' })
  expect(screen.queryByText(/应用 日报助手/)).toBeNull()
  fireEvent.click(enable)
  await screen.findByText(/应用 日报助手/)
  expect(update.mock.calls.map(([body]) => body)).toEqual([{ active: false }, { active: true }])
  checkHeaders(fetcher)
})

it('普通成员在设置和新建任务时都能看到带应用标记的名称', async () => {
  fake({}, '#settings', { ...me, role: 'member', canSeeMe: [{ ...other, app: false }, viewer] })
  render(<App />)
  await screen.findByText(/公司负责人（周航、应用 日报助手）可见/)
  await click('任务')
  await click('新建任务')
  expect(within(screen.getByRole('dialog')).getByText(/公司负责人（周航、应用 日报助手）可以看到/)).toBeTruthy()
})
