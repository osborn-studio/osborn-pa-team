import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Block, Goal, Link, Task } from '@ospa/contract'
import { Calendar } from './Calendar'
import { fake, list, me, now, other, self } from './fake'
import { Account, Notify, useNotice } from './ui'

const date = '2027-01-05'
const at = (time: string) => date + 'T' + time + ':00+08:00'
const common = { version: 2, createdAt: now, updatedAt: now, canEdit: true, visibility: 'managers' } as const
const work = { ...common, note: '', dueDate: null, doneAt: null, nextBlockAt: null, parent: null, project: null, keyResult: null }
const task: Task = {
  ...work, id: crypto.randomUUID(), ref: 'T-1', title: '核对报价', assignee: self, creator: other,
  status: 'doing', goal: null, subtasks: { done: 0, total: 0 },
}
const goal: Goal = {
  ...work, id: crypto.randomUUID(), ref: 'G-1', title: '完成评审', owner: self, bucket: 'today', status: 'open',
  importance: 50, urgency: 50, score: 50, quadrant: 'important_urgent', tier: 'P0', tasks: { done: 1, total: 3 },
}
const block = {
  ...common, version: 5, id: crypto.randomUUID(), title: '复盘', owner: self, busyOnly: false, source: 'app',
  start: at('10:00'), end: at('11:00'), allDay: false, url: null, sync: 'none', task: null, goal: null, status: 'planned',
} as const satisfies Block
const link = ({ id, ref, title }: Link) => ({ id, ref, title })
const today = (...blocks: Block[]) => ({ date, blocks, focus: null, goals: [], dueTasks: [], reviews: [], freeSlots: [] })
const pool = () => within(document.querySelector<HTMLElement>('[data-pool]')!)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(at('10:07'))
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function Page() {
  const { notify, toast } = useNotice()
  return <Account value={me}><Notify value={notify}><Calendar />{toast}</Notify></Account>
}

it('只列自己未排的任务，进行中和将来的排期都算，逾期排在最前。目标仍可再次留时间', async () => {
  const extra = (title: string, overrides: Partial<Task> = {}) => ({ ...task, id: crypto.randomUUID(), title, ...overrides })
  const reserved = { ...goal, nextBlockAt: at('13:00'), dueDate: '2027-01-08' }
  const remote = { ...goal, id: crypto.randomUUID(), title: '回访', nextBlockAt: '2027-01-14T08:00:00Z' }
  fake({
    'GET /api/today': () => today({ ...block, task: link(task) }),
    'GET /api/tasks': () => list(task, extra('未定截止日'), extra('明天交', { dueDate: '2027-01-06' }),
      extra('已排期', { nextBlockAt: at('15:00') }), extra('上周交', { dueDate: '2027-01-01' }),
      extra('同事负责', { assignee: other }), extra('已完成', { status: 'done' })),
    'GET /api/goals': () => list<Goal>(remote, reserved),
    'GET /api/blocks': () => list({ ...block, start: reserved.nextBlockAt, end: at('14:00'), goal: link(goal) }),
  })
  await act(async () => { render(<Page />) })
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('3 件任务还没排时间')
  expect(pool().getAllByRole('button', { name: /^排期 / }).slice(0, 3).map(row => row.getAttribute('aria-label')))
    .toEqual(['排期 上周交', '排期 明天交', '排期 未定截止日'])
  const first = pool().getByRole('button', { name: '排期 完成评审' })
  expect(first.textContent).toContain('今天，1 月 8 日截止')
  expect(first.textContent).toContain('已留 周二 13:00–14:00')
  const later = pool().getByRole('button', { name: '排期 回访' })
  expect(later.textContent).toContain('已留 1 月 14 日，周四 16:00')
  expect(later.textContent).not.toContain('–')
  expect(pool().getByText('给目标留一段时间，不改截止日期。')).toBeTruthy()
})

it.each(['周', '月'])('%s视图中勾选任务、目标和普通安排，分别写入对应记录，刷新后保留完成状态', async view => {
  let currentTask = { ...task, nextBlockAt: at('11:00') } as Task
  let currentGoal = { ...goal, nextBlockAt: at('13:00') } as Goal
  let currentBlock: Block = block
  const assigned = { ...block, id: crypto.randomUUID(), title: null, task: link(task), start: at('11:00'), end: at('12:00') }
  const reserved = { ...block, id: crypto.randomUUID(), title: null, goal: link(goal), start: at('13:00'), end: at('14:00') }
  const fetcher = fake({
    'GET /api/today': () => today(),
    'GET /api/tasks': () => currentTask.status !== 'done' ? list(currentTask) : list(),
    'GET /api/goals': () => currentGoal.status !== 'done' ? list(currentGoal) : list(),
    'GET /api/blocks': () => list<Block>(currentBlock, assigned, reserved),
    ['GET /api/tasks/' + task.id]: () => currentTask,
    ['GET /api/goals/' + goal.id]: () => ({ ...currentGoal, children: [], tasks: [], blocks: [] }),
    ['PATCH /api/tasks/' + task.id]: () => currentTask = { ...task, version: 3, status: 'done' },
    ['PATCH /api/goals/' + goal.id]: () => currentGoal = { ...goal, version: 3, status: 'done' },
    ['PATCH /api/blocks/' + block.id]: () => {
      currentBlock = { ...block, version: 6, status: 'done' }
      return { ...currentBlock, overlaps: [] }
    },
  })
  await act(async () => { render(<Page />) })
  if (view === '月') await act(async () => { fireEvent.click(screen.getByRole('button', { name: '月' })) })
  const day = within(document.querySelector<HTMLElement>((view === '月' ? '[data-mday="' : '[data-day="') + date + '"]')!)
  for (const { title } of [task, goal, block]) {
    fireEvent.click(day.getByRole('checkbox', { name: '完成安排：' + title }))
    await day.findByRole('checkbox', { name: '取消完成安排：' + title, checked: true })
    expect(day.getByRole('button', { name: new RegExp(title + '.*已完成') })).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
  }
  const writes = fetcher.mock.calls.filter(([, init]) => init?.method === 'PATCH')
  expect(writes.map(([path, init]) => [path, JSON.parse(String(init?.body))])).toEqual([
    ['/api/tasks/' + task.id, { version: task.version, status: 'done' }],
    ['/api/goals/' + goal.id, { version: goal.version, status: 'done' }],
    ['/api/blocks/' + block.id, { version: block.version, status: 'done' }],
  ])
  expect(pool().getByText('目标都完成了。')).toBeTruthy()
})

it('清单可直接完成任务、目标，不触发选择，刷新后空状态分开显示', async () => {
  const finishTask = vi.fn(() => ({ ...task, version: 3, status: 'done' }))
  const finishGoal = vi.fn(() => ({ ...goal, version: 3, status: 'done' }))
  fake({
    'GET /api/today': () => today(),
    'GET /api/blocks': () => list(),
    'GET /api/tasks': () => finishTask.mock.calls.length ? list() : list(task),
    'GET /api/goals': () => finishGoal.mock.calls.length ? list() : list(goal),
    ['PATCH /api/tasks/' + task.id]: finishTask, ['PATCH /api/goals/' + goal.id]: finishGoal,
  })
  await act(async () => { render(<Page />) })
  fireEvent.click(pool().getByRole('checkbox', { name: '完成：核对报价' }))
  await pool().findByText('任务都排好了。')
  fireEvent.click(pool().getByRole('checkbox', { name: '完成目标：完成评审' }))
  await pool().findByText('目标都完成了。')
  expect(finishTask).toHaveBeenCalledOnce()
  expect(finishGoal).toHaveBeenCalledOnce()
  expect(screen.queryByRole('group', { name: '要多久' })).toBeNull()
  expect(screen.getByRole('status').textContent).toContain('还有 2 件任务没做完')
})

// jsdom 不执行原生键盘默认动作。按钮可聚焦、未拦截按键时，补发键盘点击。
function activate(control: HTMLElement, key: 'Enter' | ' ') {
  expect(control.tabIndex).toBe(0)
  control.focus()
  expect(document.activeElement).toBe(control)
  expect(fireEvent.keyDown(control, { key })).toBe(true)
  expect(fireEvent.keyUp(control, { key })).toBe(true)
  fireEvent.click(control, { detail: 0 })
}

it.each([
  { before: true, after: true, next: '下一件' },
  { before: true, after: false, next: '上一件' },
  { before: false, after: false, next: '任务 0' },
])('键盘勾选任务后焦点移到$next', async ({ before, after, next }) => {
  const previous = before ? [{ ...task, id: crypto.randomUUID(), title: '上一件' }] : []
  const following = after ? [{ ...task, id: crypto.randomUUID(), title: '下一件' }] : []
  const finish = vi.fn(() => ({ ...task, version: 3, status: 'done' }))
  fake({
    'GET /api/tasks': () => list(...previous, ...(finish.mock.calls.length ? [] : [task]), ...following),
    'GET /api/goals': () => list(goal),
    ['PATCH /api/tasks/' + task.id]: finish,
  })
  await act(async () => { render(<Page />) })
  const box = pool().getByRole('checkbox', { name: '完成：核对报价' })
  await act(async () => {
    activate(box, ' ')
    box.blur() // 浏览器可能在保存时因勾选框停用而移走焦点。
  })
  expect(box.isConnected).toBe(false)
  const target = before || after ? pool().getByRole('checkbox', { name: '完成：' + next })
    : pool().getByRole('heading', { name: next })
  expect(document.activeElement).toBe(target)
  if (!before && !after) expect(target.getAttribute('tabindex')).toBe('-1')
})

it.each([false, true])('未聚焦该行或保存期间移到别处，任务消失时不抢焦点（键盘 %s）', async keyboard => {
  let finish!: () => void
  const patch = vi.fn(() => new Promise(resolve => {
    finish = () => resolve({ ...task, version: 3, status: 'done' })
  }))
  fake({
    'GET /api/tasks': () => patch.mock.calls.length ? list() : list(task),
    ['PATCH /api/tasks/' + task.id]: patch,
  })
  await act(async () => { render(<Page />) })
  const box = pool().getByRole('checkbox', { name: '完成：核对报价' })
  if (keyboard) {
    activate(box, ' ')
    screen.getByRole('button', { name: '下一周' }).focus()
  } else fireEvent.click(box)
  const focused = document.activeElement
  await act(async () => { finish() })
  expect(box.isConnected).toBe(false)
  expect(document.activeElement).toBe(focused)
})

it('键盘选择任务、调整时长、放入空档，排好后焦点跟到新安排', async () => {
  const placed = { ...block, start: at('10:15'), end: at('11:45'), title: null, task: link(task) }
  const post = vi.fn(() => ({ ...placed, overlaps: [] }))
  fake({
    'GET /api/tasks': () => list(post.mock.calls.length ? { ...task, nextBlockAt: placed.start } : task),
    'GET /api/today': () => today(),
    'GET /api/blocks': () => post.mock.calls.length ? list(placed) : list(),
    'POST /api/blocks': post,
  })
  await act(async () => { render(<Page />) })
  const row = pool().getByRole('button', { name: '排期 核对报价', pressed: false })
  activate(row, 'Enter')
  expect(row.getAttribute('aria-pressed')).toBe('true')
  expect(pool().getByRole('radio', { name: '30 分钟', checked: true })).toBeTruthy()
  expect(screen.getByRole('button', { name: '排到周二 10:15–10:45' })).toBeTruthy()
  fireEvent.click(pool().getByRole('radio', { name: '1.5 小时' }))
  activate(screen.getByRole('button', { name: '排到周二 10:15–11:45' }), ' ')
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: /^核对报价.*10:15–11:45/ })))
  expect(post).toHaveBeenCalledWith({ ...{ start: placed.start, end: placed.end }, taskId: task.id }, expect.anything(), expect.anything())
  await waitFor(() => expect(pool().queryByRole('button', { name: '排期 核对报价' })).toBeNull())
})

it('手机抽屉选择目标后收起，默认一小时，取消选择后空档消失', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  fake({ 'GET /api/goals': () => list(goal), 'GET /api/blocks': () => list(), 'GET /api/today': () => today() })
  await act(async () => { render(<Page />) })
  const head = pool().getByRole('button', { name: /还没排时间/, expanded: false })
  expect(head.textContent).toMatch(/任务 0，目标 1/)
  fireEvent.click(head)
  expect(head.getAttribute('aria-expanded')).toBe('true')
  fireEvent.click(pool().getByRole('button', { name: '排期 完成评审' }))
  expect(pool().getByRole('button', { name: /点日历里的空档/, expanded: false })).toBeTruthy()
  expect(screen.getByRole('button', { name: '排到周二 10:15–11:15' })).toBeTruthy()
  fireEvent.click(pool().getByRole('button', { name: '不选了' }))
  expect(screen.queryByRole('button', { name: /^排到周/ })).toBeNull()
})

it('标题只统计今天还剩的空档，目标读取失败不显示零件', async () => {
  vi.setSystemTime(at('10:30'))
  fake({
    'GET /api/today': () => ({ ...today(), freeSlots: [
      { start: at('09:00'), end: at('11:30') }, { start: at('17:30'), end: at('19:00') },
    ] }),
    'GET /api/goals': () => { throw new Error('目标暂时不可用') },
  })
  await act(async () => { render(<Page />) })
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('任务都排好了，今天还空 2.5 小时')
  expect(pool().getByRole('alert').textContent).toContain('没有读到目标')
  expect(pool().queryByText('目标都完成了。')).toBeNull()
  expect(pool().queryByRole('heading', { name: '目标 0' })).toBeNull()
})

it('任务未读到时用排期作标题，重读成功后清空失效的选择', async () => {
  const tasks = vi.fn().mockRejectedValueOnce(new Error('任务暂时不可用')).mockReturnValueOnce(list(task)).mockReturnValue(list())
  fake({ 'GET /api/tasks': tasks, 'GET /api/today': () => today(), 'GET /api/blocks': () => list() })
  await act(async () => { render(<Page />) })
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('排期')
  expect(pool().queryByText('任务都排好了。')).toBeNull()
  fireEvent.click(pool().getByRole('button', { name: '重新读取' }))
  fireEvent.click(await pool().findByRole('button', { name: '排期 核对报价' }))
  expect(screen.getByRole('button', { name: '排到周二 10:15–10:45' })).toBeTruthy()
  await act(async () => { window.dispatchEvent(new Event('data-changed')) })
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('任务都排好了，今天排满了')
  expect(screen.queryByRole('button', { name: /^排到周/ })).toBeNull()
})

it('手机月视图选日后仅在当天清单下提供足够长的空档', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  fake({ 'GET /api/tasks': () => list(task), 'GET /api/blocks': () => list(block), 'GET /api/today': () => today() })
  await act(async () => { render(<Page />) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '月' })) })
  fireEvent.click(pool().getByRole('button', { name: /还没排时间/ }))
  fireEvent.click(pool().getByRole('button', { name: '排期 核对报价' }))
  expect(screen.getByRole('button', { name: '排到周二 11:00–11:30' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '1 月 6 日，0 件安排' }))
  expect(screen.getByText('这天没有安排')).toBeTruthy()
  expect(screen.getAllByRole('button', { name: /^排到周/ })).toHaveLength(1)
  expect(screen.getByRole('button', { name: '排到周三 09:00–09:30' })).toBeTruthy()
})

it('选中任务后点击今天的月格空白和点击空档使用同一时间', async () => {
  const slot = { start: at('10:15'), end: at('10:45') }
  const post = vi.fn(() => ({ ...block, ...slot, overlaps: [] }))
  fake({ 'GET /api/tasks': () => list(task), 'GET /api/blocks': () => list(),
    'GET /api/today': () => today(), 'POST /api/blocks': post })
  await act(async () => { render(<Page />) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '月' })) })
  fireEvent.click(pool().getByRole('button', { name: '排期 核对报价' }))
  const cell = document.querySelector<HTMLElement>('[data-mday="' + date + '"]')!
  expect(within(cell).getByRole('button', { name: '排到周二 10:15–10:45' })).toBeTruthy()
  await act(async () => { fireEvent.click(cell) })
  expect(post).toHaveBeenCalledWith({ ...slot, taskId: task.id }, expect.anything(), expect.anything())
})
