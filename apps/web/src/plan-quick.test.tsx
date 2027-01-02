import { StrictMode, useState } from 'react'
import { flushSync } from 'react-dom'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Block, FreeSlot, Task } from '@ospa/contract'
import { App } from './App'
import { Calendar } from './Calendar'
import { fake, list, me, now, self } from './fake'
import { Quick } from './plan-quick'
import { Account, Notify, useNotice } from './ui'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime('2027-01-05T15:07:00+08:00')
})

afterEach(async () => {
  cleanup()
  vi.useRealTimers()
  await waitFor(() => expect(history.state?.ospaPanel).toBeUndefined())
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

const calendar = { view: '周' }

async function openQuick(mobile = false, save = vi.fn()) {
  vi.stubGlobal('matchMedia', () => ({ matches: mobile }))
  fake({ 'GET /api/blocks': () => list(block), 'POST /api/blocks': save }, '?lk_meta=mobile#today')
  history.pushState(calendar, '', '#cal')
  const length = history.length
  await act(async () => { render(<StrictMode><Account value={me}><Calendar /></Account></StrictMode>) })
  fireEvent.click(document.querySelector('[data-day="2027-01-05"]')!, { clientY: 30 })
  expect(history.length).toBe(length + 1)
  return screen.getByLabelText('任务名称')
}

async function back(steps = 1) {
  await act(async () => {
    const popped = new Promise(resolve => window.addEventListener('popstate', resolve, { once: true }))
    history.go(-steps)
    await popped
  })
}

async function expectCalendar() {
  await waitFor(() => expect(history.state).toEqual(calendar))
  expect(location.search + location.hash).toBe('?lk_meta=mobile#cal')
  expect(screen.queryByRole('dialog')).toBeNull()
  await back()
  expect(location.hash).toBe('#today')
}

it.each([true, false])('快速新建时返回询问，继续编辑和再次返回都保留草稿，放弃只回到日历（手机 %s）', async mobile => {
  const field = await openQuick(mobile)
  fireEvent.change(field, { target: { value: '未保存的任务' } })
  const entry = history.state
  await back()
  expect(screen.getByRole('dialog', { name: '放弃修改？' })).toBeTruthy()
  expect(document.activeElement).toBe(screen.getByText('继续编辑'))
  click('继续编辑')
  expect(document.activeElement).toBe(field)
  expect(history.state).toEqual(entry)
  await back()
  await back()
  expect(screen.queryByText('放弃修改？')).toBeNull()
  expect(screen.getByDisplayValue('未保存的任务')).toBe(field)
  await back()
  click('放弃修改')
  await expectCalendar()
})

it.each(['返回', 'Escape', '关闭', '点外部'])('快速新建通过%s退出，不留多余历史', async action => {
  const field = await openQuick()
  if (action === '返回') await back()
  if (action === 'Escape') fireEvent.keyDown(field, { key: 'Escape' })
  if (action === '关闭') click('关闭')
  if (action === '点外部') fireEvent.click(document.body)
  await expectCalendar()
})

it.each([['任务', '关闭'], ['安排', '返回']])('更多设置带入%s名称，浏览器后退、Escape 和%s都先询问', async (kind, close) => {
  await openQuick(close === '返回')
  if (kind === '安排') click('安排')
  fireEvent.change(screen.getByLabelText(kind + '名称'), { target: { value: '移到侧栏' } })
  const length = history.length
  await act(async () => click('更多设置'))
  const field = screen.getByDisplayValue('移到侧栏')
  expect(document.activeElement).toBe(field)
  expect(field.closest('dialog')?.hasAttribute('data-unsaved')).toBe(true)
  expect(history.length).toBe(length)
  const entry = history.state
  await back()
  expect(screen.getByRole('dialog', { name: '放弃修改？' })).toBeTruthy()
  click('继续编辑')
  expect(screen.getByDisplayValue('移到侧栏')).toBe(field)
  expect(history.state).toEqual(entry)
  fireEvent.keyDown(field, { key: 'Escape' })
  click('继续编辑')
  click(close)
  click('放弃修改')
  await expectCalendar()
})

it.each(['', '   '])('更多设置只带入时段和空白名称「%s」，关闭不询问', async title => {
  const field = await openQuick()
  fireEvent.change(field, { target: { value: title } })
  await act(async () => click('更多设置'))
  expect(screen.getByRole('dialog').hasAttribute('data-unsaved')).toBe(false)
  click('关闭')
  await expectCalendar()
})

async function draft(title: string) {
  fake({
    'GET /api/search': () => list({ id: task.id, ref: task.ref, title: task.title }, { id: block.id, ref: 'P-1', title: '项目结果' }),
    'GET /api/tasks/T-1': () => task,
  }, '?lk_meta=mobile#today')
  history.pushState(calendar, '', '#cal')
  await act(async () => { render(<StrictMode><App /></StrictMode>) })
  fireEvent.click(document.querySelector('[data-day="2027-01-05"]')!, { clientY: 30 })
  const field = screen.getByLabelText('任务名称')
  fireEvent.change(field, { target: { value: title } })
  return field
}

it.each([false, true])('快速新建时点外面的导航，返回日历不会再多停一次（带名称进更多设置 %s）', async more => {
  await draft(more ? '保留的任务' : '')
  if (more) await act(async () => click('更多设置'))
  fireEvent.click(screen.getByRole('link', { name: '更多' }))
  if (more) {
    expect(location.hash).toBe('#cal')
    click('放弃修改')
  }
  await screen.findByRole('link', { name: '更多', current: 'page' })
  await back()
  await expectCalendar()
})

it.each([
  ['目标', '#okr', '保留的任务'], ['设置', '#settings', '保留的任务'],
  ['项目结果', '#projects/P-1', '保留的任务'], ['设置', '#settings', '   '],
  [task.title, '#tasks/T-1', '保留的任务'], [task.title, '#tasks/T-1', ''],
])('快速新建「%s」链接跳转前确认草稿，返回只经过一次日历（%s，名称「%s」）', async (name, hash, title) => {
  const field = await draft(title)
  if (name === '设置') {
    // Chrome can mount Mine before the opening click reaches Quick's document listener.
    document.body.addEventListener('click', () => flushSync(() => {}), { once: true })
    click('我的，林晓，负责人')
  }
  if (name === '项目结果' || name === task.title) {
    click('查找任务、目标、项目')
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: name } })
  }
  const link = await screen.findByRole('link', { name: new RegExp(name) })
  const entry = history.state
  fireEvent.click(link)
  if (title.trim()) {
    expect(screen.getByRole('dialog', { name: '放弃修改？' })).toBeTruthy()
    expect([location.hash, history.state]).toEqual(['#cal', entry])
    click('继续编辑')
    expect(screen.getByDisplayValue(title)).toBe(field)
    fireEvent.click(link)
    click('放弃修改')
  }
  await waitFor(() => expect(location.hash).toBe(hash))
  if (name === task.title) await screen.findByDisplayValue(task.title)
  else await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  await back()
  await screen.findByRole('link', { name: '排期', current: 'page' })
  await expectCalendar()
})

it.each([false, true])('快速新建跳过日历返回，继续编辑保留名称和历史，放弃才到达原页面（打开我的 %s）', async mine => {
  const field = await draft('跨页草稿')
  const entry = history.state
  if (mine) click('我的，林晓，负责人')
  await back(mine ? 3 : 2)
  click('继续编辑')
  expect([location.hash, history.state]).toEqual(['#cal', entry])
  expect(screen.getByDisplayValue('跨页草稿')).toBe(field)
  await back(2)
  click('放弃修改')
  await screen.findByRole('link', { name: /今日/, current: 'page' })
  expect(location.hash).toBe('#today')
})

it('快速新建的草稿上打开已有安排，返回分层关闭', async () => {
  const field = await openQuick()
  fireEvent.change(field, { target: { value: '草稿' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^例会/ })) })
  expect(screen.getByRole('dialog', { name: '例会' })).toBeTruthy()
  await back()
  expect(screen.queryByRole('dialog', { name: '例会' })).toBeNull()
  expect(screen.queryByText('放弃修改？')).toBeNull()
  expect(screen.getByDisplayValue('草稿')).toBe(field)
  await back()
  click('放弃修改')
  await expectCalendar()
})

it.each(['返回', '打开另一条安排'])('快速保存期间%s，保存成功不留多余历史', async action => {
  let finish!: () => void
  const save = vi.fn(() => new Promise(resolve => { finish = () => resolve({ ...block, overlaps: [] }) }))
  await openQuick(false, save)
  click('安排')
  fireEvent.change(screen.getByLabelText('安排名称'), { target: { value: '新安排' } })
  click('保存')
  if (action === '返回') await back()
  else await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^例会/ })) })
  expect(screen.getByText('正在保存')).toBeTruthy()
  expect(screen.queryByText('放弃修改？')).toBeNull()
  await act(async () => finish())
  if (action !== '返回') click('关闭')
  await expectCalendar()
})

it('快速新建任务只提交名称，第二步失败后只重试排期，撤回先删安排再删任务，重试只补未完成的一步', async () => {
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
    { title: task.title }, { taskId: task.id, ...slot }, { taskId: task.id, ...slot },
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
