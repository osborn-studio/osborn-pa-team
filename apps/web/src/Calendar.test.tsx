import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CreateBlock, type Block, type Task } from '@ospa/contract'
import { App } from './App'
import { Calendar } from './Calendar'
import { addDays, monday, today } from './dates'
import { fake, list, now, other, self } from './fake'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const date = today()
const midnight = (date: string) => date + 'T00:00:00+08:00'
const own = {
  id: crypto.randomUUID(), owner: self, title: '整理材料', busyOnly: false, allDay: false,
  status: 'planned', canEdit: true, version: 1, createdAt: now, updatedAt: now,
  start: date + 'T10:00:00+08:00', end: date + 'T11:00:00+08:00',
  goal: null, task: null, visibility: 'managers', source: 'app', sync: 'synced', url: null,
} as const satisfies Block
const imported = {
  ...own, id: crypto.randomUUID(), title: '出差', source: 'feishu', canEdit: false, sync: 'none',
  allDay: true, start: midnight(date), end: midnight(addDays(date, 1)), url: 'https://applink.feishu.cn/calendar/event',
} as const satisfies Block
const busy = {
  id: crypto.randomUUID(), owner: other, busyOnly: true, allDay: true, start: imported.start, end: imported.end,
} as const satisfies Block
const base = {
  version: 1, createdAt: now, updatedAt: now, canEdit: true,
  note: '', doneAt: null, dueDate: null, project: null, keyResult: null, parent: null,
  visibility: 'managers', nextBlockAt: null,
} as const
const task: Task = {
  ...base, id: crypto.randomUUID(), ref: 'T-1', title: '准备合同', status: 'todo',
  assignee: self, creator: self, subtasks: { done: 0, total: 0 }, goal: null,
}
const slot = { start: date + 'T10:00:00+08:00', end: date + 'T11:00:00+08:00' }

async function click(name: string | RegExp) {
  fireEvent.click(await screen.findByRole('button', { name }))
}

function expectDraft(start: string, end: string) {
  const dialog = within(screen.getByRole('dialog', { name: '新建安排' }))
  expect(dialog.getByLabelText<HTMLInputElement>('开始时间').value).toBe(start)
  expect(dialog.getByLabelText<HTMLInputElement>('结束时间').value).toBe(end)
  return dialog
}

const mouse = { pointerType: 'mouse' }

it('只标记当前进行中的安排，不标记已完成或仅显示忙碌的时间', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(date + 'T10:30:00+08:00')
  fake({ 'GET /api/blocks': () => list<Block>(own, busy,
    { ...own, id: crypto.randomUUID(), title: '已整理', status: 'done' },
    { ...own, id: crypto.randomUUID(), title: '稍后整理', start: own.end, end: date + 'T12:00:00+08:00' },
  ) })
  await act(async () => { render(<Calendar />) })
  expect(screen.getByRole('button', { current: 'time' }).textContent).toContain(own.title)
})

it('没有写进飞书的时间块保留标题、时间和一次错误提示', async () => {
  fake({ 'GET /api/blocks': () => list({ ...own, sync: 'failed' }) })
  render(<Calendar />)
  const event = await screen.findByRole('button', { name: /整理材料/ })
  expect(event.textContent).toContain('10:00–11:00')
  expect(event.textContent?.match(/没有写进飞书/g)).toHaveLength(1)
  expect(event.querySelector('svg[aria-hidden=true]')).toBeTruthy()
})

it('点击周视图空白处，按该列的上海日期和半小时起点保存一小时安排', async () => {
  let saved: CreateBlock | undefined
  fake({
    'GET /api/blocks': () => list(),
    'POST /api/blocks': body => {
      saved = CreateBlock.parse(body)
      return { ...own, ...saved, overlaps: [] }
    },
  }, '#cal')
  render(<App />)
  await screen.findByText('我排的时间')
  const tuesday = addDays(monday(date), 1)
  const column = document.querySelectorAll('.day')[1]!
  fireEvent.click(column, { clientY: 6.75 * 54 })
  const dialog = expectDraft(tuesday + 'T14:30', tuesday + 'T15:30')
  fireEvent.change(dialog.getByLabelText('标题'), { target: { value: '对账' } })
  fireEvent.click(dialog.getByRole('button', { name: '保存' }))
  await screen.findByText('已排期')
  expect(saved).toMatchObject({ title: '对账', start: tuesday + 'T14:30:00+08:00', end: tuesday + 'T15:30:00+08:00' })
  expect(screen.getByText('这段时间还没有安排。点日历的空白处就能新建。')).toBeTruthy()
})

it.each([[1, 2.5], [2.5, 1]])('鼠标从第 %s 小时拖到第 %s 小时，预览和新建都包含首尾两格', async (from, to) => {
  fake({ 'GET /api/blocks': () => list() }, '#cal')
  render(<App />)
  await screen.findByText('我排的时间')
  const column = document.querySelector('.day')!
  const day = monday(date)
  fireEvent.pointerDown(column, { ...mouse, clientY: from * 54, buttons: 1 })
  fireEvent.pointerMove(column, { ...mouse, clientY: to * 54, buttons: 1 })
  expect(screen.getByText('09:00–11:00')).toBeTruthy()
  fireEvent.pointerUp(column, { ...mouse, clientY: to * 54 })
  expectDraft(day + 'T09:00', day + 'T11:00')
  expect(screen.queryByText('09:00–11:00')).toBeNull()
  fireEvent.click(column, { clientY: to * 54 })
  expectDraft(day + 'T09:00', day + 'T11:00')
})

it('有清晨安排时按实际起点预览，离开列时隐藏，同一格内松开仍建一小时', async () => {
  fake({ 'GET /api/blocks': () => list({ ...own, start: date + 'T06:30:00+08:00', end: date + 'T07:00:00+08:00' }) }, '#cal')
  render(<App />)
  const column = (await screen.findByRole('button', { name: /^整理材料/ })).parentElement!
  fireEvent.pointerMove(column, { ...mouse, clientY: 3 * 54 })
  expect(screen.getByText('09:00–10:00')).toBeTruthy()
  fireEvent.pointerLeave(column)
  expect(screen.queryByText('09:00–10:00')).toBeNull()
  fireEvent.pointerDown(column, { ...mouse, clientY: 3 * 54, buttons: 1 })
  fireEvent.pointerUp(column, { ...mouse, clientY: 3 * 54 + 20 })
  fireEvent.click(column, { clientY: 3 * 54 + 20 })
  expectDraft(date + 'T09:00', date + 'T10:00')
})

it('拖出原列取消选取，在另一列松开不预览也不新建', async () => {
  fake({ 'GET /api/blocks': () => list() }, '#cal')
  render(<App />)
  await screen.findByText('我排的时间')
  const columns = document.querySelectorAll('.day')
  fireEvent.pointerDown(columns[0]!, { ...mouse, clientY: 54, buttons: 1 })
  fireEvent.pointerLeave(columns[0]!, { ...mouse, buttons: 1 })
  fireEvent.pointerMove(columns[1]!, { ...mouse, clientY: 3 * 54, buttons: 1 })
  expect(columns[0]!.textContent).toBe('')
  expect(columns[1]!.textContent).toBe('')
  fireEvent.pointerUp(columns[1]!, { ...mouse, clientY: 3 * 54 })
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('右键和中键不新建，移到已有安排时隐藏预览，点击只打开编辑', async () => {
  fake({ 'GET /api/blocks': () => list(own) }, '#cal')
  render(<App />)
  const block = await screen.findByRole('button', { name: /^整理材料/ })
  const column = block.parentElement!
  for (const button of [1, 2]) {
    fireEvent.pointerDown(column, { ...mouse, button, clientY: 54 })
    fireEvent.pointerUp(column, { ...mouse, button, clientY: 4 * 54 })
    fireEvent.click(column, { button, clientY: 4 * 54 })
  }
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.pointerMove(column, { ...mouse, clientY: 54 })
  expect(screen.getByText('09:00–10:00')).toBeTruthy()
  fireEvent.pointerOver(block, { ...mouse, clientY: 2 * 54 })
  expect(screen.queryByText('09:00–10:00')).toBeNull()
  fireEvent.click(within(block).getByText('10:00–11:00'))
  expect(screen.getByRole('dialog', { name: '编辑安排' })).toBeTruthy()
  expect(screen.getAllByRole('dialog')).toHaveLength(1)
})

it.each(['touch', 'pen'])('日视图用 %s 滚动时不预览或选时段，轻点才新建', async pointerType => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  fake({ 'GET /api/blocks': () => list() }, '#cal')
  render(<App />)
  await screen.findByText('我排的时间')
  const column = document.querySelector('.day')!
  expect(fireEvent.pointerDown(column, { pointerType, clientY: 54, buttons: 1 })).toBe(true)
  expect(fireEvent.pointerMove(column, { pointerType, clientY: 3 * 54, buttons: 1 })).toBe(true)
  expect(column.textContent).toBe('')
  fireEvent.pointerUp(column, { pointerType, clientY: 3 * 54 })
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(column, { clientY: 3 * 54 })
  expectDraft(date + 'T11:00', date + 'T12:00')
})

it('展开全天后能选晚间和跨夜时段，换周和切到日视图仍显示全天', async () => {
  fake({ 'GET /api/blocks': () => list() }, '#cal')
  render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: '显示 24 小时' }))
  expect(screen.getByText('01:00')).toBeTruthy()
  expect(screen.getByText('23:00')).toBeTruthy()
  expect(document.querySelector<HTMLElement>('.hours')!.style.height).toBe(24 * 54 + 'px')
  const first = document.querySelector('.day')!
  fireEvent.pointerOver(first, { ...mouse, clientY: 0 })
  expect(screen.getByText('00:00–01:00')).toBeTruthy()
  fireEvent.click(first, { clientY: 20.5 * 54 })
  const dialog = expectDraft(monday(date) + 'T20:30', monday(date) + 'T21:30')
  fireEvent.click(dialog.getByRole('button', { name: '关闭' }))
  fireEvent.click(screen.getByRole('button', { name: '下一周' }))
  await screen.findByText('23:00')
  fireEvent.click(screen.getByRole('button', { name: '日' }))
  await screen.findByText('23:00')
  const column = document.querySelector('.day')!
  fireEvent.pointerMove(column, { ...mouse, clientY: 23.75 * 54 })
  expect(screen.getByText('23:30–00:30')).toBeTruthy()
  expect(column.querySelector<HTMLElement>('.ghost')!.style.height).toBe('27px')
  fireEvent.click(column, { clientY: 23.75 * 54 })
  expectDraft(addDays(date, 7) + 'T23:30', addDays(date, 8) + 'T00:30')
  fireEvent.click(screen.getByRole('button', { name: '关闭' }))
  fireEvent.click(screen.getByRole('button', { name: '收起早晚时段' }))
  expect(screen.queryByText('23:00')).toBeNull()
})

it('月视图点空白在当天新建，点日期和计数切到日视图', async () => {
  fake({ 'GET /api/blocks': () => list<Block>(own, imported, busy) }, '#cal')
  render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: '月' }))
  const day = addDays(date, date.endsWith('01') ? 1 : -1)
  const number = await screen.findByRole('button', { name: String(Number(day.slice(8))) })
  fireEvent.click(number.parentElement!)
  const dialog = expectDraft(day + 'T09:00', day + 'T10:00')
  fireEvent.click(dialog.getByRole('button', { name: '关闭' }))
  const current = screen.getByRole('button', { name: Number(date.slice(8)) + ' 3 项' })
  expect(current.parentElement!.getAttribute('aria-current')).toBe('date')
  fireEvent.click(within(current).getByText('3 项'))
  await screen.findByText('我排的时间')
  expect(document.querySelectorAll('.day')).toHaveLength(1)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('从飞书的时间块链接打开日历', async () => {
  fake({}, '?block=' + own.id + '#cal')
  render(<App />)
  expect(await screen.findByRole('region', { name: '日历' })).toBeTruthy()
})

it('周末全天日程逐日堆叠，结束日不占位，小时列只放定时安排', async () => {
  const friday = addDays(monday(date), 4)
  const saturday = addDays(friday, 1)
  const trip = { ...imported, start: midnight(friday), end: midnight(addDays(saturday, 1)) }
  fake({ 'GET /api/blocks': () => list<Block>(own, trip, { ...busy, start: midnight(saturday), end: trip.end }) }, '#cal')
  render(<App />)
  const events = await screen.findAllByRole('button', { name: /出差.*全天/ })
  expect(events).toHaveLength(2)
  expect(events[0]!.getAttribute('aria-label')).not.toBe(events[1]!.getAttribute('aria-label'))
  const hidden = screen.getByRole('button', { name: /忙碌.*全天/ })
  expect(hidden.parentElement).toBe(events[1]!.parentElement)
  expect(document.querySelectorAll('.day .ev')).toHaveLength(1)
  expect(screen.queryByText('01:00')).toBeNull()
  expect(screen.getByText('飞书日程，只读')).toBeTruthy()
  expect(screen.getByText('忙碌，内容不可见')).toBeTruthy()
  fireEvent.click(hidden)
  const dialog = within(screen.getByRole('dialog', { name: '忙碌' }))
  expect(dialog.getByText('全天')).toBeTruthy()
  expect(dialog.queryByRole('link')).toBeNull()
})

it('同事的三天视图只显示范围内的全天日程', async () => {
  const trip = { ...imported, start: midnight(addDays(date, -2)) }
  fake({ 'GET /api/blocks': () => list(trip) })
  render(<Calendar user={other.id} />)
  expect(await screen.findAllByRole('button', { name: /出差.*全天/ })).toHaveLength(2)
  expect(screen.queryByText(/没有可见安排/)).toBeNull()
  expect(screen.getByText('已安排的时间')).toBeTruthy()
  const column = document.querySelector('.day')!
  fireEvent.pointerMove(column, { ...mouse, clientY: 54 })
  expect(column.textContent).toBe('')
  fireEvent.click(column, { clientY: 54 })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByText('显示 24 小时')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '月' }))
  const cell = await screen.findByRole('button', { name: Number(date.slice(8)) + ' 1 项' })
  expect(cell.parentElement!.matches('.month')).toBe(true)
  fireEvent.click(cell)
  await screen.findByText('已安排的时间')
  expect(document.querySelectorAll('.day')).toHaveLength(1)
})

it('手机日视图显示全天飞书日程，月视图计数，点日程可在新标签页修改', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  fake({ 'GET /api/blocks': () => list<Block>(imported, own, { ...busy, id: crypto.randomUUID() }) }, '#cal')
  render(<App />)
  const trip = await screen.findByRole('button', { name: /出差.*全天/ })
  expect(trip.draggable).toBe(false)
  fireEvent.click(trip)
  const dialog = screen.getByRole('dialog', { name: '出差' })
  expect(within(dialog).getByText('全天')).toBeTruthy()
  expect(dialog.querySelector('form')).toBeNull()
  const link = within(dialog).getByRole('link', { name: '在飞书中修改' })
  expect(link.getAttribute('href')).toBe(imported.url)
  expect(link.getAttribute('target')).toBe('_blank')
  expect(link.getAttribute('rel')?.split(' ')).toContain('noopener')
  fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }))
  fireEvent.click(screen.getByRole('button', { name: '月' }))
  const cell = await screen.findByRole('button', { name: Number(date.slice(8)) + ' 3 项' })
  expect(cell.parentElement!.matches('.month')).toBe(true)
  fireEvent.click(cell)
  await screen.findByText('我排的时间')
  expect(document.querySelectorAll('.day')).toHaveLength(1)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('今日全天在跨夜安排之前，不计入安排时长，谷歌日历只读', async () => {
  const overnight = { ...own, start: addDays(date, -1) + 'T23:00:00+08:00', end: date + 'T01:30:00+08:00' }
  const google = { ...imported, source: 'google', url: null }
  fake({ 'GET /api/today': () => ({
    date, blocks: [overnight, google, busy], goals: [], focus: null, dueTasks: [], reviews: [], freeSlots: [],
  }) })
  render(<App />)
  expect(await screen.findByText(/安排了 1 小时 30 分钟/)).toBeTruthy()
  const agenda = within(screen.getByRole('heading', { name: '今天的安排' }).parentElement!)
  expect(agenda.getAllByText('全天')).toHaveLength(2)
  expect(agenda.getAllByRole('button').map(b => b.textContent)).toEqual(['出差', '忙碌', '整理材料'])
  expect(agenda.getAllByRole('checkbox')).toHaveLength(1)
  expect(agenda.getByText('谷歌日历')).toBeTruthy()
})

it('示例数据在今日和日历里展示全天、带链接的飞书日程和待同步安排', async () => {
  fake({})
  render(<App />)
  expect(await screen.findByText('全天')).toBeTruthy()
  expect(screen.getByText('飞书日程')).toBeTruthy()
  expect(screen.getByText(/待同步到飞书/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '日历' }))
  fireEvent.click(await screen.findByRole('button', { name: /项目例会.*飞书日程/ }))
  expect(screen.getByRole('link', { name: '在飞书中修改' })).toBeTruthy()
})

async function advance(ms = 60_000) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}

it.each([
  { view: '周', user: undefined, columns: 7, width: 400, offset: 464 },
  { view: '3 天', user: other.id, columns: 3, width: 200, offset: 152 },
])('$view 视图打开时横向露出今天，刷新后保留手动滚动位置', async ({ user, columns, width, offset }) => {
  vi.useFakeTimers()
  vi.setSystemTime('2026-12-25T10:00:00+08:00')
  const trip = { ...imported, start: midnight('2026-12-26'), end: midnight('2026-12-27') }
  const load = vi.fn().mockReturnValueOnce(list(trip)).mockReturnValue(list())
  fake({ 'GET /api/blocks': load })
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(width)
  vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockReturnValue(48 + columns * 104)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.matches('.dh.now')) return new DOMRect(180 + offset - this.closest('.cal')!.scrollLeft, 0, 104, 36)
    return new DOMRect(180, 0, this.matches('.hours') ? 48 : width, 36)
  })
  await act(async () => { render(<Calendar user={user} />) })
  const panel = document.querySelector('.cal')!
  expect(panel.querySelectorAll('.day')).toHaveLength(columns)
  expect(panel.scrollLeft).toBe(offset + 104 - width)
  panel.scrollLeft = 10
  await advance()
  expect(load).toHaveBeenCalledTimes(2)
  expect(document.querySelector('.cal')!.scrollLeft).toBe(10)
})

it.each(['#cal', '#today'])('%s 仅在可见时每分钟刷新，保留加载中的视图和正在编辑的内容', async path => {
  vi.useFakeTimers()
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  let finish: () => void
  const hold = new Promise<void>(resolve => { finish = resolve })
  const load = vi.fn().mockResolvedValueOnce([own]).mockImplementation(async () => { await hold; return [] })
  fake({
    'GET /api/blocks': async () => list(...await load()),
    'GET /api/today': async () => ({
      date, blocks: await load(), goals: [], focus: null, dueTasks: [], reviews: [], freeSlots: [],
    }),
  }, path)
  await act(async () => { render(<App />) })
  const button = screen.getByRole('button', { name: /^整理材料/ })
  await advance(59_999)
  expect(load).toHaveBeenCalledOnce()
  await advance(1)
  expect(load).toHaveBeenCalledTimes(2)
  expect(screen.queryByText('正在读取')).toBeNull()
  expect(button.isConnected).toBe(true)
  fireEvent.click(button)
  fireEvent.change(screen.getByLabelText('标题'), { target: { value: '正在改' } })
  await act(async () => { finish() })
  await advance()
  expect(load).toHaveBeenCalledTimes(3)
  expect(screen.getByDisplayValue('正在改')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '关闭' }))
  fireEvent.click(screen.getByRole('button', { name: '放弃修改' }))
  expect(button.isConnected).toBe(false)
  visibility.mockReturnValue('hidden')
  await advance()
  expect(load).toHaveBeenCalledTimes(3)
  cleanup()
  visibility.mockReturnValue('visible')
  await advance()
  expect(load).toHaveBeenCalledTimes(3)
})

it('日历拖动和写入期间暂停自动刷新，写入结束后恢复', async () => {
  vi.useFakeTimers()
  const load = vi.fn(() => list(own))
  let finish: () => void
  const hold = new Promise<void>(resolve => { finish = resolve })
  const move = vi.fn(async () => { await hold; return { ...own, overlaps: [] } })
  fake({ 'GET /api/blocks': load, ['PATCH /api/blocks/' + own.id]: move }, '#cal')
  await act(async () => { render(<App />) })
  const block = screen.getByRole('button', { name: /^整理材料/ })
  const column = block.parentElement!
  fireEvent.pointerMove(column, { ...mouse, clientY: 54 })
  expect(screen.getByText('09:00–10:00')).toBeTruthy()
  fireEvent.dragStart(block)
  fireEvent.dragOver(column)
  expect(screen.queryByText('09:00–10:00')).toBeNull()
  expect(column.querySelector('.drop-at')).toBeTruthy()
  await advance()
  expect(load).toHaveBeenCalledOnce()
  fireEvent.drop(column)
  expect(move).toHaveBeenCalledOnce()
  fireEvent.pointerMove(column, { ...mouse, clientY: 54 })
  fireEvent.click(column, { clientY: 54 })
  expect(screen.queryByText('09:00–10:00')).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
  await advance()
  expect(load).toHaveBeenCalledOnce()
  await act(async () => { finish() })
  expect(load).toHaveBeenCalledTimes(2)
  await advance()
  expect(load).toHaveBeenCalledTimes(3)
})

it('今日完成安排时暂停自动刷新，恢复可见也不抢先读取', async () => {
  vi.useFakeTimers()
  const load = vi.fn(() => ({ date, blocks: [own], goals: [], focus: null, dueTasks: [], reviews: [], freeSlots: [] }))
  let finish: () => void
  const hold = new Promise<void>(resolve => { finish = resolve })
  fake({
    'GET /api/today': load,
    ['PATCH /api/blocks/' + own.id]: async () => { await hold; return { ...own, status: 'done', overlaps: [] } },
  })
  await act(async () => { render(<App />) })
  fireEvent.click(screen.getByRole('checkbox', { name: '完成安排：' + own.title }))
  await advance()
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(load).toHaveBeenCalledOnce()
  await act(async () => { finish() })
  expect(load).toHaveBeenCalledTimes(2)
})

it('日历支持拖入待办和移动已有安排，飞书日程保持只读', async () => {
  const id = crypto.randomUUID()
  const base = { id, owner: self, ...slot, busyOnly: false, allDay: false, url: null, status: 'planned', canEdit: true, title: task.title,
    goal: null, task: null, version: 1, createdAt: now, updatedAt: now, visibility: task.visibility, source: 'app', sync: 'pending' }
  const meeting = { ...base, id: crypto.randomUUID(), title: '外部会议', source: 'feishu', canEdit: false, sync: 'none' }
  const post = vi.fn(() => ({ ...base, overlaps: [] }))
  const move = vi.fn(() => ({ ...base, version: 2, overlaps: [] }))
  fake({
    'GET /api/tasks': () => list(task),
    'GET /api/blocks': () => list(base, meeting),
    'POST /api/blocks': post,
    ['PATCH /api/blocks/' + id]: move,
  }, '#cal')
  render(<App />)
  const block = await screen.findByRole('button', { name: /^准备合同/ })
  const target = block.parentElement!
  const pending = await screen.findByRole('button', { name: '排期 准备合同' })
  fireEvent.dragStart(pending)
  fireEvent.dragOver(target)
  fireEvent.drop(target)
  await screen.findByText('已排期')
  expect(post).toHaveBeenCalledWith(expect.objectContaining({ taskId: task.id }), expect.any(URL), expect.anything())
  fireEvent.dragStart(block)
  fireEvent.drop(target)
  await screen.findByText('已调整时间')
  expect(move).toHaveBeenCalledWith(expect.objectContaining({ version: 1 }), expect.any(URL), expect.anything())
  await click(/^外部会议/)
  expect(within(screen.getByRole('dialog')).getByText(/飞书日程/)).toBeTruthy()
  expect(screen.queryByRole('link', { name: '在飞书中修改' })).toBeNull()
  expect(screen.queryByText('保存')).toBeNull()
})
