import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { GoalDetail, Objective, Task } from '@ospa/contract'
import { App } from './App'
import { fake, list, now, self } from './fake'
import { Find } from './Find'
import { Record } from './Record'

afterEach(() => {
  history.replaceState(null, '', '#today')
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const base = {
  version: 1, createdAt: now, updatedAt: now, canEdit: true,
  note: '', parent: null, visibility: 'managers',
} as const
const work = { ...base, doneAt: null, dueDate: null, project: null, keyResult: null, nextBlockAt: null }
const task: Task = {
  ...work, id: crypto.randomUUID(), ref: 'T-3', title: '准备清单', status: 'todo',
  creator: self, assignee: self, subtasks: { done: 0, total: 0 }, goal: null,
}
const goal: GoalDetail = {
  ...work, id: crypto.randomUUID(), ref: 'G-2', title: '安排试点', owner: self, bucket: 'today',
  importance: 50, urgency: 35, tier: 'P1', quadrant: 'important_not_urgent', score: 62,
  status: 'open', children: [], tasks: [task], blocks: [],
}
const objective: Objective = {
  ...base, id: crypto.randomUUID(), ref: 'O-1', title: '完善流程', owner: self, period: '2026Q4',
  status: 'active', progress: null, keyResults: [],
}
const matches = list(...[task, goal, { id: crypto.randomUUID(), ref: 'P-1', title: '首个项目' }, objective]
  .map(({ id, ref, title }) => ({ id, ref, title })))

function openFind(search: () => unknown) {
  fake({ 'GET /api/search': search })
  vi.useFakeTimers()
  const { unmount } = render(<Find close={() => unmount()} />)
  return screen.getByRole('searchbox', { name: '查找任务、目标、项目' })
}

async function back() {
  await act(async () => {
    const popped = new Promise(resolve => window.addEventListener('popstate', resolve, { once: true }))
    history.back()
    await popped
  })
}

async function advance(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}

it('查找聚焦输入框，拼字时不请求，最后一次输入满 250 毫秒才查找，退出不询问放弃修改', async () => {
  const search = vi.fn(() => matches)
  const field = openFind(search)
  expect(document.activeElement).toBe(field)
  const panel = within(screen.getByRole('dialog', { name: '查找' }))
  expect(panel.getByText(/任务、目标、项目/)).toBeTruthy()
  fireEvent.change(field, { target: { value: '准备' } })
  await advance(200)
  fireEvent.compositionStart(field)
  fireEvent.change(field, { target: { value: '准备qing' } })
  await advance(300)
  fireEvent.compositionEnd(field, { target: { value: '准备清' } })
  await advance(200)
  fireEvent.change(field, { target: { value: '准备清单' } })
  await advance(249)
  expect(search).not.toHaveBeenCalled()
  await advance(1)
  expect(search).toHaveBeenCalledOnce()
  expect(panel.getAllByRole('link').map(link => [link.textContent, link.getAttribute('href')])).toEqual([
    [expect.stringMatching(/准备清单.*任务/), '#tasks/T-3'],
    [expect.stringMatching(/安排试点.*目标/), '#goals/G-2'],
    [expect.stringMatching(/首个项目.*项目/), '#projects/P-1'],
    [expect.stringMatching(/完善流程.*OKR/), '#okr/O-1'],
  ])
  fireEvent.keyDown(field, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('查找只读第一页，有下一页时提示显示的条数和缩小范围的方法', async () => {
  const search = vi.fn().mockReturnValueOnce({ ...matches, nextCursor: 'next' }).mockReturnValue(list())
  const field = openFind(search)
  fireEvent.change(field, { target: { value: '试' } })
  await advance(250)
  expect(search).toHaveBeenCalledOnce()
  expect(screen.getAllByRole('link')).toHaveLength(matches.items.length)
  expect(screen.getByRole('status').textContent).toBe('先显示前 4 条，写得更完整可以缩小范围')
})

it('完整的查找结果和没有找到都通过状态区播报', async () => {
  const field = openFind(vi.fn().mockReturnValueOnce(matches).mockReturnValue(list()))
  fireEvent.change(field, { target: { value: '试' } })
  await advance(250)
  expect(screen.getByRole('status').textContent).toBe('找到 4 条')
  fireEvent.change(field, { target: { value: '测试内容' } })
  await advance(250)
  expect(screen.getByRole('status').textContent).toContain('没有找到「测试内容」')
})

it('先发后到的结果不能盖住新结果，清空输入后不再查找', async () => {
  let finish!: (value: unknown) => void
  const search = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    .mockResolvedValueOnce(list())
  const field = openFind(search)
  fireEvent.change(field, { target: { value: '清单' } })
  await advance(250)
  fireEvent.change(field, { target: { value: '清单二' } })
  await advance(250)
  await act(async () => finish(matches))
  expect(screen.queryByText(task.title)).toBeNull()
  expect(screen.getByText('没有找到「清单二」')).toBeTruthy()
  expect(screen.getByText(/你没有权限看的内容不会出现在这里。/)).toBeTruthy()
  fireEvent.change(field, { target: { value: ' ' } })
  await advance(250)
  expect(search).toHaveBeenCalledTimes(2)
  expect(screen.queryByText(/没有找到/)).toBeNull()
})

it('查找失败可以原样重新读取', async () => {
  const search = vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValueOnce(matches)
  const field = openFind(search)
  fireEvent.change(field, { target: { value: '清单' } })
  await advance(250)
  expect(screen.getByRole('alert').textContent).toContain('没有读到查找结果')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重新读取' })) })
  expect(screen.getByRole('link', { name: /准备清单/ })).toBeTruthy()
  expect(search.mock.calls.map(([, url]) => url.searchParams.get('q'))).toEqual(['清单', '清单'])
})

it('按 Chrome 的监听顺序从任务后退，继续编辑保留草稿，放弃后才回到团队', async () => {
  // Chrome dispatches hashchange on window in registration order, even for capture listeners.
  const add = window.addEventListener.bind(window)
  const remove = window.removeEventListener.bind(window)
  vi.spyOn(window, 'addEventListener').mockImplementation((type, listener, options) =>
    add(type, listener, type === 'hashchange' ? false : options))
  vi.spyOn(window, 'removeEventListener').mockImplementation((type, listener, options) =>
    remove(type, listener, type === 'hashchange' ? false : options))
  fake({ 'GET /api/tasks/T-1': () => ({ ...task, ref: 'T-1' }) }, '#team')
  render(<App />)
  await screen.findByRole('link', { name: '团队', current: 'page' })
  location.hash = '#tasks/T-1'
  const title = await screen.findByDisplayValue(task.title)
  // A small editor releases the loading panel's entry asynchronously. A side editor keeps it.
  if (!title.closest('dialog.side')) await waitFor(() => expect(history.state?.ospaPanel).toBeUndefined())
  fireEvent.change(title, { target: { value: '保留我的草稿' } })
  await back()
  const question = screen.getByRole('dialog', { name: '放弃修改？' })
  expect(location.hash).toBe('#tasks/T-1')
  fireEvent.click(within(question).getByRole('button', { name: '继续编辑' }))
  expect(screen.getByDisplayValue('保留我的草稿')).toBe(title)
  expect(location.hash).toBe('#tasks/T-1')
  location.hash = '#team'
  fireEvent.click(await screen.findByRole('button', { name: '放弃修改' }))
  await screen.findByRole('link', { name: '团队', current: 'page' })
  expect(location.hash).toBe('#team')
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('点查找结果打开任务页上的编辑器，关闭后返回不再打开这条任务', async () => {
  let finish!: () => void
  fake({
    'GET /api/search': () => matches,
    'GET /api/tasks/T-3': () => new Promise(resolve => { finish = () => resolve(task) }),
  }, '#more')
  render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: '查找任务、目标、项目' }))
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '清单' } })
  fireEvent.click(await screen.findByRole('link', { name: /准备清单/ }))
  await screen.findByRole('dialog', { name: '任务' })
  const length = history.length
  await act(async () => finish())
  expect(await screen.findByDisplayValue(task.title)).toBeTruthy()
  expect(history.length).toBe(length)
  expect(location.hash).toBe('#tasks/T-3')
  expect(document.title).toBe('任务 · Osborn PA 团队版')
  fireEvent.click(screen.getByRole('button', { name: '关闭' }))
  await waitFor(() => expect(location.hash).toBe('#tasks'))
  expect(screen.queryByRole('dialog')).toBeNull()
  await back()
  expect(location.hash).toBe('#more')
  await screen.findByRole('link', { name: '更多', current: 'page' })
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('点开当前项目时地址不变，也要收起查找', async () => {
  fake({ 'GET /api/search': () => matches }, '#projects/P-1')
  render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: '查找任务、目标、项目' }))
  const panel = within(screen.getByRole('dialog', { name: '查找' }))
  fireEvent.change(panel.getByRole('searchbox'), { target: { value: '首个' } })
  fireEvent.click(await panel.findByRole('link', { name: /首个项目/ }))
  await waitFor(() => expect(history.state).toBeNull())
  expect(screen.queryByRole('dialog', { name: '查找' })).toBeNull()
  expect(location.hash).toBe('#projects/P-1')
})

it('通过 UUID 打开目标，保存后回到列表，不触发放弃修改提示', async () => {
  const { children, tasks, blocks, ...saved } = goal
  fake({
    ['GET /api/goals/' + goal.id]: () => goal,
    ['PATCH /api/goals/' + goal.id]: () => ({ ...saved, tasks: { done: 0, total: 1 }, title: '确认试点' }),
  }, '#goals/' + goal.id)
  render(<App />)
  fireEvent.change(await screen.findByDisplayValue(goal.title), { target: { value: '确认试点' } })
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^保存/ }))
  await waitFor(() => expect(location.hash).toBe('#goals'))
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('任务还在读取时关闭侧栏，回到列表，迟到的结果不会再打开编辑器', async () => {
  let finish!: () => void
  fake({ 'GET /api/tasks/T-3': () => new Promise(resolve => { finish = () => resolve(task) }) }, '#team')
  history.pushState(null, '', '#tasks/T-3')
  render(<App />)
  const panel = await screen.findByRole('dialog', { name: '任务' })
  expect(panel.classList.contains('side')).toBe(true)
  fireEvent.click(within(panel).getByRole('button', { name: '关闭' }))
  await waitFor(() => expect(location.hash).toBe('#tasks'))
  await act(async () => finish())
  expect(screen.queryByRole('dialog')).toBeNull()
  await back()
  expect(location.hash).toBe('#team')
})

it.each([
  ['goals', 'G-2', '目标', 'GET /api/goals/G-2'],
  ['okr', 'O-1', 'OKR', 'GET /api/objectives'],
] as const)('%s 在同一个侧栏里显示读取中和失败状态', async (page, id, name, route) => {
  fake({ [route]: () => Promise.reject(new Error()) }, '#' + page + '/' + id)
  render(<Record page={page} id={id} />)
  const panel = screen.getByRole('dialog', { name })
  expect(panel.classList.contains('side')).toBe(true)
  expect(within(panel).getByRole('status').textContent).toContain('正在读取')
  expect((await within(panel).findByRole('alert')).textContent).toContain('没有读到')
})

it('小写编号也能打开任务，暂时读取失败时保留原地址供重试', async () => {
  const read = vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValueOnce(task)
  fake({ 'GET /api/tasks/t-3': read }, '#tasks/t-3')
  render(<App />)
  const retry = await screen.findByRole('button', { name: '重新读取' })
  expect(screen.getByRole('dialog', { name: '任务' }).classList.contains('side')).toBe(true)
  fireEvent.click(retry)
  expect(await screen.findByDisplayValue(task.title)).toBeTruthy()
  expect(location.hash).toBe('#tasks/t-3')
  expect(read).toHaveBeenCalledTimes(2)
})

it('有编辑权限时打开已有 OKR 的表单', async () => {
  fake({ 'GET /api/objectives': () => list(objective) }, '#okr/O-1')
  render(<App />)
  expect(await screen.findByDisplayValue(objective.title)).toBeTruthy()
})

it.each(['o-1', objective.id])('用编号或 UUID %s 查所有人的跨周期 OKR，不能编辑时仅展示详情', async id => {
  fake({
    'GET /api/objectives': (_, url) => url.searchParams.get('owner') === 'all' && !url.searchParams.has('period')
      ? list({ ...objective, canEdit: false }) : list(),
  }, '#more')
  history.pushState(null, '', '#okr/' + id)
  render(<Record page="okr" id={id} />)
  const panel = within(await screen.findByRole('dialog', { name: objective.title }))
  expect(panel.queryByRole('button', { name: '保存 OKR' })).toBeNull()
  expect(panel.getByText(/2026 Q4/)).toBeTruthy()
  expect(panel.getByText(/没有记录/)).toBeTruthy()
  fireEvent.click(panel.getByRole('button', { name: '关闭' }))
  await waitFor(() => expect(location.hash).toBe('#okr'))
  await back()
  expect(location.hash).toBe('#more')
})

it('只读 OKR 按周期显示各项关键结果的进度和信心', async () => {
  const result = {
    version: 1, createdAt: now, updatedAt: now, canEdit: false, owner: self, objectiveId: objective.id,
    startValue: 0, targetValue: 1, currentValue: 0, unit: '', dueDate: null, lastCheckinAt: null,
    tasks: { done: 0, total: 0 },
  }
  const keyResults: Objective['keyResults'] = [
    { ...result, id: crypto.randomUUID(), ref: 'K-1', title: '通过率', metric: 'number', progress: 0.426, confidence: 'at_risk' },
    { ...result, id: crypto.randomUUID(), ref: 'K-2', title: '完成试点', metric: 'done', progress: 1, confidence: 'on_track' },
    { ...result, id: crypto.randomUUID(), ref: 'K-3', title: '完成复盘', metric: 'done', progress: 0, confidence: 'off_track' },
    { ...result, id: crypto.randomUUID(), ref: 'K-4', title: '整理清单', metric: 'tasks', progress: 0, confidence: 'on_track' },
  ]
  fake({ 'GET /api/objectives': () => list({ ...objective, canEdit: false, period: '2027', keyResults, progress: 0.357 }) }, '#okr/O-1')
  render(<Record page="okr" id="O-1" />)
  const panel = within(await screen.findByRole('dialog', { name: objective.title }))
  expect(panel.getByText(/2027 全年/)).toBeTruthy()
  const results = within(panel.getByRole('list', { name: '关键结果' }))
  expect(results.getAllByRole('listitem').map(li => li.textContent)).toEqual([
    '通过率43% · 有风险', '完成试点已完成 · 正常', '完成复盘未完成 · 已偏离', '整理清单0% · 正常',
  ])
})

it('手机直接打开只读 OKR，后退一次关侧栏并回列表，第二次离开列表', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  fake({ 'GET /api/objectives': () => list({ ...objective, canEdit: false }) }, '#more')
  history.pushState(null, '', '#okr/o-1')
  render(<App />)
  const panel = await screen.findByRole('dialog', { name: objective.title })
  const heading = within(panel).getByRole('heading', { name: objective.title })
  expect(document.activeElement).toBe(heading)
  fireEvent.keyDown(heading, { key: 'Tab' })
  expect(within(panel).getByRole('button', { name: '返回' })).toBe(document.activeElement)
  await back()
  expect(location.hash).toBe('#okr')
  expect(screen.queryByRole('dialog')).toBeNull()
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('main')))
  await back()
  expect(location.hash).toBe('#more')
})

it.each(['#tasks/T-9', '#goals/G-9', '#okr/O-9'])('未找到或无权限时显示同一提示 %s', async path => {
  fake({
    'GET /api/tasks/T-9': () => Response.json({ error: { code: 'forbidden', message: '无权限' } }, { status: 403 }),
    'GET /api/goals/G-9': () => Response.json({ error: { code: 'not_found', message: '不存在' } }, { status: 404 }),
  }, path)
  render(<App />)
  const dialog = await screen.findByRole('dialog', { name: '没有找到这条内容' })
  expect(dialog.classList.contains('side')).toBe(false)
  expect(dialog.textContent).toContain('可能已经删除，或者你没有权限查看。')
  fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }))
  await waitFor(() => expect(location.hash).toBe(path.split('/')[0]))
})
