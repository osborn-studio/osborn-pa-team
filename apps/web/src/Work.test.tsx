import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { UpdateGoal, type Goal, type Task } from '@ospa/contract'
import { App } from './App'
import { addDays, today } from './dates'
import { fake, list, now, self } from './fake'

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
const task: Task = {
  ...base, id: crypto.randomUUID(), ref: 'T-1', title: '准备合同', status: 'todo',
  assignee: self, creator: self, subtasks: { done: 0, total: 0 }, goal: null,
}
const date = today()

async function click(name: string | RegExp) {
  fireEvent.click(await screen.findByRole('button', { name }))
}
function fill(label: string, value: string) {
  fireEvent.change(within(screen.getByRole('dialog')).getByLabelText(label), { target: { value } })
}

it('任务逾期和今天到期都有文字和图形，已完成的任务不再提示逾期', async () => {
  const late = { ...task, dueDate: addDays(date, -1) }
  fake({ 'GET /api/tasks': () => list(late,
    { ...task, id: crypto.randomUUID(), dueDate: date },
    { ...late, id: crypto.randomUUID(), status: 'done', doneAt: now },
  ) }, '#tasks')
  render(<App />)
  const tasks = within(await screen.findByRole('table'))
  for (const text of ['昨天到期，已逾期', '今天到期', '已完成']) {
    const status = tasks.getByText(text)
    expect(status.querySelector('svg[aria-hidden=true]')).toBeTruthy()
  }
})

it('首次读取任务失败后，点重新读取会回到加载状态', async () => {
  const load = vi.fn().mockResolvedValueOnce(
    Response.json({ error: { code: 'internal', message: '暂时无法读取' } }, { status: 500 }),
  ).mockImplementationOnce(() => new Promise(() => {}))
  fake({ 'GET /api/tasks': load }, '#tasks')
  render(<App />)
  expect((await screen.findByRole('alert')).textContent).toContain('没有读到任务')
  await click('重新读取')
  expect(screen.getByRole('status').textContent).toContain('正在读取')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('移动菜单和拖动都用当前版本更新目标的计划时间', async () => {
  let active = goal
  const changes: UpdateGoal[] = []
  fake({
    'GET /api/goals': () => list(active),
    ['PATCH /api/goals/' + goal.id]: body => {
      const change = UpdateGoal.parse(body)
      changes.push(change)
      return active = { ...active, bucket: change.bucket!, version: active.version + 1 }
    },
  }, '#goals')
  render(<App />)
  fireEvent.change(await screen.findByLabelText(/移动「渠道合作签约」到/), { target: { value: 'this_week' } })
  const week = screen.getByRole('heading', { name: /本周/ }).parentElement!
  const card = await within(week).findByText(goal.title)
  const inbox = screen.getByRole('heading', { name: /收件箱/ }).parentElement!
  fireEvent.dragStart(card)
  fireEvent.dragOver(inbox)
  fireEvent.drop(inbox)
  await within(inbox).findByText(goal.title)
  expect(changes).toEqual([{ bucket: 'this_week', version: 1 }, { bucket: 'inbox', version: 2 }])
})

it('分页列表在重新可见时更新，保留正在编辑的表单', async () => {
  const later = { ...task, id: crypto.randomUUID(), ref: 'T-2', title: '第二页任务' }
  const load = vi.fn((_: unknown, url: URL) => url.searchParams.get('cursor') === 'next'
    ? list(later) : { items: [task], nextCursor: 'next' })
  fake({ 'GET /api/tasks': load }, '#tasks')
  render(<App />)
  await click(later.title)
  fill('标题', '还没保存')
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(load).toHaveBeenCalledTimes(4)
  expect(screen.getByDisplayValue('还没保存')).toBeTruthy()
})
