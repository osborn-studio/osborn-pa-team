import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CreateBlock, IdempotencyKey, UpdateBlock, type Block, type Task } from '@ospa/contract'
import { App } from './App'
import { addDays, today } from './dates'
import { fake, list, now, other, self } from './fake'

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
const midnight = (date: string) => date + 'T00:00:00+08:00'
const own = {
  id: crypto.randomUUID(), owner: self, title: '整理材料', busyOnly: false, allDay: false,
  status: 'planned', canEdit: true, version: 1, createdAt: now, updatedAt: now,
  start: date + 'T10:00:00+08:00', end: date + 'T11:00:00+08:00',
  goal: null, task: null, visibility: 'managers', source: 'app', sync: 'synced', url: null,
} as const satisfies Block

async function click(name: string | RegExp) {
  fireEvent.click(await screen.findByRole('button', { name }))
}
function fill(label: string, value: string) {
  fireEvent.change(within(screen.getByRole('dialog')).getByLabelText(label), { target: { value } })
}

it('按按钮把任务排进日历，上海时间和重叠提示正确', async () => {
  let saved: CreateBlock | undefined
  fake({
    'GET /api/tasks': () => list(task),
    'POST /api/blocks': body => {
      saved = CreateBlock.parse(body)
      return { id: crypto.randomUUID(), version: 1, createdAt: now, updatedAt: now, canEdit: true,
        owner: self, title: task.title, ...slot, status: 'planned', visibility: task.visibility, task: null, goal: null,
        source: 'app', sync: 'pending', busyOnly: false, allDay: false, url: null, overlaps: [busy] }
    },
  }, '#tasks')
  render(<App />)
  await click('排期')
  fill('开始时间', date + 'T10:00')
  fill('结束时间', date + 'T11:00')
  await click('保存')
  expect(await screen.findByText(/与另外 1 段安排重叠/)).toBeTruthy()
  expect(saved).toMatchObject({ taskId: task.id, visibility: 'managers', ...slot })
})

it.each(['feishu', 'google'] as const)('无标题的 %s 日程只读，显示上海时间和来源', async source => {
  const name = source === 'feishu' ? '飞书日程' : '谷歌日历'
  fake({ 'GET /api/blocks': () => list({ ...own, source, title: null, canEdit: false, sync: 'none' }) }, '#cal')
  render(<App />)
  const event = await screen.findByRole('button', { name: /^无标题/ })
  expect(event.draggable).toBe(false)
  expect(screen.getByText(name + '，只读')).toBeTruthy()
  fireEvent.click(event)
  const dialog = screen.getByRole('dialog', { name: '无标题' })
  expect(within(dialog).getByText(/10:00 至 .*11:00/)).toBeTruthy()
  expect(within(dialog).getByText(new RegExp(name))).toBeTruthy()
  expect(dialog.querySelector('form, a')).toBeNull()
})

it('自己的跨天全天安排仍可编辑，重试写入不提交表单，单改标题保留原时间', async () => {
  const block = { ...own, allDay: true, start: midnight(date), end: midnight(addDays(date, 2)), sync: 'failed' }
  const sync = vi.fn(() => undefined)
  const patch = vi.fn((body: unknown) => ({ ...block, ...UpdateBlock.parse(body), overlaps: [] }))
  const fetcher = fake({
    'GET /api/blocks': () => list(block),
    'POST /api/calendar/sync': sync,
    ['PATCH /api/blocks/' + own.id]: patch,
  }, '#cal')
  render(<App />)
  fireEvent.click((await screen.findAllByRole('button', { name: /整理材料.*全天/ }))[0]!)
  const dialog = within(screen.getByRole('dialog', { name: '编辑安排' }))
  fireEvent.change(dialog.getByLabelText('标题'), { target: { value: '校对材料' } })
  expect(dialog.getByText('没有写进飞书')).toBeTruthy()
  await act(async () => { fireEvent.click(dialog.getByRole('button', { name: '重试' })) })
  expect(sync).toHaveBeenCalledOnce()
  const post = fetcher.mock.calls.find(([path]) => path === '/api/calendar/sync')
  IdempotencyKey.parse(new Headers(post?.[1]?.headers).get('Idempotency-Key'))
  expect(patch).not.toHaveBeenCalled()
  expect(dialog.getByDisplayValue('校对材料')).toBeTruthy()
  fireEvent.click(dialog.getByRole('button', { name: '保存' }))
  await screen.findByText('安排已更新')
  expect(patch.mock.calls[0]?.[0]).toMatchObject({ title: '校对材料', version: 1 })
  expect(patch.mock.calls[0]?.[0]).not.toHaveProperty('start')
})
