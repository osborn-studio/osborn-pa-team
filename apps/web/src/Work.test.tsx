import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CreateBlock, UpdateGoal, UpdateTask, type Goal, type Task } from '@ospa/contract'
import { App } from './App'
import { refresh } from './api'
import { addDays, calendarDate } from './dates'
import { fake, list, me, now, other, self } from './fake'
import { Account } from './ui'
import { Goals, Tasks } from './Work'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(now))
})

afterEach(async () => {
  cleanup()
  if (history.state?.ospaPanel) await new Promise(resolve => window.addEventListener('popstate', resolve, { once: true }))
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
const date = now.slice(0, 10)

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
  fireEvent.change(await screen.findByLabelText('任务状态'), { target: { value: 'all' } })
  const tasks = within(await screen.findByRole('list'))
  for (const text of [calendarDate(late.dueDate, date) + '到期，已逾期', '今天到期', '已完成']) {
    const status = tasks.getByText(text)
    expect(status.querySelector('svg[aria-hidden=true]')).toBeTruthy()
  }
  expect(tasks.getAllByText(/已逾期/)).toHaveLength(1)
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
  const second = { ...goal, id: crypto.randomUUID(), ref: 'G-2', title: '确认试点安排', bucket: 'tomorrow' as const }
  const changes: UpdateGoal[] = []
  fake({
    'GET /api/goals': () => list(active, second),
    ['PATCH /api/goals/' + goal.id]: body => {
      const change = UpdateGoal.parse(body)
      changes.push(change)
      return active = { ...active, bucket: change.bucket!, version: active.version + 1 }
    },
  }, '#goals')
  render(<App />)
  const name = '「渠道合作签约」计划什么时候做'
  const select = await screen.findByLabelText<HTMLSelectElement>(name)
  expect(select.value).toBe('today')
  expect(select.options).toHaveLength(9)
  select.focus()
  fireEvent.change(select, { target: { value: 'this_week' } })
  const week = (await screen.findByRole('heading', { name: '本周 1' })).closest('section')!
  expect(within(week).getByText(goal.title)).toBeTruthy()
  expect(document.activeElement).toBe(within(week).getByLabelText(name))
  expect(screen.getByText('「渠道合作签约」改到本周')).toBeTruthy()
  await click('撤回')
  await screen.findByRole('heading', { name: '今天 1' })
  for (const [target, after] of [
    [screen.getByRole('heading', { name: '明天 1' }), '明天 2'],
    [screen.getByText('收件箱', { selector: 'span' }), '收件箱 1'],
  ] as const) {
    fireEvent.dragStart(screen.getByText(goal.title))
    fireEvent.dragOver(target)
    fireEvent.drop(target)
    const heading = await screen.findByRole('heading', { name: after })
    await within(heading.closest('section')!).findByText(goal.title)
  }
  expect(changes).toEqual([
    { bucket: 'this_week', version: 1 }, { bucket: 'today', version: 2 },
    { bucket: 'tomorrow', version: 3 }, { bucket: 'inbox', version: 4 },
  ])
})

it('分页列表在重新可见时更新，保留正在编辑的表单', async () => {
  const later = { ...task, id: crypto.randomUUID(), ref: 'T-2', title: '第二页任务' }
  const load = vi.fn((_: unknown, url: URL) => url.searchParams.get('cursor') === 'next'
    ? list(later) : { items: [task], nextCursor: 'next' })
  fake({ 'GET /api/tasks': load }, '#tasks')
  render(<App />)
  await click(later.title)
  fill('任务名称', '还没保存')
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(load).toHaveBeenCalledTimes(4)
  expect(screen.getByDisplayValue('还没保存')).toBeTruthy()
})

const failure = () => Response.json({ error: { code: 'internal', message: '暂时无法读取' } }, { status: 500 })
const tabs = [
  ['okr', 'OKR', 'objectives'], ['goals', '目标', 'goals'], ['tasks', '任务', 'tasks'], ['projects', '项目', 'projects'],
] as const
it.each(tabs)('%s 只有一个标题，读取、失败及刷新失败时都不猜件数', async (path, name, resource) => {
  let fail!: () => void
  const load = vi.fn().mockImplementationOnce(() => new Promise(resolve => { fail = () => resolve(failure()) }))
    .mockReturnValueOnce(path === 'tasks' ? list(task) : path === 'goals' ? list(goal) : list())
    .mockImplementation(failure)
  fake({ ['GET /api/' + resource]: load }, '#' + path)
  render(<App />)
  const nav = within(await screen.findByRole('navigation', { name: '目标的几种看法' }))
  expect(nav.getAllByRole('link').map(a => a.getAttribute('href'))).toEqual(tabs.map(([id]) => '#' + id))
  expect(nav.getByRole('link', { current: 'page' }).textContent).toBe(name)
  const title = () => screen.getByRole('heading', { level: 1 }).textContent
  await waitFor(() => expect(load).toHaveBeenCalledOnce())
  expect(title()).toBe(name)
  await act(async () => fail())
  expect(title()).toBe('没有读到' + name)
  expect(screen.getByRole('alert').textContent).toContain('没有读到' + name)
  await click('重新读取')
  await waitFor(() => expect(title()).not.toBe(name))
  await act(async () => refresh())
  expect(screen.getByRole('alert')).toBeTruthy()
  expect(title()).toBe(name)
  if (path === 'tasks' || path === 'goals') {
    const row = screen.getByText(path === 'tasks' ? task.title : goal.title)
    expect(screen.getByRole('alert').compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  }
})

function makeTask(n: number, fields: Partial<Task> = {}): Task {
  return { ...task, id: crypto.randomUUID(), ref: 'T-' + n, title: '核对合同 ' + n, ...fields }
}

function rowNames() {
  return screen.getAllByRole('listitem').map(row => within(row).getAllByRole('button')[0]!.textContent)
}

it.each(['member', 'manager'] as const)('我指派的任务为空时，提示如何在新建任务时指派同事（%s）', async role => {
  fake({}, '#tasks', { ...me, role })
  render(<App />)
  await click('我指派的')
  const title = await screen.findByText('你还没有指派过任务')
  expect(title.parentElement?.textContent).toContain('在新建任务里把负责人改成同事，就会出现在这里。')
})

it('任务只统计当前范围，按日期和编号排序，完成的放最后，放弃的单列', async () => {
  const rows = [makeTask(10, { dueDate: date }), makeTask(9), makeTask(2, { dueDate: date }),
    makeTask(3, { dueDate: addDays(date, -1) }), makeTask(4, { dueDate: addDays(date, 1) })]
  const done = makeTask(5, { status: 'done', doneAt: now, dueDate: addDays(date, -2) })
  const cancelled = makeTask(6, { status: 'cancelled', dueDate: date })
  const queries: Record<string, string>[] = []
  fake({ 'GET /api/tasks': (_, url) => {
    const query = Object.fromEntries(url.searchParams)
    queries.push(query)
    if (query.creator) return list(task, makeTask(7, { assignee: other }))
    if (query.status === 'all') return list(...rows, cancelled, done)
    if (query.status === 'cancelled') return list(cancelled)
    if (query.status === 'done') return list(done)
    if (query.status) return list()
    return list(...rows)
  } }, '#tasks', { ...me, role: 'member' })
  render(<App />)
  await screen.findByRole('heading', { name: '1 件已逾期，2 件今天到期' })
  const ordered = [3, 2, 10, 4, 9].map(n => '核对合同 ' + n)
  expect(rowNames()).toEqual(ordered)
  await click('我指派的')
  await screen.findByRole('heading', { name: '1 件任务在做' })
  expect(rowNames()).toEqual(['核对合同 7'])
  expect(screen.queryByRole('button', { name: /排时间|新建任务/ })).toBeNull()
  await click('全部')
  await screen.findByText('只列出你有权限看到的任务。')
  const change = (value: string) => fireEvent.change(screen.getByLabelText('任务状态'), { target: { value } })
  change('todo')
  await screen.findByText('没有符合条件的任务')
  await click('看没做完的')
  await screen.findByText(rows[0]!.title)
  change('doing')
  await screen.findByText('没有符合条件的任务')
  change('done')
  await screen.findByRole('heading', { name: '已完成 1 件任务' })
  change('all')
  await screen.findByText(rows[0]!.title)
  expect(rowNames()).toEqual([...ordered, done.title])
  await click('已放弃')
  await screen.findByRole('heading', { name: '已放弃 1 件任务' })
  expect(screen.queryByLabelText('任务状态')).toBeNull()
  expect(screen.queryByRole('checkbox')).toBeNull()
  expect(screen.getByText('今天到期').querySelector('svg')).toBeNull()
  expect(queries).toEqual([{}, { assignee: 'all', creator: self.id }, { assignee: 'all' },
    ...['todo', undefined, 'doing', 'done', 'all', 'cancelled'].map(status => ({ assignee: 'all', status }))])
})

it('任务状态行显示已知归属和时间，改时间打开任务，不能给他人排时间', async () => {
  const link = { title: goal.title, ref: goal.ref, id: goal.id }
  const scheduled = makeTask(2, { creator: other, status: 'doing', nextBlockAt: date + 'T13:00:00+08:00',
    goal: link, parent: { id: task.id, ref: task.ref, title: task.title }, subtasks: { done: 1, total: 3 } })
  const later = makeTask(3, { assignee: other, nextBlockAt: '2026-12-30T14:00:00+08:00' })
  fake({ 'GET /api/tasks': () => list(task, scheduled, later) }, '#tasks')
  render(<App />)
  await click('全部')
  const row = within((await screen.findByText(scheduled.title)).closest('li')!)
  for (const part of ['已排今天 13:00', '进行中', '周航指派', '目标「渠道合作签约」', '上级任务「准备合同」', '子任务 1/3']) {
    expect(row.getByText(part)).toBeTruthy()
  }
  expect(screen.getByText('已排 12 月 30 日 14:00')).toBeTruthy()
  expect(screen.getByText('周航负责')).toBeTruthy()
  expect(screen.getAllByText('排时间', { selector: 'button' })).toEqual([
    screen.getByRole('button', { name: '排时间：' + task.title }),
  ])
  expect(screen.getAllByText('改时间', { selector: 'button' })).toEqual([
    screen.getByRole('button', { name: '改时间：' + scheduled.title }),
  ])
  await click('改时间：' + scheduled.title)
  expect(within(screen.getByRole('dialog')).getByDisplayValue(scheduled.title)).toBeTruthy()
})

it.each(['tasks', 'goals'])('%s 通过排时间保存上海时间及关联编号，私人安排重叠时只提示忙碌', async path => {
  let saved: CreateBlock | undefined
  const { id, ref, title } = path === 'tasks' ? task : goal
  const slot = { start: date + 'T10:00:00+08:00', end: date + 'T11:00:00+08:00' }
  const busy = { id: crypto.randomUUID(), owner: other, ...slot, busyOnly: true, allDay: false }
  fake({
    'GET /api/tasks': () => list(task),
    'GET /api/goals': () => list({ ...goal, nextBlockAt: date + 'T13:00:00+08:00' }),
    'POST /api/blocks': body => {
      saved = CreateBlock.parse(body)
      return {
        id: crypto.randomUUID(), version: 1, createdAt: now, updatedAt: now, canEdit: true,
        owner: self, title: saved.title ?? title, ...slot, status: 'planned', visibility: 'managers',
        task: path === 'tasks' ? { id, ref, title } : null, goal: path === 'goals' ? { id, ref, title } : null,
        source: 'app', sync: 'pending', busyOnly: false, allDay: false, url: null, overlaps: [busy],
      }
    },
  }, '#' + path)
  render(<App />)
  await click('排时间：' + title)
  fireEvent.click(screen.getByRole('radio', { name: '别的时间' }))
  fill('哪天', date)
  fill('几点开始', '10:00')
  fireEvent.click(screen.getByRole('radio', { name: '1 小时' }))
  await click('排到今天 10:00–11:00')
  expect(await screen.findByText('已排到今天 10:00–11:00，和「忙碌」时间重叠')).toBeTruthy()
  expect(saved).toEqual({ ...slot, visibility: 'managers', ...path === 'tasks' ? { taskId: task.id } : { goalId: goal.id } })
})

it('勾掉的任务留在原位且可以取消完成，其他离开的行消失，换筛选后清除', async () => {
  let active = makeTask(2, { status: 'doing' })
  const third = makeTask(3)
  const changes: UpdateTask[] = []
  let removed = false
  const lookup = vi.fn(() => active)
  fake({
    'GET /api/tasks': () => list(task, ...active.status === 'done' ? [] : [active], ...removed ? [] : [third]),
    ['GET /api/tasks/' + third.id]: () => ({ ...third, status: 'cancelled' }),
    ['GET /api/tasks/' + active.id]: lookup,
    ['PATCH /api/tasks/' + active.id]: body => {
      const change = UpdateTask.parse(body)
      changes.push(change)
      return active = { ...active, status: change.status!, version: active.version + 1 }
    },
  }, '#tasks')
  render(<App />)
  const tick = async () => fireEvent.click(await screen.findByRole('checkbox', { name: '完成：' + active.title }))
  await tick()
  const reopen = await screen.findByRole('checkbox', { name: '取消完成：' + active.title })
  expect(lookup).toHaveBeenCalledOnce()
  expect(reopen.closest('li')!.classList.contains('done')).toBe(true)
  expect(rowNames()).toEqual([task.title, active.title, third.title])
  expect(screen.getByRole('heading', { name: '2 件任务在做' })).toBeTruthy()
  expect(screen.getByRole('heading', { name: '我负责的 2' })).toBeTruthy()
  fireEvent.click(reopen)
  await screen.findByRole('heading', { name: '3 件任务在做' })
  expect(changes).toEqual([{ version: 1, status: 'done' }, { version: 2, status: 'doing' }])
  removed = true
  await tick()
  await waitFor(() => expect(screen.queryByText(third.title)).toBeNull())
  expect(rowNames()).toEqual([task.title, active.title])
  await click('全部')
  await screen.findByText(task.title)
  expect(screen.queryByText(active.title)).toBeNull()
})

it('任务按完整清单计数，每次只多画一百件或剩余件数', async () => {
  const items = Array.from({ length: 101 }, (_, i) => makeTask(i + 1))
  fake({ 'GET /api/tasks': () => list(...items) }, '#tasks')
  render(<App />)
  await screen.findByRole('heading', { name: '101 件任务在做' })
  expect(screen.getByRole('heading', { name: '我负责的 101' })).toBeTruthy()
  expect(screen.getAllByRole('listitem')).toHaveLength(100)
  await click('再显示 1 件')
  expect(screen.getAllByRole('listitem')).toHaveLength(101)
  expect(screen.queryByRole('button', { name: /再显示/ })).toBeNull()
})

it.each(['tasks', 'goals'])('%s 恢复已放弃项，撤回使用返回的版本', async path => {
  const isTask = path === 'tasks'
  const id = isTask ? task.id : goal.id
  let item: Goal | Task = { ...(isTask ? task : goal), status: 'cancelled' }
  const changes: unknown[] = []
  fake({
    ['GET /api/' + path]: (_, url) => url.searchParams.get('status') === item.status ? list(item) : list(),
    ['PATCH /api/' + path + '/' + id]: body => {
      const change = (isTask ? UpdateTask : UpdateGoal).parse(body)
      changes.push(change)
      return item = { ...item, status: change.status!, version: item.version + 3 } as Goal | Task
    },
  }, '#' + path)
  render(<App />)
  if (isTask) await click('已放弃')
  else fireEvent.change(await screen.findByLabelText('目标状态'), { target: { value: 'cancelled' } })
  await screen.findByText(item.title)
  expect(screen.queryByRole('checkbox')).toBeNull()
  expect(screen.queryByLabelText(/计划什么时候做/)).toBeNull()
  await click('恢复：' + item.title)
  await waitFor(() => expect(screen.queryByText(item.title)).toBeNull())
  await click('撤回')
  await screen.findByText(item.title)
  expect(changes).toEqual([{ version: 1, status: isTask ? 'todo' : 'open' }, { version: 4, status: 'cancelled' }])
})

it('目标只分有内容的组，轻重缓急按约定排序，不能编辑时名称仍能查看', async () => {
  const later: Goal = { ...goal, id: crypto.randomUUID(), ref: 'G-2', title: '确定交付日期', owner: other,
    canEdit: false, quadrant: 'important_urgent', bucket: 'inbox', nextBlockAt: '2026-12-30T14:00:00+08:00' }
  fake({ 'GET /api/goals': () => list(later, { ...goal, visibility: 'private', nextBlockAt: date + 'T13:00:00+08:00' }) }, '#goals')
  render(<App />)
  await screen.findByRole('heading', { name: '1 个目标今天要推进' })
  const page = within(screen.getByLabelText('目标状态').closest('section')!)
  const groups = () => page.getAllByRole('heading', { level: 2 }).map(h => h.textContent)
  expect(groups()).toEqual(['今天 1', '收件箱 1'])
  expect(screen.getByText(/这些时间还没有目标/).textContent).toContain('明天、本周、下周、本月、下月、今年、长期。')
  const mine = within(screen.getByText(goal.title).closest('li')!)
  for (const text of ['已留今天 13:00', '仅自己可见', '任务 0/1', '排时间']) expect(mine.getByText(text)).toBeTruthy()
  const row = within(screen.getByText(later.title).closest('li')!)
  expect(row.getByText('已留 12 月 30 日 14:00')).toBeTruthy()
  expect(row.getByText('周航负责')).toBeTruthy()
  expect(row.queryByRole('checkbox')).toBeNull()
  expect(row.queryByRole('combobox')).toBeNull()
  expect(row.getByText('收件箱')).toBeTruthy()
  await click(later.title)
  const dialog = screen.getByRole('dialog', { name: later.title })
  expect(screen.queryByRole('button', { name: '保存目标' })).toBeNull()
  fireEvent.click(within(dialog.querySelector('footer')!).getByRole('button', { name: '关闭' }))
  await click('按轻重缓急')
  expect(groups()).toEqual(['重要且紧急 1', '重要不紧急 1'])
  expect(screen.queryByText(/这些时间还没有目标/)).toBeNull()
  const priorityRow = screen.getByText(goal.title).closest('li')!
  expect(priorityRow.draggable).toBe(false)
  expect(within(priorityRow).getByDisplayValue('今天')).toBeTruthy()
  expect(within(priorityRow).getAllByText('今天')).toHaveLength(1)
})

it('改计划时间时只锁定正在保存的那一个目标', async () => {
  const second = { ...goal, id: crypto.randomUUID(), ref: 'G-2', title: '试点验收' }
  let finish!: () => void
  fake({ 'GET /api/goals': () => list(goal, second),
    ['PATCH /api/goals/' + goal.id]: () => new Promise(resolve => { finish = () => resolve(failure()) }) }, '#goals')
  render(<App />)
  const [first, next] = await screen.findAllByLabelText<HTMLSelectElement>(/计划什么时候做/)
  fireEvent.change(first!, { target: { value: 'tomorrow' } })
  expect(first!.disabled).toBe(true)
  expect(next!.disabled).toBe(false)
  await act(async () => finish())
  expect(screen.getByRole('alert').textContent).toContain('请检查后重试')
  expect(first!.disabled).toBe(false)
  expect(first!.value).toBe('today')
})

it('完成后按编号查目标，保留勾选和原分组，未完成任务仍会提醒', async () => {
  let current = goal
  const lookup = vi.fn(() => ({ ...current, children: [], tasks: [task], blocks: [] }))
  fake({
    'GET /api/goals': () => current.status === 'open' ? list(current) : list(),
    ['GET /api/goals/' + goal.id]: lookup,
    ['PATCH /api/goals/' + goal.id]: body => {
      const change = UpdateGoal.parse(body)
      return current = { ...goal, status: change.status!, version: current.version + 1 }
    },
  }, '#goals')
  render(<App />)
  fireEvent.click(await screen.findByRole('checkbox'))
  await screen.findByRole('checkbox', { name: '取消完成目标：' + goal.title, checked: true })
  expect(lookup).toHaveBeenCalledOnce()
  expect(screen.getByText(/还有 1 件任务没做完/)).toBeTruthy()
  expect(screen.getByRole('heading', { name: '没有进行中的目标' })).toBeTruthy()
  expect(screen.getByRole('heading', { name: '今天 0' })).toBeTruthy()
  fireEvent.click(screen.getByRole('checkbox'))
  await screen.findByRole('heading', { name: '1 个目标今天要推进' })
})

it('同事的目标和任务只显示可见内容和可用的勾选，空清单不评价同事', async () => {
  let empty = false
  fake({
    'GET /api/goals': () => empty ? list() : list({ ...goal, owner: other }),
    'GET /api/tasks': () => empty ? list() : list({ ...task, assignee: other, canEdit: false }),
  })
  render(<Account.Provider value={me}><Goals owner={other.id} /><Tasks assignee={other.id} /></Account.Provider>)
  await screen.findByText(goal.title)
  await screen.findByText(task.title)
  expect(screen.getAllByRole('heading', { level: 2 }).map(h => h.textContent)).toEqual(['目标 1', '任务 1'])
  expect(screen.queryByRole('heading', { level: 1 })).toBeNull()
  expect(screen.queryByRole('navigation')).toBeNull()
  expect(screen.queryByRole('button', { name: /排时间|改时间|全部|按时间/ })).toBeNull()
  expect(screen.queryAllByText('周航负责')).toHaveLength(0)
  expect(screen.getAllByRole('checkbox')).toHaveLength(1)
  await click(task.title)
  const dialog = screen.getByRole('dialog', { name: task.title })
  expect(screen.queryByRole('button', { name: '保存任务' })).toBeNull()
  fireEvent.click(within(dialog.querySelector('footer')!).getByRole('button', { name: '关闭' }))
  empty = true
  await act(async () => refresh())
  for (const name of ['任务', '目标']) {
    expect(screen.getByText('没有你能看到的没做完的' + name)).toBeTruthy()
    expect(screen.getByRole('heading', { name }).parentElement!.textContent).not.toContain('0')
  }
  expect(screen.getAllByText('只列出你有权限看到的内容。')).toHaveLength(2)
})

it('同事的目标不能拖动，改计划时间后焦点回到原下拉框', async () => {
  let current = { ...goal, owner: other }
  fake({
    'GET /api/goals': () => list(current),
    ['PATCH /api/goals/' + goal.id]: () => current = { ...current, bucket: 'tomorrow', version: 2 },
  })
  render(<Account.Provider value={me}><Goals owner={other.id} /></Account.Provider>)
  const select = await screen.findByRole('combobox')
  expect(select.closest('li')!.draggable).toBe(false)
  select.focus()
  fireEvent.change(select, { target: { value: 'tomorrow' } })
  select.blur()
  const moved = await screen.findByDisplayValue('明天')
  expect(document.activeElement).toBe(moved)
})

it('130 个目标按时间看，首屏就列出所有有目标的组和完整计数，再显示后没有遗漏', async () => {
  const items = Array.from({ length: 130 }, (_, i): Goal => ({
    ...goal, id: crypto.randomUUID(), ref: 'G-' + (i + 1), title: '目标 ' + (i + 1),
    bucket: i < 110 ? 'today' : i < 129 ? 'next_week' : 'inbox',
  }))
  const next = items[110]!
  let done = false
  const saved = { ...next, status: 'done', version: 2, doneAt: now }
  let finish!: () => void
  fake({
    'GET /api/goals': () => list(...items.filter(g => !done || g !== next)),
    ['PATCH /api/goals/' + next.id]: () => { done = true; return saved },
    ['GET /api/goals/' + next.id]: () => new Promise(resolve => {
      finish = () => resolve({ ...saved, children: [], tasks: [], blocks: [] })
    }),
  }, '#goals')
  render(<Account value={me}><Goals /></Account>)
  await screen.findByRole('heading', { name: '110 个目标今天要推进' })
  const groups = () => screen.getAllByRole('heading', { level: 2 }).map(h => h.textContent)
  expect(groups()).toEqual(['今天 110', '下周 19', '收件箱 1'])
  expect(screen.getByText(/这些时间还没有目标/).textContent).toContain('明天、本周、本月、下月、今年、长期。')
  expect(screen.getByText('目标 111')).toBeTruthy()
  expect(screen.getByText('目标 130')).toBeTruthy()
  expect(screen.getAllByRole('listitem')).toHaveLength(100)
  expect(screen.getByText('再显示 30 件')).toBeTruthy()
  const check = screen.getByLabelText('完成目标：目标 111')
  await act(async () => fireEvent.click(check))
  expect(groups()).toEqual(['今天 110', '下周 18', '收件箱 1'])
  expect(screen.getByText('目标 112')).toBeTruthy()
  await act(async () => finish())
  expect(screen.getByLabelText('取消完成目标：目标 111')).toBe(check)
  expect(screen.getByText('目标 112')).toBeTruthy()
  expect(screen.getAllByRole('listitem')).toHaveLength(101)
  await click('再显示 29 件')
  expect(groups()).toEqual(['今天 110', '下周 18', '收件箱 1'])
  expect(screen.getAllByText(/^目标 \d+$/).map(row => row.textContent)).toEqual(items.map(g => g.title))
  expect(screen.queryByRole('button', { name: /再显示/ })).toBeNull()
})

it('改到一百件以外的组，仍然显示该目标，焦点跟着过去', async () => {
  let current = goal
  const others = Array.from({ length: 100 }, (_, i) => ({
    ...goal, id: crypto.randomUUID(), title: '其他目标 ' + i, ref: 'G-' + (i + 2), canEdit: false,
  }))
  fake({
    'GET /api/goals': () => list(current, ...others),
    ['PATCH /api/goals/' + goal.id]: () => current = { ...goal, bucket: 'inbox', version: 2 },
  }, '#goals')
  render(<App />)
  const select = await screen.findByLabelText('「渠道合作签约」计划什么时候做')
  expect(screen.getByRole('heading', { level: 2, name: '今天 101' })).toBeTruthy()
  select.focus()
  fireEvent.change(select, { target: { value: 'inbox' } })
  await screen.findByRole('heading', { level: 1, name: '100 个目标今天要推进' })
  expect(screen.getAllByRole('listitem')).toHaveLength(100)
  expect(document.activeElement).toBe(screen.getByLabelText('「渠道合作签约」计划什么时候做'))
  expect(screen.getByRole('heading', { level: 2, name: '收件箱 1' })).toBeTruthy()
  await click('再显示 1 件')
  expect(screen.getAllByRole('listitem')).toHaveLength(101)
})

it('已确认完成的任务在临时读取失败后仍可见，失去权限后立即移除', async () => {
  const lookup = vi.fn().mockReturnValueOnce({ ...task, version: 2, status: 'done', doneAt: now })
    .mockImplementationOnce(failure)
    .mockReturnValueOnce(Response.json({ error: { code: 'forbidden', message: '无法查看' } }, { status: 403 }))
  fake({
    'GET /api/tasks': vi.fn().mockReturnValueOnce(list(task)).mockReturnValue(list()),
    ['GET /api/tasks/' + task.id]: lookup,
  }, '#tasks')
  render(<App />)
  await screen.findByText(task.title)
  await act(async () => refresh())
  expect(screen.getByRole('checkbox', { checked: true })).toBeTruthy()
  await act(async () => refresh())
  expect(screen.getByRole('checkbox', { checked: true })).toBeTruthy()
  await act(async () => refresh())
  expect(screen.queryByText(task.title)).toBeNull()
})

it('离开已放弃后，默认回到没做完的任务', async () => {
  fake({}, '#tasks')
  render(<App />)
  fireEvent.change(await screen.findByLabelText('任务状态'), { target: { value: 'done' } })
  await click('已放弃')
  await screen.findByText('没有放弃的任务')
  await click('我负责的')
  expect(screen.getByLabelText<HTMLSelectElement>('任务状态').value).toBe('open')
  await screen.findByText('没有你负责的任务')
})

it('编辑时刷新把目标移到别组，关闭表单后才换组', async () => {
  let item = goal
  fake({ 'GET /api/goals': () => list(item) }, '#goals')
  render(<App />)
  await click(goal.title)
  fill('目标名称', '还没写完的内容')
  item = { ...goal, bucket: 'next_month', version: 2 }
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(screen.getByDisplayValue('还没写完的内容')).toBeTruthy()
  await click('关闭')
  await click('放弃修改')
  await screen.findByRole('heading', { name: '下月 1' })
})

it('改计划时间遇到冲突，使用较新版本覆盖，撤回时回到同事最后一次选的时间', async () => {
  let item = goal
  const changes: UpdateGoal[] = []
  fake({
    'GET /api/goals': () => list(item),
    ['PATCH /api/goals/' + goal.id]: body => {
      const change = UpdateGoal.parse(body)
      changes.push(change)
      if (change.version === 1) {
        item = { ...goal, version: 2, bucket: 'tomorrow' }
        return Response.json({ error: { message: '版本已更新', code: 'conflict', current: item } }, { status: 409 })
      }
      return item = { ...item, bucket: change.bucket!, version: item.version + 1 }
    },
  }, '#goals')
  render(<App />)
  fireEvent.change(await screen.findByLabelText(/计划什么时候做/), { target: { value: 'next_week' } })
  await click('保留我的')
  await screen.findByRole('heading', { name: '下周 1' })
  await click('撤回')
  await screen.findByRole('heading', { name: '明天 1' })
  expect(changes).toEqual([
    { version: 1, bucket: 'next_week' }, { version: 2, bucket: 'next_week' }, { version: 3, bucket: 'tomorrow' },
  ])
})

it('保存期间勾选框保持焦点，若失焦则确认完成后回到原勾选框', async () => {
  let finish!: () => void
  const done: Task = { ...task, status: 'done', version: 2, doneAt: now }
  fake({
    'GET /api/tasks': vi.fn().mockReturnValueOnce(list(task)).mockReturnValue(list()),
    ['GET /api/tasks/' + task.id]: () => done,
    ['PATCH /api/tasks/' + task.id]: () => new Promise(resolve => { finish = () => resolve(done) }),
  }, '#tasks')
  render(<App />)
  const check = await screen.findByRole('checkbox')
  check.focus()
  fireEvent.click(check)
  expect(check.matches(':disabled')).toBe(false)
  expect(check.getAttribute('aria-disabled')).toBe('true')
  expect(document.activeElement).toBe(check)
  check.blur()
  await act(async () => finish())
  expect(document.activeElement).toBe(screen.getByRole('checkbox', { checked: true }))
})
