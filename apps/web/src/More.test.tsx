import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { App } from './App'
import { fake, me } from './fake'
import { More } from './More'
import { startTheme } from './theme'
import { Account } from './ui'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
  sessionStorage.clear()
  delete document.documentElement.dataset.theme
})

it('#more 使用外框提供的账号，不额外读取清单', async () => {
  const fetcher = fake({}, '#more')
  render(<App />)
  await screen.findByRole('heading', { name: '更多', level: 1 })
  expect(screen.getByRole('link', { name: /^飞书日历同步/ }).getAttribute('href')).toBe('#settings/sync')
  expect(fetcher.mock.calls.map(([url, init]) => `${init?.method} ${url}`))
    .toEqual(['GET /api/me', 'GET /api/today'])
})

it.each(['member', 'manager'] as const)('更多按用途列出 %s 可以进入的地址，不请求数据', role => {
  const fetcher = vi.fn()
  vi.stubGlobal('fetch', fetcher)
  render(<Account value={{ ...me, role }}><More /></Account>)
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('更多')
  expect(screen.getByText('不常用的都在这里，按用途分组。')).toBeTruthy()
  expect(screen.getAllByRole('heading', { level: 2 }).map(h => h.textContent)).toEqual(['工作', '设置', '显示'])
  const work = ['OKR', '项目和复盘', '任务清单', '结束今天']
  const descriptions = ['季度和年度的目标、关键结果', '复盘日期和复盘记录', '全部任务', '处理今天没做完的事']
  work.forEach((title, i) => {
    const link = screen.getByRole('link', { name: new RegExp('^' + title) })
    expect(within(link).getByText(descriptions[i]!)).toBeTruthy()
    expect(link.querySelector('svg[aria-hidden=true]')).toBeTruthy()
  })
  const targets = ['okr', 'projects', 'tasks', 'close', 'settings/sync', 'settings/visibility',
    ...role === 'manager' ? ['settings/members', 'settings/apps'] : [], 'settings/cli']
  expect(screen.getAllByRole('list')).toHaveLength(2)
  expect(screen.getAllByRole('listitem')).toHaveLength(targets.length)
  expect(screen.getAllByRole('link').map(link => link.getAttribute('href'))).toEqual(targets.map(t => '#' + t))
  expect(!!screen.queryByText('成员管理')).toBe(role === 'manager')
  expect(!!screen.queryByText('对接其他产品')).toBe(role === 'manager')
  expect(fetcher).not.toHaveBeenCalled()
})

it.each([
  ['off', false, '还没有连接'], ['read', false, '只读'], ['write', false, '双向同步'],
  ['expired', true, '授权已失效'], ['read', true, '上次同步没有成功'], ['write', true, '上次同步没有成功'],
] as const)('更多显示日历状态 %s，失败 %s', (status, failing, line) => {
  render(<Account value={{ ...me, calendar: { ...me.calendar, status, failing } }}><More /></Account>)
  const link = screen.getByRole('link', { name: /^飞书日历同步/ })
  expect(!!within(link).getByText(line).closest('.st.bad')).toBe(failing)
})

it('外观选择保存在本机，跨页保留读回失败的选择，能保存后移除提示', () => {
  const stop = startTheme()
  try {
    const view = <Account value={me}><More /></Account>
    const page = render(view)
    const warning = '这台设备不能保存设置，下次打开会跟随系统。'
    expect(screen.getByRole('radio', { name: '跟随系统', checked: true })).toBeTruthy()
    expect(screen.queryByText(warning)).toBeNull()
    const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {})
    fireEvent.click(screen.getByRole('radio', { name: '深色' }))
    expect(document.documentElement.dataset.theme).toBe('dark')
    page.unmount()
    render(view)
    expect(screen.getByRole('radio', { name: '深色', checked: true })).toBeTruthy()
    expect(screen.getByText(warning)).toBeTruthy()
    blocked.mockRestore()
    fireEvent.click(screen.getByRole('radio', { name: '浅色' }))
    expect(localStorage.getItem('ospa.theme')).toBe('light')
    expect(screen.queryByText(warning)).toBeNull()
    localStorage.setItem('ospa.theme', 'dark')
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'ospa.theme', newValue: 'dark' })) })
    expect(screen.getByRole('radio', { name: '深色', checked: true })).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: '跟随系统' }))
    expect(localStorage.getItem('ospa.theme')).toBeNull()
  } finally { stop() }
})
