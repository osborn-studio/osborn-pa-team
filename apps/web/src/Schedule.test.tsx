import { useState, type ComponentProps } from 'react'
import { act, waitFor, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CreateBlock, IdempotencyKey, UpdateBlock, type Block, type Task } from '@ospa/contract'
import { App } from './App'
import { addDays, calendarDate, dayName, today, weekday } from './dates'
import { Create } from './Create'
import { ScheduleDialog } from './Schedule'
import { Account, Notify, useNotice } from './ui'
import { fake, list, me, now, other, self } from './fake'

afterEach(async () => {
  cleanup()
  await waitFor(() => expect(history.state?.ospaPanel).toBeUndefined())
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
  await click('排时间：准备合同')
  expect(screen.getByText(/会写进飞书日历，截止日期不变/)).toBeTruthy()
  choose('别的时间')
  fill('哪天', date)
  fill('几点开始', '10:00')
  choose('1 小时')
  await click('排到今天 10:00–11:00')
  expect(await screen.findByText(/和「忙碌」时间重叠/)).toBeTruthy()
  expect(saved).toMatchObject({ taskId: task.id, visibility: 'managers', ...slot })
})

it.each([true, false])('手机打开已有日程聚焦标题（可编辑 %s）', async canEdit => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width:760px)' }))
  fake({ 'GET /api/blocks': () => list({ ...own, canEdit }) }, '#cal')
  render(<App />)
  await click(/^整理材料/)
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: own.title }))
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
  expect(within(dialog).getByText('今天 10:00–11:00')).toBeTruthy()
  expect(within(dialog.querySelector('footer')!).getByRole('button', { name: '关闭' })).toBeTruthy()
  expect(within(dialog).getByText(name)).toBeTruthy()
  expect(within(dialog).getByText(/这里只能看/).querySelector('svg')).toBeTruthy()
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
  const dialog = within(screen.getByRole('dialog', { name: own.title }))
  fireEvent.change(dialog.getByLabelText('安排名称'), { target: { value: '校对材料' } })
  expect(dialog.getByText('没有写进飞书')).toBeTruthy()
  await act(async () => { fireEvent.click(dialog.getByRole('button', { name: '重试' })) })
  expect(sync).toHaveBeenCalledOnce()
  const post = fetcher.mock.calls.find(([path]) => path === '/api/calendar/sync')
  IdempotencyKey.parse(new Headers(post?.[1]?.headers).get('Idempotency-Key'))
  expect(patch).not.toHaveBeenCalled()
  expect(dialog.getByDisplayValue('校对材料')).toBeTruthy()
  fireEvent.click(dialog.getByRole('button', { name: '保存安排' }))
  await screen.findByText('安排已更新')
  expect(patch.mock.calls[0]?.[0]).toMatchObject({ title: '校对材料', version: 1 })
  expect(patch.mock.calls[0]?.[0]).not.toHaveProperty('start')
})

function choose(name: string) {
  fireEvent.click(screen.getByRole('radio', { name }))
}

function Launcher(props: Omit<ComponentProps<typeof Create>, 'close'> & { block?: Block }) {
  const [open, setOpen] = useState(false)
  const { notify, toast } = useNotice()
  const close = () => setOpen(false)
  return <Account value={me}><Notify value={notify}>
    <button onClick={() => setOpen(true)}>新建</button>
    {open && (props.block ? <ScheduleDialog block={props.block} close={close} /> : <Create {...props} close={close} />)}
    {toast}
  </Notify></Account>
}

const tomorrow = addDays(date, 1)
const when = (day: string, start: string, end: string) => ({
  start: day + 'T' + start + ':00+08:00', end: day + 'T' + end + ':00+08:00',
})
function agenda(_: unknown, url: URL) {
  const day = url.searchParams.get('date')!
  return { date: day, blocks: [own], focus: null, goals: [], dueTasks: [], reviews: [],
    freeSlots: [when(day, '09:00', '12:00'), when(day, '14:00', '14:30')] }
}

it.each(['今天', '明天'])('%s的空档先返回时只显示预选时间，两天都返回后一起展示，刷新时保留', async first => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(date + 'T08:15:00+08:00'))
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  let refreshing = false
  fake({ 'GET /api/today': async (body, url) => {
    if (refreshing) return new Promise(() => {})
    if (dayName(url.searchParams.get('date')!) !== first) await pending
    return agenda(body, url)
  } })
  try {
    render(<Launcher slot={slot} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '新建' })) })
    const times = within(screen.getByRole('group', { name: '什么时候做' }))
    expect(times.getAllByRole('radio').map(r => r.parentElement?.textContent)).toEqual([
      '先不排', '今天 10:00–11:00', '别的时间',
    ])
    expect(screen.getByText('正在读取空档')).toBeTruthy()
    expect(screen.getByRole('dialog').querySelector('.skeleton')).toBeNull()
    act(() => vi.advanceTimersByTime(5000))
    expect(screen.getByText('比平时慢，还在读取')).toBeTruthy()
    await act(async () => finish())
    expect(screen.queryByText('比平时慢，还在读取')).toBeNull()
    expect(times.getByRole('radio', { name: '今天 9:00–10:00' })).toBeTruthy()
    refreshing = true
    act(() => { window.dispatchEvent(new Event('data-changed')) })
    for (const day of ['今天', '明天']) expect(times.getByRole('radio', { name: day + ' 9:00–10:00' })).toBeTruthy()
    expect(screen.queryByText('正在读取空档')).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})

it('一天出错后等另一天返回，再显示可用空档和重试入口', async () => {
  let finish!: () => void
  fake({ 'GET /api/today': async (body, url) => {
    if (url.searchParams.get('date') === date) throw new Error('暂时不可用')
    await new Promise<void>(resolve => { finish = resolve })
    return agenda(body, url)
  } })
  render(<Launcher />)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '新建' })) })
  expect(screen.getByText('正在读取空档')).toBeTruthy()
  expect(screen.queryByText(/没有读到今天的空档/)).toBeNull()
  await act(async () => finish())
  expect(screen.getByText(/没有读到今天的空档/)).toBeTruthy()
  expect(screen.getByRole('radio', { name: '明天 9:00–9:30' })).toBeTruthy()
  await click('重新读取')
  expect(screen.getByRole('radio', { name: '明天 9:00–9:30' })).toBeTruthy()
})

it('给任务选空档也能用别的时长排两小时，切回固定时长隐藏数字框', async () => {
  const post = vi.fn(() => ({ ...own, overlaps: [] }))
  fake({ 'GET /api/today': agenda, 'POST /api/tasks': () => task, 'POST /api/blocks': post })
  render(<Launcher title={task.title} />)
  await click('新建')
  fireEvent.click(await screen.findByRole('radio', { name: '明天 9:00–9:30' }))
  expect(screen.queryByLabelText('时长（分钟）')).toBeNull()
  choose('别的时长')
  fill('时长（分钟）', '120')
  expect(screen.getByRole('radio', { name: '明天 9:00–11:00', checked: true })).toBeTruthy()
  choose('1.5 小时')
  expect(screen.queryByLabelText('时长（分钟）')).toBeNull()
  choose('别的时长')
  fill('时长（分钟）', '120')
  await click('保存任务')
  await waitFor(() => expect(post).toHaveBeenCalledOnce())
  expect(post).toHaveBeenCalledWith({ taskId: task.id, ...when(tomorrow, '09:00', '11:00') }, expect.anything(), expect.anything())
})

it('编辑保留原来的非整刻时间和时长，只有选别的时长才显示分钟数', async () => {
  const block = { ...own, ...when(date, '10:07', '12:07') }
  fake({})
  render(<Launcher block={block} />)
  await click('新建')
  const start = screen.getByRole<HTMLSelectElement>('combobox', { name: '几点开始' })
  expect(start.value).toBe('10:07')
  expect(start.options).toHaveLength(97)
  expect(Array.from(start.options).slice(40, 43).map(o => o.value)).toEqual(['10:00', '10:07', '10:15'])
  expect(screen.getByRole('radio', { name: '2 小时', checked: true })).toBeTruthy()
  expect(screen.queryByLabelText('时长（分钟）')).toBeNull()
  choose('别的时长')
  expect(screen.getByLabelText<HTMLInputElement>('时长（分钟）').value).toBe('120')
  fill('时长（分钟）', '')
  await click('保存安排')
  expect(screen.getByText(/请填写时长/)).toBeTruthy()
  choose('30 分钟')
  expect(screen.queryByText(/请填写时长/)).toBeNull()
})

it('跨天的只读时间写出两天的日期', async () => {
  fake({})
  render(<Launcher block={{ ...busy, busyOnly: true, end: tomorrow + 'T01:00:00+08:00' }} />)
  await click('新建')
  expect(screen.getByText('今天 10:00 至 明天 1:00')).toBeTruthy()
})

it('排时间时数字日期前留空格，提示和按钮一致', async () => {
  fake({ 'POST /api/blocks': () => ({ ...own, overlaps: [] }) })
  const day = addDays(date, 5)
  const notify = vi.fn()
  render(<Account value={me}><Notify value={notify}>
    <ScheduleDialog item={task} slot={when(day, '13:00', '13:30')} close={vi.fn()} />
  </Notify></Account>)
  const label = '排到 ' + dayName(day) + ' 13:00–13:30'
  await click(label)
  await waitFor(() => expect(notify).toHaveBeenCalledWith('已' + label))
})

it('流程 A，点新建、写名称、点空档、保存任务，先建任务再排期', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(date + 'T11:16:30+08:00'))
  const fetcher = fake({
    'GET /api/today': agenda,
    'POST /api/tasks': () => task,
    'POST /api/blocks': () => ({ ...own, ...when(date, '11:30', '12:00'), overlaps: [own] }),
  })
  render(<Launcher />)
  await click('新建')
  expect(document.activeElement).toBe(screen.getByLabelText('任务名称'))
  fill('任务名称', task.title)
  fireEvent.click(await screen.findByRole('radio', { name: '今天 11:30–12:00' }))
  await click('保存任务')
  expect(await screen.findByText('任务已建好，排在今天 11:30–12:00，和「整理材料」时间重叠')).toBeTruthy()
  const writes = fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')
  expect(writes.map(([path]) => path)).toEqual(['/api/tasks', '/api/blocks'])
  expect(JSON.parse(String(writes[0]![1]?.body))).toMatchObject({ title: task.title, dueDate: date })
  expect(JSON.parse(String(writes[1]![1]?.body))).toMatchObject({ taskId: task.id, ...when(date, '11:30', '12:00') })
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('日历传入的时间即使不在空档中也选中，排期失败仅重试第二个请求', async () => {
  const keys: string[] = []
  const post = vi.fn(() => task)
  fake({
    'POST /api/tasks': post,
    'POST /api/blocks': (_, __, init) => {
      keys.push(IdempotencyKey.parse(new Headers(init.headers).get('Idempotency-Key')))
      return keys.length > 1 ? { ...own, overlaps: [] }
        : Response.json({ error: { code: 'internal', message: '日历暂时不可用' } }, { status: 500 })
    },
  })
  render(<Launcher title={task.title} slot={slot} />)
  await click('新建')
  expect(screen.getByDisplayValue(task.title)).toBeTruthy()
  expect(screen.getByRole('radio', { name: '今天 10:00–11:00', checked: true })).toBeTruthy()
  await click('保存任务')
  const retry = await screen.findByRole('dialog', { name: '任务已建好，时间没排上' })
  expect(retry.hasAttribute('data-unsaved')).toBe(false)
  expect(screen.getByText('「准备合同」已经保存')).toBeTruthy()
  expect(screen.getByText('今天 10:00–11:00 没有排上')).toBeTruthy()
  expect(screen.getByText(/日历暂时不可用/)).toBeTruthy()
  expect(screen.getByRole('button', { name: '先不排' })).toBeTruthy()
  await click('再排一次')
  await screen.findByText(/任务已建好，排在今天/)
  expect(post).toHaveBeenCalledOnce()
  expect(keys).toHaveLength(2)
  expect(keys[1]).toBe(keys[0])
})

it('截止日期跟随选择的日期，手动清空后保持为空，未排期的通知能打开任务', async () => {
  const post = vi.fn(() => task)
  fake({ 'GET /api/today': agenda, 'POST /api/tasks': post })
  render(<Launcher />)
  await click('新建')
  expect(screen.getByText(/截止今天/)).toBeTruthy()
  fill('任务名称', task.title)
  fireEvent.click(await screen.findByRole('radio', { name: '明天 9:00–9:30' }))
  fireEvent.click(screen.getByText(/更多设置/))
  expect(screen.getByDisplayValue(tomorrow)).toBeTruthy()
  fill('截止日期', date)
  expect(screen.getByText(/这个时间在截止日期/)).toBeTruthy()
  fill('截止日期', '')
  choose('先不排')
  await click('保存任务')
  expect((await screen.findByRole('link', { name: '去看' })).getAttribute('href')).toBe('#tasks/' + task.ref)
  expect(post).toHaveBeenCalledWith(expect.objectContaining({ dueDate: null }), expect.anything(), expect.anything())
})

it('安排必须选时间和名称，空档读取失败仍能手填，看到重叠后可以保存', async () => {
  const post = vi.fn(() => ({ ...own, overlaps: [] }))
  const load = vi.fn(agenda).mockImplementationOnce(() => { throw new Error('暂时没有连接') })
  fake({ 'GET /api/today': load, 'POST /api/blocks': post })
  render(<Launcher type="block" />)
  await click('新建')
  await click('保存安排')
  expect(document.activeElement).toBe(screen.getByLabelText('安排名称'))
  expect(screen.getByText(/请写一个名称/).querySelector('svg')).toBeTruthy()
  expect(screen.getByText(/请选.*时间/).querySelector('svg')).toBeTruthy()
  expect(screen.getByRole('group', { name: '什么时候做' }).querySelector('input[aria-invalid=true]')).toBeNull()
  expect(post).not.toHaveBeenCalled()
  fill('安排名称', '电话回访')
  expect(await screen.findByText(/没有读到.*空档/)).toBeTruthy()
  choose('别的时间')
  fill('哪天', date)
  fill('几点开始', '10:15')
  choose('别的时长')
  fill('时长（分钟）', '45')
  await click('重新读取')
  const warning = await screen.findByText(/和「整理材料」时间重叠，仍然可以保存/)
  expect(screen.getByLabelText('时长（分钟）').compareDocumentPosition(warning) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  await click('保存安排')
  await screen.findByText(/安排已建好/)
  expect(post).toHaveBeenCalledWith(expect.objectContaining({ title: '电话回访', ...when(date, '10:15', '11:00') }),
    expect.anything(), expect.anything())
})

it('关联安排有自己的可见范围，打勾完成关联任务，取消排期可撤回', async () => {
  const linked = { ...own, task: { id: task.id, title: task.title, ref: task.ref }, visibility: 'private' } as const
  const update = vi.fn(() => ({ ...task, status: 'done', version: 2 }))
  const changes: UpdateBlock[] = []
  fake({
    ['GET /api/tasks/' + task.id]: () => task,
    ['PATCH /api/tasks/' + task.id]: update,
    ['PATCH /api/blocks/' + own.id]: body => {
      const patch = UpdateBlock.parse(body)
      changes.push(patch)
      return { ...linked, status: patch.status, version: patch.version + 1, overlaps: [] }
    },
  })
  render(<Launcher block={linked} />)
  await click('新建')
  expect(screen.queryByLabelText('安排名称')).toBeNull()
  expect(screen.getByRole('radio', { name: '仅自己可见', checked: true })).toBeTruthy()
  expect(screen.getByRole('link', { name: /任务/ }).getAttribute('href')).toBe('#tasks/' + task.ref)
  fireEvent.click(screen.getByRole('checkbox'))
  await waitFor(() => expect(update).toHaveBeenCalledOnce())
  await click('取消排期')
  await screen.findByText('已取消排期，任务还在')
  await click('撤回')
  await screen.findByText('已撤回')
  expect(changes).toEqual([{ version: 1, status: 'cancelled' }, { version: 2, status: 'planned' }])
})

it('无关联安排改时间后用新版本撤回，删除前先询问', async () => {
  const changes: UpdateBlock[] = []
  const remove = vi.fn()
  fake({
    ['PATCH /api/blocks/' + own.id]: body => {
      const patch = UpdateBlock.parse(body)
      changes.push(patch)
      return { ...own, ...patch, version: patch.version + 1, overlaps: [] }
    },
    ['DELETE /api/blocks/' + own.id]: remove,
  })
  render(<Launcher block={own} />)
  await click('新建')
  fill('几点开始', '11:15')
  await click('保存安排')
  await click('撤回')
  await screen.findByText('已撤回')
  expect(changes[0]).toMatchObject({ version: 1, ...when(date, '11:15', '12:15') })
  expect(changes[1]).toEqual({ version: 2, ...slot })
  await click('新建')
  await click('删除安排')
  expect(remove).not.toHaveBeenCalled()
  const question = screen.getAllByRole('dialog')[1]!
  expect(within(question).getByRole('heading').textContent).toBe('删除安排？')
  expect(within(question).getByText('「整理材料」会从日历里删除。删除后不能撤回。')).toBeTruthy()
  fireEvent.click(within(question).getByRole('button', { name: '删除安排' }))
  await waitFor(() => expect(remove).toHaveBeenCalledOnce())
})

it('改时间的响应丢失，紧邻版本已是同一时刻时自动补写，撤回恢复原时间', async () => {
  const changes: UpdateBlock[] = []
  const moved = when(date, '11:15', '12:15')
  fake({
    ['PATCH /api/blocks/' + own.id]: body => {
      const patch = UpdateBlock.parse(body)
      changes.push(patch)
      if (changes.length === 1) throw new TypeError('Failed to fetch')
      if (changes.length === 2) {
        const current = { ...own, version: 2, start: new Date(moved.start).toISOString(), end: new Date(moved.end).toISOString() }
        return Response.json({ error: { code: 'conflict', message: '已有更新', current } }, { status: 409 })
      }
      return { ...own, ...patch, version: patch.version + 1, overlaps: [] }
    },
  })
  render(<Launcher block={own} />)
  await click('新建')
  fill('几点开始', '11:15')
  await click('保存安排')
  await screen.findByText(/网络连接失败/)
  await click('保存安排')
  await click('撤回')
  await screen.findByText('已撤回')
  const fields = { title: own.title, visibility: own.visibility, ...moved }
  expect(changes).toEqual([
    { ...fields, version: 1 }, { ...fields, version: 1 }, { ...fields, version: 2 }, { ...slot, version: 3 },
  ])
})

it('撤回改时间的响应丢失，重试沿用原键，确认时间已恢复后不再补写', async () => {
  const patch = vi.fn()
    .mockReturnValueOnce({ ...own, ...when(date, '11:15', '12:15'), version: 2, overlaps: [] })
    .mockRejectedValueOnce(new Error('响应丢失'))
    .mockReturnValueOnce(Response.json({
      error: { code: 'conflict', message: '已有更新', current: { ...own, version: 3 } },
    }, { status: 409 }))
  fake({ ['PATCH /api/blocks/' + own.id]: patch })
  render(<Launcher block={own} />)
  await click('新建')
  fill('几点开始', '11:15')
  await click('保存安排')
  await click('撤回')
  await screen.findByText(/没有撤回.*响应丢失/)
  await click('重试')
  await screen.findByText('已撤回')
  expect(patch.mock.calls.slice(1).map(([body]) => body)).toEqual([{ ...slot, version: 2 }, { ...slot, version: 2 }])
  const keys = patch.mock.calls.map(([, , init]) => new Headers(init.headers).get('Idempotency-Key'))
  expect(keys[1]).toBeTruthy()
  expect(keys[1]).not.toBe(keys[0])
  expect(keys[2]).toBe(keys[1])
})

it.each([
  ['跨版本', 3, true, [1]],
  ['无权限', 2, false, [1]],
  ['再次冲突', 2, true, [1, 2]],
] as const)('改安排后内容相同但%s，保留冲突窗口', async (_, version, canEdit, expected) => {
  const versions: number[] = []
  fake({
    ['PATCH /api/blocks/' + own.id]: body => {
      const change = UpdateBlock.parse(body)
      versions.push(change.version)
      const current = { ...own, canEdit, version: versions.length === 1 ? version : 3 }
      return Response.json({ error: { code: 'conflict', message: '已有更新', current } }, { status: 409 })
    },
  })
  render(<Launcher block={own} />)
  await click('新建')
  await click('保存安排')
  const conflict = within(await screen.findByRole('dialog', { name: '保存冲突' }))
  expect(conflict.getByText(canEdit ? '你的修改和最新版本没有差异。' : '你已没有权限修改这条记录。')).toBeTruthy()
  expect(versions).toEqual(expected)
})

it('忙碌时间只显示时段，不显示姓名、来源、按钮或链接', async () => {
  fake({})
  render(<Launcher block={{ ...busy, busyOnly: true }} />)
  await click('新建')
  const dialog = screen.getByRole('dialog', { name: '忙碌' })
  expect(within(dialog).getByText('今天 10:00–11:00')).toBeTruthy()
  expect(dialog.textContent).not.toMatch(/周航|私人|飞书|谷歌/)
  expect(dialog.querySelector('form, a')).toBeNull()
})

it('创建中浏览器返回询问，继续编辑保留历史，放弃后回到原页面', async () => {
  fake({})
  render(<Launcher />)
  await click('新建')
  fill('任务名称', '先记下来')
  choose('安排')
  const entry = history.state
  await act(async () => {
    const pop = new Promise(resolve => addEventListener('popstate', resolve, { once: true }))
    history.back()
    await pop
  })
  await click('继续编辑')
  expect(history.state).toEqual(entry)
  expect(screen.getByDisplayValue('先记下来')).toBeTruthy()
  await click('取消')
  await click('放弃修改')
  await waitFor(() => expect(history.state).toBeNull())
  expect(location.hash).toBe('#today')
})

it('新建切换类型不多加历史，手机返回关闭，焦点回到新建', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  fake({})
  render(<Launcher />)
  const button = screen.getByRole('button', { name: '新建' })
  button.focus()
  fireEvent.click(button)
  const entry = history.state
  expect(entry.ospaPanel).toBeTruthy()
  expect(screen.getByLabelText('任务名称')).toBe(document.activeElement)
  choose('安排')
  expect(history.state).toEqual(entry)
  await click('返回')
  await click('放弃修改')
  expect(document.activeElement).toBe(button)
})

it.each(['关闭', '浏览器返回', '切换焦点'])('侧栏%s后，地址片段清空焦点才补回打开按钮', async action => {
  fake({}, '#tasks')
  render(<section id="tasks"><Launcher /><input aria-label="查找" /></section>)
  const opener = screen.getByRole('button', { name: '新建' })
  const field = screen.getByLabelText('查找')
  opener.focus()
  fireEvent.click(opener)
  const popped = new Promise<void>(resolve => window.addEventListener('popstate', () => {
    // Chrome clears focus when restoring the fragment, after the dialog has closed.
    function clear() {
      opener.blur()
      if (action === '切换焦点') field.focus()
    }
    if (document.activeElement === opener) clear()
    else opener.addEventListener('focus', clear, { once: true })
    resolve()
  }, { once: true }))
  await act(async () => {
    if (action === '浏览器返回') history.back()
    else fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    await popped
  })
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(action === '切换焦点' ? field : opener)
})

it('浏览器返回时其他输入框先获得焦点，侧栏卸载时不抢回', async () => {
  fake({}, '#tasks')
  render(<section id="tasks"><Launcher /><input aria-label="查找" /></section>)
  const opener = screen.getByRole('button', { name: '新建' })
  const field = screen.getByLabelText('查找')
  const popped = new Promise<void>(resolve => window.addEventListener('popstate', () => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    field.focus()
    resolve()
  }, { once: true }))
  opener.focus()
  fireEvent.click(opener)
  const refocused = vi.fn()
  opener.addEventListener('focus', refocused)
  await act(async () => {
    history.back()
    await popped
  })
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(field)
  expect(refocused).not.toHaveBeenCalled()
})

it('点关联任务离开安排面板，不会从任务地址跳回日历', async () => {
  const linked = { ...own, task: { id: task.id, title: task.title, ref: task.ref } }
  fake({ ['GET /api/tasks/' + task.id]: () => task }, '#cal')
  const goBack = vi.spyOn(history, 'back')
  render(<Launcher block={linked} />)
  await click('新建')
  fireEvent.click(screen.getByRole('link', { name: /任务/ }))
  await waitFor(() => expect(location.hash).toBe('#tasks/' + task.ref))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(goBack).not.toHaveBeenCalled()
})

it('完成无关联安排后继续编辑，保留草稿并用新版本保存', async () => {
  let current: Block = own
  const changes: UpdateBlock[] = []
  fake({
    ['GET /api/blocks/' + own.id]: () => current,
    ['PATCH /api/blocks/' + own.id]: body => {
      const update = UpdateBlock.parse(body)
      changes.push(update)
      current = { ...own, ...update, version: update.version + 1 }
      return { ...current, overlaps: [] }
    },
  })
  render(<Launcher block={own} />)
  await click('新建')
  expect(screen.getByText('还没完成')).toBeTruthy()
  fill('安排名称', '整理回访记录')
  fireEvent.click(screen.getByRole('checkbox'))
  await screen.findByRole('checkbox', { checked: true })
  await screen.findByText('已完成')
  expect(screen.getByDisplayValue('整理回访记录')).toBeTruthy()
  await click('保存安排')
  await waitFor(() => expect(changes).toHaveLength(2))
  expect(changes[0]).toEqual({ version: 1, status: 'done' })
  expect(changes[1]).toMatchObject({ version: 2, title: '整理回访记录' })
})

it('时间按 15 分钟对齐，变更时长后不再把过短的空档列为可选', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(date + 'T11:16:30+08:00'))
  const post = vi.fn()
  fake({ 'GET /api/today': agenda, 'POST /api/blocks': post })
  render(<Launcher type="block" title="外出" />)
  await click('新建')
  fireEvent.click(await screen.findByRole('radio', { name: '今天 11:30–12:00' }))
  choose('1 小时')
  expect(screen.queryByRole('radio', { name: /今天 11:30/ })).toBeNull()
  expect(screen.queryByRole('radio', { name: /明天 14:00/ })).toBeNull()
  expect(screen.getByRole('radio', { name: '明天 9:00–10:00' })).toBeTruthy()
  choose('别的时间')
  const start = screen.getByRole<HTMLSelectElement>('combobox', { name: '几点开始' })
  expect(start.value).toBe('12:00')
  expect(Array.from(start.options, option => option.value)).toEqual(Array.from({ length: 96 }, (_, i) =>
    String(Math.floor(i / 4)).padStart(2, '0') + ':' + ['00', '15', '30', '45'][i % 4]))
  expect(Array.from(start.options, option => option.text)).toEqual(Array.from({ length: 96 }, (_, i) =>
    Math.floor(i / 4) + ':' + ['00', '15', '30', '45'][i % 4]))
  expect(post).not.toHaveBeenCalled()
})

it('排期请求进行中不能换类型或再次保存', async () => {
  let finish!: () => void
  const post = vi.fn(() => new Promise(resolve => { finish = () => resolve({ ...own, overlaps: [] }) }))
  fake({ 'POST /api/tasks': () => task, 'POST /api/blocks': post })
  render(<Launcher title={task.title} slot={slot} />)
  await click('新建')
  await click('保存任务')
  await waitFor(() => expect(post).toHaveBeenCalledOnce())
  await waitFor(() => expect(screen.getByRole('radio', { name: '任务' }).matches(':disabled')).toBe(true))
  expect(screen.getByRole('button', { name: '正在保存', busy: true }).matches(':disabled')).toBe(true)
  expect(post).toHaveBeenCalledOnce()
  await act(async () => finish())
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('目标默认留一小时，未授权写入日历时不承诺同步，也不改截止日期', async () => {
  const goal = {
    ...base, id: crypto.randomUUID(), ref: 'G-2', owner: self, title: '完成签约', status: 'open',
    bucket: 'today', dueDate: date, tasks: { done: 0, total: 2 }, quadrant: 'important_urgent',
    score: 70, tier: 'P1', importance: 80, urgency: 80,
  } as const
  const post = vi.fn(() => ({ ...own, overlaps: [] }))
  const close = vi.fn()
  const fetcher = fake({ 'GET /api/today': agenda, 'POST /api/blocks': post })
  render(<Account value={{ ...me, calendar: { ...me.calendar, status: 'read' } }}>
    <ScheduleDialog item={goal} close={close} />
  </Account>)
  expect(screen.getByRole('radio', { name: '1 小时', checked: true })).toBeTruthy()
  expect(screen.getByText('今天到期')).toBeTruthy()
  expect(screen.queryByText(/飞书/)).toBeNull()
  fireEvent.click(await screen.findByRole('radio', { name: '明天 9:00–10:00' }))
  expect(screen.getByText(/这个时间在截止日期/)).toBeTruthy()
  await click('排到明天 9:00–10:00')
  await waitFor(() => expect(close).toHaveBeenCalledOnce())
  expect(post).toHaveBeenCalledWith({ goalId: goal.id, ...when(tomorrow, '09:00', '10:00'), visibility: goal.visibility },
    expect.anything(), expect.anything())
  expect(fetcher.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false)
})

it('只改名称时保留飞书延长的原始起止时间和秒数', async () => {
  const long = { ...own, end: tomorrow + 'T11:00:45+08:00' }
  const patch = vi.fn(() => ({ ...long, version: 2, overlaps: [] }))
  fake({ ['PATCH /api/blocks/' + own.id]: patch })
  render(<Launcher block={long} />)
  await click('新建')
  fill('安排名称', '外出培训')
  await click('保存安排')
  await waitFor(() => expect(patch).toHaveBeenCalledOnce())
  expect(patch).toHaveBeenCalledWith({ title: '外出培训', visibility: 'managers', version: 1 },
    expect.anything(), expect.anything())
})

it('新建类型改为安排后缺时间，填写名称时仍然提示选择时间', async () => {
  fake({})
  render(<Launcher />)
  await click('新建')
  choose('安排')
  await click('保存安排')
  fill('安排名称', '拜访')
  expect(screen.getByText(/请选择一个时间/)).toBeTruthy()
  expect(screen.queryByText(/请写一个名称/)).toBeNull()
  choose('别的时间')
  expect(screen.queryByText(/请选择一个时间/)).toBeNull()
})

it('手填哪天立即带出截止日期，之后单独设定的截止日期不再跟着变', async () => {
  fake({})
  render(<Launcher />)
  await click('新建')
  choose('别的时间')
  fill('哪天', tomorrow)
  expect(document.getElementById(screen.getByLabelText('哪天').getAttribute('aria-describedby')!)?.textContent)
    .toBe('明天，' + calendarDate(tomorrow, date) + '，' + weekday(tomorrow))
  expect(screen.getByText(/截止明天/)).toBeTruthy()
  fireEvent.click(screen.getByText('更多设置'))
  const fixed = addDays(date, 3)
  fill('截止日期', fixed)
  fill('哪天', addDays(date, 2))
  fill('几点开始', '12:15')
  expect(screen.getByDisplayValue(fixed)).toBe(screen.getByLabelText('截止日期'))
  expect(document.getElementById(screen.getByLabelText('截止日期').getAttribute('aria-describedby')!)?.textContent).toBe(dayName(fixed))
})

it('有草稿时打开关联任务，先保留编辑，放弃后才离开日历', async () => {
  const linked = { ...own, task: { id: task.id, title: task.title, ref: task.ref } }
  fake({ ['GET /api/tasks/' + task.id]: () => task }, '#cal')
  const goBack = vi.spyOn(history, 'back')
  render(<Launcher block={linked} />)
  await click('新建')
  fill('几点开始', '12:30')
  const unload = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(unload)
  expect(unload.defaultPrevented).toBe(true)
  const link = screen.getByRole('link', { name: /任务/ })
  fireEvent.click(link)
  await click('继续编辑')
  expect(location.hash).toBe('#cal')
  expect(screen.getByDisplayValue('12:30')).toBeTruthy()
  fireEvent.click(link)
  await click('放弃修改')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(location.hash).toBe('#tasks/' + task.ref)
  expect(goBack).not.toHaveBeenCalled()
})
