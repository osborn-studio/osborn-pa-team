import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  CreateBlock, CreateProject, CreateReview, Project, UpdateBlock, UpdateTask, type Block, type Goal,
  type Review, type Task, type Today,
} from '@ospa/contract'
import { App } from './App'
import { Close } from './Close'
import { fake, list, me, now, other, self } from './fake'
import { Account, Notify, useNotice } from './ui'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const metadata = { version: 1, createdAt: now, updatedAt: now, canEdit: true, owner: self }
async function click(name: string) {
  fireEvent.click(await screen.findByRole('button', { name }))
}
function fill(label: string, value: string) {
  fireEvent.change(within(screen.getByRole('dialog')).getByLabelText(label), { target: { value } })
}

it('项目保存参与人和相关人，复盘留空日期时沿用项目周期', async () => {
  const id = crypto.randomUUID()
  let project: Project | undefined
  let review: Review | undefined
  let draft: CreateProject | undefined
  let submission: CreateReview | undefined
  fake({
    'GET /api/projects': () => project ? list(project) : list(),
    'GET /api/projects/P-1': () => project,
    'POST /api/projects': body => {
      draft = CreateProject.parse(body)
      const { ownerId, memberIds, stakeholders, ...fields } = draft
      project = Project.parse({
        ...metadata, id, ref: 'P-1', ...fields, members: [other], score: 85, tier: 'P0', quadrant: 'important_urgent',
        tasks: { done: 0, total: 2 }, reasons: { deadline: 24, staleReview: 6, stakeholders: 28, cooldown: 0 },
        stakeholders: stakeholders!.map(s => ({ ...s, id: crypto.randomUUID() })),
      })
      return project
    },
    ['GET /api/projects/' + id + '/reviews']: () => review ? list(review) : list(),
    ['POST /api/projects/' + id + '/reviews']: body => {
      submission = CreateReview.parse(body)
      review = {
        id: crypto.randomUUID(), projectId: id, person: self, createdAt: now,
        conclusion: submission.conclusion, nextReview: '2026-12-30',
      }
      return review
    },
  }, '#projects')
  render(<App />)
  await click('新建项目')
  fill('项目名称', '新品试点')
  fireEvent.click(screen.getByText('更多设置'))
  const members = within(screen.getByRole('group', { name: '参与人' }))
  fireEvent.click(await members.findByRole('button', { name: other.name, pressed: false }))
  fireEvent.click(screen.getByText('状态和复盘周期'))
  fill('复盘周期（天）', '7')
  fireEvent.click(screen.getByText('相关人（0）'))
  await click('添加相关人')
  fill('姓名或组织', '客户')
  fireEvent.click(within(screen.getByRole('group', { name: '态度' })).getByRole('radio', { name: '支持' }))
  await click('保存项目')
  fireEvent.click(await screen.findByRole('link', { name: '新品试点' }))
  await click('编辑项目')
  expect(draft?.memberIds).toEqual([other.id])
  expect(draft?.stakeholders).toMatchObject([{ label: '客户', sentiment: 'supportive' }])
  const editor = within(screen.getByRole('dialog', { name: '编辑项目' }))
  fireEvent.click(editor.getByText('更多设置'))
  const selected = within(editor.getByRole('group', { name: '参与人' }))
  expect(await selected.findByRole('button', { name: other.name, pressed: true })).toBeTruthy()
  fireEvent.click(editor.getByText('相关人（1）'))
  expect(editor.getByLabelText<HTMLInputElement>('姓名或组织').value).toBe('客户')
  fireEvent.click(editor.getByRole('button', { name: '关闭' }))
  await click('写复盘')
  expect(screen.getByText(/按 7 天的周期安排/)).toBeTruthy()
  fill('复盘结论', '确认试点范围')
  await click('保存复盘')
  expect(await screen.findByText('确认试点范围')).toBeTruthy()
  expect(submission).toEqual({ conclusion: '确认试点范围' })
})

const date = '2027-01-07' // 周四，后面三个工作日跨周末
const friday = '2027-01-08'
const monday = '2027-01-11'
const tuesday = '2027-01-12'
const at = (day: string, time: string) => day + 'T' + time + ':00+08:00'
const slot = (day: string, start: string, end: string) => ({ start: at(day, start), end: at(day, end) })
const work = {
  version: 3, createdAt: now, updatedAt: now, canEdit: true, visibility: 'managers',
  note: '', dueDate: date, doneAt: null, nextBlockAt: null, parent: null, project: null, keyResult: null,
} as const
const first: Task = {
  ...work, id: crypto.randomUUID(), ref: 'T-1', title: '核对报价', assignee: self, creator: other,
  status: 'doing', goal: null, subtasks: { done: 0, total: 0 }, dueDate: '2027-01-06',
}
const second: Task = { ...first, id: crypto.randomUUID(), ref: 'T-2', title: '发送合同', dueDate: date, status: 'todo' }
const third: Task = { ...second, id: crypto.randomUUID(), ref: 'T-3', title: '整理反馈' }
const day: Today = { date, blocks: [], goals: [], dueTasks: [second, first, third], reviews: [], focus: null, freeSlots: [] }

function block({ id, ref, title }: Task) {
  return {
    ...metadata, ...slot(date, '16:00', '17:00'), id: crypto.randomUUID(), title: null, busyOnly: false,
    source: 'app', allDay: false, url: null, visibility: 'managers', sync: 'pending', task: { id, ref, title },
    goal: null, status: 'planned', version: 7,
  } satisfies Block
}

function created(body: unknown) {
  const { taskId, start, end } = CreateBlock.parse(body)
  const task = [first, second, third].find(t => t.id === taskId)!
  return { ...block(task), start, end, overlaps: [], version: 11 }
}

function Page() {
  const { notify, toast } = useNotice()
  return <Account value={me}><Notify value={notify}><Close />{toast}</Notify></Account>
}

function open(today: Partial<Today> = {}, routes: Parameters<typeof fake>[0] = {},
  slots = (date: string) => [slot(date, '09:00', '12:00')]) {
  const current = today.date ?? date
  vi.setSystemTime(at(current, '14:00'))
  const fetcher = fake({
    'GET /api/today': (_, url) => {
      const date = url.searchParams.get('date')!
      return date === current ? { ...day, ...today } : { ...day, date, dueTasks: [], freeSlots: slots(date) }
    },
    'POST /api/blocks': created,
    ...routes,
  }, '#close')
  render(<Page />)
  return fetcher
}

function writes(fetcher: ReturnType<typeof fake>) {
  return fetcher.mock.calls.flatMap(([path, init]) => {
    if (!init?.method || init.method === 'GET') return []
    const body = init.body && JSON.parse(String(init.body))
    // 同一个时刻允许使用 UTC 或带时区的表示。
    if (body?.start) body.start = Date.parse(body.start)
    if (body?.end) body.end = Date.parse(body.end)
    return [[init.method + ' ' + path, body]]
  })
}
const span = (day: string, start: string, end: string) => ({
  start: Date.parse(at(day, start)), end: Date.parse(at(day, end)),
})
const answer = (task: Task) => screen.getByRole('combobox', { name: '「' + task.title + '」怎么处理' }) as HTMLSelectElement
const chosen = (task: Task) => answer(task).selectedOptions[0]?.textContent
const finish = '排好这 3 件并结束今天'

function choose(task: Task, name: string | RegExp) {
  const select = answer(task)
  const option = within(select).getByRole('option', { name }) as HTMLOptionElement
  fireEvent.change(select, { target: { value: option.value } })
}

const pageTitle = () => screen.getByRole('heading', { level: 1 }).textContent

it('读取今天的安排和任务及读取失败时，唯一的主标题是结束今天', async () => {
  open({}, { 'GET /api/today': () => { throw new Error('网络中断') } })
  expect(pageTitle()).toBe('结束今天')
  await screen.findByText('没有读到今天的安排和任务')
  expect(pageTitle()).toBe('结束今天')
})

it('读取关联任务及读取失败时保留主标题，重试成功后换成清单标题', async () => {
  vi.useFakeTimers()
  const read = vi.fn().mockRejectedValueOnce(new Error('网络中断')).mockResolvedValueOnce(second)
  await act(async () => {
    open({ blocks: [block(second)], dueTasks: [first] }, { ['GET /api/tasks/' + second.id]: read })
  })
  expect(read).toHaveBeenCalledOnce()
  expect(pageTitle()).toBe('结束今天')
  await act(() => vi.advanceTimersByTimeAsync(5000))
  expect(screen.getByText('没有读到关联任务')).toBeTruthy()
  expect(pageTitle()).toBe('结束今天')
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '重新读取' })))
  expect(pageTitle()).toBe('还有 2 件没做完')
})

it('等待空档时保留结束今天，清单出现时替换唯一的主标题且不抢焦点', async () => {
  let resume!: () => void
  const pending = new Promise<void>(resolve => { resume = resolve })
  await act(async () => {
    open({}, { 'GET /api/today': async (_, url) => {
      const date = url.searchParams.get('date')!
      if (date === friday) await pending
      return { ...day, date }
    } })
  })
  expect(pageTitle()).toBe('结束今天')
  expect(document.activeElement).toBe(document.body)
  await act(async () => resume())
  expect(pageTitle()).toBe('还有 3 件没做完')
  expect(document.activeElement).toBe(document.body)
})

it('流程 C 一次确认，逾期优先，按展示的三个不重叠时间依次新建，不改截止日期', async () => {
  const fetcher = open()
  await screen.findByRole('button', { name: finish })
  expect(screen.getByRole('heading', { name: '还有 3 件没做完' })).toBeTruthy()
  expect(screen.getByText(first.title).closest('button')).toBeNull()
  expect(screen.getByText('1 月 6 日到期，已逾期')).toBeTruthy()
  expect(screen.getAllByText('周航指派给你')).toHaveLength(3)
  expect(fetcher.mock.calls.map(([path]) => path).sort()).toEqual(
    [date, friday, monday, tuesday].map(date => '/api/today?date=' + date))
  expect(chosen(first)).toBe('明天 9:00–9:30')
  expect(chosen(second)).toBe('明天 9:30–10:00')
  expect(chosen(third)).toBe('明天 10:00–10:30')
  await click(finish)
  const result = await screen.findByRole('heading', { name: '今天结束了，3 件排到后面' })
  await waitFor(() => expect(document.activeElement).toBe(result))
  expect(writes(fetcher)).toEqual([
    ['POST /api/blocks', { taskId: first.id, ...span(friday, '09:00', '09:30') }],
    ['POST /api/blocks', { taskId: second.id, ...span(friday, '09:30', '10:00') }],
    ['POST /api/blocks', { taskId: third.id, ...span(friday, '10:00', '10:30') }],
  ])
  expect(document.body.textContent).toContain('「核对报价」排在明天 9:00–9:30，待同步到飞书')
  expect(screen.getByRole('link', { name: '回到今日' }).getAttribute('href')).toBe('#today')
})

it('空档向上对齐到一刻钟，换空档、换天和先不排都会重新分配余下的时间', async () => {
  const fetcher = open({}, {}, date => [slot(date, '09:04', '10:20'), slot(date, '14:00', '16:00')])
  await screen.findByRole('button', { name: finish })
  expect(chosen(first)).toBe('明天 9:15–9:45')
  expect(chosen(second)).toBe('明天 9:45–10:15')
  expect(chosen(third)).toBe('明天 14:00–14:30')
  choose(first, '明天 14:00–14:30')
  expect(chosen(second)).toBe('明天 9:15–9:45')
  expect(chosen(third)).toBe('明天 9:45–10:15')
  choose(second, '1 月 11 日，周一 9:15–9:45')
  expect(chosen(third)).toBe('明天 9:15–9:45')
  choose(third, '1 月 11 日，周一 9:45–10:15')
  choose(second, '先不排')
  expect(chosen(third)).toBe('1 月 11 日，周一 9:15–9:45')
  await click('排好这 2 件并结束今天')
  await screen.findByRole('heading', { name: '今天结束了，2 件排到后面' })
  expect(document.body.textContent).toContain('「发送合同」先不排')
  expect(document.body.textContent).toContain('「整理反馈」排在 1 月 11 日，周一 9:15–9:45')
  expect(writes(fetcher)).toEqual([
    ['POST /api/blocks', { taskId: first.id, ...span(friday, '14:00', '14:30') }],
    ['POST /api/blocks', { taskId: third.id, ...span(monday, '09:15', '09:45') }],
  ])
})

it('隔天切回时按当前时间裁剪空档，保留原清单和其他选择', async () => {
  const fetcher = open()
  await screen.findByRole('button', { name: finish })
  choose(second, '先不排')
  choose(third, /周一 9:00/)
  vi.setSystemTime(at(friday, '10:00'))
  fireEvent(document, new Event('visibilitychange'))
  expect(chosen(first)).toBe('今天 10:15–10:45')
  expect([chosen(second), chosen(third)]).toEqual(['先不排', '1 月 11 日，周一 9:00–9:30'])
  vi.setSystemTime(at(friday, '11:31'))
  fireEvent(document, new Event('visibilitychange'))
  expect(chosen(first)).toBe('先不排')
  expect(within(answer(first)).queryByRole('option', { name: /^今天 \d/ })).toBeNull()
  expect(screen.getAllByText('今天没有空档').length).toBeGreaterThan(0)
  expect(fetcher).toHaveBeenCalledTimes(4)
})

it.each(['一次处理全部', '逐件处理'])('%s提交前即使没收到可见事件也重算过期的选项', async mode => {
  const fetcher = open({ dueTasks: [first, second] }, {}, day => [slot(day, '09:00', '09:30'), slot(day, '10:00', '12:00')])
  await screen.findByRole('combobox', { name: /核对报价/ })
  choose(second, '先不排')
  if (mode === '逐件处理') await click(mode)
  vi.setSystemTime(at(friday, '10:04'))
  await click(mode === '逐件处理' ? '排到明天 9:00–9:30' : '排好这 1 件并结束今天')
  await screen.findByRole('button', { name: '撤回' })
  expect(writes(fetcher)).toEqual([['POST /api/blocks', { taskId: first.id, ...span(friday, '10:15', '10:45') }]])
})

it('批量保存中时间前进，余下任务按顺序重新分配，不重叠', async () => {
  const fetcher = open({}, {
    'POST /api/blocks': body => {
      vi.setSystemTime(at(friday, '09:47'))
      return created(body)
    },
  })
  await click(finish)
  await screen.findByRole('heading', { name: '今天结束了，3 件排到后面' })
  expect(writes(fetcher)).toEqual([
    ['POST /api/blocks', { taskId: first.id, ...span(friday, '09:00', '09:30') }],
    ['POST /api/blocks', { taskId: second.id, ...span(friday, '10:00', '10:30') }],
    ['POST /api/blocks', { taskId: third.id, ...span(friday, '10:30', '11:00') }],
  ])
})

it('确认时最后的空档已过，留在清单说明没有空档', async () => {
  const fetcher = open({ dueTasks: [first] })
  await screen.findByRole('combobox')
  vi.setSystemTime(at(friday, '11:40'))
  await click('排好这 1 件并结束今天')
  await screen.findByText('今天没有空档')
  expect(chosen(first)).toBe('先不排')
  expect(writes(fetcher)).toEqual([])
})

it('明天的空档用完后默认先不排，绝不自行延到下周', async () => {
  const fetcher = open({ dueTasks: [first, second] }, {}, date => [slot(date, '10:00', '10:30')])
  await screen.findByText('明天没有空档')
  expect(chosen(first)).toBe('明天 10:00–10:30')
  expect(chosen(second)).toBe('先不排')
  choose(first, '先不排')
  expect(chosen(second)).toBe('明天 10:00–10:30')
  choose(second, '先不排')
  await click('结束今天')
  await screen.findByRole('heading', { name: '今天结束了' })
  expect(writes(fetcher)).toEqual([])
})

it('没有读到的空档不猜测，允许选其他工作日和重读，保留已选答案', async () => {
  let failed = true
  open({ dueTasks: [first, second] }, {}, date => {
    if (date === friday && failed) throw new Error('网络中断')
    return [slot(date, '11:00', '11:30')]
  })
  await screen.findByText('没有读到明天的空档')
  expect(pageTitle()).toBe('还有 2 件没做完')
  expect(chosen(first)).toBe('先不排')
  expect(within(answer(first)).queryByRole('option', { name: /明天/ })).toBeNull()
  choose(first, '1 月 12 日，周二 11:00–11:30')
  failed = false
  await click('重新读取')
  await waitFor(() => expect(chosen(second)).toBe('明天 11:00–11:30'))
  expect(chosen(first)).toBe('1 月 12 日，周二 11:00–11:30')
})

it('补读本人安排关联的任务，按任务去重；不碰同事、飞书和没有任务的安排', async () => {
  const blocks: Block[] = [
    { ...block(first), ...slot(date, '13:00', '15:00') }, { ...block(first), ...slot(date, '11:00', '12:00') },
    { ...block(second), ...slot(date, '10:00', '11:00') }, { ...block(second), task: null, title: '处理邮件' },
    { ...block(third), owner: other }, { ...block(third), source: 'feishu', canEdit: false },
  ]
  const fetcher = open({ dueTasks: [first, { ...third, assignee: other }], blocks }, {
    ['GET /api/tasks/' + second.id]: () => ({ ...second, dueDate: null, canEdit: false }),
  })
  await screen.findByRole('button', { name: '排好这 2 件并结束今天' })
  expect(screen.getAllByRole('combobox')).toHaveLength(2)
  expect(within(answer(second)).queryByRole('option', { name: /今天做完了|放弃/ })).toBeNull()
  expect(screen.queryByText(third.title)).toBeNull()
  await click('排好这 2 件并结束今天')
  await screen.findByRole('heading', { name: '今天结束了，2 件排到后面' })
  expect(writes(fetcher)).toEqual([
    ['POST /api/blocks', { taskId: first.id, ...span(friday, '09:00', '09:30') }],
    ['POST /api/blocks', { taskId: second.id, ...span(friday, '09:30', '10:00') }],
  ])
})

it('重新进入时，已有以后安排的任务和今天未完成的目标只作说明', async () => {
  const goal: Goal = {
    ...work, id: crypto.randomUUID(), ref: 'G-1', title: '签订合同', owner: self, bucket: 'today', status: 'open',
    importance: 50, urgency: 50, score: 50, quadrant: 'important_urgent', tier: 'P0', tasks: { done: 0, total: 0 },
  }
  open({
    dueTasks: [{ ...first, nextBlockAt: at(friday, '09:00') }],
    goals: [goal, { ...goal, id: crypto.randomUUID(), title: '下月回访', bucket: 'next_month' }],
  })
  await screen.findByRole('heading', { name: '今天的任务都处理完了' })
  expect(screen.getByRole('link', { name: '回到今日' }).getAttribute('href')).toBe('#today')
  expect(screen.getByRole('heading', { name: '已经排好的 1' })).toBeTruthy()
  expect(document.body.textContent).toContain('明天 9:00 开始')
  expect(screen.queryByRole('combobox')).toBeNull()
  expect(screen.getByRole('heading', { name: '没做完的目标 1' })).toBeTruthy()
  expect(screen.getByText(goal.title)).toBeTruthy()
  expect(screen.queryByText('下月回访')).toBeNull()
  expect(document.body.textContent).toContain('明天仍在「今天」里，不用处理')
  expect(screen.getByText('今天到期')).toBeTruthy()
})

it('每天优先放下完整的 2 小时，保留较早的半小时供手选，确认按原时长移动', async () => {
  const moving = { ...block(first), ...slot(date, '16:00', '18:00') }
  const path = 'PATCH /api/blocks/' + moving.id
  const fetcher = open({ blocks: [moving], dueTasks: [first] }, {
    [path]: body => ({ ...moving, ...UpdateBlock.parse(body), version: 8, overlaps: [] }),
  }, day => [slot(day, '09:00', '09:30'), slot(day, '14:00', '18:00')])
  await screen.findByRole('combobox')
  expect(chosen(first)).toBe('明天 14:00–16:00')
  expect(Array.from(answer(first).options, o => o.textContent).slice(0, 4)).toEqual([
    '明天 14:00–16:00', '明天 9:00–9:30（缩为 30 分钟）',
    '1 月 11 日，周一 14:00–16:00', '1 月 11 日，周一 9:00–9:30（缩为 30 分钟）',
  ])
  expect(screen.queryByText(/原来/)).toBeNull()
  await click('排好这 1 件并结束今天')
  await screen.findByRole('heading', { name: '今天结束了，1 件排到后面' })
  expect(writes(fetcher)).toEqual([[path, { version: 7, ...span(friday, '14:00', '16:00') }]])
})

it('明天只能排半小时，在行内说明原时长，改选其他天的短空档按所选时间提交', async () => {
  const moving = { ...block(first), ...slot(date, '16:00', '18:00') }
  const path = 'PATCH /api/blocks/' + moving.id
  const fetcher = open({ blocks: [moving], dueTasks: [first] }, {
    [path]: body => ({ ...moving, ...UpdateBlock.parse(body), version: 8, overlaps: [] }),
  }, day => [slot(day, '09:00', '09:30'), slot(day, '14:00', '15:00')])
  await screen.findByRole('combobox')
  expect(chosen(first)).toBe('明天 9:00–9:30（缩为 30 分钟）')
  expect(screen.getByText('原来 2 小时，明天只放得下 30 分钟')).toBeTruthy()
  choose(first, '1 月 11 日，周一 14:00–14:30（缩为 30 分钟）')
  expect(screen.getByText('原来 2 小时，1 月 11 日，周一只放得下 30 分钟')).toBeTruthy()
  await click('排好这 1 件并结束今天')
  await screen.findByRole('heading', { name: '今天结束了，1 件排到后面' })
  expect(writes(fetcher)).toEqual([[path, { version: 7, ...span(monday, '14:00', '14:30') }]])
})

it.each([
  ['15', '明天 9:15–9:30'], ['30', '明天 14:00–14:30'],
])('原来只有 %s 分钟的安排保持时长，不提示缩短', async (minutes, expected) => {
  const moving = { ...block(first), ...slot(date, '16:00', '16:' + minutes) }
  open({ blocks: [moving], dueTasks: [first] }, {}, day => [slot(day, '09:05', '09:35'), slot(day, '14:00', '18:00')])
  await screen.findByRole('combobox')
  expect(chosen(first)).toBe(expected)
  expect(screen.queryByText(/原来|缩为/)).toBeNull()
})

it('未来的安排优先移动，原时长放不下才缩为半小时，提示重叠', async () => {
  const moving = block(first)
  const fetcher = open({ blocks: [moving], dueTasks: [first] }, {
    ['PATCH /api/blocks/' + moving.id]: body => ({
      ...moving, ...UpdateBlock.parse(body), version: 9,
      overlaps: [{ ...block(second), ...slot(friday, '11:00', '12:00') }],
    }),
  }, date => [slot(date, '11:00', '11:45')])
  await screen.findByText('今天 16:00 排的时间会改到明天')
  expect(chosen(first)).toBe('明天 11:00–11:30（缩为 30 分钟）')
  expect(screen.getByText('原来 1 小时，明天只放得下 30 分钟')).toBeTruthy()
  choose(first, '1 月 11 日，周一 11:00–11:30（缩为 30 分钟）')
  expect(screen.getByText('今天 16:00 排的时间会改到 1 月 11 日，周一')).toBeTruthy()
  choose(first, '明天 11:00–11:30（缩为 30 分钟）')
  await click('排好这 1 件并结束今天')
  await screen.findByRole('heading', { name: '今天结束了，1 件排到后面' })
  expect(document.body.textContent).toContain('和「发送合同」时间重叠')
  expect(writes(fetcher)).toEqual([
    ['PATCH /api/blocks/' + moving.id, { version: 7, ...span(friday, '11:00', '11:30') }],
  ])
})

it('最近的安排还在今天，但下个工作日已排过同一任务，不重复移动或新建', async () => {
  const today = block(first)
  const next = { ...block(first), ...slot(friday, '15:00', '16:00') }
  const fetcher = open({}, {
    'GET /api/today': (_, url) => {
      const date = url.searchParams.get('date')!
      if (date === day.date) return { ...day, blocks: [today], dueTasks: [{ ...first, nextBlockAt: today.start }, second] }
      return { ...day, date, blocks: date === friday ? [next] : [], dueTasks: [], freeSlots: [slot(date, '09:00', '12:00')] }
    },
  })
  await screen.findByRole('heading', { name: '已经排好的 1' })
  expect(document.body.textContent).toContain('明天 15:00 开始')
  expect(screen.getAllByRole('combobox')).toHaveLength(1)
  await click('排好这 1 件并结束今天')
  await screen.findByRole('heading', { name: '今天结束了，1 件排到后面' })
  expect(writes(fetcher)).toEqual([['POST /api/blocks', { taskId: second.id, ...span(friday, '09:00', '09:30') }]])
})

it('移动安排冲突时重读任务，用新版本继续，撤回到覆盖前的时间', async () => {
  const before = block(first)
  const current = { ...before, ...slot(date, '17:00', '18:00'), version: 10 }
  const path = 'PATCH /api/blocks/' + before.id
  const read = vi.fn(() => ({ ...first, nextBlockAt: current.start }))
  const fetcher = open({ blocks: [before], dueTasks: [{ ...first, nextBlockAt: before.start }] }, {
    ['GET /api/tasks/' + first.id]: read,
    [path]: body => {
      const update = UpdateBlock.parse(body)
      if (update.version === 7) return Response.json({
        error: { code: 'conflict', message: '版本已变化', current },
      }, { status: 409 })
      return { ...current, ...update, version: update.version + 1, overlaps: [] }
    },
  })
  await click('排好这 1 件并结束今天')
  await screen.findByText(/刚被改过，还没有处理/)
  expect(read).toHaveBeenCalledOnce()
  await click('仍然处理')
  await click('撤回')
  await screen.findByText('已撤回')
  expect(writes(fetcher)).toEqual([
    [path, { version: 7, ...span(friday, '09:00', '10:00') }],
    [path, { version: 10, ...span(friday, '09:00', '10:00') }],
    [path, { version: 11, ...span(date, '17:00', '18:00') }],
  ])
})

it('选择期间不轮询，保存时锁定操作，逐件写完只刷新一次；一件失败只用原键重试该件', async () => {
  vi.useFakeTimers()
  let resume!: () => void
  const pending = new Promise<void>(resolve => { resume = resolve })
  const keys: (string | null)[] = []
  const events = vi.spyOn(window, 'dispatchEvent')
  const refreshes = () => events.mock.calls.filter(([event]) => event.type === 'data-changed')
  const fetcher = open({}, {
    'POST /api/blocks': async (body, _, init) => {
      keys.push(new Headers(init.headers).get('Idempotency-Key'))
      if (keys.length === 2) {
        await pending
        throw new Error('网络中断')
      }
      return created(body)
    },
  })
  await act(() => vi.advanceTimersByTimeAsync(120_000))
  expect(fetcher).toHaveBeenCalledTimes(4)
  await act(async () => fireEvent.click(screen.getByRole('button', { name: finish })))
  expect(document.body.textContent).toContain('正在处理 2/3')
  expect(writes(fetcher)).toHaveLength(2)
  expect(answer(first).matches(':disabled')).toBe(true)
  expect(screen.getByRole('button', { name: '逐件处理' }).matches(':disabled')).toBe(true)
  expect(refreshes()).toHaveLength(0)
  await act(async () => resume())
  expect(screen.getByRole('heading', { name: '处理好 2 件，1 件没有成功' })).toBeTruthy()
  expect(refreshes()).toHaveLength(1)
  expect(document.body.textContent).toContain('网络中断')
  expect(writes(fetcher)).toHaveLength(3)
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '重试' })))
  expect(screen.getByRole('heading', { name: '今天结束了，3 件排到后面' })).toBeTruthy()
  expect(writes(fetcher)).toHaveLength(4)
  expect(writes(fetcher)[3]).toEqual(writes(fetcher)[1])
  expect(keys[1]).toBeTruthy()
  expect(keys[3]).toBe(keys[1])
  expect(new Set(keys).size).toBe(3)
})

it('跨过上海午夜保留选择和已排好的任务，离开再进入才读取新一天及三个工作日的空档', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(at(date, '23:58'))
  let slow = false
  const fetcher = fake({
    'GET /api/today': async (_, url) => {
      if (slow) await new Promise(resolve => setTimeout(resolve, 1000))
      const date = url.searchParams.get('date')!
      return {
        ...day, date,
        dueTasks: date === day.date ? [first, second, { ...third, nextBlockAt: at(friday, '14:00') }] : [first, third],
        freeSlots: [slot(date, '09:00', '12:00')],
      }
    },
  })
  await act(async () => { render(<Page />) })
  choose(first, '放弃')
  await act(() => vi.advanceTimersByTimeAsync(60_000))
  expect(fetcher).toHaveBeenCalledTimes(4)
  expect(chosen(first)).toBe('放弃')
  expect(screen.queryByText(/仍在处理/)).toBeNull()
  await act(() => vi.advanceTimersByTimeAsync(60_000))
  expect(fetcher).toHaveBeenCalledTimes(4)
  expect(screen.getByText('仍在处理 1 月 7 日的任务。')).toBeTruthy()
  expect(chosen(first)).toBe('放弃')
  expect(chosen(second)).toBe('今天 9:00–9:30')
  expect(screen.getByRole('heading', { name: '已经排好的 1' })).toBeTruthy()
  cleanup()
  slow = true
  await act(async () => { render(<Page />) })
  expect(screen.queryAllByRole('combobox')).toHaveLength(0)
  slow = false
  await act(() => vi.advanceTimersByTimeAsync(1000))
  expect(screen.queryByText(/仍在处理/)).toBeNull()
  expect(fetcher.mock.calls.slice(4).map(([path]) => path)).toEqual(
    [friday, monday, tuesday, '2027-01-13'].map(day => '/api/today?date=' + day))
  expect(screen.queryByText(second.title)).toBeNull()
  expect(chosen(first)).toBe('1 月 11 日，周一 9:00–9:30')
  expect(chosen(third)).toBe('1 月 11 日，周一 9:30–10:00')
})

it('登录过期立即中止，不继续写下一件', async () => {
  const signedOut = vi.fn()
  window.addEventListener('signed-out', signedOut, { once: true })
  const fetcher = open({}, {
    'POST /api/blocks': () => Response.json({ error: { code: 'unauthorized', message: '请登录' } }, { status: 401 }),
  })
  await click(finish)
  await waitFor(() => expect(signedOut).toHaveBeenCalledOnce())
  expect(writes(fetcher)).toHaveLength(1)
})

const taskPath = 'PATCH /api/tasks/' + first.id
const stale = (current: Task | Block) => Response.json({
  error: { code: 'conflict', message: '版本已变化', current },
}, { status: 409 })
const conflict = () => stale({ ...first, version: 6 })

it.each([
  { ...first, status: 'done' }, { ...first, status: 'cancelled' }, { ...first, assignee: other },
])('冲突后重读发现已经完成、放弃或改派，不再覆盖（$status、$assignee.name）', async current => {
  const read = vi.fn(() => ({ ...current, version: 8 }))
  const fetcher = open({ dueTasks: [first] }, { [taskPath]: conflict, ['GET /api/tasks/' + first.id]: read })
  await screen.findByRole('button', { name: '排好这 1 件并结束今天' })
  choose(first, '今天做完了')
  await click('处理这 1 件并结束今天')
  await screen.findByText(/已经由别人处理，不用再做/)
  expect(read).toHaveBeenCalledOnce()
  expect(screen.queryByRole('button', { name: /仍然处理|重试|撤回/ })).toBeNull()
  expect(writes(fetcher)).toEqual([[taskPath, { version: 3, status: 'done' }]])
})

it('仍是自己的未完成任务，确认仍然处理才使用重读的版本', async () => {
  const update = vi.fn().mockImplementationOnce(conflict).mockResolvedValueOnce({ ...first, status: 'cancelled', version: 9 })
  const fetcher = open({ dueTasks: [first] }, {
    [taskPath]: update,
    ['GET /api/tasks/' + first.id]: () => ({ ...first, version: 8 }),
  })
  await screen.findByRole('button', { name: '排好这 1 件并结束今天' })
  choose(first, '放弃')
  await click('处理这 1 件并结束今天')
  await screen.findByText(/刚被改过，还没有处理/)
  expect(update).toHaveBeenCalledOnce()
  await click('仍然处理')
  await screen.findByText(/已放弃，在任务的「已放弃」里可以恢复/)
  expect(writes(fetcher)).toEqual([
    [taskPath, { status: 'cancelled', version: 3 }], [taskPath, { status: 'cancelled', version: 8 }],
  ])
})

it('撤回新建安排的响应丢失，重试删除返回 not_found 后清除排期回执', async () => {
  const id = crypto.randomUUID()
  let removed = false
  const fetcher = open({ dueTasks: [first] }, {
    'POST /api/blocks': body => ({ ...created(body), id }),
    ['DELETE /api/blocks/' + id]: () => {
      if (!removed) { removed = true; throw new Error('响应丢失') }
      return Response.json({ error: { code: 'not_found', message: '没有找到这条记录。' } }, { status: 404 })
    },
  })
  await click('排好这 1 件并结束今天')
  await screen.findByText(/「核对报价」排在明天/)
  await click('撤回')
  await screen.findByText(/没有撤回.*核对报价/)
  await click('重试')
  await screen.findByText('已撤回')
  expect(screen.queryByText(/排在明天|件排到后面/)).toBeNull()
  expect(pageTitle()).toBe('还有 1 件没做完')
  const remove = ['DELETE /api/blocks/' + id + '?version=11', undefined]
  expect(writes(fetcher).slice(1)).toEqual([remove, remove])
})

it('撤回状态和移动的响应丢失，重试发现状态和起止时间都已恢复，继续用冲突记录的新版本', async () => {
  let task = first
  let moving = block(second)
  const path = 'PATCH /api/blocks/' + moving.id
  const fetcher = open({ dueTasks: [first, second], blocks: [moving] }, {
    [taskPath]: body => {
      const update = UpdateTask.parse(body)
      if (update.version !== task.version) return stale(task)
      task = { ...task, ...update, version: update.version + 1 }
      if (task.status === first.status) throw new Error('响应丢失')
      return task
    },
    [path]: body => {
      const { start, end, version } = UpdateBlock.parse(body)
      if (version !== moving.version) return stale(moving)
      moving = { ...moving, start: new Date(start!).toISOString(), end: new Date(end!).toISOString(), version: version + 1 }
      if (version === 8) throw new Error('响应丢失')
      return { ...moving, overlaps: [] }
    },
  })
  await screen.findByRole('button', { name: '排好这 2 件并结束今天' })
  choose(first, '今天做完了')
  await click('处理这 2 件并结束今天')
  await click('撤回')
  await screen.findByText(/没有撤回.*核对报价.*发送合同/)
  await click('重试')
  await screen.findByText('已撤回')
  await click('处理这 2 件并结束今天')
  await screen.findByText(/「发送合同」排在明天/)
  expect(writes(fetcher).slice(-2)).toEqual([
    [taskPath, { version: 5, status: 'done' }], [path, { version: 9, ...span(friday, '09:00', '10:00') }],
  ])
})

it('撤回冲突中的任务状态或结束时间不符，仍提示没有撤回', async () => {
  const moving = block(second)
  open({ dueTasks: [first, second], blocks: [moving] }, {
    [taskPath]: body => UpdateTask.parse(body).version === 3 ? { ...first, version: 4, status: 'done' }
      : stale({ ...first, version: 5, status: 'todo' }),
    ['PATCH /api/blocks/' + moving.id]: body => UpdateBlock.parse(body).version === 7
      ? { ...moving, ...UpdateBlock.parse(body), version: 8, overlaps: [] }
      : stale({ ...moving, version: 9, end: at(date, '17:15') }),
  })
  await screen.findByRole('button', { name: '排好这 2 件并结束今天' })
  choose(first, '今天做完了')
  await click('处理这 2 件并结束今天')
  await click('撤回')
  await screen.findByText(/没有撤回.*核对报价.*发送合同/)
  expect(screen.getByRole('button', { name: '重试' })).toBeTruthy()
})

it.each([false, true])('按返回版本反向撤回，失败时指明未撤回的任务，只重试剩余项（中途失败 %s）', async fail => {
  const moving = block(second)
  const fourth = { ...third, id: crypto.randomUUID(), ref: 'T-4', title: '整理纪要' }
  const newId = crypto.randomUUID()
  const move = 'PATCH /api/blocks/' + moving.id
  const drop = 'PATCH /api/tasks/' + fourth.id
  const remove = 'DELETE /api/blocks/' + newId
  const fetcher = open({ dueTasks: [first, second, third, fourth], blocks: [moving] }, {
    [taskPath]: body => ({ ...first, ...UpdateTask.parse(body), version: 13 }),
    [move]: body => {
      const update = UpdateBlock.parse(body)
      if (fail && update.version === 17) {
        fail = false
        throw new Error('网络中断')
      }
      return { ...moving, ...update, version: 17, overlaps: [] }
    },
    'POST /api/blocks': body => ({ ...created(body), id: newId }),
    [drop]: body => ({ ...fourth, ...UpdateTask.parse(body), version: 19 }),
    [remove]: () => undefined,
  })
  await screen.findByRole('button', { name: '排好这 4 件并结束今天' })
  choose(first, '今天做完了')
  choose(fourth, '放弃')
  expect(chosen(second)).toBe('明天 9:00–10:00')
  expect(chosen(third)).toBe('明天 10:00–10:30')
  await click('处理这 4 件并结束今天')
  await screen.findByText('完成 1 件，排到后面 2 件，截止日期不变，放弃 1 件')
  expect(writes(fetcher)).toEqual([
    [taskPath, { version: 3, status: 'done' }],
    [move, { version: 7, ...span(friday, '09:00', '10:00') }],
    ['POST /api/blocks', { taskId: third.id, ...span(friday, '10:00', '10:30') }],
    [drop, { version: 3, status: 'cancelled' }],
  ])
  const back = [move, { version: 17, ...span(date, '16:00', '17:00') }]
  const undo = [
    [drop, { version: 19, status: 'todo' }], [remove + '?version=11', undefined],
    back, [taskPath, { version: 13, status: 'doing' }],
  ]
  if (fail) {
    await click('撤回')
    await screen.findByText(/没有撤回.*发送合同/)
    expect(writes(fetcher).slice(4)).toEqual(undo)
    undo.push(back)
    await click('重试')
  } else {
    await click('撤回')
  }
  await screen.findByText('已撤回')
  expect(writes(fetcher).slice(4)).toEqual(undo)
  await screen.findByRole('button', { name: '处理这 4 件并结束今天' })
  expect([first, second, third, fourth].map(chosen)).toEqual(['今天做完了', '明天 9:00–10:00', '明天 10:00–10:30', '放弃'])
})

it('逐件处理立即写入，保留已用时间，将焦点移到下一件的标题', async () => {
  const fetcher = open({}, {
    ['PATCH /api/tasks/' + second.id]: body => ({ ...second, ...UpdateTask.parse(body), version: 8 }),
  })
  await screen.findByRole('button', { name: finish })
  await click('逐件处理')
  expect(screen.getByText('这是第 1 件，后面还有 2 件')).toBeTruthy()
  expect(screen.getByRole('button', { name: '放弃，以后可恢复' })).toBeTruthy()
  expect(screen.getByRole('button', { name: '排到 1 月 11 日，周一 9:00–9:30' })).toBeTruthy()
  await click('排到明天 9:00–9:30')
  await screen.findByRole('button', { name: '撤回' })
  expect(document.activeElement?.textContent).toBe(second.title)
  expect(writes(fetcher)).toEqual([['POST /api/blocks', { taskId: first.id, ...span(friday, '09:00', '09:30') }]])
  await click('今天做完了')
  await waitFor(() => expect(document.activeElement?.textContent).toBe(third.title))
  expect(screen.getByText('最后一件')).toBeTruthy()
  expect(screen.getByRole('button', { name: '排到明天 9:30–10:00' })).toBeTruthy()
  await click('先不排')
  await screen.findByRole('heading', { name: '今天结束了，1 件排到后面' })
  expect(writes(fetcher).slice(1)).toEqual([['PATCH /api/tasks/' + second.id, { version: 3, status: 'done' }]])
})

it.each([
  { mode: '一次处理全部', dueTasks: [first, second] },
  { mode: '逐件处理', dueTasks: [first, second] },
  { mode: '逐件处理', dueTasks: [first] },
])('从提示撤回，焦点回到当前模式的标题（$mode，$dueTasks.length 件）', async ({ mode, dueTasks }) => {
  open({ dueTasks }, {
    [taskPath]: body => ({ ...first, ...UpdateTask.parse(body), version: 4 }),
  })
  await click('逐件处理')
  if (dueTasks.length === 1) expect(screen.getByText('最后一件')).toBeTruthy()
  await click('今天做完了')
  const undo = await screen.findByRole('button', { name: '撤回' })
  if (mode === '一次处理全部') await click(mode)
  act(() => undo.focus())
  fireEvent.click(undo)
  await screen.findByText('已撤回')
  expect(document.activeElement).toBe(screen.getByRole('heading', {
    name: mode === '一次处理全部' ? '还有 2 件没做完' : first.title,
  }))
})

it('撤回任务状态后，今天还没开始的时段仍可移动，再提交使用撤回后的版本', async () => {
  const moving = block(first)
  const fetcher = open({ dueTasks: [first], blocks: [moving] }, {
    [taskPath]: body => {
      const update = UpdateTask.parse(body)
      return { ...first, ...update, version: update.version + 1, nextBlockAt: moving.start }
    },
  })
  await screen.findByRole('button', { name: '排好这 1 件并结束今天' })
  expect(document.activeElement).toBe(document.body)
  answer(first).focus()
  choose(first, '今天做完了')
  expect(document.activeElement).toBe(answer(first))
  await click('处理这 1 件并结束今天')
  const undo = await screen.findByRole('button', { name: '撤回' })
  act(() => undo.focus())
  fireEvent.click(undo)
  await screen.findByText('已撤回')
  expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: '还有 1 件没做完' }))
  expect(chosen(first)).toBe('今天做完了')
  await click('处理这 1 件并结束今天')
  await screen.findByText(/「核对报价」已完成/)
  expect(writes(fetcher)).toEqual([
    [taskPath, { version: 3, status: 'done' }], [taskPath, { version: 4, status: 'doing' }],
    [taskPath, { version: 5, status: 'done' }],
  ])
})

it('同一批里有一项写入后不再可编辑，就不承诺整批能撤回', async () => {
  open({ dueTasks: [first, second] }, {
    [taskPath]: () => ({ ...first, status: 'done', canEdit: false, version: 4 }),
  })
  await screen.findByRole('button', { name: '排好这 2 件并结束今天' })
  choose(first, '今天做完了')
  await click('处理这 2 件并结束今天')
  await screen.findByText('完成 1 件，排到后面 1 件，截止日期不变')
  expect(screen.queryByRole('button', { name: '撤回' })).toBeNull()
})

it('逐件保存后的刷新不丢失已读的关联任务和刚才的结果', async () => {
  const read = vi.fn().mockResolvedValueOnce({ ...second, dueDate: null }).mockRejectedValue(new Error('网络中断'))
  open({ dueTasks: [first], blocks: [{ ...block(second), ...slot(date, '11:00', '12:00') }] }, {
    ['GET /api/tasks/' + second.id]: read,
  })
  await click('逐件处理')
  await click('排到明天 9:00–9:30')
  await screen.findByRole('button', { name: '撤回' })
  expect(screen.getByRole('heading', { name: second.title })).toBeTruthy()
  await click('先不排')
  await screen.findByRole('heading', { name: '今天结束了，1 件排到后面' })
  expect(document.body.textContent).toContain('「发送合同」先不排')
})

it.each([at(date, '16:01'), at(friday, '00:01')])('移动安排时丢失响应，保留结果，到 %s 重试先核实已经移动，避免再建一段', async time => {
  const moving = block(first)
  const path = 'PATCH /api/blocks/' + moving.id
  const fetcher = open({ dueTasks: [first], blocks: [moving] }, {
    [path]: () => { throw new Error('网络中断') },
    ['GET /api/tasks/' + first.id]: () => ({ ...first, nextBlockAt: at(friday, '09:00') }),
  })
  await click('排好这 1 件并结束今天')
  await screen.findByText(/网络中断/)
  vi.setSystemTime(time)
  fireEvent(document, new Event('visibilitychange'))
  expect(screen.getByText(/网络中断/)).toBeTruthy()
  if (time.startsWith(friday)) expect(screen.getByText('仍在处理 1 月 7 日的任务。')).toBeTruthy()
  await click('重试')
  await screen.findByText(/已经排好/)
  expect(writes(fetcher)).toEqual([[path, { version: 7, ...span(friday, '09:00', '10:00') }]])
})

it('明确拒绝的写入重试时重新选空档，换时间也换键', async () => {
  const save = vi.fn().mockReturnValueOnce(Response.json({
    error: { code: 'rate_limited', message: '请稍后重试' },
  }, { status: 429 })).mockImplementation(created)
  const fetcher = open({ dueTasks: [first] }, { 'POST /api/blocks': save })
  await click('排好这 1 件并结束今天')
  await screen.findByText(/请稍后重试/)
  vi.setSystemTime(at(friday, '10:01'))
  await click('重试')
  await screen.findByRole('heading', { name: '今天结束了，1 件排到后面' })
  expect(writes(fetcher)[1]).toEqual(['POST /api/blocks', { taskId: first.id, ...span(friday, '10:15', '10:45') }])
  const keys = save.mock.calls.map(([, , init]) => new Headers(init.headers).get('Idempotency-Key'))
  expect(keys[1]).not.toBe(keys[0])
})

it.each(['已经移动', '查询时过期', '冲突后补建'])('移动答复丢失且目标时间已过，先原样重试，补建另用新键（%s）', async scenario => {
  const changed = scenario === '冲突后补建'
  const moving = block(first)
  const path = 'PATCH /api/blocks/' + moving.id
  const move = vi.fn().mockRejectedValueOnce(new Error('响应丢失')).mockImplementationOnce(body =>
    changed ? stale({ ...moving, version: 8 }) : { ...moving, ...UpdateBlock.parse(body), version: 8, overlaps: [] })
  const fetcher = open({ dueTasks: [first], blocks: [moving] }, {
    [path]: move, ['GET /api/tasks/' + first.id]: () => {
      vi.setSystemTime(at(friday, '10:01'))
      return first
    },
  })
  await click('排好这 1 件并结束今天')
  await screen.findByText(/响应丢失/)
  vi.setSystemTime(at(friday, scenario === '查询时过期' ? '08:59' : '10:01'))
  await click('重试')
  if (changed) await click('仍然处理')
  await screen.findByRole('heading', { name: '今天结束了，1 件排到后面' })
  const patch = [path, { version: 7, ...span(friday, '09:00', '10:00') }]
  const post = ['POST /api/blocks', { taskId: first.id, ...span(friday, '10:15', '10:45') }]
  expect(writes(fetcher)).toEqual(changed ? [patch, patch, post] : [patch, patch])
  const keys = fetcher.mock.calls.flatMap(([, init]) => init?.method === 'GET' ? []
    : [new Headers(init?.headers).get('Idempotency-Key')])
  expect(keys[0]).toBeTruthy()
  expect(keys[1]).toBe(keys[0])
  if (changed) {
    expect(keys[2]).toBeTruthy()
    expect(keys[2]).not.toBe(keys[0])
  }
})

it('周五结束今天排到周一，完整显示日期，撤回后再次排期用新的防重复编号', async () => {
  const keys: (string | null)[] = []
  const id = crypto.randomUUID()
  open({ date: friday, dueTasks: [first] }, {
    'POST /api/blocks': (body, _, init) => {
      keys.push(new Headers(init.headers).get('Idempotency-Key'))
      return { ...created(body), id }
    },
    ['DELETE /api/blocks/' + id]: () => undefined,
  }, date => {
    if (date === tuesday) throw new Error('网络中断')
    return [slot(date, '09:00', '11:00')]
  })
  const submit = '排好这 1 件并结束今天'
  await screen.findByRole('button', { name: submit })
  expect(chosen(first)).toBe('1 月 11 日，周一 9:00–9:30')
  expect(screen.getByText(/会在 1 月 11 日，周一的日历里留出时间/)).toBeTruthy()
  expect(screen.getByText('没有读到 1 月 12 日，周二的空档')).toBeTruthy()
  await click(submit)
  await click('撤回')
  await screen.findByText('已撤回')
  await click(submit)
  await screen.findByRole('heading', { name: '今天结束了，1 件排到后面' })
  expect(keys).toHaveLength(2)
  expect(keys[0]).not.toBe(keys[1])
})

it('改选后续工作日或放弃时不承诺明天会排时间', async () => {
  open({ dueTasks: [first] })
  await screen.findByRole('button', { name: '排好这 1 件并结束今天' })
  expect(screen.getByText(/会在明天的日历里留出时间/)).toBeTruthy()
  choose(first, '1 月 11 日，周一 9:00–9:30')
  expect(screen.queryByText(/会在明天的日历里留出时间/)).toBeNull()
  expect(screen.getByText(/截止日期不变，逾期记录会保留/)).toBeTruthy()
  choose(first, '放弃')
  expect(screen.queryByText(/日历里留出时间/)).toBeNull()
})

it('前一件让出下午的时间后，下一件仍从选中的下午空档开始', async () => {
  open({ dueTasks: [first, second] }, {}, date => [slot(date, '09:00', '10:00'), slot(date, '14:04', '16:00')])
  await screen.findByRole('button', { name: '排好这 2 件并结束今天' })
  choose(first, '明天 14:15–14:45')
  choose(second, '明天 14:45–15:15')
  choose(first, '今天做完了')
  expect(chosen(second)).toBe('明天 14:15–14:45')
})

it.each(['明天', '1 月 11 日，周一'])('前一件占满手选空档后，下一件仍在所选的%s重新分配', async label => {
  open({ dueTasks: [first, second] }, {}, day => [slot(day, '09:00', '09:30'), slot(day, '14:00', '16:00')])
  await screen.findByRole('button', { name: '排好这 2 件并结束今天' })
  choose(first, '先不排')
  choose(second, label + ' 9:00–9:30')
  choose(first, label + ' 9:00–9:30')
  expect(chosen(second)).toBe(label + ' 14:00–14:30')
})
