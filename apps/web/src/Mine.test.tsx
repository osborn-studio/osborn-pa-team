import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { me } from './fake'
import { Mine, Systems } from './Mine'
import { Account } from './ui'

afterEach(() => {
  cleanup()
  history.replaceState(null, '', '#today')
  vi.unstubAllGlobals()
})

it.each([
  ['team.example.com', 'https://crm.example.com/'],
  ['team.demo.example.com:8443', 'https://crm.demo.example.com:8443/'],
  ['localhost:5173', null],
  ['demo.team.example.com', null],
] as const)('在 %s 切换系统时只链接已上线的同域系统', (host, url) => {
  vi.stubGlobal('location', { href: location.href, protocol: 'https:', host })
  render(<Systems close={vi.fn()} />)
  const dialog = within(screen.getByRole('dialog', { name: '切换系统' }))
  const systems = dialog.getAllByRole('listitem')
  expect(systems).toHaveLength(3)
  expect(dialog.getByText('Osborn PA').closest('li')?.textContent).toContain('正在使用')
  expect(dialog.getByText('OS HRM').closest('li')?.textContent).toContain('还没有上线')
  expect(dialog.getByText('OS CRM')).toBeTruthy()
  expect(dialog.queryAllByRole('link')).toHaveLength(url ? 1 : 0)
  if (url) expect(dialog.getByRole<HTMLAnchorElement>('link', { name: 'OS CRM' }).href).toBe(url)
})

it.each([
  ['off', false, '未连接'],
  ['read', false, '只读'],
  ['write', false, '双向同步'],
  ['expired', true, '授权已失效'],
  ['write', true, '上次同步没有成功'],
] as const)('我的显示当前账号和飞书日历状态（%s，失败 %s）', (status, failing, label) => {
  const user = { ...me, calendar: { ...me.calendar, status, failing } }
  render(<Account.Provider value={user}><Mine close={vi.fn()} /></Account.Provider>)
  const dialog = within(screen.getByRole('dialog', { name: '我的' }))
  expect(dialog.getByText(me.name)).toBeTruthy()
  expect(dialog.getByText(/负责人/).textContent).toContain(me.orgName)
  expect(dialog.getByText(/飞书日历/).textContent).toContain(label)
  expect(dialog.getByRole('link', { name: '设置' }).getAttribute('href')).toBe('#settings')
})

it('退出登录失败后可以重试，成功后通知应用', async () => {
  const logout = vi.fn().mockRejectedValueOnce(new Error('网络中断，请重试。'))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', logout)
  const signedOut = vi.fn()
  window.addEventListener('signed-out', signedOut, { once: true })
  render(<Account.Provider value={me}><Mine close={vi.fn()} /></Account.Provider>)
  fireEvent.click(screen.getByRole('button', { name: '退出登录' }))
  expect((await screen.findByRole('alert')).textContent).toContain('网络中断')
  expect(signedOut).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '退出登录' }))
  await screen.findByRole('button', { name: '退出登录' })
  expect(logout).toHaveBeenCalledWith('/auth/logout', expect.objectContaining({ method: 'POST' }))
  expect(signedOut).toHaveBeenCalledOnce()
})

it('在新标签页打开设置时原来的我的面板保持打开', () => {
  const close = vi.fn()
  render(<Account.Provider value={me}><Mine close={close} /></Account.Provider>)
  const link = screen.getByRole('link', { name: '设置' })
  link.addEventListener('click', event => event.preventDefault(), { once: true })
  fireEvent.click(link, { metaKey: true })
  expect(close).not.toHaveBeenCalled()
})
