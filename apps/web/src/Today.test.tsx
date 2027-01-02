import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Block, Goal, Link, Task, Today } from '@ospa/contract'
import { App } from './App'
import { refresh } from './api'
import { addDays, today } from './dates'
import { fake, list, me, now, other, self } from './fake'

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
  vi.setSystemTime(date + 'T09:00:00+08:00')
  let dueTasks = [task]
  const load = vi.fn((_: unknown, url: URL) => ({
    ...empty, date: url.searchParams.get('date') ?? date, dueTasks,
  }))
  fake({ 'GET /api/today': load })
  await act(async () => { render(<App />) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: task.title })) })
  dueTasks = []
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
  expect(load.mock.calls.map(([, url]) => url.search)).toEqual(['', '?date=' + date, '?date=' + addDays(date, 1), ''])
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

const day = '2027-01-05'
const at = (clock: string) => day + 'T' + clock + ':00+08:00'
const interval = (start: string, end: string) => ({ start: at(start), end: at(end) })
const link = ({ id, ref, title }: Link) => ({ id, ref, title })
const goal: Goal = {
  ...base, id: crypto.randomUUID(), ref: 'G-1', title: '发布新版', owner: self, status: 'open',
  bucket: 'today', importance: 75, urgency: 80, score: 80, tier: 'P0', quadrant: 'important_urgent',
  tasks: { done: 2, total: 5 }, dueDate: '2027-01-08',
}
const due = { ...task, dueDate: day, goal: link(goal) }
const late = { ...task, id: crypto.randomUUID(), ref: 'T-2', title: '核对预算', dueDate: '2027-01-04' }
const running = {
  ...interval('10:00', '11:30'), owner: self, id: crypto.randomUUID(), title: '整理需求', busyOnly: false,
  allDay: false, url: null, source: 'app', status: 'planned', canEdit: true, sync: 'pending',
  task: null, goal: null, visibility: 'private', version: 4, createdAt: now, updatedAt: now,
} as const satisfies Block
const next = { ...running, ...interval('13:00', '14:30'), title: '敲定方案', id: crypto.randomUUID() }
const empty: Today = { date: day, blocks: [], dueTasks: [], goals: [], reviews: [], focus: null, freeSlots: [] }
const member = { ...me, role: 'member' } as const
const week = { from: '2027-01-04', to: '2027-01-10', period: '2027Q1' }

async function show(data: Partial<Today>, routes: Parameters<typeof fake>[0] = {}, user: typeof me = member) {
  vi.useFakeTimers()
  vi.setSystemTime(at('10:20'))
  const fetcher = fake({ 'GET /api/today': () => ({ ...empty, ...data }), ...routes }, '#today', user)
  await act(async () => { render(<App />) })
  return fetcher
}

async function click(name: string | RegExp, role = 'button') {
  await act(async () => { fireEvent.click(screen.getByRole(role, { name })) })
}

it('今日等最后一条关联记录返回再显示首项、结束今天和日程', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  let finish!: () => void
  const read = vi.fn(() => new Promise(resolve => { finish = () => resolve(due) }))
  await show({ blocks: [{ ...running, task: link(due) }, { ...next, task: link(late) }], goals: [goal] }, {
    ['GET /api/tasks/' + due.id]: read,
    ['GET /api/tasks/' + late.id]: () => ({ ...late, status: 'done' }),
  })
  expect(read).toHaveBeenCalledOnce()
  expect(screen.getByText('正在读取').parentElement?.querySelector('.skeleton')).toBeTruthy()
  expect(screen.queryByRole('region', { name: '先做这件' })).toBeNull()
  expect(screen.queryByRole('link', { name: '结束今天' })).toBeNull()
  expect(screen.queryByRole('list', { name: '今天的安排' })).toBeNull()
  await act(async () => finish())
  expect(screen.queryByText('正在读取')).toBeNull()
  const first = within(screen.getByRole('region', { name: '先做这件' }))
  expect(first.getByText('属于「发布新版」，重要且紧急，1 月 8 日截止，任务完成 2/5。还剩 1 小时 10 分钟。')).toBeTruthy()
  expect(screen.getByRole('link', { name: '结束今天' })).toBeTruthy()
  const line = within(screen.getByRole('list', { name: '今天的安排' }))
  expect(line.getByText('今天到期')).toBeTruthy()
  expect(line.getByRole('checkbox', { name: '取消完成安排：' + next.title, checked: true })).toBeTruthy()
})

it('今日已有关联项时立即显示，不额外读取', async () => {
  const read = vi.fn()
  await show({ blocks: [{ ...running, task: link(due), goal: link(goal) }], dueTasks: [due], focus: goal }, {
    ['GET /api/tasks/' + due.id]: read, ['GET /api/goals/' + goal.id]: read,
  })
  expect(read).not.toHaveBeenCalled()
  expect(screen.queryByText('正在读取')).toBeNull()
  expect(screen.getByRole('heading', { name: running.title })).toBeTruthy()
})

it('今日补读最多等一秒，迟到的结果随下次刷新显示，不挪动首项', async () => {
  let finish!: () => void
  await show({ blocks: [{ ...running, task: link(due) }] }, {
    ['GET /api/tasks/' + due.id]: () => new Promise(resolve => { finish = () => resolve(due) }),
  })
  await act(async () => { await vi.advanceTimersByTimeAsync(999) })
  expect(screen.getByText('正在读取')).toBeTruthy()
  expect(screen.queryByRole('heading', { name: running.title })).toBeNull()
  await act(async () => { await vi.advanceTimersByTimeAsync(1) })
  expect(screen.queryByText('正在读取')).toBeNull()
  const first = screen.getByRole('region', { name: '先做这件' })
  expect(within(first).getByRole('heading', { name: running.title })).toBeTruthy()
  const before = first.textContent
  await act(async () => finish())
  expect(first.textContent).toBe(before)
  expect(screen.queryByText('今天到期')).toBeNull()
  await act(async () => { await vi.advanceTimersByTimeAsync(59_000) })
  expect(first.textContent).toContain('属于「发布新版」')
  expect(screen.getByText('今天到期')).toBeTruthy()
})

it('今日刷新新增关联项时保留页面，补读后更新安排', async () => {
  let finish!: () => void
  const load = vi.fn().mockReturnValueOnce({ ...empty, blocks: [running] })
    .mockReturnValue({ ...empty, blocks: [{ ...running, task: link(due) }] })
  const read = vi.fn(() => new Promise(resolve => { finish = () => resolve(due) }))
  await show({}, { 'GET /api/today': load, ['GET /api/tasks/' + due.id]: read })
  const close = screen.getByRole('link', { name: '结束今天' })
  await act(async () => refresh())
  expect(read).toHaveBeenCalledOnce()
  expect(screen.queryByText('正在读取')).toBeNull()
  expect(screen.getByRole('link', { name: '结束今天' })).toBe(close)
  await act(async () => finish())
  expect(screen.getByText('今天到期')).toBeTruthy()
  expect(screen.getByRole('link', { name: '结束今天' })).toBe(close)
})

it.each(['网络中断', '无权读取'])('关联项%s，今日立即显示原安排', async reason => {
  const read = vi.fn(() => {
    if (reason === '网络中断') throw new Error(reason)
    return Response.json({ error: { code: 'forbidden', message: reason } }, { status: 403 })
  })
  await show({ blocks: [{ ...running, task: link(due) }] }, { ['GET /api/tasks/' + due.id]: read })
  expect(read).toHaveBeenCalledOnce()
  expect(screen.queryByText('正在读取')).toBeNull()
  expect(screen.getByRole('heading', { name: running.title })).toBeTruthy()
  expect(screen.getByRole('link', { name: '结束今天' })).toBeTruthy()
})

it.each([
  { blocks: [next, running], dueTasks: [late, due], title: running.title, why: '正在进行 10:00–11:30' },
  { blocks: [next], dueTasks: [due, late], title: late.title, why: '1 月 4 日到期，已经逾期，所以排在最前面' },
  { blocks: [next], dueTasks: [due], title: next.title, why: '今天 13:00 开始' },
  { blocks: [], dueTasks: [due], title: due.title, why: '今天到期' },
  { blocks: [], dueTasks: [], title: goal.title, why: '今天最重要的目标' },
])('先做这件优先显示 $title，说明原因', async ({ blocks, dueTasks, title, why }) => {
  await show({ blocks, dueTasks, focus: goal, goals: [goal] })
  const first = within(screen.getByRole('region', { name: '先做这件' }))
  expect(first.getByRole('heading', { name: title })).toBeTruthy()
  expect(first.getByText(new RegExp(why))).toBeTruthy()
  expect(first.getByRole('button', { name: '完成' })).toBeTruthy()
  expect(screen.getByRole('link', { name: '结束今天' }).getAttribute('href')).toBe('#close')
  expect(screen.getByRole('link', { name: '看整周' }).getAttribute('href')).toBe('#cal')
})

it('已完成的关联任务和飞书日程不占首位，空状态可以看目标', async () => {
  const read = vi.fn(() => ({ ...due, status: 'done' }))
  await show({ blocks: [
    { ...running, task: link(due) }, { ...next, task: link(due) },
    { ...running, id: crypto.randomUUID(), source: 'feishu', canEdit: false, title: '外部会议' },
  ] }, { ['GET /api/tasks/' + due.id]: read })
  expect(read).toHaveBeenCalledOnce()
  expect(screen.getAllByRole('checkbox', { checked: true })).toHaveLength(2)
  expect(screen.getByText('今天到期的任务都做完了')).toBeTruthy()
  expect(screen.getByText('没有必须现在做的事')).toBeTruthy()
  expect(screen.getByRole('link', { name: '看本周的目标' }).getAttribute('href')).toBe('#goals')
  expect(screen.queryByText('完成')).toBeNull()
})

it('首项和列表的排时间按钮读出各自的任务或目标名称', async () => {
  await show({ dueTasks: [late, due], goals: [goal] })
  for (const item of [late, due, goal]) {
    expect(screen.getByRole('button', { name: '排时间：' + item.title }).textContent).toBe('排时间')
  }
})

it('进行中显示目标、进度和剩余时间，今天排过的任务不重复，跨天的任务可改时间', async () => {
  const later = { ...task, ref: 'T-3', id: crypto.randomUUID(), title: '反馈意见', dueDate: day,
    nextBlockAt: '2027-01-06T01:00:00Z' }
  await show({
    blocks: [{ ...running, task: link(due) }, { ...next, task: link(late) }],
    dueTasks: [due, late, later], goals: [goal], focus: goal,
  })
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('今天还有 3 件任务，1 件已逾期')
  const first = screen.getByRole('region', { name: '先做这件' })
  expect(first.textContent).toContain('属于「发布新版」，重要且紧急，1 月 8 日截止，任务完成 2/5')
  expect(first.textContent).toContain('还剩 1 小时 10 分钟')
  expect(within(first).getByRole('progressbar')).toBeTruthy()
  expect(screen.queryByRole('button', { name: late.title })).toBeNull()
  expect(screen.queryByRole('button', { name: due.title })).toBeNull()
  expect(screen.getByText('已排到明天 9:00')).toBeTruthy()
  await click('改时间：' + later.title)
  expect(screen.getByDisplayValue(later.title)).toBeTruthy()
  await click('关闭')
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
  expect(first.textContent).toContain('还剩 1 小时 9 分钟')
  expect(screen.getByText('10:21')).toBeTruthy()
  await click('延长或改时间')
  const editor = within(screen.getByRole('dialog', { name: running.title }))
  expect(editor.getByRole('button', { name: '保存时间' })).toBeTruthy()
  expect(editor.getByRole('link', { name: '任务 · ' + due.title })).toBeTruthy()
})

it('首项所属目标不重复，切换首项后回到然后做', async () => {
  const load = vi.fn().mockReturnValueOnce({ ...empty, blocks: [{ ...running, task: link(due) }],
    dueTasks: [due], goals: [goal] }).mockReturnValue({ ...empty, dueTasks: [late, due], goals: [goal] })
  await show({}, { 'GET /api/today': load })
  expect(screen.getByText(/属于「发布新版」/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: goal.title })).toBeNull()
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
  expect(screen.getByRole('heading', { name: late.title })).toBeTruthy()
  expect(screen.getByRole('button', { name: goal.title })).toBeTruthy()
})

it('然后做包含其他计划日期的到期目标，标明今天到期和已逾期', async () => {
  await show({ blocks: [running], goals: [
    { ...goal, bucket: 'this_week', dueDate: day },
    { ...goal, id: crypto.randomUUID(), title: '准备发布', bucket: 'inbox', dueDate: late.dueDate },
  ] })
  expect(screen.getByRole('button', { name: goal.title })).toBeTruthy()
  expect(screen.getByText('今天到期').classList.contains('warn')).toBe(true)
  expect(screen.getByText('1 月 4 日到期，已逾期').classList.contains('bad')).toBe(true)
})

it.each([
  { dueDate: day, why: '今天到期' },
  { dueDate: late.dueDate, why: '1 月 4 日到期，已逾期' },
])('首项写明目标$why', async ({ dueDate, why }) => {
  const focus = { ...goal, dueDate }
  await show({ focus, goals: [focus] })
  expect(screen.getByRole('region', { name: '先做这件' }).textContent).toContain(why)
})

it.each([
  { item: due, minutes: 30, end: '12:00', key: 'taskId' },
  { item: goal, minutes: 60, end: '12:30', key: 'goalId' },
])('首项可一键排 $minutes 分钟并撤回', async ({ item, end, key }) => {
  const post = vi.fn((_body: unknown) => ({ ...next, ...interval('11:30', end), overlaps: [] }))
  const remove = vi.fn((_body: unknown, _url: URL) => undefined)
  await show({ focus: goal, dueTasks: item === due ? [due] : [], freeSlots: [interval('11:30', '13:00')] },
    { 'POST /api/blocks': post, ['DELETE /api/blocks/' + next.id]: remove })
  await click('排到 11:30–' + end)
  expect(post.mock.calls[0]?.[0]).toEqual({ [key]: item.id, ...interval('11:30', end) })
  expect(screen.getByText('「' + item.title + '」已排到今天 11:30–' + end + '，等待同步到飞书')).toBeTruthy()
  await click('撤回')
  expect(remove.mock.calls[0]?.[1].searchParams.get('version')).toBe(String(next.version))
  expect(screen.getByText('已撤回')).toBeTruthy()
})

it('双击完成只完成原先的首项', async () => {
  const done = { ...late, status: 'done', version: 2 }
  const second = vi.fn(() => ({ ...due, status: 'done', version: 2 }))
  await show({}, {
    'GET /api/today': vi.fn().mockReturnValueOnce({ ...empty, dueTasks: [late, due] })
      .mockReturnValue({ ...empty, dueTasks: [due] }),
    ['PATCH /api/tasks/' + late.id]: () => done,
    ['GET /api/tasks/' + late.id]: () => done,
    ['PATCH /api/tasks/' + due.id]: second,
  })
  const complete = () => screen.getByRole('button', { name: '完成' })
  await act(async () => { fireEvent.click(complete(), { detail: 1 }) })
  expect(screen.getByRole('heading', { name: due.title })).toBeTruthy()
  await act(async () => { fireEvent.click(complete(), { detail: 2 }) })
  expect(second).not.toHaveBeenCalled()
})

it('同日到期按创建时间排序，完成再撤回不受接口顺序影响', async () => {
  const newer = { ...late, dueDate: day, createdAt: at('09:00') }
  let record: Task = due
  const load = vi.fn(() => ({ ...empty, dueTasks: record.status === 'done' ? [newer] : [newer, record] }))
    .mockReturnValueOnce({ ...empty, dueTasks: [due, newer] })
  await show({}, {
    'GET /api/today': load,
    ['GET /api/tasks/' + due.id]: () => record,
    ['PATCH /api/tasks/' + due.id]: body => {
      record = { ...record, ...body as object, version: record.version + 1 }
      return record
    },
  })
  expect(screen.getByRole('heading', { name: due.title })).toBeTruthy()
  await click('完成')
  expect(screen.getByRole('heading', { name: newer.title })).toBeTruthy()
  await click('撤回')
  expect(screen.getByRole('heading', { name: due.title })).toBeTruthy()
})

it.each([
  { item: due, path: 'tasks', notice: '「准备合同」已完成' },
  { item: goal, path: 'goals', notice: '目标「发布新版」已完成，还有 3 件任务没做完' },
  { item: running, path: 'blocks', notice: '「整理需求」已完成' },
])('首项完成并用返回版本撤回 $path', async ({ item, path, notice }) => {
  const writes: unknown[] = []
  await show({ focus: goal, blocks: item === running ? [running] : [], dueTasks: item === due ? [due] : [] }, {
    ['PATCH /api/' + path + '/' + item.id]: body => {
      writes.push(body)
      return { ...item, ...body as object, version: 9, ...path === 'blocks' && { overlaps: [] } }
    },
  })
  await click('完成')
  expect(screen.getByText(notice)).toBeTruthy()
  await click('撤回')
  expect(writes).toEqual([{ version: item.version, status: 'done' }, { version: 9, status: item.status }])
})

it('勾过的任务本页保留，能取消完成，离开再回来不带回已完成项', async () => {
  let record: Task = { ...due, creator: other }
  const changes: unknown[] = []
  await show({}, {
    'GET /api/today': () => ({ ...empty, dueTasks: record.status === 'done' ? [late] : [late, record] }),
    ['GET /api/tasks/' + task.id]: () => record,
    ['PATCH /api/tasks/' + task.id]: body => {
      changes.push(body)
      record = { ...record, ...body as object, version: record.version + 3 }
      return record
    },
  })
  expect(screen.getByText(other.name + '指派给你')).toBeTruthy()
  await click('完成：' + task.title, 'checkbox')
  expect(screen.getByText('已完成')).toBeTruthy()
  await click('取消完成：' + task.title, 'checkbox')
  expect(changes).toEqual([{ version: 1, status: 'done' }, { version: 4, status: 'todo' }])
  await click('完成：' + task.title, 'checkbox')
  for (const page of ['#more', '#today']) {
    await act(async () => {
      history.replaceState(null, '', page)
      window.dispatchEvent(new Event('hashchange'))
      await vi.advanceTimersByTimeAsync(0)
    })
  }
  expect(screen.queryByRole('checkbox', { name: '取消完成：' + task.title })).toBeNull()
})

it('勾选后补读任务时保留完成行，读取失败可重试，读到新版本才能取消完成', async () => {
  const done = { ...due, status: 'done', version: 6 }
  let fail!: (reason: Error) => void
  const pending = new Promise((_, reject) => { fail = reject })
  const read = vi.fn().mockReturnValueOnce(pending).mockReturnValue(done)
  await show({}, {
    'GET /api/today': vi.fn().mockReturnValueOnce({ ...empty, dueTasks: [late, due] })
      .mockReturnValue({ ...empty, dueTasks: [late] }),
    ['PATCH /api/tasks/' + due.id]: () => done,
    ['GET /api/tasks/' + due.id]: read,
  })
  await click('完成：' + due.title, 'checkbox')
  function expectPendingRow() {
    const row = screen.getByText(due.title).closest('li')!
    expect(row.classList.contains('done')).toBe(true)
    expect(within(row).getByText('已完成')).toBeTruthy()
    expect(row.querySelector('input[type=checkbox]:enabled')).toBeNull()
  }
  expectPendingRow()
  await act(async () => { fail(new Error('连接中断')) })
  expectPendingRow()
  expect(screen.getByRole('alert').textContent).toContain('连接中断')
  await click('重新读取')
  expect(read).toHaveBeenCalledTimes(2)
  expect(screen.getByRole('checkbox', { checked: true, name: '取消完成：' + due.title })).toBeTruthy()
})

it('空档从下个五分钟开始，只能选放得下的时长和未排期任务，撤回删除新安排', async () => {
  const post = vi.fn((_body: unknown) => ({
    ...running, ...interval('10:25', '11:25'), task: link(task), version: 7, overlaps: [],
  }))
  const remove = vi.fn((_body: unknown, url: URL) => url.searchParams.get('version') === '7' ? undefined : null)
  const tasks = vi.fn(() => list<Task>(due, { ...task, id: crypto.randomUUID(), title: '已排', nextBlockAt: at('13:00') },
    late, { ...task, id: crypto.randomUUID(), title: '同事的任务', assignee: other }))
  await show({ freeSlots: [interval('09:00', '11:30')] }, {
    'GET /api/tasks': tasks, 'POST /api/blocks': post, ['DELETE /api/blocks/' + running.id]: remove,
  })
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
  expect(tasks).not.toHaveBeenCalled()
  await click(/放任务/)
  const picker = within(screen.getByRole('dialog', { name: '10:25 开始做哪件' }))
  expect(picker.getByRole('radio', { name: /核对预算/, checked: true })).toBeTruthy()
  expect(picker.queryByRole('radio', { name: /已排|同事的任务|1.5 小时/ })).toBeNull()
  await click('1 小时', 'radio')
  await click(/准备合同/, 'radio')
  await click('排到 10:25–11:25')
  expect(post.mock.calls[0]?.[0]).toEqual({ taskId: task.id, ...interval('10:25', '11:25') })
  expect(screen.getByText('「准备合同」已排到今天 10:25–11:25，等待同步到飞书')).toBeTruthy()
  await click('撤回')
  expect(remove.mock.calls[0]?.[1].searchParams.get('version')).toBe('7')
  expect(screen.getByText('已撤回')).toBeTruthy()
})

it('剩余十五分钟可用，不足十五分钟不显示，手机结束今天在首项之后', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  await show({ freeSlots: [interval('09:30', '10:35')] })
  expect(screen.getByText('空 15 分钟')).toBeTruthy()
  expect(screen.getByText('下班前处理没做完的事')).toBeTruthy()
  const close = screen.getByRole('link', { name: '结束今天' })
  expect(screen.getByRole('region', { name: '先做这件' }).compareDocumentPosition(close)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
  expect(screen.queryByText(/放任务/)).toBeNull()
  expect(screen.getByText(/今天没有空档了/)).toBeTruthy()
})

it('全天安排只标全天、来源和自己的完成状态，只有正在进行的分时安排标为当前', async () => {
  const allDay = { ...next, allDay: true, start: at('00:00'), end: '2027-01-06T00:00:00+08:00' }
  await show({ blocks: [
    { ...allDay, id: crypto.randomUUID(), title: '出差', source: 'feishu', canEdit: false, sync: 'none' },
    allDay, { ...allDay, id: crypto.randomUUID(), title: '归档', status: 'done', canEdit: false }, running,
  ] })
  const list = screen.getByRole('list', { name: '全天安排' })
  expect(list.querySelector('[aria-current], .today-current')).toBeNull()
  expect(within(list).getAllByRole('listitem').map(row => row.textContent)).toEqual([
    '出差全天飞书日程', '敲定方案全天我排的', '归档全天我排的已完成',
  ])
  const line = within(screen.getByRole('list', { name: '今天的安排' }))
  const current = line.getByRole('listitem', { current: 'time' })
  expect(current.classList.contains('today-current')).toBe(true)
  expect(current.textContent).toContain('进行中')
})

it.each([
  { kind: '短安排', end: '15:20', count: 1 },
  { kind: '三项并排', end: '16:00', count: 3 },
])('$kind 只读一次写入失败和重试，优先于到期、状态、来源和可见性', async ({ end, count }) => {
  const slot = interval('15:00', end)
  await show({ blocks: [
    { ...next, ...slot, sync: 'failed', task: link(due) },
    ...Array.from({ length: count - 1 }, () => ({ ...next, ...slot, id: crypto.randomUUID(), title: '其他安排' })),
  ], dueTasks: [due] })
  const line = within(screen.getByRole('list', { name: '今天的安排' }))
  const row = line.getByRole('button', { name: next.title }).closest('li')!
  const failure = within(row).getByText('没有写进飞书')
  expect(failure.matches('.st.bad')).toBe(true)
  expect(failure.querySelector('svg[aria-hidden=true]')).toBeTruthy()
  expect(within(row).getAllByRole('button', { name: '重试' })).toHaveLength(1)
  expect(row.textContent).toBe(next.title + '15:00–' + end + '没有写进飞书重试今天到期还没开始任务仅自己可见')
})

it('按时间列出日程、现在和空档，飞书只读，写入失败可重试', async () => {
  const retry = vi.fn(() => undefined)
  await show({ blocks: [
    { ...next, sync: 'failed' }, { ...running, source: 'feishu', sync: 'none', canEdit: false },
  ], freeSlots: [interval('11:30', '13:00')] }, { 'POST /api/calendar/sync': retry })
  const line = within(screen.getByRole('list', { name: '今天的安排' }))
  const rows = line.getAllByRole('listitem')
  expect(rows).toHaveLength(4)
  expect(rows[0]?.textContent).toContain('飞书日程')
  expect(rows[0]?.textContent).toContain('进行中')
  expect(rows[1]?.textContent).toContain('10:20')
  expect(rows[2]?.textContent).toContain('空 1.5 小时')
  expect(rows[3]?.textContent).toContain('还没开始')
  expect(rows[3]?.textContent).toContain('仅自己可见')
  expect(line.getAllByRole('checkbox')).toHaveLength(1)
  expect(line.getByText('没有写进飞书')).toBeTruthy()
  await click('重试')
  expect(retry).toHaveBeenCalledOnce()
})

it('仅负责人读取周一到周日的团队负荷，排除本人和未超额的同事', async () => {
  const row = {
    member: { ...other, active: true, lastActiveAt: null, role: 'member' },
    goals: { open: 1, done: 0 }, tasks: { open: 4, overdue: 3, done: 0, due: 0 },
    okr: { progress: null, keyResults: 0, stale: 0, atRisk: 0 }, plannedMinutes: 30, busyMinutes: 43 * 60,
  }
  const team = vi.fn((_body: unknown, _url: URL) => ({ ...week, members: [
    row, { ...row, member: { ...row.member, ...self } },
    { ...row, member: { ...row.member, id: crypto.randomUUID() }, busyMinutes: 0, plannedMinutes: 3000 },
  ] }))
  await show({}, { 'GET /api/team': team })
  expect(team).not.toHaveBeenCalled()
  expect(screen.queryByText('留意')).toBeNull()
  cleanup()
  await show({}, { 'GET /api/team': team }, me)
  expect(Object.fromEntries(team.mock.calls[0]![1].searchParams)).toMatchObject(week)
  expect(screen.getByText(other.name + '本周排了 43 小时')).toBeTruthy()
  expect(screen.getByText('超出 3 小时')).toBeTruthy()
  expect(screen.getByText('3 件逾期')).toBeTruthy()
  expect(screen.getByRole('link', { name: '去分担' }).getAttribute('href')).toBe('#team')
})

it('只列自己有风险、偏离或整两周没更新的关键结果，可直接更新', async () => {
  const meta = { createdAt: at('09:00'), updatedAt: now, version: 1, owner: self, canEdit: true }
  const objectiveId = crypto.randomUUID()
  const result = {
    ...meta, objectiveId, ref: 'K-1', metric: 'tasks', startValue: 0, targetValue: 1, currentValue: 0,
    progress: 0, tasks: { done: 0, total: 2 }, confidence: 'on_track', unit: '', dueDate: null, lastCheckinAt: null,
  }
  const objective = {
    ...meta, id: objectiveId, ref: 'O-1', owner: other, title: '推进交付', period: week.period, note: '',
    parent: null, status: 'active', visibility: 'org', progress: 0, keyResults: [
      { ...result, id: crypto.randomUUID(), title: '逾期跟进', lastCheckinAt: '2026-12-22T10:20:00+08:00' },
      { ...result, id: crypto.randomUUID(), title: '确认合同', confidence: 'off_track' },
      { ...result, id: crypto.randomUUID(), title: '准备签约', confidence: 'at_risk' },
      { ...result, id: crypto.randomUUID(), title: '正常进度' },
      { ...result, id: crypto.randomUUID(), title: '他的进度', owner: other, confidence: 'at_risk' },
    ],
  }
  await show({}, { 'GET /api/objectives': () => list(objective) })
  expect(screen.getByText('14 天没更新')).toBeTruthy()
  expect(screen.getByText('有风险')).toBeTruthy()
  expect(screen.getByText('已偏离')).toBeTruthy()
  expect(screen.queryByText(/正常进度|他的进度/)).toBeNull()
  await click('更新：逾期跟进')
  expect(screen.getByRole('dialog', { name: '更新关键结果' })).toBeTruthy()
})

function objective(period: string, title: string, startValue = 0) {
  const meta = { createdAt: now, updatedAt: now, version: 1, owner: self, canEdit: true, progress: 0 }
  const id = crypto.randomUUID()
  return {
    ...meta, id, ref: 'O-1', title: '交付质量', period, note: '', parent: null, status: 'active', visibility: 'org',
    keyResults: [{
      ...meta, objectiveId: id, id: crypto.randomUUID(), title, ref: 'K-1', metric: 'number',
      startValue, targetValue: startValue ? 0 : 5, currentValue: startValue ? 4 : 2, unit: startValue ? '件' : '家',
      tasks: { done: 0, total: 0 }, confidence: 'at_risk', dueDate: null, lastCheckinAt: null,
    }],
  }
}

it('数字从非零开始时分别写现值和目标，从零开始仍写比例', async () => {
  await show({}, { 'GET /api/objectives': () => list(
    objective(week.period, '严重问题清零', 5), objective(week.period, '签约客户'),
  ) })
  expect(screen.getByText('关键结果，现在 4 件，目标 0 件')).toBeTruthy()
  expect(screen.getByText('关键结果，2 / 5 家')).toBeTruthy()
})

it('留意同时读取本季度和本年，排除其他周期', async () => {
  const rows = [objective('2027', '年度交付'), objective(week.period, '季度交付'),
    objective('2026', '去年交付'), objective('2027Q2', '下季度交付')]
  await show({}, { 'GET /api/objectives': (_, url) => {
    const period = url.searchParams.get('period')
    return list(...rows.filter(row => !period || row.period === period))
  } })
  expect(screen.getByText('年度交付')).toBeTruthy()
  expect(screen.getByText('季度交付')).toBeTruthy()
  expect(screen.queryByText(/去年交付|下季度交付/)).toBeNull()
})

it.each(['today', 'team', 'objectives'])('%s 读取失败显示原因和重试，不把未知写成零', async key => {
  const load = vi.fn(() => Response.json({ error: { code: 'forbidden', message: '没有权限查看' } }, { status: 403 }))
  await show({}, { 'GET /api/team': () => ({ ...week, members: [] }), ['GET /api/' + key]: load }, me)
  expect(screen.getByRole('alert').textContent).toContain('没有权限查看')
  expect(screen.queryByText(/^0$|0 件|0 小时/)).toBeNull()
  if (key === 'today') expect(screen.queryByText(/都做完了|没有空档|没有必须/)).toBeNull()
  await click('重新读取')
  expect(load).toHaveBeenCalledTimes(2)
})

it('已结束的安排只用复选框完成，更新版本后可取消完成', async () => {
  let past: Extract<Block, { busyOnly: false }> = { ...running, ...interval('09:00', '10:00') }
  const writes: unknown[] = []
  const load = vi.fn(() => ({ ...empty, blocks: [past] }))
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  await show({}, {
    'GET /api/today': load,
    ['PATCH /api/blocks/' + past.id]: async body => {
      await pending
      writes.push(body)
      past = { ...past, ...body as object, version: past.version + 1 }
      return { ...past, overlaps: [] }
    },
  })
  expect(screen.getByText('已结束')).toBeTruthy()
  expect(screen.getByText('9:00–10:00')).toBeTruthy()
  expect(screen.queryByRole('button', { name: '完成' })).toBeNull()
  await click('完成安排：' + running.title, 'checkbox')
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000)
    document.dispatchEvent(new Event('visibilitychange'))
  })
  expect(load).toHaveBeenCalledOnce()
  await act(async () => { finish() })
  expect(load).toHaveBeenCalledTimes(2)
  await click('取消完成安排：' + running.title, 'checkbox')
  expect(writes).toEqual([{ status: 'done', version: 4 }, { status: 'planned', version: 5 }])
})

it('排期侧栏打开时也裁掉已过去的时间，不能再排进过短的空档', async () => {
  await show({ freeSlots: [interval('09:00', '10:40')] }, { 'GET /api/tasks': () => list(due) })
  await click(/放任务/)
  expect(screen.getByRole('button', { name: '排到 10:20–10:35' })).toBeTruthy()
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
  expect(screen.getByRole('button', { name: '排到 10:25–10:40' })).toBeTruthy()
  await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000) })
  expect(screen.queryByRole('button', { name: /排到/ })).toBeNull()
  expect(screen.getByRole('alert').textContent).toContain('请重新选择空档')
})

it('短安排按最小高度分栏，空档让开绘制区域，时长和排期仍按真实时间', async () => {
  await show({ blocks: [
    { ...running, ...interval('11:00', '11:10') }, { ...next, ...interval('11:10', '11:25') },
  ], freeSlots: [interval('11:25', '12:00')] })
  const line = within(screen.getByRole('list', { name: '今天的安排' }))
  const first = line.getByText('11:00–11:10').closest('li')!
  const second = line.getByText('11:10–11:25').closest('li')!
  expect(first.style.left).toBe('0%')
  expect(second.style.left).toBe('50%')
  const gap = line.getByRole('button', { name: /放任务/ })
  // 9:00 到 19:00 共 600 分钟，第二段要画到 11:34。
  expect(parseFloat(gap.closest('li')!.style.top)).toBeCloseTo(154 / 600 * 100)
  expect(screen.getByText('安排了 25 分钟')).toBeTruthy()
  expect(gap.textContent).toContain('11:25–12:00')
  await click(/放任务/)
  expect(screen.getByRole('dialog', { name: '11:25 开始做哪件' })).toBeTruthy()
})

it('短安排挤到十五分钟空档时，空档仍有一行空间且不盖住下一项', async () => {
  await show({ blocks: [
    { ...running, ...interval('10:00', '10:05') }, { ...next, ...interval('10:35', '11:00') },
  ], freeSlots: [interval('10:05', '10:35')] })
  const line = within(screen.getByRole('list', { name: '今天的安排' }))
  const top = (text: string) => parseFloat(line.getByText(text).closest('li')!.style.top)
  const gap = top('空 15 分钟')
  expect(top('10:35–11:00') - gap).toBeCloseTo(gap - top('10:00–10:05'))
  expect(screen.getByText('安排了 30 分钟')).toBeTruthy()
})

it('不足 45 分钟的安排简写待同步，时间和到期信息保留完整', async () => {
  await show({ blocks: [
    { ...running, ...interval('10:00', '10:30'), task: link(due) },
    { ...next, ...interval('15:20', '16:05') },
  ], dueTasks: [due] })
  const line = within(screen.getByRole('list', { name: '今天的安排' }))
  const short = line.getByText('10:00–10:30').closest('li')!
  expect(within(short).getByText('待同步')).toBeTruthy()
  expect(within(short).getByText('今天到期')).toBeTruthy()
  expect(line.getByText('15:20–16:05').closest('li')!.textContent).toContain('待同步到飞书')
})

it('时间轴只提示关联任务今天到期或已逾期', async () => {
  const future = { ...due, dueDate: '2027-01-08' }
  await show({ blocks: [
    { ...running, task: link(future) }, { ...next, task: link(late) },
  ], dueTasks: [late] }, { ['GET /api/tasks/' + future.id]: () => future })
  const line = within(screen.getByRole('list', { name: '今天的安排' }))
  expect(line.getByText('1 月 4 日到期，已逾期')).toBeTruthy()
  expect(line.queryByText(/1 月 8 日到期/)).toBeNull()
})

it.each(['00:30', '01:00'])('临近午夜到次日 %s 的安排只显示到当天结束', async end => {
  await show({ blocks: [{ ...next, start: at('23:55'), end: '2027-01-06T' + end + ':00+08:00' }] })
  expect(screen.getByText('24:00')).toBeTruthy()
  expect(screen.queryByText('25:00')).toBeNull()
  expect(screen.getByText('安排了 5 分钟')).toBeTruthy()
  expect(screen.getByText('待同步')).toBeTruthy()
})

it('刷新失败后不把旧的空列表当成最新安排', async () => {
  const load = vi.fn().mockReturnValueOnce(empty).mockRejectedValue(new Error('连接中断'))
  await show({}, { 'GET /api/today': load })
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
  const alert = screen.getByRole('alert')
  expect(alert.textContent).toContain('连接中断')
  expect(alert.textContent).toContain('没有读到最新的今日安排，下面是上次读到的内容')
  expect(alert.compareDocumentPosition(screen.getByText('今天到期的任务都做完了'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
})

it('轮询失败时编辑器保持打开，保留改过的标题', async () => {
  const load = vi.fn().mockReturnValueOnce({ ...empty, dueTasks: [due] })
    .mockReturnValueOnce(empty).mockReturnValueOnce({ ...empty, date: addDays(day, 1) })
    .mockRejectedValue(new Error('连接中断'))
  await show({}, { 'GET /api/today': load })
  await click(due.title)
  const title = screen.getByDisplayValue(due.title)
  fireEvent.change(title, { target: { value: '准备合同终稿' } })
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
  expect(load.mock.calls.map(([, url]) => url.search)).toEqual(['', '?date=' + day, '?date=' + addDays(day, 1), ''])
  expect(screen.getByRole('alert').textContent).toContain('连接中断')
  expect(within(screen.getByRole('dialog')).getByDisplayValue('准备合同终稿')).toBe(title)
})

it('到期的项目能从留意打开复盘表单', async () => {
  await show({ reviews: [{
    id: crypto.randomUUID(), ref: 'P-1', title: '签约', owner: self, version: 1, createdAt: now, updatedAt: now,
    canEdit: true, visibility: 'managers', lifecycle: 'active', attention: 'active', outcome: '', dueDate: null,
    nextReview: day, reviewCadenceDays: null, members: [], stakeholders: [], tasks: { done: 0, total: 1 },
    importance: 70, urgency: 70, tier: 'P0', quadrant: 'important_urgent', score: 70, importanceReason: null,
    urgencyReason: null, pinnedTier: null, pinnedQuadrant: null, pinReason: null,
    reasons: { deadline: 0, staleReview: 0, stakeholders: 0, cooldown: 0 },
  }] })
  expect(screen.getByText('项目今天该复盘')).toBeTruthy()
  await click('写复盘：签约')
  expect(screen.getByRole('dialog').textContent).toContain('签约')
})

it('轮询出错后重试仍保留本页勾过的任务', async () => {
  const done = { ...due, status: 'done', version: 7 }
  const load = vi.fn().mockReturnValueOnce({ ...empty, dueTasks: [due] }).mockReturnValueOnce(empty)
    .mockRejectedValueOnce(new Error('连接中断')).mockReturnValue(empty)
  await show({}, {
    'GET /api/today': load,
    ['PATCH /api/tasks/' + due.id]: () => done,
    ['GET /api/tasks/' + due.id]: () => done,
  })
  await click('完成')
  expect(screen.getByRole('checkbox', { checked: true })).toBeTruthy()
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
  await click('重新读取')
  expect(screen.getByRole('checkbox', { checked: true })).toBeTruthy()
})

it('把待办拖到空档，默认半小时不超过剩余空档', async () => {
  const post = vi.fn((_body: unknown) => ({ ...running, ...interval('10:20', '10:40'), overlaps: [] }))
  await show({ dueTasks: [late, due], freeSlots: [interval('09:30', '10:40')] }, { 'POST /api/blocks': post })
  const row = screen.getByRole('button', { name: due.title }).closest('li')!
  const dataTransfer = new Map<string, string>()
  const transfer = { dataTransfer: { setData: dataTransfer.set.bind(dataTransfer), getData: dataTransfer.get.bind(dataTransfer) } }
  fireEvent.dragStart(row, transfer)
  await act(async () => { fireEvent.drop(screen.getByRole('button', { name: /放任务/ }), transfer) })
  expect(post.mock.calls[0]?.[0]).toEqual({ taskId: due.id, ...interval('10:20', '10:40') })
  expect(screen.getByRole('button', { name: '撤回' })).toBeTruthy()
})

it('目标一键排期不超出空档，空档侧栏没有可排任务时明确说明', async () => {
  const post = vi.fn((_body: unknown) => ({ ...next, overlaps: [] }))
  await show({ focus: goal, goals: [goal], freeSlots: [interval('11:30', '12:15')] }, { 'POST /api/blocks': post })
  await click('排到 11:30–12:15')
  expect(post.mock.calls[0]?.[0]).toEqual({ goalId: goal.id, ...interval('11:30', '12:15') })
  await click(/放任务/)
  expect(within(screen.getByRole('dialog')).getByText('没有还没排时间的任务')).toBeTruthy()
})
