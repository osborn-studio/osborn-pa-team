import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Goal } from '@ospa/contract'
import { App } from './App'
import { today } from './dates'
import { fake, now, self } from './fake'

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
const goal: Goal = {
  ...base, id: crypto.randomUUID(), ref: 'G-1', title: '渠道合作签约', bucket: 'today', owner: self,
  importance: 50, urgency: 35, tier: 'P1', quadrant: 'important_not_urgent', score: 62,
  status: 'open', tasks: { done: 0, total: 1 },
}
const date = today()

async function click(name: string | RegExp) {
  fireEvent.click(await screen.findByRole('button', { name }))
}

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
