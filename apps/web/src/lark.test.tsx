import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { App } from './App'
import { today } from './dates'
import { fake, list, me, now, self } from './fake'
import { session } from './storage'

afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  await waitFor(() => expect(history.state?.ospaPanel).toBeUndefined())
  sessionStorage.clear()
})

const meta = '?lk_meta=' + encodeURIComponent('{"page-meta":{"showBottomNavBar":"false"},"view-meta":{"showBottomNavBar":"false"}}')

it('飞书登录只记住安排目标，回跳后打开原安排，关闭后只保留当前窗口的一份参数', async () => {
  const block = {
    id: crypto.randomUUID(), owner: self, title: '确认方案', busyOnly: false, allDay: false,
    status: 'planned', canEdit: true, version: 1, createdAt: now, updatedAt: now,
    start: today() + 'T10:00:00+08:00', end: today() + 'T11:00:00+08:00',
    goal: null, task: null, visibility: 'managers', source: 'app', sync: 'synced', url: null,
  }
  const replace = vi.fn()
  vi.stubGlobal('location', { search: '?org=dm&lk_meta=old%2Bvalue&block=' + block.id, hash: '#cal', replace })
  vi.stubGlobal('fetch', async () => new Response(null, { status: 401 }))
  await act(async () => { render(<StrictMode><App /></StrictMode>) })
  expect(replace).toHaveBeenCalledExactlyOnceWith('/auth/feishu/start?org=dm&lk_meta=old%2Bvalue')
  expect(session.read('ospa.returnTo')).toBe('?block=' + block.id + '#cal')
  cleanup()
  vi.unstubAllGlobals()

  const fetcher = fake({ 'GET /api/blocks': () => list(block), ['GET /api/blocks/' + block.id]: () => block }, meta)
  render(<App />)
  await screen.findByRole('dialog', { name: block.title })
  expect(location.search + location.hash).toBe(meta + '#cal')
  expect(history.state.ospaPanel.path).toBe(location.href)
  expect(session.read('ospa.returnTo')).toBeNull()
  expect(fetcher.mock.calls.every(([path]) => !path.includes('lk_meta'))).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: '关闭' }))
  await waitFor(() => expect(history.state).toBeNull())
  expect(location.search + location.hash).toBe(meta + '#cal')
})

it.each(['', '?lk_meta=', meta])('命令行登录恢复确认码，返回今日只沿用飞书参数（%s）', async search => {
  const code = 'ABCD-EFGH'
  session.write('ospa.pendingCli', code)
  fake({ ['GET /api/cli/login/' + code]: () => ({
    name: '办公电脑', userCode: code, expiresAt: new Date(Date.now() + 60_000).toISOString(),
  }) }, search)
  for (let i = 0; i < 2; i++) {
    render(<App />)
    await screen.findByText(code)
    expect(location.search).toBe('?cli=' + code + (search && '&' + search.slice(1)))
    expect(screen.getByRole('link', { name: '返回今日' }).getAttribute('href')).toBe('/' + search)
    cleanup()
  }
})

it('授权取消后回到同步设置，清除登录结果，再授权时保留飞书参数', async () => {
  session.write('ospa.calendar', JSON.stringify({ status: 'read', failing: false }), 10)
  fake({}, meta + '&login=cancelled', { ...me, calendar: { ...me.calendar, status: 'read' } })
  render(<App />)
  await screen.findByText('你取消了授权')
  expect(location.search + location.hash).toBe(meta + '#settings/sync')
  const assign = vi.fn()
  vi.stubGlobal('location', { href: location.href, hash: location.hash, search: location.search, assign })
  fireEvent.click(screen.getByRole('button', { name: '重新授权' }))
  expect(assign).toHaveBeenCalledExactlyOnceWith('/auth/feishu/calendar' + meta)
})

it('恢复页面、侧栏跳转和退出都保留飞书参数，不把参数写入分享地址', async () => {
  session.write('ospa.returnTo', '#settings/cli', 10)
  fake({ 'POST /auth/logout': () => new Response(null, { status: 204 }) }, meta)
  render(<App />)
  const command = await screen.findByText(/^curl/)
  expect(location.search + location.hash).toBe(meta + '#settings/cli')
  expect(command.textContent).toContain(location.origin + '/cli/ospa.mjs')
  expect(command.textContent).not.toContain('lk_meta')
  fireEvent.click(screen.getByRole('button', { name: /^我的，/ }))
  fireEvent.click(screen.getByRole('link', { name: '设置' }))
  await screen.findByRole('heading', { name: '设置', level: 1 })
  expect(location.search + location.hash).toBe(meta + '#settings')
  fireEvent.click(screen.getByRole('link', { name: /对接其他产品/ }))
  await screen.findByText(location.origin + '/api/guide')
  expect(screen.getByRole('link', { name: '对接说明' }).getAttribute('href')).toBe('/api/guide')
  fireEvent.click(screen.getByRole('button', { name: /^我的，/ }))
  fireEvent.click(screen.getByRole('button', { name: '退出登录' }))
  await screen.findByRole('button', { name: '重新登录' })
  expect(location.search + location.hash).toBe(meta)
})
