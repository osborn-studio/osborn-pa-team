import { StrictMode } from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { App } from './App'

afterEach(() => {
  cleanup()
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

it('只在登录且页面可见时轮询，过期后停止', async () => {
  vi.useFakeTimers()
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({ name: '小王', orgName: '町萌', calendarConnected: true }))
    .mockResolvedValueOnce(Response.json({ connection: 'connected', lastEvents: [] }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
  vi.stubGlobal('fetch', fetcher)
  await act(async () => { render(<App />) })
  expect(fetcher).toHaveBeenCalledTimes(1)
  visibility.mockReturnValue('visible')
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(fetcher.mock.calls[1]?.[0]).toBe('/api/probe')
  await act(async () => vi.advanceTimersByTimeAsync(2999))
  expect(fetcher).toHaveBeenCalledTimes(2)
  await act(async () => vi.advanceTimersByTimeAsync(1))
  expect(screen.getByText('重新登录')).toBeTruthy()
  await act(async () => vi.advanceTimersByTimeAsync(6000))
  expect(fetcher).toHaveBeenCalledTimes(3)
})

it('展示推送延迟，订阅成功后可退出', async () => {
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({ name: '<b>小王</b>', orgName: '町萌', calendarConnected: true }))
    .mockResolvedValueOnce(Response.json({ connection: 'connected', lastEvents: [{
      changeType: 'update', receivedAt: '2026-12-23T10:00:01.250Z', feishuCreatedAt: '2026-12-23T10:00:00Z',
    }] }))
    .mockResolvedValue(new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', fetcher)
  render(<App />)
  expect(await screen.findByText('延迟 1.25 秒')).toBeTruthy()
  expect(screen.getByText('<b>小王</b>')).toBeTruthy()
  await act(async () => screen.getByText('开始订阅').click())
  expect(fetcher).toHaveBeenLastCalledWith('/api/probe/subscribe', { method: 'POST' })
  expect(screen.getByText('订阅成功')).toBeTruthy()
  await act(async () => screen.getByText('退出').click())
  expect(fetcher).toHaveBeenLastCalledWith('/auth/logout', { method: 'POST' })
  expect(screen.getByText('重新登录')).toBeTruthy()
})
