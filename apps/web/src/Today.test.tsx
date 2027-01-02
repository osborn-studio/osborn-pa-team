import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Task } from '@ospa/contract'
import { App } from './App'
import { today } from './dates'
import { fake, now, other, self } from './fake'

afterEach(() => {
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
const task: Task = {
  ...base, id: crypto.randomUUID(), ref: 'T-1', title: '准备合同', status: 'todo',
  assignee: self, creator: self, subtasks: { done: 0, total: 0 }, goal: null,
}
const date = today()
const slot = { start: date + 'T10:00:00+08:00', end: date + 'T11:00:00+08:00' }
const busy = { id: crypto.randomUUID(), owner: other, ...slot, busyOnly: true, allDay: false }

it('今日刷新移除到期任务时保留编辑器，关闭后显示新列表', async () => {
  vi.useFakeTimers()
  let dueTasks = [task]
  const load = vi.fn(() => ({ date, goals: [], blocks: [], focus: null, dueTasks, reviews: [], freeSlots: [] }))
  fake({ 'GET /api/today': load })
  await act(async () => { render(<App />) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: task.title })) })
  dueTasks = []
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
  expect(load).toHaveBeenCalledTimes(2)
  expect(screen.getByDisplayValue(task.title)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '关闭' }))
  expect(screen.queryByRole('button', { name: task.title })).toBeNull()
})

it('今日跨午夜、重叠安排只算当日一次，私人时间不显示内容', async () => {
  fake({
    'GET /api/today': () => ({
      date: '2026-12-23', goals: [], focus: null, dueTasks: [], reviews: [], freeSlots: [],
      blocks: [
        { ...busy, start: '2026-12-23T00:30:00+08:00', end: '2026-12-23T02:00:00+08:00' },
        { ...busy, id: crypto.randomUUID(), start: '2026-12-22T23:00:00+08:00', end: '2026-12-23T01:00:00+08:00' },
      ],
    }),
  })
  render(<App />)
  expect(await screen.findByText(/安排了 2 小时/)).toBeTruthy()
  expect(screen.getAllByRole('button', { name: '忙碌' })).toHaveLength(2)
  expect(screen.queryByRole('button', { name: '完成' })).toBeNull()
})
