import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CreateApp, UpdateApp, type App as Integration } from '@ospa/contract'
import { App } from './App'
import { fake, me, now, other } from './fake'
import { shanghai } from './dates'

afterEach(async () => {
  cleanup()
  await waitFor(() => expect(history.state?.ospaPanel).toBeUndefined())
  localStorage.clear()
  sessionStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await waitFor(() => expect(history.state?.ospaPanel).toBeUndefined())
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

async function go(hash: string) {
  await act(async () => {
    history.replaceState(null, '', hash)
    window.dispatchEvent(new HashChangeEvent('hashchange'))
  })
}

async function back(steps = 1) {
  await act(async () => {
    const popped = new Promise(resolve => window.addEventListener('popstate', resolve, { once: true }))
    history.go(-steps)
    await popped
  })
}

function warnsOnReload() {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

function checkHeaders(fetcher: ReturnType<typeof fake>) {
  for (const [path, init] of fetcher.mock.calls) {
    if (path.startsWith('/api/apps') && init?.method === 'POST') {
      expect(new Headers(init.headers).has('Idempotency-Key')).toBe(false)
    }
  }
}

it('负责人在成员下方看到对接、上次使用时间、到期提醒和说明地址', async () => {
  const second = { ...app, id: crypto.randomUUID(), name: '项目看板', role: 'manager', access: 'write',
    lastUsedAt: now, expiresAt: expires(31), active: false }
  const expired = { ...app, id: crypto.randomUUID(), name: '周报助手', access: 'write',
    lastUsedAt: expires(-3), expiresAt: expires(-1) }
  const fetcher = fake({ 'GET /api/apps': () => [app, second, expired] }, '#settings')
  render(<App />)
  await screen.findByRole('heading', { level: 1, name: '设置' })
  const main = within(screen.getByRole('main'))
  expect(main.getAllByRole('heading', { level: 2 }).map(h => h.textContent)).toEqual([
    '飞书日历同步', '谁能看到我的内容', '成员管理', '对接其他产品', '命令行和 AI 工具',
  ])
  location.hash = '#settings/apps'
  await screen.findByText(app.name)
  expect(screen.getByRole('heading', { level: 1, name: '1 个产品正在对接' })).toBeTruthy()
  expect(screen.getByText('每个产品用自己的密钥访问，可以随时停用。')).toBeTruthy()
  expect(screen.getByText(app.name).closest('ul')?.children).toHaveLength(3)
  expect(screen.getByText('已停用')).toBeTruthy()
  expect(screen.getByText(/已到期/).closest('.st.bad')).toBeTruthy()
  expect(screen.getByText(/只读.*全公司可见的内容/)).toBeTruthy()
  expect(screen.getByText(/可读写.*负责人能看到的内容/)).toBeTruthy()
  expect(screen.getByText(/尚未使用/)).toBeTruthy()
  expect(screen.getByText('上次使用 2026-12-23 9:00').getAttribute('datetime')).toBe(now)
  for (const item of [app, second]) {
    const expiry = screen.getByText(shanghai(item.expiresAt).slice(0, 10) + ' 到期')
    expect(expiry.classList.contains('late')).toBe(item === app)
    expect(!!expiry.closest('.st.warn')).toBe(item === app)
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
  }, '#settings/apps')
  const writeText = vi.fn(async () => {}).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error())
  vi.stubGlobal('navigator', { userAgent: navigator.userAgent, clipboard: { writeText } })
  render(<App />)
  const launch = await screen.findByRole('button', { name: '新建对接' })
  expect(await screen.findByRole('heading', { level: 1, name: '还没有对接其他产品' })).toBeTruthy()
  launch.focus()
  fireEvent.click(launch)
  const editor = screen.getByRole('dialog')
  expect(editor.classList.contains('side')).toBe(true)
  const dialog = within(editor)
  expect(document.activeElement).toBe(dialog.getByLabelText('名称'))
  for (const [name, choice] of [['能做什么', '只读'], ['能看到什么', '全公司可见的内容']]) {
    const group = within(dialog.getByRole('group', { name }))
    expect(group.getByRole('radio', { name: choice, checked: true })).toBeTruthy()
  }
  expect(dialog.queryByText(/所有标题/)).toBeNull()
  fireEvent.change(dialog.getByLabelText('名称'), { target: { value: app.name } })
  await click('创建对接')
  const field = await screen.findByLabelText<HTMLTextAreaElement>('密钥')
  expect(warnsOnReload()).toBe(true)
  expect(field.closest('dialog')?.hasAttribute('data-unsaved')).toBe(true)
  expect(screen.getByRole('dialog').classList.contains('side')).toBe(false)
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
  expect(JSON.stringify(localStorage)).not.toContain(token)
  expect(document.title).not.toContain(token)
  expect(screen.getByRole('main').textContent).not.toContain(token)
  expect(screen.getAllByRole('status').every(node => !node.textContent?.includes(token))).toBe(true)
  await click('复制密钥')
  await screen.findByText('已复制')
  expect(warnsOnReload()).toBe(false)
  expect(field.closest('dialog')?.hasAttribute('data-unsaved')).toBe(false)
  expect(writeText).toHaveBeenCalledExactlyOnceWith(token)
  await click('已复制')
  await screen.findByRole('alert')
  expect(screen.queryByText('已复制')).toBeNull()
  await click('复制密钥')
  await screen.findByText('已复制')
  await click('关闭')
  expect(screen.queryByRole('button', { name: '仍然关闭' })).toBeNull()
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
  }, '#settings/apps')
  render(<App />)
  await click('新建对接')
  fireEvent.change(screen.getByLabelText('名称'), { target: { value: app.name } })
  fireEvent.click(screen.getByRole('radio', { name: '可读写' }))
  fireEvent.click(screen.getByRole('radio', { name: '负责人能看到的内容' }))
  expect(screen.getByText(/私密.*所有标题.*所有人.*谁能看到我的内容.*应用名/).getAttribute('aria-live')).toBe('polite')
  await click('创建对接')
  await screen.findByLabelText('密钥')
  expect(created).toEqual({ name: app.name, role: 'manager', access: 'write' })
  await click('关闭')
  expect(screen.getAllByRole('dialog')).toHaveLength(2)
  await click('仍然关闭')
  expect(screen.queryByDisplayValue(token)).toBeNull()
  await go('#settings/visibility')
  await screen.findByText(/应用 日报助手/)
  await go('#tasks')
  expect(await screen.findByText(/公司负责人（周航、应用 日报助手）可见/)).toBeTruthy()
})

async function renewKey(previous = '#settings') {
  fake({
    'GET /api/apps': () => [app],
    ['POST /api/apps/' + app.id + '/key']: () => ({ app, token }),
  }, previous)
  history.pushState(null, '', '/#settings/apps')
  render(<App />)
  await click('重新生成密钥')
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '重新生成密钥' }))
  return screen.findByDisplayValue(token)
}

it('返回目标只有查询参数不同，也会在离开前询问未复制的密钥', async () => {
  const field = await renewKey('?org=demo#settings/apps')
  await back()
  await click('继续查看')
  expect(screen.getByDisplayValue(token)).toBe(field)
  expect(location.search + location.hash).toBe('#settings/apps')
  await click('关闭')
  await click('仍然关闭')
  await waitFor(() => expect(history.state?.ospaPanel).toBeUndefined())
  await back()
  expect(location.search + location.hash).toBe('?org=demo#settings/apps')
})

it('新建对接切换到密钥弹窗，返回后继续查看不会恢复已经关闭的侧栏记录', async () => {
  fake({ 'POST /api/apps': () => ({ app, token }) }, '#settings')
  history.pushState({ page: 'apps' }, '', '#settings/apps')
  render(<App />)
  await click('新建对接')
  fireEvent.change(screen.getByLabelText('名称'), { target: { value: app.name } })
  await click('创建对接')
  await screen.findByDisplayValue(token)
  await back()
  await click('继续查看')
  await click('关闭')
  await click('仍然关闭')
  await waitFor(() => expect(history.state).toEqual({ page: 'apps' }))
  await back()
  expect(location.hash).toBe('#settings')
})

it.each(['返回', '点链接'])('未复制密钥时%s会询问，继续查看再关闭后，返回直接到前一页', async action => {
  const field = await renewKey()
  if (action === '返回') await back()
  else fireEvent.click(screen.getByRole('link', { name: '今日' }))
  await screen.findByText('还没有复制密钥，关闭后无法再次查看。')
  await click('继续查看')
  expect(location.hash).toBe('#settings/apps')
  expect(screen.getByDisplayValue(token)).toBe(field)
  await click('关闭')
  await click('仍然关闭')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(warnsOnReload()).toBe(false)
  await waitFor(() => expect(history.state?.ospaPanel).toBeUndefined())
  await back()
  expect(location.hash).toBe('#settings')
  await screen.findByRole('heading', { level: 1, name: '设置' })
})

it('未复制密钥时点链接，确认仍然关闭后才切换页面', async () => {
  const field = await renewKey()
  fireEvent.click(screen.getByRole('link', { name: '今日' }))
  await screen.findByText('还没有复制密钥，关闭后无法再次查看。')
  expect(location.hash).toBe('#settings/apps')
  expect(screen.getByDisplayValue(token)).toBe(field)
  await click('仍然关闭')
  await screen.findByRole('link', { name: '今日', current: 'page' })
  expect(location.hash).toBe('#today')
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('浏览器跳过密钥所在页，确认后只退到选中的页面', async () => {
  await renewKey()
  await back(2)
  await click('仍然关闭')
  await screen.findByRole('heading', { name: '设置', level: 1 })
  expect(location.hash).toBe('#settings')
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('重新生成密钥先确认，复制失败时按 Escape 或点背景都只询问一次', async () => {
  const longName: Integration = { ...app, name: '应用'.repeat(100), role: 'manager' }
  const renew = vi.fn(() => ({ app: longName, token }))
  const load = vi.fn(() => [longName])
  const fetcher = fake({
    'GET /api/apps': load,
    'GET /api/me': () => renew.mock.calls.length ? { ...me, canSeeMe: [...me.canSeeMe, { ...viewer, name: longName.name }] } : me,
    ['POST /api/apps/' + app.id + '/key']: renew,
  }, '#settings/apps')
  vi.stubGlobal('navigator', { userAgent: navigator.userAgent, clipboard: { writeText: async () => { throw new Error() } } })
  render(<App />)
  await click('重新生成密钥')
  expect(screen.getByRole('dialog').textContent).toContain('旧密钥会立刻失效，正在使用它的产品需要换上新密钥。')
  await click('先不生成')
  expect(renew).not.toHaveBeenCalled()
  await click('重新生成密钥')
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '重新生成密钥' }))
  const field = await screen.findByDisplayValue(token)
  const dialog = within(screen.getByRole('dialog', { name: '对接密钥' }))
  expect(dialog.getByText(longName.name)).toBeTruthy()
  expect(renew).toHaveBeenCalledOnce()
  expect(fetcher.mock.calls.filter(([path]) => path === '/api/me')).toHaveLength(2)
  load.mockReturnValue([])
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(screen.getByText('重新生成密钥')).toBeTruthy()
  expect(screen.getByDisplayValue(token)).toBe(field)
  await click('复制密钥')
  expect((await screen.findByRole('alert')).textContent).toContain('手动复制')
  fireEvent.keyDown(field, { key: 'Escape' })
  expect(screen.getAllByRole('dialog')).toHaveLength(2)
  await click('继续查看')
  expect(screen.getByLabelText('密钥')).toBe(field)
  fireEvent.click(screen.getByRole('dialog'))
  expect(screen.getAllByRole('dialog')).toHaveLength(2)
  await click('仍然关闭')
  expect(screen.queryByDisplayValue(token)).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByText('重新生成密钥')).toBeNull()
  expect(renew).toHaveBeenCalledOnce()
  await go('#settings/visibility')
  await screen.findByText('应用 ' + longName.name, { exact: false })
  checkHeaders(fetcher)
})

it('停用前确认，停用和启用后同步更新应用和可见范围', async () => {
  let current: Integration = { ...app, role: 'manager' }
  const update = vi.fn((body: unknown) => current = { ...current, ...UpdateApp.parse(body) })
  const fetcher = fake({
    'GET /api/apps': () => [current],
    'GET /api/me': () => current.active ? { ...me, canSeeMe: [...me.canSeeMe, viewer] } : me,
    ['PATCH /api/apps/' + app.id]: update,
  }, '#settings/apps')
  render(<App />)
  const panel = within((await screen.findByRole('heading', { name: '对接列表' })).closest('section')!)
  const disable = await panel.findByRole('button', { name: '停用' })
  fireEvent.click(disable)
  expect(screen.getByRole('dialog').textContent).toContain('停用后，「日报助手」将立即失去访问权限。')
  await click('先不停用')
  expect(update).not.toHaveBeenCalled()
  fireEvent.click(disable)
  await click('停用对接')
  await panel.findByRole('button', { name: '启用' })
  expect(screen.getByRole('heading', { level: 1, name: '还没有对接其他产品' })).toBeTruthy()
  await go('#settings/visibility')
  await screen.findByText(other.name)
  expect(screen.queryByText(/应用 日报助手/)).toBeNull()
  await go('#settings/apps')
  await click('启用')
  await screen.findByRole('heading', { level: 1, name: '1 个产品正在对接' })
  await go('#settings/visibility')
  await screen.findByText(/应用 日报助手/)
  expect(update.mock.calls.map(([body]) => body)).toEqual([{ active: false }, { active: true }])
  checkHeaders(fetcher)
})

it('普通成员在设置和新建任务时都能看到带应用标记的名称', async () => {
  fake({}, '#settings/visibility', { ...me, role: 'member', canSeeMe: [{ ...other, app: false }, viewer] })
  render(<App />)
  await screen.findByText(/应用 日报助手/)
  location.hash = '#tasks'
  await screen.findByText(/公司负责人（周航、应用 日报助手）可见/)
  fireEvent.click(within(screen.getByRole('main')).getByRole('button', { name: '新建任务' }))
  expect(within(screen.getByRole('dialog')).getByText(/公司负责人（周航、应用 日报助手）可以看到/)).toBeTruthy()
})

it('读取对接失败时不显示数量，重试后只统计已启用且未过期的产品', async () => {
  const load = vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValue([
    app, { ...app, id: crypto.randomUUID(), name: '知识助手' },
  ])
  fake({ 'GET /api/apps': load }, '#settings/apps')
  render(<App />)
  await screen.findByText('没有读到对接列表')
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('对接其他产品')
  await click('重新读取')
  expect(await screen.findByRole('heading', { level: 1, name: '2 个产品正在对接' })).toBeTruthy()
})

it('创建失败保留名称和权限，关闭前询问是否放弃，重试成功才展示密钥', async () => {
  const create = vi.fn().mockRejectedValueOnce(new Error('创建对接失败，请重试。'))
    .mockResolvedValueOnce({ app: { ...app, access: 'write' }, token })
  fake({ 'POST /api/apps': create }, '#settings/apps')
  render(<App />)
  await click('新建对接')
  fireEvent.change(screen.getByLabelText('名称'), { target: { value: app.name } })
  fireEvent.click(screen.getByRole('radio', { name: '可读写' }))
  await click('创建对接')
  expect((await screen.findByRole('alert')).textContent).toContain('创建对接失败，请重试。')
  expect(screen.queryByLabelText('密钥')).toBeNull()
  await click('关闭')
  await click('继续编辑')
  expect(screen.getByDisplayValue(app.name)).toBeTruthy()
  expect(screen.getByRole('radio', { name: '可读写', checked: true })).toBeTruthy()
  await click('创建对接')
  expect(await screen.findByDisplayValue(token)).toBeTruthy()
  expect(create.mock.calls.map(([body]) => body)).toEqual([
    { name: app.name, role: 'member', access: 'write' }, { name: app.name, role: 'member', access: 'write' },
  ])
})
