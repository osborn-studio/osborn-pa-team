import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CreateBlock, UpdateBlock, type Block, type Task } from '@ospa/contract'
import { App } from './App'
import { Calendar } from './Calendar'
import { addDays, dayName, monday, monthDay, today, weekday } from './dates'
import { fake, list, me, now, other, self } from './fake'
import { Account } from './ui'

afterEach(async () => {
  cleanup()
  vi.useRealTimers()
  await waitFor(() => expect(history.state?.ospaPanel).toBeUndefined())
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

function expectDraft(day: string, time: string) {
  const dialog = within(screen.getByRole('dialog', { name: '新建' }))
  const prefix = monday(day) === monday(today()) ? '' : monthDay(day) + '，'
  expect(dialog.getByText(prefix + weekday(day) + ' ' + time)).toBeTruthy()
  expect(document.querySelector('.plan-preview')?.closest('[data-day],[data-mday]')?.getAttribute(
    document.querySelector('.plan-month') ? 'data-mday' : 'data-day')).toBe(day)
  return dialog
}

const mouse = { pointerType: 'mouse', pointerId: 1, clientX: 20, button: 0, buttons: 1 }

function columns() {
  const nodes = Array.from(document.querySelectorAll<HTMLElement>('[data-day]'))
  nodes.forEach((node, index) => {
    vi.spyOn(node, 'getBoundingClientRect').mockReturnValue(new DOMRect(index * 120, 0, 120, parseFloat(node.style.height)))
  })
  return nodes
}

async function ready() {
  await screen.findByRole('button', { name: '显示全天 24 小时' })
  return columns()[0]!
}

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

it('点击周视图空白，按上海日期和半小时起点快速保存半小时安排', async () => {
  let saved: CreateBlock | undefined
  fake({
    'GET /api/blocks': () => list(),
    'POST /api/blocks': body => {
      saved = CreateBlock.parse(body)
      return { ...own, ...saved, overlaps: [] }
    },
  }, '#cal')
  render(<App />)
  await ready()
  const tuesday = addDays(monday(date), 1)
  fireEvent.click(columns()[1]!, { clientY: 5.75 * 60 })
  const dialog = expectDraft(tuesday, '14:30–15:00')
  expect(document.activeElement).toBe(dialog.getByLabelText('任务名称'))
  fireEvent.click(dialog.getByRole('button', { name: '安排' }))
  fireEvent.change(dialog.getByLabelText('安排名称'), { target: { value: '对账' } })
  fireEvent.click(dialog.getByRole('button', { name: '保存' }))
  await screen.findByText(/安排已建好，排在周二 14:30–15:00/)
  expect(saved).toMatchObject({ title: '对账', start: tuesday + 'T14:30:00+08:00', end: tuesday + 'T15:00:00+08:00' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(columns().length).toBeGreaterThanOrEqual(5)
})

it.each([null, addDays(date, 2)])('快速新建转到更多设置保留名称和时间，截止日期默认留空，保存为 %s', async dueDate => {
  const create = vi.fn(() => ({ ...task, dueDate }))
  fake({
    'GET /api/blocks': () => list(), 'POST /api/tasks': create,
    'POST /api/blocks': body => {
      const { start, end } = CreateBlock.parse(body)
      return { ...own, start, end, title: task.title, overlaps: [] }
    },
  }, '#cal')
  render(<App />)
  fireEvent.click(await ready(), { clientY: 60 })
  fireEvent.change(screen.getByLabelText('任务名称'), { target: { value: task.title } })
  await click('更多设置')
  expect(screen.getByDisplayValue(task.title)).toBe(screen.getByLabelText('任务名称'))
  const time = screen.getByRole('radio', { name: dayName(monday(date)) + ' 10:00–10:30', checked: true })
  expect(screen.getByText(/无截止日期/)).toBeTruthy()
  fireEvent.click(screen.getByText('更多设置'))
  const due = screen.getByLabelText<HTMLInputElement>('截止日期')
  expect(due.value).toBe('')
  fireEvent.click(screen.getByRole('radio', { name: '先不排' }))
  expect(due.value).toBe('')
  fireEvent.click(time)
  if (dueDate) fireEvent.change(due, { target: { value: dueDate } })
  await click('保存任务')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ title: task.title, dueDate }), expect.anything(), expect.anything())
})

it('日历顶栏新建任务仍显示今天为默认截止日期', async () => {
  fake({}, '#cal')
  render(<App />)
  await click('新建')
  expect(screen.getByText(/截止今天/)).toBeTruthy()
  fireEvent.click(screen.getByText('更多设置'))
  expect(screen.getByLabelText<HTMLInputElement>('截止日期').value).toBe(date)
})

it.each([[1, 2.5], [2.5, 1]])('从第 %s 小时画到第 %s 小时，正反方向均按指针起止时间预览和新建', async (from, to) => {
  fake({ 'GET /api/blocks': () => list() }, '#cal')
  render(<App />)
  const column = await ready()
  fireEvent.pointerDown(column, { ...mouse, clientY: from * 60 })
  fireEvent.pointerMove(column, { ...mouse, clientY: to * 60 })
  expect(column.querySelector('.plan-preview')?.textContent).toBe('10:00–11:30')
  fireEvent.pointerUp(column, { ...mouse, clientY: to * 60 })
  expectDraft(monday(date), '10:00–11:30')
  expect(document.querySelector('.plan-drag-label')).toBeNull()
  fireEvent.click(column, { clientY: to * 60, detail: 1 })
  expectDraft(monday(date), '10:00–11:30')
})

it.each([60, 92])('每小时 %i 像素时，只有画时段会把刻线前不足 3 像素的起点算在该刻', async pixels => {
  vi.stubGlobal('matchMedia', () => ({ matches: pixels === 92 }))
  fake({ 'GET /api/blocks': () => list() })
  render(<Calendar />)
  const column = await ready()
  const near = { ...mouse, clientY: 4 * pixels - 2.5 }
  function draw(clientY: number) {
    fireEvent.pointerDown(column, { ...mouse, clientY })
    fireEvent.pointerMove(column, { ...mouse, clientY: 5 * pixels })
    const preview = column.querySelector('.plan-preview')?.textContent
    fireEvent.pointerCancel(column, mouse)
    return preview
  }
  expect(draw(near.clientY)).toBe('13:00–14:00')
  expect(draw(4.25 * pixels - 1)).toBe('13:15–14:00')
  expect(draw(4 * pixels - 3)).toBe('12:45–14:00')
  fireEvent.pointerMove(column, { ...near, buttons: 0 })
  expect(column.querySelector('.plan-preview')?.textContent).toBe('12:30–13:00')
  fireEvent.pointerDown(column, near)
  fireEvent.pointerUp(column, near)
  fireEvent.click(column, near)
  expectDraft(column.dataset.day!, '12:30–13:00')
})

it('有清晨安排时按实际起点预览，离开列时隐藏，同一格内轻点建半小时', async () => {
  fake({ 'GET /api/blocks': () => list({ ...own, start: date + 'T06:30:00+08:00', end: date + 'T07:00:00+08:00' }) }, '#cal')
  render(<App />)
  await ready()
  const column = document.querySelector('[data-day="' + date + '"]')!
  fireEvent.pointerMove(column, { ...mouse, buttons: 0, clientY: 180 })
  expect(screen.getByText('9:00–9:30')).toBeTruthy()
  fireEvent.pointerLeave(column)
  expect(screen.queryByText('9:00–9:30')).toBeNull()
  fireEvent.pointerDown(column, { ...mouse, clientY: 180 })
  fireEvent.pointerUp(column, { ...mouse, clientY: 181 })
  fireEvent.click(column, { clientY: 181 })
  expectDraft(date, '9:00–9:30')
})

it('拖出原列取消选取，在另一列松开不预览也不新建', async () => {
  fake({ 'GET /api/blocks': () => list() }, '#cal')
  render(<App />)
  const first = await ready()
  const second = columns()[1]!
  fireEvent.pointerDown(first, { ...mouse, clientY: 60 })
  fireEvent.pointerMove(second, { ...mouse, clientX: 140, clientY: 180 })
  expect(document.querySelector('.plan-preview')).toBeNull()
  fireEvent.pointerUp(second, { ...mouse, clientX: 140, clientY: 180 })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByText('已取消，没有改动')).toBeTruthy()
})

it('右键和中键不新建，移到已有安排时隐藏预览，点击只打开编辑', async () => {
  fake({ 'GET /api/blocks': () => list(own) }, '#cal')
  render(<App />)
  await ready()
  const block = await screen.findByRole('button', { name: /^整理材料/ })
  const column = block.closest('[data-day]')!
  for (const button of [1, 2]) {
    fireEvent.pointerDown(column, { ...mouse, button, clientY: 60 })
    fireEvent.pointerUp(column, { ...mouse, button, clientY: 240 })
    fireEvent.click(column, { button, clientY: 240 })
  }
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.pointerMove(column, { ...mouse, buttons: 0, clientY: 0 })
  expect(screen.getByText('9:00–9:30')).toBeTruthy()
  fireEvent.pointerOver(block, { ...mouse, clientY: 60 })
  expect(screen.queryByText('9:00–9:30')).toBeNull()
  fireEvent.click(within(block).getByText('10:00–11:00'))
  expect(screen.getByRole('dialog', { name: own.title })).toBeTruthy()
  expect(screen.getAllByRole('dialog')).toHaveLength(1)
})

it.each(['touch', 'pen'])('日视图用 %s 滚动时不预览或选时段，轻点才新建', async pointerType => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  fake({ 'GET /api/blocks': () => list() }, '#cal')
  render(<App />)
  const column = await ready()
  expect(fireEvent.pointerDown(column, { ...mouse, pointerType, clientY: 92 })).toBe(true)
  expect(fireEvent.pointerMove(column, { ...mouse, pointerType, clientY: 184 })).toBe(true)
  expect(column.querySelector('.plan-preview')).toBeNull()
  fireEvent.pointerUp(column, { ...mouse, pointerType, clientY: 184 })
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(column, { clientY: 184 })
  expectDraft(date, '11:00–11:30')
})

it('展开全天后能选晚间和午夜前半小时，换周和切到日视图仍显示全天', async () => {
  fake({ 'GET /api/blocks': () => list() }, '#cal')
  render(<App />)
  await click('显示全天 24 小时')
  expect(screen.getByText('1:00')).toBeTruthy()
  expect(screen.getByText('23:00')).toBeTruthy()
  expect(document.querySelector<HTMLElement>('.plan-hours')!.style.height).toBe(24 * 60 + 'px')
  const first = columns()[0]!
  fireEvent.pointerOver(first, { ...mouse, buttons: 0, clientY: 0 })
  expect(screen.getByText('0:00–0:30')).toBeTruthy()
  fireEvent.click(first, { clientY: 20.5 * 60 })
  const dialog = expectDraft(monday(date), '20:30–21:00')
  fireEvent.click(dialog.getByRole('button', { name: '关闭' }))
  await click('下一周')
  await screen.findByText('23:00')
  await click('日')
  await screen.findByText('23:00')
  const column = columns()[0]!
  fireEvent.pointerMove(column, { ...mouse, buttons: 0, clientY: 23.75 * 60 })
  expect(screen.getByText('23:30–0:00')).toBeTruthy()
  expect(column.querySelector<HTMLElement>('.plan-preview')!.style.height).toBe('30px')
  fireEvent.click(column, { clientY: 23.75 * 60 })
  expectDraft(addDays(date, 7), '23:30–0:00')
  await click('关闭')
  await click('只看工作时间')
  expect(screen.queryByText('23:00')).toBeNull()
})

it('电脑月视图点空白在当天快速新建，点日期切到日视图', async () => {
  fake({ 'GET /api/blocks': () => list<Block>(own, imported, busy) }, '#cal')
  render(<App />)
  await click('月')
  const day = addDays(date, date.endsWith('01') ? 1 : -1)
  const number = await screen.findByRole('button', { name: monthDay(day) + '，0 件安排' })
  fireEvent.click(number.parentElement!)
  const dialog = expectDraft(day, '9:00–9:30')
  fireEvent.click(dialog.getByRole('button', { name: '关闭' }))
  const current = screen.getByRole('button', { name: monthDay(date) + '，3 件安排' })
  expect(current.getAttribute('aria-current')).toBe('date')
  fireEvent.click(current)
  await ready()
  expect(columns()).toHaveLength(1)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('从飞书链接定位半年后的上海日期并只打开一次，保留其他参数', async () => {
  const day = addDays(date, 183)
  const block = { ...own, start: day + 'T17:00:00Z', end: day + 'T18:00:00Z' }
  const load = vi.fn(() => block)
  fake({ 'GET /api/blocks': () => list(), ['GET /api/blocks/' + own.id]: load }, '?org=ax&block=' + own.id + '#cal')
  render(<App />)
  expect(await screen.findByRole('region', { name: '日历' })).toBeTruthy()
  await screen.findByRole('dialog', { name: own.title })
  expect(location.search).toBe('?org=ax')
  expect(columns()[0]?.dataset.day).toBe(addDays(day, 1))
  await click('关闭')
  cleanup()
  render(<App />)
  await ready()
  expect(load).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it.each(['blocks', 'tasks', 'goals', 'today'])('飞书链接跨周等 %s 读完再打开，表单后面能看到安排', async last => {
  const day = addDays(date, 14)
  const block = { ...own, start: day + 'T10:00:00+08:00', end: day + 'T11:00:00+08:00' }
  let finish!: () => void
  const hold = new Promise<void>(resolve => { finish = resolve })
  fake({
    ['GET /api/blocks/' + own.id]: () => block,
    'GET /api/blocks': async (_, url) => {
      const from = url.searchParams.get('from')
      if (from === monday(date)) return list()
      if (from === monday(day) && last === 'blocks') await hold
      return list(block)
    },
    'GET /api/tasks': async () => { if (last === 'tasks') await hold; return list(task) },
    'GET /api/goals': async () => { if (last === 'goals') await hold; return list() },
    'GET /api/today': async () => {
      if (last === 'today') await hold
      return { date, blocks: [], goals: [], focus: null, dueTasks: [], reviews: [], freeSlots: [] }
    },
  }, '?block=' + own.id + '#cal')
  await act(async () => { render(<App />) })
  const column = document.querySelector<HTMLElement>('[data-day="' + day + '"]')!
  expect(column).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
  await act(async () => { finish() })
  expect(screen.getByRole('dialog', { name: block.title })).toBeTruthy()
  expect(within(column).getByRole('button', { name: /^整理材料/ })).toBeTruthy()
  expect(screen.getByRole('button', { name: '排期 准备合同' })).toBeTruthy()
  expect(screen.getByText('目标都完成了。')).toBeTruthy()
})

it.each(['滚动', '换天', '打开其他安排'])('飞书链接读取期间%s，目标读取失败后只在仍等待时打开', async action => {
  let finish!: () => void
  const hold = new Promise<void>(resolve => { finish = resolve })
  fake({
    'GET /api/blocks': () => list<Block>(own, imported),
    ['GET /api/blocks/' + own.id]: async () => {
      if (action === '打开其他安排') await hold
      return own
    },
    'GET /api/goals': async () => { await hold; throw new Error('断网') },
  }, '?block=' + own.id + '#cal')
  await act(async () => { render(<App />) })
  expect(screen.queryByRole('dialog')).toBeNull()
  if (action === '滚动') {
    const column = columns()[0]!
    fireEvent.pointerDown(column, { ...mouse, pointerType: 'touch' })
    fireEvent.pointerCancel(column, { ...mouse, pointerType: 'touch' })
  }
  if (action === '换天') await click('下一天')
  if (action === '打开其他安排') {
    await click(/^出差/)
    const dialog = screen.getByRole('dialog', { name: imported.title })
    fireEvent.click(within(dialog.querySelector('footer')!).getByRole('button', { name: '关闭' }))
  }
  await act(async () => { finish() })
  expect(screen.getByText('没有读到目标')).toBeTruthy()
  expect(!!screen.queryByRole('dialog', { name: own.title })).toBe(action === '滚动')
})

it('日历和任务读取失败，飞书链接仍等今日议程返回后再打开', async () => {
  let finish!: () => void
  const hold = new Promise<void>(resolve => { finish = resolve })
  fake({
    'GET /api/blocks': () => { throw new Error('断网') },
    ['GET /api/blocks/' + own.id]: () => own,
    'GET /api/tasks': () => { throw new Error('断网') },
    'GET /api/today': async () => { await hold; throw new Error('断网') },
  }, '?block=' + own.id + '#cal')
  await act(async () => { render(<App />) })
  expect(screen.getByText('没有读到日历安排')).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
  await act(async () => { finish() })
  expect(screen.getByRole('dialog', { name: own.title })).toBeTruthy()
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
  expect(hidden.closest('.plan-allday')).toBe(events[1]!.closest('.plan-allday'))
  expect(document.querySelectorAll('[data-day] .plan-entry')).toHaveLength(1)
  expect(screen.queryByText('1:00')).toBeNull()
  expect(screen.getByText('飞书日程，只读')).toBeTruthy()
  expect(hidden.getAttribute('aria-label')).not.toMatch(/飞书|谷歌|任务/)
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
  expect(screen.getByRole('heading', { name: '安排', level: 2 })).toBeTruthy()
  const column = columns()[0]!
  fireEvent.pointerMove(column, { ...mouse, clientY: 54 })
  expect(column.querySelector('.plan-preview')).toBeNull()
  fireEvent.click(column, { clientY: 54 })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByText('显示全天 24 小时')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '月' }))
  const cell = await screen.findByRole('button', { name: monthDay(date) + '，1 件安排' })
  expect(!!cell.closest('.plan-month')).toBe(true)
  fireEvent.click(cell)
  await screen.findByRole('group', { name: '选择日期' })
  expect(columns()).toHaveLength(1)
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
  const cell = await screen.findByRole('button', { name: monthDay(date) + '，3 件安排' })
  expect(!!cell.closest('.plan-month')).toBe(true)
  fireEvent.click(cell)
  expect(screen.getByRole('heading', { name: weekday(date) + '，' + monthDay(date) + ' 3' })).toBeTruthy()
  expect(columns()).toHaveLength(0)
  expect(screen.getByRole('button', { name: /^整理材料/ })).toBeTruthy()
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
  const nav = within(screen.getByRole('navigation', { name: '主导航' }))
  fireEvent.click(nav.getByRole('link', { name: '排期' }))
  fireEvent.click(await screen.findByRole('button', { name: /项目例会.*飞书日程/ }))
  expect(screen.getByRole('link', { name: '在飞书中修改' })).toBeTruthy()
})

async function advance(ms = 60_000) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}

it.each([
  { view: '周', user: undefined, count: 6 },
  { view: '3 天', user: other.id, count: 3 },
])('$view 视图按容器分栏露出今天，刷新后保留同一日历和滚动位置', async ({ user, count }) => {
  vi.useFakeTimers()
  vi.setSystemTime('2026-12-25T10:00:00+08:00')
  const trip = { ...imported, start: midnight('2026-12-26'), end: midnight('2026-12-27') }
  const load = vi.fn().mockReturnValueOnce(list(trip)).mockReturnValue(list())
  fake({ 'GET /api/blocks': load })
  await act(async () => { render(<Calendar user={user} />) })
  const panel = document.querySelector('.plan-grid')!
  expect(columns()).toHaveLength(count)
  expect(panel.querySelector('[data-day="2026-12-25"][aria-current=date]')).toBeTruthy()
  expect(panel.scrollLeft).toBe(0)
  panel.scrollLeft = 10
  await advance()
  expect(load).toHaveBeenCalledTimes(2)
  expect(document.querySelector('.plan-grid')).toBe(panel)
  expect(panel.scrollLeft).toBe(10)
  expect(columns()).toHaveLength(user ? 3 : 5)
})

it.each(['#cal', '#today'])('%s 仅在可见时每分钟刷新，保留加载中的视图和正在编辑的内容', async path => {
  vi.useFakeTimers()
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  let finish: () => void
  const hold = new Promise<void>(resolve => { finish = resolve })
  const load = vi.fn().mockResolvedValueOnce([own]).mockImplementation(async () => { await hold; return [] })
  const editorReads: string[] = []
  fake({
    'GET /api/blocks': async () => list(...await load()),
    'GET /api/today': async (_, url) => {
      if (url.search) editorReads.push(url.search)
      const blocks = path === '#today' && !url.search ? await load() : []
      return { date, blocks, goals: [], focus: null, dueTasks: [], reviews: [], freeSlots: [] }
    },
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
  const editor = within(screen.getByRole('dialog', { name: own.title }))
  const title = editor.getByLabelText('安排名称')
  fireEvent.change(title, { target: { value: '正在改' } })
  await act(async () => { finish() })
  await advance()
  expect(load).toHaveBeenCalledTimes(3)
  expect(editorReads).toEqual(['?date=' + date])
  expect(screen.getByDisplayValue('正在改')).toBe(title)
  fireEvent.click(editor.getByRole('button', { name: '关闭' }))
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
  columns()
  const column = block.closest<HTMLElement>('[data-day]')!
  const clientX = column.getBoundingClientRect().left + 20
  fireEvent.pointerMove(column, { ...mouse, buttons: 0, clientX, clientY: 0 })
  expect(screen.getByText('9:00–9:30')).toBeTruthy()
  fireEvent.pointerDown(block, { ...mouse, clientX, clientY: 65 })
  fireEvent.pointerMove(column, { ...mouse, clientX, clientY: 5 })
  expect(screen.queryByText('9:00–9:30')).toBeNull()
  expect(column.querySelector('.plan-preview')?.textContent).toBe('9:00–10:00')
  await advance()
  expect(load).toHaveBeenCalledOnce()
  fireEvent.pointerUp(column, { ...mouse, clientX, clientY: 5 })
  expect(move).toHaveBeenCalledOnce()
  expect(column.textContent).toContain('正在保存')
  fireEvent.pointerMove(column, { ...mouse, clientY: 60 })
  fireEvent.click(column, { clientY: 60 })
  expect(screen.queryByText('9:00–9:30')).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()

  await advance()
  expect(load).toHaveBeenCalledOnce()
  await act(async () => { finish() })
  expect(load).toHaveBeenCalledTimes(2)
  await advance()
  expect(load).toHaveBeenCalledTimes(3)
})

it.each(['拖动取消', '打开对话框'])('首次读取今日议程时%s，待排任务不会卡在正在读取', async how => {
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const load = vi.fn(async (_: unknown, url: URL) => {
    await held
    return { date, blocks: [], focus: null, goals: [], dueTasks: [], reviews: [], freeSlots: [] }
  })
  fake({ 'GET /api/blocks': () => list(own), 'GET /api/tasks': () => list(task), 'GET /api/today': load })
  await act(async () => { render(<Account value={me}><Calendar /></Account>) })
  const entry = screen.getByRole('button', { name: /^整理材料/ })
  if (how === '拖动取消') {
    fireEvent.pointerDown(entry, { ...mouse, clientY: 10 })
    fireEvent.pointerMove(window, { ...mouse, clientY: 30 })
  } else fireEvent.click(entry)
  await act(async () => { release() })
  if (how === '拖动取消') {
    expect(screen.queryByText(task.title)).toBeNull()
    fireEvent.keyDown(window, { key: 'Escape' })
  } else expect(screen.getByRole('dialog')).toBeTruthy()
  expect(screen.getByText(task.title)).toBeTruthy()
  expect(load.mock.calls.map(([, url]) => url.search)).toEqual(how === '拖动取消' ? [''] : ['', '?date=' + date])
})

it('勾选后拖动另一段安排，读取结果等到取消拖动时才显示', async () => {
  const second = { ...own, id: crypto.randomUUID(), title: '第二段' }
  let current: Block = own
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const load = vi.fn(async () => {
    if (current.status === 'done') await held
    return list<Block>(current, second)
  })
  fake({ 'GET /api/blocks': load, ['PATCH /api/blocks/' + own.id]: () => {
    current = { ...own, version: 2, status: 'done' }
    return { ...current, overlaps: [] }
  } })
  await act(async () => { render(<Calendar />) })
  await act(async () => { fireEvent.click(screen.getByRole('checkbox', { name: '完成安排：整理材料' })) })
  fireEvent.pointerDown(screen.getByRole('button', { name: /^第二段/ }), { ...mouse, clientY: 10 })
  fireEvent.pointerMove(window, { ...mouse, clientY: 30 })
  await act(async () => { release() })
  expect(screen.queryByRole('checkbox', { name: '取消完成安排：整理材料' })).toBeNull()
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(screen.getByRole('checkbox', { name: '取消完成安排：整理材料' })).toBeTruthy()
  expect(load).toHaveBeenCalledTimes(2)
})

it('拖动中多次刷新，放下时只应用最新一次，迟到的旧列表不能覆盖', async () => {
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const load = vi.fn().mockReturnValueOnce(list(own))
    .mockReturnValueOnce(list({ ...own, title: '已过期' }))
    .mockImplementationOnce(async () => { await held; return list() })
    .mockReturnValue(list({ ...own, title: '最新安排' }))
  fake({ 'GET /api/blocks': load })
  await act(async () => { render(<Calendar />) })
  fireEvent.dragStart(window)
  for (let i = 0; i < 3; i++) {
    await act(async () => { window.dispatchEvent(new Event('data-changed')) })
    expect(screen.getByText(own.title)).toBeTruthy()
  }
  fireEvent.drop(window)
  expect(screen.getByText('最新安排')).toBeTruthy()
  await act(async () => { release() })
  fireEvent.dragEnd(window)
  expect(screen.getByText('最新安排')).toBeTruthy()
  expect(load).toHaveBeenCalledTimes(4)
})

it('拖动结束前刚收到刷新通知，跳过过期的暂存结果，等待读取新列表', async () => {
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const load = vi.fn().mockReturnValueOnce(list(own)).mockReturnValueOnce(list({ ...own, title: '已过期' }))
    .mockImplementation(async () => { await held; return list({ ...own, title: '最新安排' }) })
  fake({ 'GET /api/blocks': load })
  await act(async () => { render(<Calendar />) })
  fireEvent.dragStart(window)
  await act(async () => { window.dispatchEvent(new Event('data-changed')) })
  await act(async () => {
    window.dispatchEvent(new Event('data-changed'))
    window.dispatchEvent(new Event('dragend'))
  })
  expect(screen.queryByText('已过期')).toBeNull()
  await act(async () => { release() })
  expect(screen.getByText('最新安排')).toBeTruthy()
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
  const extra = { ...base, id: crypto.randomUUID(), title: '新排的时间', start: date + 'T11:00:00+08:00', end: date + 'T11:30:00+08:00' }
  const saved = [base, meeting]
  const post = vi.fn(() => { saved.push(extra); return { ...extra, overlaps: [] } })
  const move = vi.fn((body: unknown) => ({ ...base, ...UpdateBlock.parse(body), version: 2, overlaps: [] }))
  fake({
    'GET /api/tasks': () => list(task),
    'GET /api/blocks': () => list(...saved),
    'POST /api/blocks': post,
    ['PATCH /api/blocks/' + id]: move,
  }, '#cal')
  render(<App />)
  const block = await screen.findByRole('button', { name: /^准备合同/ })
  columns()
  const target = block.closest<HTMLElement>('[data-day]')!
  const clientX = target.getBoundingClientRect().left + 20
  const pending = await screen.findByRole('button', { name: '排期 准备合同' })
  fireEvent.pointerDown(pending, { ...mouse, clientX: -20, clientY: 120 })
  fireEvent.pointerMove(target, { ...mouse, clientX, clientY: 120 })
  fireEvent.pointerUp(target, { ...mouse, clientX, clientY: 120 })
  await screen.findByText(/已排到 周. 11:00–11:30/)
  await waitFor(() => expect(target.textContent).not.toContain('正在保存'))
  expect(post).toHaveBeenCalledWith(expect.objectContaining({ taskId: task.id, start: extra.start, end: extra.end }), expect.any(URL), expect.anything())
  fireEvent.pointerDown(block, { ...mouse, clientX, clientY: 70 })
  fireEvent.pointerMove(target, { ...mouse, clientX, clientY: 190 })
  fireEvent.pointerUp(target, { ...mouse, clientX, clientY: 190 })
  await screen.findByText(/已改到 周. 12:00–13:00/)
  expect(move).toHaveBeenCalledWith(expect.objectContaining({ version: 1 }), expect.any(URL), expect.anything())
  await click(/^外部会议/)
  expect(within(screen.getByRole('dialog')).getByText(/飞书日程/)).toBeTruthy()
  expect(screen.queryByRole('link', { name: '在飞书中修改' })).toBeNull()
  expect(screen.queryByText('保存安排')).toBeNull()
  expect(screen.getByRole('dialog').querySelector('form')).toBeNull()
})

it.each(['已删除', '无权限', '仅忙碌', '已取消'])('飞书链接指向%s的安排时只提示一次', async state => {
  const load = vi.fn(() => {
    if (state === '仅忙碌') return { ...busy, id: own.id }
    if (state === '已取消') return { ...own, status: 'cancelled' }
    if (state === '无权限') return Response.json({ error: { code: 'forbidden', message: '没有操作权限。' } }, { status: 403 })
    return Response.json({ error: { code: 'not_found', message: '找不到该记录。' } }, { status: 404 })
  })
  fake({ ['GET /api/blocks/' + own.id]: load }, '?block=' + own.id + '#cal')
  render(<App />)
  await screen.findByText('没有找到这段安排，可能已经删除，或者你没有权限查看。')
  expect(location.search).toBe('')
  expect(load).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('飞书安排链接的无效参数直接忽略', async () => {
  const load = vi.fn(() => list())
  fake({ 'GET /api/blocks': load }, '?block=invalid#cal')
  render(<App />)
  await ready()
  expect(load).toHaveBeenCalledTimes(1)
  expect(screen.queryByText(/没有找到这段安排/)).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('日、周共用整周，手机收窄保留日期，月末和跨年按上海日期翻页', async () => {
  vi.useFakeTimers()
  vi.setSystemTime('2026-12-31T16:00:00Z')
  const media = Object.assign(new EventTarget(), { matches: false })
  vi.stubGlobal('matchMedia', () => media)
  function resize(matches: boolean) {
    media.matches = matches
    media.dispatchEvent(Object.assign(new Event('change'), { matches }))
  }
  const load = vi.fn((_: unknown, url: URL) => { ranges.push(url.search); return list() })
  const ranges: string[] = []
  fake({ 'GET /api/blocks': load }, '#cal')
  await act(async () => { render(<App />) })
  expect(screen.getByText('12 月 28 日至 1 月 1 日')).toBeTruthy()
  expect(screen.getByRole('button', { name: '今天', pressed: true })).toBeTruthy()
  act(() => resize(true))
  expect(screen.queryByRole('button', { name: '周' })).toBeNull()
  expect(columns()[0]?.dataset.day).toBe('2027-01-01')
  fireEvent.click(screen.getByRole('button', { name: '周日，1 月 3 日' }))
  act(() => resize(false))
  fireEvent.click(screen.getByRole('button', { name: '周' }))
  expect(columns().map(c => c.dataset.day)).toEqual(['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-03'])
  expect(ranges).toEqual(['?from=2026-12-28&to=2027-01-03'])
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '月' })) })
  expect(ranges.at(-1)).toBe('?from=2027-01-01&to=2027-01-31')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下一月' })) })
  expect(ranges.at(-1)).toBe('?from=2027-02-01&to=2027-02-28')
  expect(screen.getByText('2027 年 2 月')).toBeTruthy()
})

it('周末跨夜按上海午夜拆分，取消的时间不占位', async () => {
  const fri = addDays(monday(date), 4)
  const sat = addDays(fri, 1)
  const overnight = { ...own, start: fri + 'T15:20:00Z', end: fri + 'T17:00:00Z' }
  fake({ 'GET /api/blocks': () => list<Block>(overnight, { ...own, id: crypto.randomUUID(), title: '已取消会议', status: 'cancelled' }) }, '#cal')
  render(<App />)
  await ready()
  expect(screen.getAllByRole('button', { name: /整理材料.*23:20–1:00/ }).map(b =>
    b.closest<HTMLElement>('[data-day]')!.dataset.day)).toEqual([fri, sat])
  expect(screen.queryByText('已取消会议')).toBeNull()
  expect(screen.getByText('0:00')).toBeTruthy()
  expect(screen.getByText('24:00')).toBeTruthy()
})

it('月格全天优先，显示四条，只补读看得见的关联任务', async () => {
  const rows = Array.from({ length: 5 }, (_, n) => ({
    ...own, id: crypto.randomUUID(), title: '记录' + n, task: { id: crypto.randomUUID(), ref: 'T-' + (n + 1), title: '任务' + n },
  }))
  const fetcher = fake({ 'GET /api/blocks': (_, url) => url.searchParams.get('from')!.endsWith('-01') &&
    Number(url.searchParams.get('to')!.slice(8)) > 27 ? list<Block>(...rows, imported) : list() }, '#cal')
  render(<App />)
  await click('月')
  const more = await screen.findByRole('button', { name: '还有 2 件' })
  const events = within(more.parentElement!).getAllByRole('button').slice(1, -1)
  expect(events.map(el => el.getAttribute('aria-label')?.split('，')[0])).toEqual(['出差', '记录0', '记录1', '记录2'])
  expect(fetcher.mock.calls.filter(([url]) => url.startsWith('/api/tasks/'))).toHaveLength(3)
  fireEvent.click(more)
  await ready()
  expect(columns()).toHaveLength(1)
})

it('换周读取失败保留框架，空白无法新建，重试后恢复', async () => {
  const load = vi.fn().mockReturnValueOnce(list()).mockRejectedValueOnce(new Error('请求中断')).mockReturnValue(list())
  fake({ 'GET /api/blocks': load }, '#cal')
  render(<App />)
  await ready()
  const grid = document.querySelector('.plan-grid')!
  fireEvent.click(screen.getByRole('button', { name: '下一周' }))
  expect(grid.isConnected).toBe(true)
  await screen.findByText('没有读到日历安排')
  expect(grid.isConnected).toBe(true)
  fireEvent.click(columns()[0]!)
  expect(screen.queryByRole('dialog')).toBeNull()
  await click('重新读取')
  await ready()
  expect(document.querySelector('.plan-grid')).toBe(grid)
})

it('同事视图不读清单，不暴露勾选、拖动、新建或编辑控件', async () => {
  const fetcher = fake({ 'GET /api/blocks': () => list<Block>(busy, own) })
  render(<Calendar user={other.id} />)
  const entry = await screen.findByRole('button', { name: /整理材料/ })
  expect(fetcher.mock.calls.every(([url]) => url.startsWith('/api/blocks?'))).toBe(true)
  expect(document.querySelector('[data-pool],[data-plan-drag],input[type=checkbox]')).toBeNull()
  fireEvent.click(entry)
  expect(screen.getByRole('dialog').querySelector('form')).toBeNull()
})

it('长按后在窗口边缘悬停换天，跨周读取中触点仍在原节点，松手后消失', async () => {
  vi.useFakeTimers()
  vi.setSystemTime('2027-01-03T01:00:00Z')
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  const finger = { ...mouse, pointerType: 'touch', clientX: 60, clientY: 120 }
  const trip = { ...own, start: '2027-01-03T02:00:00Z', end: '2027-01-03T03:00:00Z' }
  let finish!: () => void
  const hold = new Promise<void>(resolve => { finish = resolve })
  const load = vi.fn().mockReturnValueOnce(list(trip)).mockImplementation(async () => { await hold; return list() })
  fake({ 'GET /api/blocks': load }, '#cal')
  await act(async () => { render(<App />) })
  const entry = screen.getByRole('button', { name: /整理材料/ })
  const column = columns()[0]!
  fireEvent.pointerDown(entry, finger)
  await advance(300)
  fireEvent.pointerMove(column, { ...finger, clientX: innerWidth - 2 })
  await advance(660)
  expect(load).toHaveBeenCalledTimes(2)
  expect(entry.isConnected).toBe(true)
  expect(column.dataset.day).toBe('2027-01-04')
  await act(async () => { finish() })
  expect(entry.isConnected).toBe(true)
  fireEvent.pointerCancel(entry, finger)
  expect(entry.isConnected).toBe(false)
})

it('写了一半换周，读不到新一周时保留名字，不能提交，重选时间后恢复', async () => {
  const load = vi.fn().mockReturnValueOnce(list()).mockRejectedValueOnce(new Error('断网')).mockReturnValue(list())
  const post = vi.fn()
  fake({ 'GET /api/blocks': load, 'POST /api/tasks': post }, '#cal')
  render(<App />)
  fireEvent.click(await ready(), { clientY: 0 })
  const name = screen.getByLabelText('任务名称')
  fireEvent.change(name, { target: { value: '安排差旅' } })
  await click('下一周')
  await screen.findByText('没有读到日历安排')
  expect(screen.getByDisplayValue('安排差旅')).toBe(name)
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '保存' }).disabled).toBe(true)
  fireEvent.keyDown(name, { key: 'Enter' })
  expect(post).not.toHaveBeenCalled()
  await click('重新读取')
  fireEvent.click(await ready(), { clientY: 120 })
  expect(screen.getByDisplayValue('安排差旅')).toBe(name)
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '保存' }).disabled).toBe(false)
  expectDraft(addDays(monday(date), 7), '11:00–11:30')
})

it('月视图拖到已显示四条的日期也立即显示正在保存', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(date + 'T08:00:00+08:00')
  const listForDay = Array.from({ length: 4 }, (_, i) => ({ ...own, id: crypto.randomUUID(), title: '会议' + i, start: date + 'T09:00:00+08:00' }))
  let resolve!: () => void
  const wait = new Promise<void>(done => { resolve = done })
  const saved = { ...own, title: task.title, start: date + 'T11:00:00+08:00', end: date + 'T11:30:00+08:00' }
  const post = vi.fn(async () => {
    await wait
    return { ...saved, overlaps: [] }
  })
  fake({ 'GET /api/blocks': () => list(...listForDay), 'GET /api/tasks': () => list(task), 'POST /api/blocks': post }, '#cal')
  render(<App />)
  await click('月')
  const number = await screen.findByRole('button', { name: monthDay(date) + '，4 件安排' })
  const cell = number.parentElement!
  vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 100, 150, 120))
  const row = screen.getByRole('button', { name: '排期 准备合同' })
  fireEvent.pointerDown(row, { ...mouse, clientY: 130 })
  fireEvent.pointerMove(cell, { ...mouse, clientX: 140, clientY: 130 })
  expect(cell.querySelector('.plan-preview')?.textContent).toBe('11:00–11:30')
  fireEvent.pointerUp(cell, { ...mouse, clientX: 140, clientY: 130 })
  expect(cell.textContent).toContain('正在保存')
  await act(async () => { resolve() })
  expect(post).toHaveBeenCalledWith({ taskId: task.id, start: saved.start, end: saved.end }, expect.anything(), expect.anything())
})

const tuesday = '2027-01-05'
const at = (time: string, day = tuesday) => day + 'T' + time + ':00+08:00'
const cellAt = (day: string) => document.querySelector<HTMLElement>('[data-mday="' + day + '"]')!
const overCell = { ...mouse, clientX: 350, clientY: 350 }

it('周一凌晨抓住跨夜安排，拖到上周结束，列表不再包含它时仍能新建', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(at('10:00'))
  const night = { ...own, start: at('23:00', '2027-01-03'), end: at('01:00', '2027-01-04') }
  const patch = vi.fn((body: unknown) => ({ ...night, ...UpdateBlock.parse(body), version: 2, overlaps: [] }))
  fake({
    'GET /api/blocks': () => patch.mock.calls.length ? list() : list(night),
    ['PATCH /api/blocks/' + own.id]: patch,
  })
  await act(async () => { render(<Calendar />) })
  const monday = columns()[0]!
  fireEvent.pointerDown(screen.getByRole('button', { name: /^整理材料/ }), { ...mouse, clientY: 59 })
  fireEvent.pointerMove(window, { ...mouse, clientY: 0 })
  await act(async () => { fireEvent.pointerUp(window, { ...mouse, clientY: 0 }) })
  expect(patch.mock.calls[0]?.[0]).toEqual({ version: 1, start: at('22:00', '2027-01-03'), end: at('00:00', '2027-01-04') })
  fireEvent.click(monday, { clientY: 30, detail: 1 })
  fireEvent.click(monday, { clientY: 60 })
  expect(screen.getByRole('dialog', { name: '新建' })).toBeTruthy()
})

it('排期失败后换周重试，保存到原周，新一周仍能新建', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(at('08:07'))
  const post = vi.fn().mockRejectedValueOnce(new Error('断网'))
    .mockReturnValue({ ...own, start: at('09:00'), end: at('09:30'), overlaps: [] })
  fake({ 'GET /api/blocks': () => list(), 'GET /api/tasks': () => list(task), 'POST /api/blocks': post }, '#cal')
  await act(async () => { render(<App />) })
  fireEvent.click(screen.getByRole('button', { name: '排期 准备合同' }))
  for (const name of ['排到周二 9:00–9:30', '下一周', '重试']) {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
  }
  expect(post.mock.calls.map(([body]) => body)).toEqual(Array(2).fill({ taskId: task.id, start: at('09:00'), end: at('09:30') }))
  expect(document.querySelector('.toast')?.textContent).toContain('已排到')
  fireEvent.click(columns()[0]!, { clientY: 30 })
  expect(screen.getByRole('dialog', { name: '新建' })).toBeTruthy()
})

async function monthPage(time: string, routes: Parameters<typeof fake>[0] = {}) {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(at(time))
  fake({ 'GET /api/blocks': () => list(), 'GET /api/tasks': () => list(task), ...routes }, '#cal')
  await act(async () => { render(<App />) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '月' })) })
  vi.spyOn(cellAt(tuesday), 'getBoundingClientRect').mockReturnValue(new DOMRect(300, 300, 200, 200))
}

it('排期后取消下一次拖动，读屏提示取消，上一条撤回仍可用', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(at('15:07'))
  let saved: Block | undefined
  const remove = vi.fn()
  fake({
    'GET /api/tasks': () => saved ? list() : list(task),
    'GET /api/blocks': () => saved ? list(saved) : list(),
    'POST /api/blocks': () => {
      saved = { ...own, start: at('15:15'), end: at('15:45'), title: task.title }
      return { ...saved, overlaps: [] }
    },
    ['DELETE /api/blocks/' + own.id]: remove,
  }, '#cal')
  await act(async () => { render(<App />) })
  fireEvent.click(screen.getByRole('button', { name: '排期 准备合同' }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '排到周二 15:15–15:45' })) })
  const undo = screen.getByRole('button', { name: '撤回' })
  fireEvent.pointerDown(screen.getByRole('button', { name: /^准备合同/ }), { ...mouse, clientY: 10 })
  fireEvent.pointerMove(window, { ...mouse, clientY: 30 })
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(undo.isConnected).toBe(true)
  expect(document.querySelector('.plan-page > [aria-live]')?.textContent).toContain('已取消')
  await act(async () => { fireEvent.click(undo) })
  expect(remove).toHaveBeenCalledOnce()
})

it('月视图 15:07 拖到今天，排到 15:15 后任务离开待排清单', async () => {
  let saved: Block | undefined
  const post = vi.fn((body: unknown) => {
    const { start, end } = CreateBlock.parse(body)
    saved = { ...own, start, end, title: task.title }
    return { ...saved, overlaps: [] }
  })
  await monthPage('15:07', {
    'GET /api/tasks': () => list({ ...task, nextBlockAt: saved && Date.parse(saved.start) >= Date.now() ? saved.start : null }),
    'GET /api/blocks': () => saved ? list(saved) : list(), 'POST /api/blocks': post,
  })
  const pick = screen.getByRole('button', { name: '排期 准备合同' })
  fireEvent.pointerDown(pick, { ...mouse, clientY: 10 })
  fireEvent.pointerMove(window, overCell)
  await act(async () => { fireEvent.pointerUp(window, overCell) })
  expect(post.mock.calls[0]?.[0]).toEqual({ taskId: task.id, start: at('15:15'), end: at('15:45') })
  expect(pick.isConnected).toBe(false)
})

it('月视图点今天空白和选别的时间都从当前时间往后找', async () => {
  await monthPage('15:07')
  fireEvent.click(cellAt(tuesday))
  const draft = expectDraft(tuesday, '15:15–15:45')
  fireEvent.click(draft.getByRole('button', { name: '关闭' }))
  fireEvent.click(screen.getByRole('button', { name: '排期 准备合同' }))
  fireEvent.click(screen.getByRole('button', { name: '选别的时间' }))
  expect(screen.getByRole('radio', { name: '今天 15:15–15:45', checked: true })).toBeTruthy()
})

it.each(['拖入', '点空白', '选别的时间'])('今天已放不下半小时，%s 都提示换一天，不打开表单或保存', async how => {
  const post = vi.fn()
  await monthPage('23:40', { 'POST /api/blocks': post })
  const pick = screen.getByRole('button', { name: '排期 准备合同' })
  if (how === '拖入') {
    fireEvent.pointerDown(pick, { ...mouse, clientY: 10 })
    fireEvent.pointerMove(window, overCell)
    await act(async () => { fireEvent.pointerUp(window, overCell) })
  } else if (how === '点空白') fireEvent.click(cellAt(tuesday))
  else {
    fireEvent.click(pick)
    fireEvent.click(screen.getByRole('button', { name: '选别的时间' }))
  }
  expect(post).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByText('今天没有空档了，换一天试试')).toBeTruthy()
})

it.each(['2027-01-13', '2027-01-14'])('月视图从跨夜安排的第二天抓取，按抓取格到 %s 的天数移动', async day => {
  const night = { ...own, start: at('23:00', '2027-01-12'), end: at('01:00', '2027-01-13') }
  const patch = vi.fn((body: unknown) => ({ ...night, ...UpdateBlock.parse(body), version: 2, overlaps: [] }))
  await monthPage('15:07', { 'GET /api/blocks': () => list(night), ['PATCH /api/blocks/' + own.id]: patch })
  const entry = within(cellAt('2027-01-13')).getByRole('button', { name: /^整理材料/ })
  vi.spyOn(cellAt(day), 'getBoundingClientRect').mockReturnValue(new DOMRect(500, 300, 200, 200))
  const end = { ...overCell, clientX: 550 }
  fireEvent.pointerDown(entry, { ...end, clientX: day === '2027-01-13' ? 545 : 450 })
  fireEvent.pointerMove(window, end)
  await act(async () => { fireEvent.pointerUp(window, end) })
  if (day === '2027-01-13') expect(patch).not.toHaveBeenCalled()
  else expect(patch.mock.calls[0]?.[0]).toEqual({ start: at('23:00', '2027-01-13'), end: at('01:00', day), version: 1 })
})

it('跨周移动时浮签、保存消息、读屏和可选空档都写明日期', async () => {
  let current: Block = { ...own, start: at('10:00'), end: at('11:00') }
  await monthPage('15:07', {
    'GET /api/blocks': () => list(current),
    ['PATCH /api/blocks/' + own.id]: body => {
      current = { ...own, ...UpdateBlock.parse(body), version: 2 }
      return { ...current, overlaps: [] }
    },
  })
  const cell = cellAt('2027-01-13')
  vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue(new DOMRect(500, 300, 200, 200))
  const end = { ...overCell, clientX: 550 }
  fireEvent.pointerDown(screen.getByRole('button', { name: /^整理材料/ }), overCell)
  fireEvent.pointerMove(window, end)
  const when = '1 月 13 日，周三 10:00–11:00'
  expect(document.querySelector('.plan-drag-label')?.textContent).toContain(when)
  await act(async () => { fireEvent.pointerUp(window, end) })
  expect(document.querySelector('.toast')?.textContent).toContain('已改到 ' + when)
  expect(document.querySelector('.plan-page > [aria-live]')?.textContent).toContain(when)
  fireEvent.click(screen.getByRole('button', { name: '排期 准备合同' }))
  expect(within(cell).getByRole('button', { name: '排到1 月 13 日，周三 9:00–9:30' })).toBeTruthy()
})

it.each(['expired', 'read', 'off', 'write'] as const)('飞书状态为 %s 时说明可用范围和设置入口', async status => {
  fake({ 'GET /api/blocks': () => list() }, '#cal', { ...me, calendar: { ...me.calendar, status } })
  render(<App />)
  await ready()
  const link = status === 'off' ? '去连接' : status === 'expired' ? '重新授权' : '查看同步状态'
  expect(screen.getByRole('link', { name: link }).getAttribute('href')).toBe('#settings/sync')
  expect(!!screen.queryByText(/你排的时间会写进飞书日历/)).toBe(status === 'write')
  expect(!!screen.queryByText(/飞书日程可能不是最新的/)).toBe(status === 'expired')
})

it('当前时间线只在显示范围内出现，同周换日不重读', async () => {
  vi.useFakeTimers()
  vi.setSystemTime('2027-01-05T00:30:00Z')
  const load = vi.fn(() => list())
  fake({ 'GET /api/blocks': load }, '#cal')
  await act(async () => { render(<App />) })
  expect(document.querySelector('.plan-now')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '显示全天 24 小时' }))
  expect(document.querySelector('.plan-hours strong')?.textContent).toBe('8:30')
  fireEvent.click(screen.getByRole('button', { name: '日' }))
  expect(document.querySelector('.plan-now')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '下一天' }))
  expect(screen.getByRole('button', { name: '周三，1 月 6 日', pressed: true })).toBeTruthy()
  expect(document.querySelector('.plan-now')).toBeNull()
  expect(load).toHaveBeenCalledOnce()
})

it('手机从抽屉长按拖入，手指松开前按钮不断开，保存时不挡住落点，切周后也不锁住新范围', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  let resolve!: () => void
  const wait = new Promise<void>(done => { resolve = done })
  const reserve = vi.fn(async () => { await wait; return { ...own, title: task.title, overlaps: [] } })
  fake({
    'GET /api/tasks': () => list(task), 'GET /api/blocks': () => list(), 'POST /api/blocks': reserve,
  }, '#cal')
  await act(async () => { render(<App />) })
  const drawer = screen.getByRole('button', { name: /还没排时间/, expanded: false })
  fireEvent.click(drawer)
  const button = screen.getByRole('button', { name: '排期 准备合同' })
  const column = columns()[0]!
  vi.spyOn(document.querySelector('[data-pool]')!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 600, 390, 52))
  const finger = { ...mouse, pointerType: 'touch', clientX: 80, clientY: 620 }
  fireEvent.pointerDown(button, finger)
  await advance(300)
  expect(button.isConnected).toBe(true)
  expect(drawer.getAttribute('aria-expanded')).toBe('false')
  fireEvent.pointerMove(column, { ...finger, clientY: 92 })
  expect(column.querySelector('.plan-preview')?.textContent).toBe('10:00–10:30')
  fireEvent.pointerUp(column, { ...finger, clientY: 92 })
  expect(drawer.getAttribute('aria-expanded')).toBe('false')
  expect(column.textContent).toContain('正在保存')
  for (let i = 0; i < 7; i++) await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下一天' })) })
  await act(async () => { resolve() })
  fireEvent.click(columns()[0]!, { clientY: 92 })
  expectDraft(addDays(date, 7), '10:00–10:30')
})

it('短安排读屏仍有状态、时间、来源和同步情况，忙碌不透露来源', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(date + 'T09:00:00+08:00')
  const short = { ...own, end: date + 'T10:15:00+08:00' }
  const meeting = { ...short, id: crypto.randomUUID(), title: '例会', canEdit: false, source: 'feishu', sync: 'none' } as const
  fake({ 'GET /api/blocks': () => list<Block>({ ...short, sync: 'pending' }, meeting, busy) }, '#cal')
  await act(async () => { render(<App />) })
  const entry = screen.getByRole('button', { name: /整理材料.*10:00–10:15.*未开始.*待同步到飞书/ })
  expect(entry.parentElement!.style.height).toBe('24px')
  expect(entry.parentElement!.style.width).toBe('50%')
  expect(screen.getByRole('button', { name: /例会.*10:00–10:15.*未开始.*飞书日程/ })).toBeTruthy()
  expect(screen.getByRole('button', { name: /^忙碌/ }).getAttribute('aria-label')).not.toMatch(/飞书|谷歌|进行中|已结束|未开始/)
})
