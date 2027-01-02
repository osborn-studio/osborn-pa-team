import { StrictMode, type ReactNode } from 'react'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Block, Goal, Link, Task } from '@ospa/contract'
import * as api from './api'
import { DoneCheck, isDone, useDone, useLinked, useStatus } from './done'
import { fake, list, me, now, other, self } from './fake'
import { Account, Notify, useNotice } from './ui'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const common = { version: 3, createdAt: now, updatedAt: now, canEdit: true, visibility: 'managers' } as const
const work = {
  ...common, note: '', dueDate: null, doneAt: null, nextBlockAt: null, parent: null, project: null, keyResult: null,
}
const task: Task = {
  ...work, id: crypto.randomUUID(), ref: 'T-1', title: '核对报价', assignee: self, creator: other,
  status: 'doing', goal: null, subtasks: { done: 0, total: 0 },
}
const goal: Goal = {
  ...work, id: crypto.randomUUID(), ref: 'G-1', title: '签订合同', owner: self, bucket: 'today', status: 'open',
  importance: 50, urgency: 50, score: 50, quadrant: 'important_urgent', tier: 'P0', tasks: { done: 1, total: 3 },
}
const block: Block = {
  ...common, id: crypto.randomUUID(), title: '审阅合同', owner: self, busyOnly: false, source: 'app',
  start: now, end: '2026-12-23T10:00:00+08:00', allDay: false, url: null, sync: 'none',
  task: null, goal: null, status: 'planned',
}
const link = ({ id, ref, title }: Link) => ({ id, ref, title })
const linked = { ...block, title: null, task: link(task) }
const taskPath = '/api/tasks/' + task.id
const goalPath = '/api/goals/' + goal.id
const blockPath = '/api/blocks/' + block.id
const forbidden = () => Response.json({ error: { code: 'forbidden', message: '没有权限' } }, { status: 403 })

function Page({ children }: { children: ReactNode }) {
  const { notify, toast } = useNotice()
  return <Account value={me}><Notify value={notify}>{children}{toast}</Notify></Account>
}

it('安排本身或任一关联记录已完成都算完成，未知不算完成', () => {
  const both = { ...linked, goal: link(goal) }
  const done = { ...task, status: 'done' } as const
  expect(isDone(both, {})).toBe(false)
  expect(isDone({ ...both, status: 'done' }, {})).toBe(true)
  expect(isDone(both, { [task.id]: done })).toBe(true)
  expect(isDone(both, { [goal.id]: { ...goal, status: 'done' } })).toBe(true)
  expect(isDone(done, {})).toBe(true)
  expect(isDone(goal, {})).toBe(false)
})

it('只补读我的应用安排中缺少的关联项，每个读一次，最多同时读六个', async () => {
  const records = Array.from({ length: 8 }, () => ({ ...task, id: crypto.randomUUID() }))
  let resume!: () => void
  const gate = new Promise<void>(resolve => { resume = resolve })
  const fetcher = fake(Object.fromEntries(records.map(item => [
    'GET /api/tasks/' + item.id, async () => { await gate; return item },
  ])))
  const blocks: Block[] = [
    ...records.map(item => ({ ...block, task: link(item) })),
    { ...block, task: link(records[0]!), goal: link(goal) },
    { ...linked, owner: other }, { ...linked, source: 'feishu', canEdit: false },
    { ...linked, source: 'google', canEdit: false },
  ]
  const { result, rerender } = renderHook(() => useLinked([...blocks], [goal]), {
    wrapper: ({ children }) => <StrictMode><Page>{children}</Page></StrictMode>,
  })
  expect(result.current[goal.id]).toEqual(goal)
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(6))
  resume()
  await waitFor(() => expect(records.map(item => result.current[item.id])).toEqual(records))
  rerender()
  expect(fetcher).toHaveBeenCalledTimes(8)
})

it('目标详情按非取消任务计数，刷新期间及临时失败时保留旧值，权限收回后清空', async () => {
  let resume!: () => void
  const gate = new Promise<void>(resolve => { resume = resolve })
  const read = vi.fn().mockResolvedValueOnce({
    ...goal, status: 'done', children: [], blocks: [], tasks: [task, { ...task, status: 'done' }, { ...task, status: 'cancelled' }],
  }).mockRejectedValueOnce(new Error('读取失败')).mockImplementationOnce(async () => { await gate; return forbidden() })
  fake({ ['GET ' + goalPath]: read })
  const both = { ...linked, goal: link(goal) }
  const { result } = renderHook(() => useLinked([both], [task]), { wrapper: Page })
  await waitFor(() => expect(result.current[goal.id]).toEqual({ ...goal, status: 'done', tasks: { total: 2, done: 1 } }))
  await act(async () => api.refresh())
  expect(isDone(both, result.current)).toBe(true)
  act(api.refresh)
  await waitFor(() => expect(read).toHaveBeenCalledTimes(3))
  expect(isDone(both, result.current)).toBe(true)
  resume()
  await waitFor(() => expect(result.current[goal.id]).toBeUndefined())
  expect(isDone(both, result.current)).toBe(false)
})

it('单项慢读不阻塞其他结果，刷新后忽略晚到的旧响应', async () => {
  let finish!: () => void
  const gate = new Promise<void>(resolve => { finish = resolve })
  const read = vi.fn().mockImplementationOnce(async () => { await gate; return task })
    .mockResolvedValueOnce({ ...task, status: 'done' })
  fake({
    ['GET ' + taskPath]: read,
    ['GET ' + goalPath]: () => ({ ...goal, tasks: [], children: [], blocks: [] }),
  })
  const { result } = renderHook(() => useLinked([{ ...linked, goal: link(goal) }]), { wrapper: Page })
  await waitFor(() => expect(result.current[goal.id]?.status).toBe('open'))
  expect(result.current[task.id]).toBeUndefined()
  act(api.refresh)
  await waitFor(() => expect(result.current[task.id]?.status).toBe('done'))
  await act(async () => finish())
  expect(result.current[task.id]?.status).toBe('done')
})

it('已完成任务离开待办清单时，补读期间保留刚完成的版本', async () => {
  let finish!: () => void
  const gate = new Promise<void>(resolve => { finish = resolve })
  const done = { ...task, status: 'done', version: 6 } as const
  fake({ ['GET ' + taskPath]: async () => { await gate; return { ...done, version: 7 } } })
  const { result, rerender } = renderHook((known: Task[]) => useLinked([linked], known),
    { initialProps: [task], wrapper: Page })
  rerender([done])
  rerender([])
  expect(result.current[task.id]).toEqual(done)
  finish()
  await waitFor(() => expect(result.current[task.id]?.version).toBe(7))
})

it('只读、外部日程、忙碌和已放弃的记录不提供完成操作', () => {
  const hidden: Block = { id: block.id, owner: other, busyOnly: true, start: now, end: block.end, allDay: false }
  render(<Page>
    <DoneCheck target={{ ...task, canEdit: false }} />
    <DoneCheck target={{ ...goal, canEdit: false }} />
    <DoneCheck target={{ ...block, canEdit: false }} />
    <DoneCheck target={{ ...block, source: 'feishu' }} />
    <DoneCheck target={{ ...block, source: 'google' }} />
    <DoneCheck target={hidden} />
    <DoneCheck target={{ ...task, status: 'cancelled' }} />
  </Page>)
  expect(screen.queryByRole('checkbox')).toBeNull()
})

function trackWrites(path: string, record: Task | Goal | Block) {
  const writes: unknown[] = []
  const response = 'busyOnly' in record ? { ...record, overlaps: [] } : record
  const fetcher = fake({
    ['PATCH ' + path]: body => {
      writes.push(body)
      return { ...response, ...(body as object), version: 10 + writes.length }
    },
  })
  return { writes, fetcher }
}

async function click(name: string) {
  await act(async () => fireEvent.click(screen.getByRole('button', { name })))
}

it.each([
  [task, taskPath, '完成：核对报价', '「核对报价」已完成', 'done'],
  [goal, goalPath, '完成目标：签订合同', '目标「签订合同」已完成，还有 2 件任务没做完', 'done'],
  [block, blockPath, '完成安排：审阅合同', '「审阅合同」已完成', 'done'],
  [{ ...task, status: 'done' }, taskPath, '取消完成：核对报价', '已改回没完成', 'todo'],
  [{ ...goal, status: 'done' }, goalPath, '取消完成目标：签订合同', '已改回没完成', 'open'],
  [{ ...block, status: 'done' }, blockPath, '取消完成安排：审阅合同', '已改回没完成', 'planned'],
] as const)('$2 切换完成状态后用返回版本撤回', async (target, path, name, notice, status) => {
  const { writes, fetcher } = trackWrites(path, target)
  render(<Page><DoneCheck target={target} /></Page>)
  const check = screen.getByRole('checkbox', { name }) as HTMLInputElement
  expect(check.type).toBe('checkbox')
  expect(check.checked).toBe(target.status === 'done')
  fireEvent.click(check)
  expect(check.checked).toBe(status === 'done')
  expect(check.disabled).toBe(false)
  expect(check.getAttribute('aria-disabled')).toBe('true')
  await screen.findByText(notice)
  expect(check.checked).toBe(status === 'done')
  expect(check.getAttribute('aria-disabled')).toBe('true')
  await click('撤回')
  expect(fetcher).toHaveBeenCalledTimes(2)
  expect(writes).toEqual([{ status, version: 3 }, { status: target.status, version: 11 }])
  expect(screen.getByText('已撤回')).toBeTruthy()
})

function TaskCheck({ scheduled = false }) {
  const { data, error } = api.useLoad('GET /api/tasks')
  const item = data?.items[0]
  return <>{error}{item && (scheduled
    ? <DoneCheck target={linked} lookup={{ [item.id]: item }} />
    : <DoneCheck target={item} />)}</>
}

it.each([false, true])('保存后等任务刷新才可再次勾选，撤回后恢复原状（从安排操作 %s）', async scheduled => {
  const done = { ...task, status: 'done', version: 4 }
  const restored = { ...task, version: 5 }
  let finish!: () => void
  const gate = new Promise<void>(resolve => { finish = resolve })
  const read = vi.fn().mockReturnValueOnce(list(task)).mockImplementationOnce(async () => {
    await gate
    return list(done)
  }).mockReturnValue(list(restored))
  const write = vi.fn().mockReturnValueOnce(done).mockReturnValueOnce(restored)
  fake({ 'GET /api/tasks': read, ['PATCH ' + taskPath]: write })
  render(<Page><TaskCheck scheduled={scheduled} /></Page>)
  const check = await screen.findByRole<HTMLInputElement>('checkbox')
  check.focus()
  fireEvent.click(check)
  await screen.findByText('「核对报价」已完成')
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2))
  expect(document.activeElement).toBe(check)
  expect(check.checked).toBe(true)
  expect(check.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(check)
  expect(write).toHaveBeenCalledOnce()
  expect(check.checked).toBe(true)
  await act(async () => finish())
  expect(check.getAttribute('aria-disabled')).not.toBe('true')
  expect(check.checked).toBe(true)
  await click('撤回')
  expect(check.checked).toBe(false)
  expect(check.getAttribute('aria-disabled')).not.toBe('true')
})

it('保存后列表刷新失败，回到最后读到的状态，允许重新勾选', async () => {
  const read = vi.fn().mockReturnValueOnce(list(task)).mockRejectedValue(new Error('刷新失败'))
  const write = vi.fn(() => ({ ...task, status: 'done', version: 4 }))
  fake({ 'GET /api/tasks': read, ['PATCH ' + taskPath]: write })
  render(<Page><TaskCheck /></Page>)
  const check = await screen.findByRole<HTMLInputElement>('checkbox')
  vi.useFakeTimers()
  await act(async () => fireEvent.click(check))
  expect(screen.getByText('刷新失败')).toBeTruthy()
  await act(() => vi.advanceTimersByTimeAsync(10_000))
  expect(check.checked).toBe(false)
  expect(check.getAttribute('aria-disabled')).not.toBe('true')
  await act(async () => fireEvent.click(check))
  expect(write).toHaveBeenCalledTimes(2)
})

it('保存失败或冲突时选择先不保存，恢复原状并允许重试', async () => {
  const write = vi.fn().mockRejectedValueOnce(new Error('网络中断')).mockReturnValueOnce(Response.json({
    error: { code: 'conflict', message: '已有更新', current: { ...task, version: 8 } },
  }, { status: 409 }))
  fake({ ['PATCH ' + taskPath]: write })
  render(<Page><DoneCheck target={task} /></Page>)
  const check = screen.getByRole<HTMLInputElement>('checkbox')
  fireEvent.click(check)
  expect(check.checked).toBe(true)
  await screen.findByRole('alert')
  expect(check.checked).toBe(false)
  expect(check.getAttribute('aria-disabled')).not.toBe('true')
  fireEvent.click(check)
  await screen.findByRole('dialog', { name: '保存冲突' })
  await click('先不保存')
  expect(check.checked).toBe(false)
  expect(check.getAttribute('aria-disabled')).not.toBe('true')
})

it.each([
  { version: 5, status: 'doing', result: '已撤回' },
  { version: 5, status: 'todo', result: '没有撤回，已有更新' },
  { version: 6, status: 'doing', result: '没有撤回，已有更新' },
])('撤回完成的响应丢失，重试只认紧邻且状态已恢复的版本（$version、$status）', async ({ version, status, result }) => {
  const current = { ...task, version, status }
  const patch = vi.fn().mockResolvedValueOnce({ ...task, status: 'done', version: 4 })
    .mockRejectedValueOnce(new Error('响应丢失'))
    .mockImplementation(() => Response.json({ error: { code: 'conflict', message: '已有更新', current } }, { status: 409 }))
  fake({ ['PATCH ' + taskPath]: patch })
  render(<Page><DoneCheck target={task} /></Page>)
  fireEvent.click(screen.getByRole('checkbox'))
  await screen.findByText('「核对报价」已完成')
  await click('撤回')
  expect(screen.getByText('没有撤回，响应丢失')).toBeTruthy()
  await click('重试')
  expect(screen.getByText(result)).toBeTruthy()
  expect(patch.mock.calls.slice(1).map(([body]) => body)).toEqual(Array(2).fill({ status: 'doing', version: 4 }))
})

it('从安排操作先读关联任务，用读到的版本保存，再次取消完成时回到进行中', async () => {
  const writes: unknown[] = []
  let latest: Task = { ...task, version: 8 }
  fake({
    ['GET ' + taskPath]: () => latest,
    ['PATCH ' + taskPath]: body => {
      writes.push(body)
      latest = { ...latest, ...(body as object), version: latest.version + 1 }
      return latest
    },
  })
  const { result } = renderHook(useDone, { wrapper: Page })
  await act(() => result.current.toggle(linked, true))
  await act(() => result.current.toggle(linked, false))
  expect(writes).toEqual([{ version: 8, status: 'done' }, { version: 9, status: 'doing' }])
})

it('已知的关联目标决定勾选状态，取消完成直接写目标', async () => {
  const done = { ...goal, status: 'done', version: 8 } as const
  const { writes, fetcher } = trackWrites(goalPath, done)
  const target = { ...block, goal: link(goal) }
  const { rerender } = render(<DoneCheck target={target} lookup={{ [goal.id]: done }} />, { wrapper: Page })
  const check = screen.getByRole<HTMLInputElement>('checkbox', { name: '取消完成安排：审阅合同', checked: true })
  fireEvent.click(check)
  await screen.findByText('已改回没完成')
  expect(check.checked).toBe(false)
  expect(check.getAttribute('aria-disabled')).toBe('true')
  rerender(<DoneCheck target={target} lookup={{ [goal.id]: { ...goal, version: 11 } }} />)
  expect(check.checked).toBe(false)
  expect(check.getAttribute('aria-disabled')).not.toBe('true')
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(writes).toEqual([{ version: 8, status: 'open' }])
})

it.each([true, false])('勾选时补读发现任务已完成，只刷新，不重复写任务或安排（可编辑 %s）', async canEdit => {
  const fetcher = fake({ ['GET ' + taskPath]: () => ({ ...task, status: 'done', canEdit }) })
  const refreshed = vi.fn()
  window.addEventListener('data-changed', refreshed, { once: true })
  const { result } = renderHook(useDone, { wrapper: Page })
  await act(() => result.current.toggle(linked, true))
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(refreshed).toHaveBeenCalledOnce()
  expect(screen.queryByRole('button', { name: '撤回' })).toBeNull()
})

it('安排和任务各自完成时，取消安排的完成不修改任务，并说明任务仍已完成', async () => {
  const done = { ...linked, status: 'done' } as const
  const { writes, fetcher } = trackWrites(blockPath, done)
  render(<Page><DoneCheck target={done} lookup={{ [task.id]: { ...task, status: 'done' } }} /></Page>)
  fireEvent.click(screen.getByRole('checkbox'))
  expect((await screen.findByRole('status')).textContent).toContain('关联任务仍标为已完成')
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(writes).toEqual([{ version: 3, status: 'planned' }])
})

it.each([() => ({ ...task, canEdit: false }), forbidden])('关联记录只读或不可见时完成安排本身', async read => {
  const update = vi.fn(() => ({ ...linked, status: 'done', version: 4, overlaps: [] }))
  fake({ ['GET ' + taskPath]: read, ['PATCH ' + blockPath]: update })
  render(<Page><DoneCheck target={linked} /></Page>)
  fireEvent.click(screen.getByRole('checkbox', { name: '完成安排：核对报价' }))
  await screen.findByText('「核对报价」已完成')
  expect(update).toHaveBeenCalledWith({ status: 'done', version: 3 }, expect.anything(), expect.anything())
})

it('读关联记录期间禁用勾选，断网时提示原因且不误改安排', async () => {
  const fetcher = fake({ ['GET ' + taskPath]: () => { throw new Error('网络中断') } })
  render(<Page><DoneCheck target={linked} /></Page>)
  const input = screen.getByRole('checkbox') as HTMLInputElement
  fireEvent.click(input)
  expect(input.checked).toBe(true)
  expect(input.getAttribute('aria-disabled')).toBe('true')
  expect(input.disabled).toBe(false)
  expect((await screen.findByRole('alert')).textContent).toContain('网络中断')
  expect(input.checked).toBe(false)
  expect(input.getAttribute('aria-disabled')).not.toBe('true')
  expect(input.disabled).toBe(false)
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('冲突后保留我的，撤回还原覆盖前的状态，失败重试沿用撤回键', async () => {
  const writes: unknown[] = []
  const requests = vi.spyOn(api, 'request')
  fake({
    ['PATCH ' + taskPath]: body => {
      writes.push(body)
      if (writes.length === 1) return Response.json({
        error: { code: 'conflict', message: '已有更新', current: { ...task, version: 8 } },
      }, { status: 409 })
      if (writes.length === 3) throw new Error('网络中断')
      return { ...task, ...(body as object), version: 10 }
    },
  })
  render(<Page><DoneCheck target={{ ...task, status: 'todo' }} /></Page>)
  fireEvent.click(screen.getByRole('checkbox'))
  await screen.findByRole('dialog', { name: '保存冲突' })
  await click('保留我的')
  await click('撤回')
  expect(screen.getByText(/没有撤回，网络中断/)).toBeTruthy()
  await click('重试')
  expect(screen.getByText('已撤回')).toBeTruthy()
  expect(writes).toEqual([
    { version: 3, status: 'done' }, { version: 8, status: 'done' },
    { version: 10, status: 'doing' }, { version: 10, status: 'doing' },
  ])
  const keys = requests.mock.calls.map(call => call[3])
  expect(keys.every(Boolean)).toBe(true)
  expect(new Set(keys).size).toBe(3)
  expect(keys[2]).toBe(keys[3])
})

it.each([
  [task, taskPath, '已放弃「核对报价」，在「已放弃」里可以恢复', 'todo'],
  [goal, goalPath, '已放弃「签订合同」，在「已放弃」里可以恢复', 'open'],
  [linked, blockPath, '已取消排期，任务还在', 'planned'],
  [{ ...block, goal: link(goal) }, blockPath, '已取消排期，目标还在', 'planned'],
] as const)('放弃与恢复可以分别撤回，$2', async (target, path, text, status) => {
  const { writes } = trackWrites(path, target)
  const { result } = renderHook(() => useStatus(), { wrapper: Page })
  await act(() => result.current.abandon(target))
  expect(screen.getByText(text)).toBeTruthy()
  await click('撤回')
  await act(() => result.current.restore({ ...target, status: 'cancelled', version: 15 }))
  expect(screen.getByText('已恢复「' + (target.title ?? task.title) + '」')).toBeTruthy()
  await click('撤回')
  expect(writes).toEqual([
    { version: 3, status: 'cancelled' }, { version: 11, status: target.status },
    { version: 15, status }, { version: 13, status: 'cancelled' },
  ])
})
