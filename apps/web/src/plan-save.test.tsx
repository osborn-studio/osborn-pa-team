import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Block, Goal, Task } from '@ospa/contract'
import * as api from './api'
import { today } from './dates'
import type { Source, Target } from './drag'
import { fake, now, self } from './fake'
import { usePlacement } from './plan-save'
import { Notify, useNotice } from './ui'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime('2027-01-05T08:07:00+08:00')
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const common = { version: 3, createdAt: now, updatedAt: now, canEdit: true, visibility: 'managers' } as const
const work = { ...common, note: '', dueDate: null, doneAt: null, nextBlockAt: null, parent: null, project: null, keyResult: null }
const task: Task = {
  ...work, id: crypto.randomUUID(), ref: 'T-1', title: '核对报价', assignee: self, creator: self,
  status: 'todo', goal: null, subtasks: { done: 0, total: 0 },
}
const goal: Goal = {
  ...work, id: crypto.randomUUID(), ref: 'G-1', title: '签订合同', owner: self, bucket: 'today', status: 'open',
  importance: 50, urgency: 50, score: 50, quadrant: 'important_urgent', tier: 'P0', tasks: { done: 1, total: 3 },
}
const block = {
  ...common, id: crypto.randomUUID(), title: '准备资料', owner: self, busyOnly: false, source: 'app',
  start: '2027-01-07T01:00:00Z', end: '2027-01-07T02:00:00Z', allDay: false, url: null,
  sync: 'none', task: null, goal: null, status: 'planned',
} as const satisfies Block
const slot = { start: '2027-01-07T11:30:00+08:00', end: '2027-01-07T12:00:00+08:00' }
const path = '/api/blocks/' + block.id
const answer = { ...block, ...slot, version: 9 }
const move = { kind: 'move', block } as const
const conflict = (current: Block) => Response.json({ error: { code: 'conflict', message: '已有更新', current } }, { status: 409 })
const missing = () => Response.json({ error: { code: 'not_found', message: '没有找到这条记录。' } }, { status: 404 })

function mount(source: Source, target: Target = slot) {
  const placed = vi.fn()
  let week = 'A'
  function Calendar({ blocks }: { blocks: Block[] }) {
    const { place, busy, pending, feedback } = usePlacement(blocks, placed, false, week)
    return <>
      <button onClick={() => place(source, target)}>放下</button>
      {busy && <span>正在保存</span>}
      {pending && <div data-testid="pending">{pending.start} {pending.end} {pending.status}</div>}
      {feedback}
    </>
  }
  function Page({ blocks }: { blocks: Block[] }) {
    const { notify, toast } = useNotice()
    return <Notify value={notify}><Calendar blocks={blocks} />{toast}</Notify>
  }
  const { rerender } = render(<Page blocks={[block]} />)
  fireEvent.click(screen.getByRole('button', { name: '放下' }))
  const update = (...blocks: Block[]) => rerender(<Page blocks={blocks} />)
  return { placed, update, nextWeek() { week = 'B'; update() } }
}

async function click(name: string) {
  fireEvent.click(await screen.findByRole('button', { name }))
}

it('新排任务先显示落点，保存期间不能再放，旧列表不抹掉落点，撤回用返回版本删除', async () => {
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  const post = vi.fn(async () => {
    await wait
    return { ...answer, overlaps: [{ ...answer, id: crypto.randomUUID(), title: '客户评审会' }] }
  })
  const remove = vi.fn()
  fake({ 'POST /api/blocks': post, ['DELETE ' + path]: remove })
  const { placed, update } = mount({ kind: 'pool', item: task, length: 30 })
  expect(screen.getByTestId('pending').textContent).toContain(slot.start)
  expect(screen.getByText('正在保存')).toBeTruthy()
  await click('放下')
  expect(post).toHaveBeenCalledOnce()
  expect(post).toHaveBeenCalledWith({ ...slot, taskId: task.id }, expect.anything(), expect.anything())
  await act(async () => release())
  expect(screen.getByText('已排到 周四 11:30–12:00，和「客户评审会」时间重叠')).toBeTruthy()
  expect(placed).toHaveBeenCalledWith(answer)
  update(block)
  expect(screen.getByTestId('pending').textContent).toContain(slot.start)
  update(answer)
  expect(screen.queryByTestId('pending')).toBeNull()
  await click('撤回')
  expect(await screen.findByText('已撤回')).toBeTruthy()
  expect(remove.mock.calls[0]![1].searchParams.get('version')).toBe('9')
})

it('目标只留时间，失败先回原位并说明原因，重试复用内容和幂等键', async () => {
  const end = '2027-01-07T12:30:00+08:00'
  const post = vi.fn().mockRejectedValueOnce(new Error('网络中断')).mockResolvedValue({ ...answer, end, overlaps: [] })
  fake({ 'POST /api/blocks': post, ['DELETE ' + path]: () => undefined })
  mount({ kind: 'pool', item: goal, length: 60 }, { ...slot, end })
  expect((await screen.findByRole('alert')).textContent).toContain('网络中断')
  expect(screen.queryByTestId('pending')).toBeNull()
  await click('重试')
  expect(await screen.findByText('已给「签订合同」留出 周四 11:30–12:30，截止日期不变')).toBeTruthy()
  expect(post.mock.calls.map(([body]) => body)).toEqual(Array(2).fill({ start: slot.start, end, goalId: goal.id }))
  const keys = post.mock.calls.map(([, , init]) => init.headers['Idempotency-Key'])
  expect(keys[0]).toBeTruthy()
  expect(keys[0]).toBe(keys[1])
  await click('撤回')
  await screen.findByText('已撤回')
  expect(screen.queryByTestId('pending')).toBeNull()
})

it('刷新后只有忙碌时间可见时，不保留之前的安排详情', async () => {
  fake({ ['PATCH ' + path]: () => ({ ...answer, overlaps: [] }) })
  const { update } = mount(move)
  await screen.findByText('已改到 周四 11:30–12:00')
  update({ ...slot, id: block.id, owner: self, busyOnly: true, allDay: false })
  expect(screen.queryByTestId('pending')).toBeNull()
})

it('改时长保留原版，撤回按答复版本写回上海时间，遇新版本不覆盖', async () => {
  const target = { start: '2027-01-07T09:00:00+08:00', end: '2027-01-07T10:30:00+08:00' }
  const patch = vi.fn().mockResolvedValueOnce({ ...answer, ...target, overlaps: [] })
    .mockImplementation(() => conflict({ ...answer, version: 12 }))
  fake({ ['PATCH ' + path]: patch })
  mount({ kind: 'resize', block }, target)
  expect(await screen.findByText('已改成 1.5 小时，09:00–10:30')).toBeTruthy()
  await click('撤回')
  expect(await screen.findByText(/没有撤回，.*更新/)).toBeTruthy()
  expect(patch.mock.calls.map(([body]) => body)).toEqual([
    { ...target, version: 3 },
    { start: target.start, end: '2027-01-07T10:00:00+08:00', version: 9 },
  ])
})

it('保留最新的放弃移动并重新读取，保留我的则用最新版本写入，撤回还原覆盖前时间', async () => {
  const newer = { ...block, version: 7, start: '2027-01-07T09:15:00+08:00' }
  const patch = vi.fn().mockImplementationOnce(() => conflict(newer)).mockImplementationOnce(() => conflict(newer))
    .mockResolvedValue({ ...answer, overlaps: [] })
  fake({ ['PATCH ' + path]: patch })
  const refresh = vi.fn()
  window.addEventListener('data-changed', refresh, { once: true })
  const { placed } = mount(move)
  const dialog = within(await screen.findByRole('dialog', { name: '保存冲突' }))
  const date = today().startsWith('2027-') ? '1 月 7 日，周四' : '2027 年 1 月 7 日，周四'
  expect(dialog.getByText(date + ' 09:15')).toBeTruthy()
  expect(dialog.getByText(date + ' 11:30')).toBeTruthy()
  expect(screen.queryByTestId('pending')).toBeNull()
  await click('保留最新的')
  expect(refresh).toHaveBeenCalledOnce()
  expect(placed).not.toHaveBeenCalled()
  expect(patch).toHaveBeenCalledOnce()
  await click('放下')
  await click('保留我的')
  expect(await screen.findByText('已改到 周四 11:30–12:00')).toBeTruthy()
  await click('撤回')
  expect(await screen.findByText('已撤回')).toBeTruthy()
  expect(patch.mock.calls.map(([body]) => body)).toEqual([
    { ...slot, version: 3 }, { ...slot, version: 3 }, { ...slot, version: 7 },
    { start: newer.start, end: '2027-01-07T10:00:00+08:00', version: 9 },
  ])
  expect(screen.queryByTestId('pending')).toBeNull()
})

it('移动失败回退，重试沿用时间、版本和请求键', async () => {
  const requests = vi.spyOn(api, 'request')
  const patch = vi.fn().mockRejectedValueOnce(new Error('连接中断')).mockResolvedValue({ ...answer, overlaps: [] })
  fake({ ['PATCH ' + path]: patch })
  mount(move)
  expect((await screen.findByRole('alert')).textContent).toContain('连接中断')
  expect(screen.queryByTestId('pending')).toBeNull()
  await click('重试')
  await screen.findByText('已改到 周四 11:30–12:00')
  expect(patch.mock.calls.map(([body]) => body)).toEqual(Array(2).fill({ ...slot, version: 3 }))
  const keys = requests.mock.calls.map(call => call[3])
  expect(keys[0]).toBeTruthy()
  expect(keys[0]).toBe(keys[1])
})

it('移动失败后换周再重试成功，不等新的一周读到原安排', async () => {
  const patch = vi.fn().mockRejectedValueOnce(new Error('连接中断')).mockResolvedValue({ ...answer, overlaps: [] })
  fake({ ['PATCH ' + path]: patch })
  const { nextWeek } = mount(move)
  await screen.findByRole('alert')
  nextWeek()
  await click('重试')
  await screen.findByText(/已改到/)
  expect(screen.queryByText('正在保存')).toBeNull()
  expect(screen.queryByTestId('pending')).toBeNull()
})

it('移动已保存但答复丢失，重试无差异后保存，撤回回到最初的时间', async () => {
  let server: Extract<Block, { busyOnly: false }> = block
  const keys: string[] = []
  fake({ ['PATCH ' + path]: (body, _, init) => {
    keys.push((init.headers as Record<string, string>)['Idempotency-Key']!)
    const { version, start, end } = body as typeof slot & { version: number }
    if (version !== server.version) return conflict(server)
    server = { ...server, start: new Date(start).toISOString(), end: new Date(end).toISOString(), version: version + 1 }
    if (keys.length === 1) throw new Error('答复丢失')
    return { ...server, overlaps: [] }
  } })
  mount(move)
  await click('重试')
  await screen.findByText(/没有差异/)
  await click('保存')
  await click('撤回')
  await screen.findByText('已撤回')
  expect([Date.parse(server.start), Date.parse(server.end)]).toEqual([Date.parse(block.start), Date.parse(block.end)])
  expect(keys[0]).toBeTruthy()
  expect(keys[1]).toBe(keys[0])
  expect(new Set(keys).size).toBe(3)
})

it('撤回移动的答复丢失，重试时紧邻版本已恢复原时间就清除预览', async () => {
  const patch = vi.fn().mockResolvedValueOnce({ ...answer, overlaps: [] })
    .mockRejectedValueOnce(new Error('答复丢失'))
    .mockImplementation(() => conflict({ ...block, version: answer.version + 1 }))
  fake({ ['PATCH ' + path]: patch })
  mount(move)
  await click('撤回')
  await screen.findByText(/没有撤回，答复丢失/)
  await click('重试')
  await screen.findByText('已撤回')
  expect(patch).toHaveBeenCalledTimes(3)
  expect(screen.queryByTestId('pending')).toBeNull()
})

it('撤回排期时删除答复丢失，重试已不存在也算撤回', async () => {
  const remove = vi.fn().mockRejectedValueOnce(new Error('答复丢失')).mockImplementation(missing)
  fake({ 'POST /api/blocks': () => ({ ...answer, overlaps: [] }), ['DELETE ' + path]: remove })
  mount({ kind: 'pool', item: task, length: 30 })
  await click('撤回')
  await screen.findByText(/没有撤回/)
  await click('重试')
  await screen.findByText('已撤回')
  const keys = remove.mock.calls.map(([, , init]) => init.headers['Idempotency-Key'])
  expect(keys[0]).toBeTruthy()
  expect(keys[1]).toBe(keys[0])
  expect(screen.queryByTestId('pending')).toBeNull()
})

it('别处已取消的安排显示状态冲突，保留我的也只刷新，不再写入', async () => {
  const patch = vi.fn(() => conflict({ ...block, status: 'cancelled', version: 7 }))
  const refresh = vi.fn()
  window.addEventListener('data-changed', refresh, { once: true })
  fake({ ['PATCH ' + path]: patch })
  const { placed } = mount(move)
  const dialog = within(await screen.findByRole('dialog', { name: '保存冲突' }))
  expect(dialog.getByRole('row', { name: /状态 已取消 已安排/ })).toBeTruthy()
  expect(dialog.getByRole('columnheader', { name: '我的版本' })).toBeTruthy()
  expect(dialog.getByText('这段安排已在别处取消')).toBeTruthy()
  await click('保留我的')
  await screen.findByText('这段安排已在别处取消')
  expect(patch).toHaveBeenCalledOnce()
  expect(refresh).toHaveBeenCalledOnce()
  expect(placed).not.toHaveBeenCalled()
  expect(screen.queryByText(/已改到/)).toBeNull()
})

it('移动答复本身已取消也不能报告改时成功', async () => {
  fake({ ['PATCH ' + path]: () => ({ ...answer, status: 'cancelled', overlaps: [] }) })
  const { placed } = mount(move)
  await screen.findByText('这段安排已在别处取消')
  expect(placed).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: '撤回' })).toBeNull()
})

it('别处已完成的安排显示状态冲突，保留我的只改时间，不取消完成', async () => {
  const done = { ...block, status: 'done', version: 7 } as const
  const patch = vi.fn().mockImplementationOnce(() => conflict(done)).mockResolvedValue({ ...done, ...slot, version: 8, overlaps: [] })
  fake({ ['PATCH ' + path]: patch })
  mount(move)
  expect(await screen.findByRole('row', { name: /状态 已完成 已安排/ })).toBeTruthy()
  expect(screen.getByRole('columnheader', { name: '我的版本' })).toBeTruthy()
  expect(screen.getByText('「保留我的」只改时间，不改状态。')).toBeTruthy()
  await click('保留我的')
  await screen.findByText(/已改到/)
  expect(patch.mock.calls[1]![0]).toEqual({ ...slot, version: 7 })
})

it('移动失败可以关闭，放弃这次尝试及其请求键', async () => {
  const patch = vi.fn().mockRejectedValue(new Error('连接中断'))
  fake({ ['PATCH ' + path]: patch })
  mount(move)
  await screen.findByRole('alert')
  await click('关闭')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByTestId('pending')).toBeNull()
  expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
  await click('放下')
  await screen.findByRole('alert')
  expect(new Set(patch.mock.calls.map(([, , init]) => init.headers['Idempotency-Key'])).size).toBe(2)
})

it('待排任务已不存在时说明原因，只能关闭', async () => {
  fake({ 'POST /api/blocks': missing })
  mount({ kind: 'pool', item: task, length: 30 })
  expect((await screen.findByRole('alert')).textContent).toMatch(/不存在|没有找到/)
  expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
  await click('关闭')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('拖回清单时安排已不存在，也只提供关闭', async () => {
  fake({ ['PATCH ' + path]: missing })
  mount({ kind: 'move', block: { ...block, task: { id: task.id, ref: task.ref, title: task.title } } }, 'pool')
  await screen.findByRole('alert')
  expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
  await click('关闭')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('移到本周之外时说明月日和星期', async () => {
  const next = { start: '2027-01-13T10:00:00+08:00', end: '2027-01-13T11:00:00+08:00' }
  fake({ ['PATCH ' + path]: () => ({ ...answer, ...next, overlaps: [] }) })
  mount(move, next)
  await screen.findByText('已改到 1 月 13 日，周三 10:00–11:00')
})

it.each([task, goal])('拖回清单取消关联项的排期，撤回恢复原状态', async item => {
  const linked = { ...block, ['bucket' in item ? 'goal' : 'task']: { id: item.id, ref: item.ref, title: item.title } }
  const patch = vi.fn().mockResolvedValue({ ...linked, version: 9, status: 'cancelled', overlaps: [] })
  fake({ ['PATCH ' + path]: patch })
  mount({ kind: 'move', block: linked }, 'pool')
  await screen.findByText('已取消排期，' + ('bucket' in item ? '目标' : '任务') + '还在')
  await click('撤回')
  expect(await screen.findByText('已撤回')).toBeTruthy()
  expect(patch.mock.calls.map(([body]) => body)).toEqual([
    { version: 3, status: 'cancelled' }, { version: 9, status: 'planned' },
  ])
})

it('普通安排不能放回清单，同一时刻不写入', async () => {
  const fetcher = fake({})
  mount(move, 'pool')
  expect(screen.getByText('这是安排，没有对应的任务，不能放回清单')).toBeTruthy()
  cleanup()
  mount(move, { start: '2027-01-07T09:00:00+08:00', end: '2027-01-07T10:00:00+08:00' })
  expect(fetcher).not.toHaveBeenCalled()
})

it('写入成功到列表读回新版本之间，旧值不覆盖落点也不能再排第二件', async () => {
  const patch = vi.fn(() => ({ ...answer, overlaps: [] }))
  fake({ ['PATCH ' + path]: patch })
  const { update } = mount(move)
  await screen.findByText('已改到 周四 11:30–12:00')
  update(block)
  expect(screen.getByText('正在保存')).toBeTruthy()
  await click('放下')
  expect(patch).toHaveBeenCalledOnce()
  update(answer)
  expect(screen.queryByText('正在保存')).toBeNull()
})
