import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Block, FreeSlot, Task } from '@ospa/contract'
import { Calendar } from './Calendar'
import { fake, list, now, self } from './fake'
import { Quick } from './plan-quick'
import { Notify, useNotice } from './ui'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime('2027-01-05T15:07:00+08:00')
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const slot = { start: '2027-01-07T10:30:00+08:00', end: '2027-01-07T11:00:00+08:00' }
const next = { start: '2027-01-08T14:00:00+08:00', end: '2027-01-08T15:00:00+08:00' }
const task: Task = {
  id: crypto.randomUUID(), ref: 'T-1', title: '准备材料', status: 'todo', version: 2,
  assignee: self, creator: self, subtasks: { done: 0, total: 0 }, goal: null,
  createdAt: now, updatedAt: now, canEdit: true, note: '', doneAt: null, dueDate: null,
  project: null, keyResult: null, parent: null, visibility: 'managers', nextBlockAt: null,
}
const block = {
  id: crypto.randomUUID(), owner: self, title: '例会', busyOnly: false, allDay: false, ...slot,
  status: 'planned', canEdit: true, version: 3, createdAt: now, updatedAt: now,
  goal: null, task: null, visibility: 'managers', source: 'app', sync: 'synced', url: null,
} as const satisfies Block

function Form({ at = slot, more = vi.fn() }: { at?: FreeSlot, more?: () => void }) {
  const { notify, toast } = useNotice()
  const [show, setShow] = useState(true)
  const [, setBusy] = useState(false)
  return <Notify value={notify}>
    {show && <Quick slot={at} blocks={[block]} close={() => setShow(false)} more={more} mobile={false} onBusy={setBusy} />}
    {toast}
  </Notify>
}

function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }))
}

it('新建任务以所选时段当天为截止日期，第二步失败后只重试排期，撤回先删安排再删任务，重试只补未完成的一步', async () => {
  const create = vi.fn(() => task)
  const reserve = vi.fn(() => ({ ...block, title: null, overlaps: [] })).mockRejectedValueOnce(new Error('网络中断'))
  const removeBlock = vi.fn()
  const removeTask = vi.fn().mockRejectedValueOnce(new Error('连接中断'))
  const fetcher = fake({
    'POST /api/tasks': create, 'POST /api/blocks': reserve,
    ['DELETE /api/blocks/' + block.id]: removeBlock, ['DELETE /api/tasks/' + task.id]: removeTask,
  })
  render(<Form />)
  const name = screen.getByLabelText('任务名称')
  expect(document.activeElement).toBe(name)
  expect(screen.getByText('和「例会」时间重叠')).toBeTruthy()
  fireEvent.change(name, { target: { value: ' 准备材料 ' } })
  fireEvent.keyDown(name, { key: 'Enter' })
  expect((await screen.findByRole('alert')).textContent).toMatch(/任务已建好，时间没排上.*网络中断/)
  expect(screen.queryByRole('button', { name: '保存' })).toBeNull()
  click('再排一次')
  await screen.findByText('任务已建好，排在周四 10:30–11:00')
  expect(create).toHaveBeenCalledOnce()
  expect(fetcher.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
    { title: task.title, dueDate: '2027-01-07' }, { taskId: task.id, ...slot }, { taskId: task.id, ...slot },
  ])
  const keys = fetcher.mock.calls.map(([, init]) => new Headers(init?.headers).get('Idempotency-Key'))
  expect(keys[1]).toBeTruthy()
  expect(keys[1]).toBe(keys[2])
  expect(keys[0]).not.toBe(keys[1])
  click('撤回')
  await screen.findByText(/没有撤回.*连接中断/)
  click('重试')
  await screen.findByText('已撤回')
  expect(fetcher.mock.calls.slice(3).map(([path]) => path)).toEqual([
    '/api/blocks/' + block.id + '?version=3',
    '/api/tasks/' + task.id + '?version=2',
    '/api/tasks/' + task.id + '?version=2',
  ])
})

it('先不排只保留新任务，刷新待排清单', async () => {
  const refresh = vi.fn()
  const fetcher = fake({ 'POST /api/tasks': () => task, 'POST /api/blocks': () => { throw new Error('连接中断') } })
  render(<Form />)
  fireEvent.change(screen.getByLabelText('任务名称'), { target: { value: task.title } })
  click('保存')
  await screen.findByText('先不排')
  window.addEventListener('data-changed', refresh, { once: true })
  click('先不排')
  expect(refresh).toHaveBeenCalledOnce()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(fetcher).toHaveBeenCalledTimes(2)
})

it.each(['安排', '任务'])('撤回新任务时删除%s的答复丢失，重试发现已删除后完成两步撤回', async lost => {
  const missing = Response.json({ error: { code: 'not_found', message: '没有找到这条记录。' } }, { status: 404 })
  const remove = vi.fn().mockRejectedValueOnce(new Error('连接中断')).mockResolvedValueOnce(missing)
  const removeBlock = lost === '安排' ? remove : vi.fn()
  const removeTask = lost === '任务' ? remove : vi.fn()
  fake({
    'POST /api/tasks': () => task, 'POST /api/blocks': () => ({ ...block, overlaps: [] }),
    ['DELETE /api/blocks/' + block.id]: removeBlock, ['DELETE /api/tasks/' + task.id]: removeTask,
  })
  render(<Form />)
  fireEvent.change(screen.getByLabelText('任务名称'), { target: { value: task.title } })
  await act(async () => click('保存'))
  await act(async () => click('撤回'))
  if (lost === '安排') expect(removeTask).not.toHaveBeenCalled()
  await act(async () => click('重试'))
  expect(document.querySelector('.toast')?.textContent).toBe('已撤回')
  expect(removeBlock).toHaveBeenCalledTimes(lost === '安排' ? 2 : 1)
  expect(removeTask).toHaveBeenCalledTimes(lost === '任务' ? 2 : 1)
  const keys = remove.mock.calls.map(([, , init]) => new Headers(init.headers).get('Idempotency-Key'))
  expect(keys[0]).toBeTruthy()
  expect(keys[1]).toBe(keys[0])
})

it('任务已建好但时间没排上，换周另选空档后只给原任务排新时间', async () => {
  const create = vi.fn(() => task)
  const reserve = vi.fn(() => ({ ...block, overlaps: [] })).mockRejectedValueOnce(new Error('网络中断'))
  fake({ 'GET /api/blocks': () => list(), 'POST /api/tasks': create, 'POST /api/blocks': reserve })
  await act(async () => { render(<Calendar />) })
  fireEvent.click(document.querySelector('[data-day="2027-01-05"]')!, { clientY: 30 })
  fireEvent.change(screen.getByLabelText('任务名称'), { target: { value: task.title } })
  await act(async () => click('保存'))
  await act(async () => click('下一周'))
  const form = screen.getByRole('dialog', { name: '新建' })
  expect(form.textContent).toContain('另选一个空档')
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '再排一次' }).disabled).toBe(true)
  fireEvent.click(document.querySelector('[data-day="2027-01-13"]')!, { clientY: 60 })
  expect(form.textContent).toContain('10:00–10:30')
  await act(async () => click('再排一次'))
  expect(create).toHaveBeenCalledOnce()
  expect(reserve).toHaveBeenCalledTimes(2)
  expect(reserve).toHaveBeenLastCalledWith({
    taskId: task.id, start: '2027-01-13T10:00:00+08:00', end: '2027-01-13T10:30:00+08:00',
  }, expect.anything(), expect.anything())
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('本周以外的快速新建和保存提示都写明月日、星期和时间', async () => {
  const later = { start: '2027-01-13T10:00:00+08:00', end: '2027-01-13T10:30:00+08:00' }
  fake({ 'POST /api/tasks': () => task, 'POST /api/blocks': () => ({ ...block, ...later, overlaps: [] }) })
  render(<Form at={later} />)
  expect(screen.getByRole('dialog').textContent).toContain('1 月 13 日，周三 10:00–10:30')
  fireEvent.change(screen.getByLabelText('任务名称'), { target: { value: task.title } })
  await act(async () => click('保存'))
  expect(screen.getByText('任务已建好，排在1 月 13 日，周三 10:00–10:30')).toBeTruthy()
})

it('切到安排后输入法回车不提交，换位置保留名称，可保存和撤回', async () => {
  const fetcher = fake({
    'POST /api/blocks': () => ({ ...block, ...next, overlaps: [] }),
    ['DELETE /api/blocks/' + block.id]: () => undefined,
  })
  const { rerender } = render(<Form />)
  click('保存')
  expect(screen.getByText('请写一个名称')).toBeTruthy()
  click('安排')
  const name = screen.getByLabelText('安排名称')
  fireEvent.change(name, { target: { value: '例会' } })
  fireEvent.keyDown(name, { key: 'Enter', isComposing: true })
  fireEvent.compositionStart(name)
  fireEvent.keyDown(name, { key: 'Enter' })
  fireEvent.compositionEnd(name)
  fireEvent.click(document.body)
  expect(fetcher).not.toHaveBeenCalled()
  rerender(<Form at={next} />)
  expect(screen.getByDisplayValue('例会')).toBe(name)
  expect(screen.queryByText(/时间重叠/)).toBeNull()
  click('保存')
  await screen.findByText('安排已建好，排在周五 14:00–15:00')
  expect(fetcher).toHaveBeenCalledOnce()
  expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual({ title: '例会', ...next })
  click('撤回')
  await screen.findByText('已撤回')
  expect(fetcher).toHaveBeenCalledTimes(2)
})

it('更多设置带上类型、名称和时间，空白表单点外部关闭，填写后 Esc 关闭并还原焦点', () => {
  const more = vi.fn()
  const { unmount } = render(<Form more={more} />)
  click('安排')
  fireEvent.change(screen.getByLabelText('安排名称'), { target: { value: '例会' } })
  click('更多设置')
  expect(more).toHaveBeenCalledWith('block', '例会', slot)
  unmount()
  render(<Form />)
  fireEvent.click(document.body)
  expect(screen.queryByRole('dialog')).toBeNull()
  const origin = render(<button>新建</button>).getByRole('button', { name: '新建' })
  origin.focus()
  render(<Form />)
  fireEvent.change(screen.getByLabelText('任务名称'), { target: { value: '草稿' } })
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(origin)
})
