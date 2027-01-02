import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Load, useNotice } from './ui'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function advance(ms: number) {
  act(() => { vi.advanceTimersByTime(ms) })
}

function Notices({ undo }: { undo: () => Promise<void> }) {
  const { notify, toast } = useNotice()
  return <>
    <button onClick={() => notify('已完成', undo)}>完成任务</button>
    <button onClick={() => notify('已保存')}>保存任务</button>
    {toast}
  </>
}

function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }))
}

it('撤回期间不超时、不重复操作，成功后提示已撤回', async () => {
  let finish!: () => void
  const undo = vi.fn(() => new Promise<void>(resolve => { finish = resolve }))
  render(<Notices undo={undo} />)
  click('完成任务')
  expect(screen.getByRole('status').textContent).toContain('已完成')
  click('撤回')
  advance(11_000)
  const busy = screen.getByRole('button', { name: '正在撤回' })
  expect(busy.matches(':disabled')).toBe(true)
  expect(busy.getAttribute('aria-busy')).toBe('true')
  fireEvent.click(busy)
  expect(undo).toHaveBeenCalledTimes(1)
  await act(async () => finish())
  expect(screen.getByRole('status').textContent).toBe('已撤回')
  expect(screen.queryByRole('button', { name: '撤回' })).toBeNull()
  advance(10_000)
  expect(screen.queryByRole('status')).toBeNull()
})

it('撤回失败说明原因，重试同一个操作', async () => {
  const undo = vi.fn(async () => {}).mockRejectedValueOnce(new Error('连接中断'))
  render(<Notices undo={undo} />)
  click('完成任务')
  await act(async () => click('撤回'))
  expect(screen.getByRole('status').textContent).toMatch(/没有撤回.*连接中断/)
  await act(async () => click('重试'))
  expect(undo).toHaveBeenCalledTimes(2)
  expect(screen.getByRole('status').textContent).toBe('已撤回')
})

it('新提示取代上一条，旧撤回结果不会覆盖新提示，相同文字也重新计时', async () => {
  let finish!: () => void
  render(<Notices undo={() => new Promise<void>(resolve => { finish = resolve })} />)
  click('完成任务')
  click('撤回')
  click('保存任务')
  await act(async () => finish())
  expect(screen.getByRole('status').textContent).toBe('已保存')
  advance(9_000)
  click('保存任务')
  advance(9_999)
  expect(screen.getByRole('status').textContent).toBe('已保存')
  advance(1)
  expect(screen.queryByRole('status')).toBeNull()
})

it('指针或焦点停留时暂停倒计时，两者都离开后继续', () => {
  render(<Notices undo={async () => {}} />)
  click('完成任务')
  const toast = screen.getByRole('status')
  const button = screen.getByRole('button', { name: '撤回' })
  advance(6_000)
  fireEvent.pointerEnter(toast)
  advance(12_000)
  expect(screen.getByRole('status')).toBe(toast)
  act(() => button.focus())
  fireEvent.pointerLeave(toast)
  advance(12_000)
  expect(screen.getByRole('status')).toBe(toast)
  act(() => button.blur())
  advance(3_999)
  expect(screen.getByRole('status')).toBe(toast)
  advance(1)
  expect(screen.queryByRole('status')).toBeNull()
})

it('读取时先显示轮廓和读屏文字，五秒后提示较慢，下次读取重新计时', () => {
  const state = { error: '', retry: vi.fn() }
  const { rerender } = render(<Load state={state} />)
  expect(screen.getByRole('status').querySelector('[aria-hidden="true"]')).toBeTruthy()
  expect(screen.getByText('正在读取').classList.contains('sr')).toBe(true)
  advance(4_999)
  expect(screen.queryByText('比平时慢，还在读取')).toBeNull()
  advance(1)
  expect(screen.getByText('比平时慢，还在读取').classList.contains('sr')).toBe(false)
  rerender(<Load state={{ ...state, data: [] }} />)
  expect(screen.queryByRole('status')).toBeNull()
  rerender(<Load state={state} />)
  expect(screen.queryByText('比平时慢，还在读取')).toBeNull()
})

it('读取失败说明对象和原因，提供重新读取', () => {
  const state = { error: '连接中断', retry: vi.fn() }
  const { rerender } = render(<Load state={state} what="任务" />)
  expect(screen.getByRole('alert').textContent).toMatch(/没有读到任务.*连接中断/)
  click('重新读取')
  expect(state.retry).toHaveBeenCalledOnce()
  rerender(<Load state={state} />)
  expect(screen.getByRole('alert').textContent).toContain('没有读到内容')
})
