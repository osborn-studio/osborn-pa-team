import { readFileSync } from 'node:fs'
import { StrictMode, useLayoutEffect } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Goal } from '@ospa/contract'
import { App } from './App'
import { today } from './dates'
import { fake, me, now, other, self } from './fake'
import { Shell } from './Shell'
import { Account } from './ui'

afterEach(() => {
  history.replaceState(null, '', '/')
  cleanup()
  localStorage.clear()
  sessionStorage.clear()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const base = {
  version: 1, createdAt: now, updatedAt: now, canEdit: true,
  note: '', doneAt: null, dueDate: null, project: null, keyResult: null, parent: null,
  visibility: 'managers', nextBlockAt: null,
} as const
const goal: Goal = {
  ...base, id: crypto.randomUUID(), ref: 'G-1', title: '渠道合作签约', bucket: 'today', owner: self,
  importance: 50, urgency: 35, tier: 'P1', quadrant: 'important_not_urgent', score: 62,
  status: 'open', tasks: { done: 0, total: 1 },
}
const date = today()

async function click(name: string | RegExp) {
  fireEvent.click(await screen.findByRole('button', { name }))
}

it.each([
  ['#today', '今日', '今日'], ['#close', '今日', '结束今天'], ['#cal', '排期', '排期'],
  ['#okr', '目标', 'OKR'], ['#goals', '目标', '目标'], ['#tasks', '目标', '任务'],
  ['#projects', '目标', '项目'], ['#projects/P-1', '目标', '项目'],
  ['#team', '团队', '团队'], ['#team/' + other.id, '团队', '团队'],
  ['#more', '更多', '更多'], ['#settings', '更多', '设置'], ['#settings/sync', '更多', '设置'],
  ['#settings/apps', '更多', '设置'], ['#unknown', '今日', '今日'], ['#tasks/T-1/extra', '今日', '今日'],
  ['#cal/unknown', '今日', '今日'],
])('%s 显示对应页面和唯一的当前导航', async (path, active, title) => {
  fake({ 'GET /api/team': () => ({
    from: date, to: date, period: '2026Q4', members: [{
      member: { ...other, role: 'manager', active: true, lastActiveAt: null },
      goals: { open: 1, done: 0 }, tasks: { open: 2, overdue: 0, done: 0, due: 0 },
      okr: { progress: null, keyResults: 0, stale: 0, atRisk: 0 }, plannedMinutes: 0, busyMinutes: 0,
    }],
  }) }, path)
  await act(async () => { render(<App />) })
  const nav = within(screen.getByRole('navigation', { name: '主导航' }))
  expect(nav.getAllByRole('link').map(a => a.getAttribute('href'))).toEqual(['#today', '#cal', '#okr', '#team', '#more'])
  expect(nav.getByRole('link', { current: 'page' }).textContent).toBe(active)
  expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
  expect(document.title).toBe(title + ' · Osborn PA 团队版')
})

it('首屏不抢焦点，跳到正文不改地址，切换页面时回到顶部并聚焦正文', async () => {
  fake({}, '#more')
  await act(async () => { render(<StrictMode><App /></StrictMode>) })
  const main = screen.getByRole('main')
  const skip = screen.getByRole('link', { name: '跳到正文' })
  const top = screen.getByRole('banner', { name: 'Osborn PA' })
  expect(skip.nextElementSibling).toBe(top)
  expect(top.nextElementSibling).toBe(main)
  expect(top.contains(screen.getByRole('navigation'))).toBe(true)
  expect(document.activeElement).not.toBe(main)
  fireEvent.click(skip)
  expect(document.activeElement).toBe(main)
  expect(location.hash).toBe('#more')
  const link = screen.getByRole('link', { name: '排期' })
  link.focus()
  document.documentElement.scrollTop = 500
  fireEvent.click(link)
  await screen.findByRole('link', { name: '排期', current: 'page' })
  expect(document.documentElement.scrollTop).toBe(0)
  expect(document.activeElement).toBe(main)
  expect(document.title).toBe('排期 · Osborn PA 团队版')
})

it('手机只在正文后显示主导航，顶栏保留四个操作', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  fake({}, '#more')
  render(<App />)
  const header = within(await screen.findByRole('banner', { name: 'Osborn PA' }))
  expect(header.getAllByRole('button').map(b => b.getAttribute('aria-label'))).toEqual([
    '切换系统，现在是 Osborn PA', '查找任务、目标、项目', '新建', '我的，林晓，负责人',
  ])
  expect(header.getByText('林')).toBeTruthy()
  expect(screen.getByRole('main').nextElementSibling).toBe(screen.getByRole('navigation'))
})

it('正文限宽另留两侧内边距，顶栏固定且不换行，当前页加粗并带下划线', async () => {
  const style = document.createElement('style')
  style.textContent = ['tokens', 'style', 'shell'].map(name =>
    readFileSync(import.meta.dirname + '/' + name + '.css', 'utf8')).join('\n')
  document.head.append(style)
  try {
    fake({}, '#more')
    render(<App />)
    const top = getComputedStyle(await screen.findByRole('banner', { name: 'Osborn PA' }))
    expect(top.position).toBe('sticky')
    expect(top.height).toBe('56px')
    expect(top.flexWrap).toBe('nowrap')
    expect(getComputedStyle(screen.getByRole('main')).maxWidth).toBe('1304px')
    const nav = within(screen.getByRole('navigation', { name: '主导航' }))
    const current = getComputedStyle(nav.getByRole('link', { current: 'page' }))
    expect(current.fontWeight).toBe('700')
    expect(current.borderBottomWidth).toBe('3px')
    expect(current.borderBottomColor).not.toBe(getComputedStyle(nav.getByRole('link', { name: '今日' })).borderBottomColor)
  } finally {
    style.remove()
  }
})

it('地址被还原时保留已打开的面板', async () => {
  fake({}, '#more')
  render(<App />)
  await click(/^我的，/)
  const panel = screen.getByRole('dialog', { name: '我的' })
  await act(async () => {
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  expect(screen.getByRole('dialog', { name: '我的' })).toBe(panel)
})

it('各页共享今日读取，加载、刷新失败和没有到期任务时不显示数量', async () => {
  const dueTasks = Array.from({ length: 3 }, (_, index) => ({
    ...base, id: crypto.randomUUID(), ref: 'T-' + (index + 1), title: '跟进合同' + index,
    status: 'todo', assignee: self, creator: self, subtasks: { done: 0, total: 0 }, goal: null,
  }))
  const day = { date, goals: [], blocks: [], focus: null, dueTasks, reviews: [], freeSlots: [] }
  let finish!: () => void
  const load = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(day) }))
    .mockRejectedValueOnce(new Error('暂时无法读取')).mockResolvedValueOnce({ ...day, dueTasks: [] })
  fake({ 'GET /api/today': load }, '#more')
  await act(async () => { render(<App />) })
  const nav = within(screen.getByRole('navigation'))
  expect(nav.getByRole('link', { name: '今日' }).textContent).toBe('今日')
  await act(async () => finish())
  fireEvent.click(nav.getByRole('link', { name: '今日，3 件任务到期' }))
  await nav.findByRole('link', { name: '今日，3 件任务到期', current: 'page' })
  expect(load).toHaveBeenCalledOnce()
  for (let i = 0; i < 2; i++) {
    await act(async () => { window.dispatchEvent(new Event('data-changed')) })
    expect(nav.getByRole('link', { name: '今日' }).textContent).toBe('今日')
  }
  expect(load).toHaveBeenCalledTimes(3)
})

it('顶栏刚挂载就能用 Ctrl + K 打开查找', async () => {
  fake({}, '#more')
  function FirstKey() {
    // 在 Shell 完成布局、被动 effect 尚未执行时按键。
    useLayoutEffect(() => {
      const bar = screen.getByRole('banner', { name: 'Osborn PA' })
      bar.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))
    }, [])
    return <Account.Provider value={me}><Shell me={me} /></Account.Provider>
  }
  await act(async () => { render(<FirstKey />) })
  expect(screen.getByRole('dialog', { name: '查找' })).toBeTruthy()
})

it.each(['metaKey', 'ctrlKey'])('在输入框里按 %s + K 可以查找，已有对话框时不覆盖', async key => {
  fake({}, '#more')
  render(<><input aria-label="其他输入" /><App /></>)
  await screen.findByRole('banner', { name: 'Osborn PA' })
  const field = screen.getByLabelText('其他输入')
  field.focus()
  fireEvent.keyDown(field, { key: 'k', [key]: true })
  const find = screen.getByRole('dialog', { name: '查找' })
  expect(document.activeElement).toBe(within(find).getByRole('searchbox'))
  fireEvent.keyDown(find, { key: 'Escape' })
  await click(/^我的，/)
  fireEvent.keyDown(window, { key: 'k', [key]: true })
  expect(screen.getByRole('dialog')).toBe(screen.getByRole('dialog', { name: '我的' }))
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('link', { name: '设置' }))
  await screen.findByRole('heading', { level: 1, name: '设置' })
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('顶栏新建打开新建面板，可选任务、安排、目标、项目和 OKR', async () => {
  fake({}, '#more')
  render(<App />)
  const header = within(await screen.findByRole('banner', { name: 'Osborn PA' }))
  fireEvent.click(header.getByRole('button', { name: '新建' }))
  const create = screen.getByRole('dialog', { name: '新建' })
  expect(create.textContent).toMatch(/任务.*安排.*目标.*项目.*OKR/)
})

it('可见时刷新今日，隐藏时不刷新，首次登录提示按账号记住', async () => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const load = vi.fn(() => ({ date, goals: [], blocks: [], focus: goal, dueTasks: [], reviews: [], freeSlots: [] }))
  fake({ 'GET /api/today': load })
  render(<App />)
  await click('知道了')
  expect(load).toHaveBeenCalledTimes(1)
  visibility.mockReturnValue('hidden')
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(load).toHaveBeenCalledTimes(1)
  visibility.mockReturnValue('visible')
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(load).toHaveBeenCalledTimes(2)
  cleanup()
  render(<App />)
  await screen.findByText(goal.title)
  expect(screen.queryByText('知道了')).toBeNull()
})
