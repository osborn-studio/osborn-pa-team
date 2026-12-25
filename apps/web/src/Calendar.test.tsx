import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { IdempotencyKey, UpdateBlock, type Block } from '@ospa/contract'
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
  expect(await screen.findByRole('button', { name: Number(date.slice(8)) + ' 3 项' })).toBeTruthy()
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
  expect(within(dialog).getByText(/10:00 至 .*11:00/)).toBeTruthy()
  expect(within(dialog).getByText(new RegExp(name))).toBeTruthy()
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
  const dialog = within(screen.getByRole('dialog', { name: '编辑安排' }))
  fireEvent.change(dialog.getByLabelText('标题'), { target: { value: '校对材料' } })
  expect(dialog.getByText('没有写进飞书日历')).toBeTruthy()
  await act(async () => { fireEvent.click(dialog.getByRole('button', { name: '重试' })) })
  expect(sync).toHaveBeenCalledOnce()
  const post = fetcher.mock.calls.find(([path]) => path === '/api/calendar/sync')
  IdempotencyKey.parse(new Headers(post?.[1]?.headers).get('Idempotency-Key'))
  expect(patch).not.toHaveBeenCalled()
  expect(dialog.getByDisplayValue('校对材料')).toBeTruthy()
  fireEvent.click(dialog.getByRole('button', { name: '保存' }))
  await screen.findByText('安排已更新')
  expect(patch.mock.calls[0]?.[0]).toMatchObject({ title: '校对材料', version: 1 })
  expect(patch.mock.calls[0]?.[0]).not.toHaveProperty('start')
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
  expect(agenda.getAllByRole('button').map(b => b.textContent)).toEqual(['出差', '忙碌', '整理材料', '完成'])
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
  expect(screen.queryByText('正在加载…')).toBeNull()
  expect(button.isConnected).toBe(true)
  fireEvent.click(button)
  fireEvent.change(screen.getByLabelText('标题'), { target: { value: '正在改' } })
  await act(async () => { finish() })
  await advance()
  expect(load).toHaveBeenCalledTimes(3)
  expect(screen.getByDisplayValue('正在改')).toBeTruthy()
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  fireEvent.click(screen.getByRole('button', { name: '关闭' }))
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
  fireEvent.dragStart(block)
  fireEvent.dragOver(block.parentElement!)
  await advance()
  expect(load).toHaveBeenCalledOnce()
  fireEvent.drop(block.parentElement!)
  expect(move).toHaveBeenCalledOnce()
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
  fireEvent.click(screen.getByRole('button', { name: '完成' }))
  await advance()
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(load).toHaveBeenCalledOnce()
  await act(async () => { finish() })
  expect(load).toHaveBeenCalledTimes(2)
})
