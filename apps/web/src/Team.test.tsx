import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Block, Goal, Me, Member, Task, TeamRow } from '@ospa/contract'
import { App } from './App'
import { addDays, monday, monthDay, period, today } from './dates'
import { fake, list, me, now, other, self } from './fake'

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
const date = today()
const slot = { start: date + 'T10:00:00+08:00', end: date + 'T11:00:00+08:00' }
const busy = { id: crypto.randomUUID(), owner: other, ...slot, busyOnly: true, allDay: false }
const member: Me = { ...me, role: 'member', canSeeMe: [{ ...other, app: false }] }

const colleague: Member = { ...other, active: true, lastActiveAt: null, role: 'manager' }
function row(name: string, hours: number, needs?: 'stale' | 'overdue' | 'risk'): TeamRow {
  return {
    member: { ...colleague, name, id: name === other.name ? other.id : name === self.name ? self.id : crypto.randomUUID() },
    goals: { open: 1, done: 0 }, tasks: { open: 2, overdue: Number(needs === 'overdue'), done: 0, due: 0 },
    okr: { progress: 0.2, keyResults: 1, stale: Number(needs === 'stale'), atRisk: Number(needs === 'risk') },
    plannedMinutes: Math.min(60, hours * 60), busyMinutes: hours * 60,
  }
}
const team = {
  from: monday(date), to: addDays(monday(date), 6), period: period(date),
  members: [row('陈一', 35), row(other.name, 43, 'risk'), row('李文', 10, 'stale'), row('苏南', 12, 'overdue')],
}

async function click(name: string | RegExp) {
  fireEvent.click(await screen.findByRole('button', { name }))
}

function person(name: string) {
  return within(screen.getByRole('link', { name }).closest('li')!)
}

it('按含私人时长的忙闲合计排序，风险、逾期、未更新列在各行，点姓名复用四个页面且私人安排只显示忙碌', async () => {
  const fetcher = fake({
    'GET /api/team': () => team, 'GET /api/blocks': () => list(busy),
    'GET /api/goals': () => list({ ...goal, owner: other, canEdit: false }),
    'GET /api/tasks': () => list({ ...task, assignee: other, canEdit: false }),
  }, '#team')
  render(<App />)
  await screen.findByRole('heading', { level: 1, name: '周航本周超出 3 小时，李文最有空' })
  expect(document.getElementById('team')).toBeNull()
  const people = within(screen.getByRole('list', { name: '团队忙闲' }))
  expect(people.getAllByRole('link').map(b => b.textContent)).toEqual(['周航', '陈一', '苏南', '李文'])
  expect(person('周航').getByRole('img', { name: /周航本周已排 43 小时.*超出 3 小时/ })).toBeTruthy()
  expect(person('周航').getByText('1 项有风险或已偏离')).toBeTruthy()
  expect(person('周航').getByText(/关键结果 20%/)).toBeTruthy()
  expect(person('苏南').getByText('1 件逾期')).toBeTruthy()
  expect(person('李文').getByText('1 项两周没更新')).toBeTruthy()
  expect(person('陈一').getByText('还能排 5 小时')).toBeTruthy()
  expect(fetcher.mock.calls.filter(([p]) => p.startsWith('/api/team'))).toHaveLength(1)
  expect(fetcher.mock.calls.some(([p]) => p.startsWith('/api/blocks'))).toBe(false)
  fireEvent.click(people.getByRole('link', { name: other.name }))
  await screen.findByRole('heading', { level: 1, name: other.name })
  expect(within(screen.getByRole('main')).getByRole('link', { name: '团队' }).getAttribute('href')).toBe('#team')
  expect(screen.getByRole('button', { name: '分担任务' })).toBeTruthy()
  expect(screen.getByRole('button', { name: '复制提醒' })).toBeTruthy()
  await click(/^忙碌/)
  const details = screen.getByRole('dialog', { name: '忙碌' })
  expect(details.textContent).toBe('忙碌时间今天 10:00–11:00关闭')
  expect(within(details).queryByText('保存安排')).toBeNull()
  fireEvent.click(within(details.querySelector('footer')!).getByRole('button', { name: '关闭' }))
  const paths = fetcher.mock.calls.map(([path]) => new URL(path, location.href))
  for (const [resource, filter] of [['blocks', 'user'], ['objectives', 'owner'], ['goals', 'owner'], ['tasks', 'assignee']] as const) {
    expect(paths.find(u => u.pathname === '/api/' + resource)?.searchParams.get(filter)).toBe(other.id)
  }
  await click(goal.title)
  const view = screen.getByRole('dialog', { name: goal.title })
  expect(screen.queryByRole('button', { name: '保存目标' })).toBeNull()
  fireEvent.click(within(view.querySelector('footer')!).getByRole('button', { name: '关闭' }))
  await click('指派任务')
  expect((screen.getByLabelText('负责人') as HTMLSelectElement).value).toBe(other.id)
})

it('成员在同事页面和设置中没有管理入口', async () => {
  const fetcher = fake({ 'GET /api/team': () => team }, '#team/' + other.id, member)
  render(<App />)
  await screen.findByRole('heading', { name: other.name })
  expect(screen.queryByText('指派任务')).toBeNull()
  await click('我的，' + member.name + '，成员')
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('link', { name: '设置' }))
  await screen.findByRole('heading', { name: '命令行和 AI 工具' })
  expect(screen.queryByText('成员管理')).toBeNull()
  expect(screen.queryByText('对接其他产品')).toBeNull()
  expect(screen.queryByText('新建对接')).toBeNull()
  expect(fetcher.mock.calls.some(([path]) => path === '/api/members' || path === '/api/apps')).toBe(false)
  location.hash = '#settings/cli'
  expect((await screen.findByText('ospa mcp config')).parentElement?.textContent).toContain('MCP 设置')
})

function show(members: TeamRow[], user = me) {
  const fetcher = fake({ 'GET /api/team': () => ({ ...team, members }) }, '#team', user)
  render(<App />)
  return fetcher
}

it('零分钟不推断空闲，日限 8 小时，月合计无上限，点本人姓名仍看本周', async () => {
  const fetcher = show([row('何苗', 0), row(self.name, 12), row(other.name, 35)])
  await screen.findByRole('heading', { name: '本周没有人超出 40 小时，你最有空' })
  expect(person(self.name).getByText('林')).toBeTruthy()
  expect(person(self.name).getByText('有空，还能排 28 小时')).toBeTruthy()
  expect(person(self.name).getByRole('img', { name: /^林晓本周已排 12 小时/ })).toBeTruthy()
  expect(person('何苗').getByText('没有安排记录')).toBeTruthy()
  expect(person('何苗').queryByRole('img')).toBeNull()
  await click('今天')
  await screen.findByRole('heading', { name: '周航、你今天都超出 8 小时' })
  expect(screen.getByText('按每人一天 8 小时算。')).toBeTruthy()
  expect(person(self.name).getByText('超出 4 小时')).toBeTruthy()
  expect(screen.queryByText('分担任务')).toBeNull()
  await click('本月')
  await screen.findByRole('heading', { name: '本月一共排了 47 小时' })
  const list = within(screen.getByRole('list', { name: '团队忙闲' }))
  expect(list.queryByRole('img')).toBeNull()
  expect(list.queryByText(/超出|有空|还能排/)).toBeNull()
  expect(person('周航').getByText(/本月完成/)).toBeTruthy()
  fireEvent.click(list.getByRole('link', { name: self.name }))
  await screen.findByRole('heading', { level: 1, name: self.name })
  expect(screen.getByText(/本周.*12 小时.*还能排 28 小时/)).toBeTruthy()
  expect(screen.queryByText('指派任务')).toBeNull()
  const from = date.slice(0, 8) + '01'
  const week = { from: team.from, to: team.to, period: team.period }
  expect(fetcher.mock.calls.filter(([p]) => p.startsWith('/api/team'))
    .map(([p]) => Object.fromEntries(new URL(p, location.href).searchParams))).toEqual([
    week, { from: date, to: date, period: team.period },
    { from, to: addDays(addDays(from, 32).slice(0, 8) + '01', -1), period: team.period }, week,
  ])
})

it.each([
  { used: 20, state: '有空，还能排 20 小时', suffix: '，李文最有空' },
  { used: 21, state: '还能排 19 小时', suffix: '' },
])('两人超出时写周上限，只有行内标明有空才写最有空（已排 $used 小时）', async ({ used, state, suffix }) => {
  show([row(other.name, 43), row('何苗', 42), row('李文', used)])
  await screen.findByRole('heading', { name: '周航、何苗本周都超出 40 小时' + suffix })
  expect(person('李文').getByText(state)).toBeTruthy()
})

it('三人以上超出只列人数，没有空余时省去最有空', async () => {
  show([row('张雷', 42), row('何苗', 0), row(self.name, 45), row(other.name, 43), row('李文', 40)])
  await screen.findByRole('heading', { name: '3 个人本周超出 40 小时' })
  expect(person(self.name).getByRole('button', { name: '看安排' })).toBeTruthy()
  fireEvent.click(person(self.name).getByRole('button', { name: '看安排' }))
  expect(screen.getByRole('dialog', { name: '你的本周安排' })).toBeTruthy()
  expect((await screen.findByRole('link', { name: '去排期' })).getAttribute('href')).toBe('#cal')
})

it('成员看同事不把不可见的任务和关键结果报成零，不能分担或指派', async () => {
  const hidden = row(other.name, 43)
  hidden.tasks.open = 0
  hidden.okr = { keyResults: 0, progress: null, atRisk: 0, stale: 0 }
  const doneOnly = row('李文', 10)
  doneOnly.tasks.open = 0
  doneOnly.tasks.done = 1
  const both = row('苏南', 12)
  both.tasks.done = 1
  show([hidden, row('陈一', 35), doneOnly, both, row(self.name, 5)], member)
  await screen.findByRole('link', { name: '周航' })
  await screen.findByText(/你是成员，只能看忙闲，不能改同事的安排/)
  for (const name of ['周航', '陈一', '李文', '苏南']) {
    const colleague = person(name)
    expect(colleague.getByText(/没有权限查看全部/).textContent).toBe('逾期：没有权限查看全部')
    expect(colleague.queryByText(/0 件|没有逾期/)).toBeNull()
  }
  expect(person('周航').queryByText(/能看到|未完成|本周完成/)).toBeNull()
  expect(person('陈一').getByText('能看到未完成 2 件')).toBeTruthy()
  expect(person('李文').getByText('能看到本周完成 1 件')).toBeTruthy()
  expect(person('苏南').getByText('能看到未完成 2 件，本周完成 1 件')).toBeTruthy()
  expect(person('周航').getByText('没有可以看到的关键结果')).toBeTruthy()
  expect(person(self.name).getByText('没有逾期')).toBeTruthy()
  expect(person(self.name).getByText('未完成 2 件，本周完成 0 件')).toBeTruthy()
  expect(screen.queryByText('分担任务')).toBeNull()
  fireEvent.click(person('周航').getByRole('button', { name: '看安排' }))
  await screen.findByText(/你是成员，只能看，不能改周航的安排/)
  expect(screen.queryByText(/指派任务|复制一段提醒/)).toBeNull()
})

const late: Task = { ...task, assignee: other, dueDate: addDays(date, -2), nextBlockAt: now, version: 3 }
const over = row(other.name, 43, 'overdue')
const available = row('许宁', 10)

function block(title: string, day: number, start: string, end: string, next = day): Extract<Block, { busyOnly: false }> {
  return {
    ...busy, id: crypto.randomUUID(), title, version: 1, createdAt: now, updatedAt: now, canEdit: false,
    visibility: 'managers', task: null, goal: null, url: null, source: 'app', sync: 'none',
    busyOnly: false, status: 'planned',
    start: addDays(team.from, day) + 'T' + start + ':00+08:00',
    end: addDays(team.from, next) + 'T' + end + ':00+08:00',
  }
}

it('从今天看本周安排，按上海午夜分段并合并重叠，全天只列名称，忽略取消，私人安排只显示忙碌', async () => {
  const fetcher = fake({
    'GET /api/team': (_, url) => ({ ...team, members: [url.searchParams.get('from') === url.searchParams.get('to')
      ? row(other.name, 8) : over] }),
    'GET /api/blocks': () => list<Block>(
      block('夜班', 0, '23:00', '02:00', 1), block('交接', 0, '09:00', '16:00'),
      { ...busy, busyOnly: true, start: team.from + 'T05:00:00Z', end: team.from + 'T09:30:00Z' },
      { ...block('全天会议', 0, '00:00', '00:00', 1), allDay: true },
      { ...block('已取消的活动', 1, '01:00', '03:00'), status: 'cancelled' },
      block('值班', 5, '15:00', '16:00'),
    ),
    'GET /api/tasks': () => list(late),
  }, '#team')
  render(<App />)
  await click('今天')
  await screen.findByText('按每人一天 8 小时算。')
  await click('看安排')
  const panel = within(await screen.findByRole('dialog', { name: '周航的本周安排' }))
  await panel.findByText('已排 43 小时，超出 3 小时。')
  const mon = within((await panel.findByRole('heading', { name: '周一，' + monthDay(team.from) })).closest('section')!)
  expect(mon.getByText(/9.5 小时.*超过 8 小时/)).toBeTruthy()
  expect(mon.getByText('忙碌')).toBeTruthy()
  expect(mon.getByText('全天会议')).toBeTruthy()
  expect(mon.getByText('23:00–24:00')).toBeTruthy()
  const tue = within(panel.getByRole('heading', { name: /^周二，/ }).closest('section')!)
  expect(tue.getByText('2 小时')).toBeTruthy()
  expect(tue.getByText('0:00–2:00')).toBeTruthy()
  expect(panel.queryByText('已取消的活动')).toBeNull()
  expect(panel.getByRole('heading', { name: /^周六，/ })).toBeTruthy()
  expect(panel.queryByRole('heading', { name: /^周日，/ })).toBeNull()
  expect(panel.getAllByText('没有安排')).toHaveLength(3)
  expect(await panel.findByRole('heading', { name: '逾期任务 1' })).toBeTruthy()
  expect(panel.getByRole('button', { name: late.title })).toBeTruthy()
  expect(panel.getByText(/已逾期/)).toBeTruthy()
  expect(panel.getByRole('button', { name: '复制一段提醒发给周航' })).toBeTruthy()
  expect(panel.getByRole('link', { name: '看全部日程、任务和目标' }).getAttribute('href')).toBe('#team/' + other.id)
  expect(panel.getByRole('button', { name: '给周航指派任务' })).toBeTruthy()
  const query = (resource: string) => Object.fromEntries(new URL(fetcher.mock.calls
    .find(([p]) => p.startsWith('/api/' + resource))![0], location.href).searchParams)
  expect(query('blocks')).toEqual({ user: other.id, from: team.from, to: team.to })
  expect(query('tasks')).toEqual({ assignee: other.id, due: 'overdue' })
})

async function share(tasks: Task[], members = [over, row('何苗', 0), row(self.name, 12), available]) {
  const writes = vi.fn()
  fake({
    'GET /api/team': () => ({ ...team, members }),
    'GET /api/tasks': () => list(...tasks),
    ['PATCH /api/tasks/' + late.id]: body => {
      writes(body)
      return { ...late, version: 7 }
    },
  }, '#team')
  render(<App />)
  await click('分担任务')
  await screen.findByRole('dialog', { name: '分担周航的任务' })
  return writes
}

it('优先逾期可编辑任务和有记录的最空同事，带版本改派并用新版本撤回', async () => {
  const pending = { ...late, id: crypto.randomUUID(), title: '未来任务', dueDate: addDays(date, 2) }
  const writes = await share([pending, { ...late, id: crypto.randomUUID(), title: '仅查看', canEdit: false }, late])
  expect(await screen.findByRole('radio', { name: /准备合同/, checked: true })).toBeTruthy()
  expect(screen.queryByText('仅查看')).toBeNull()
  expect(screen.getByRole('radio', { name: '许宁，空余 30 小时', checked: true })).toBeTruthy()
  expect(screen.getByRole('radio', { name: '何苗，没有安排记录', checked: false })).toBeTruthy()
  expect(screen.getByRole('radio', { name: '你，空余 28 小时' })).toBeTruthy()
  const change = within(screen.getByRole('table'))
  expect(change.getByRole('rowheader', { name: '负责人' })).toBeTruthy()
  expect(change.getByRole('cell', { name: '许宁' })).toBeTruthy()
  expect(screen.getByText(/只改「准备合同」。截止日期、备注和关联不变。/)).toBeTruthy()
  expect(screen.getByText(/周航已经排好的时间不会自动取消，要自己改。/)).toBeTruthy()
  await click('确认改派')
  await screen.findByText('「准备合同」已交给许宁')
  await click('撤回')
  await screen.findByText('已撤回')
  expect(writes.mock.calls).toEqual([
    [{ version: 3, assigneeId: available.member.id }],
    [{ version: 7, assigneeId: other.id }],
  ])
})

it('返回后任务和同事顺序变化，仍按原先显示的任务和人改派，使用最新版本', async () => {
  const tasks = [late]
  const members = [over, available]
  const writes = await share(tasks, members)
  await screen.findByText(/只改「准备合同」/)
  tasks[0] = { ...late, version: 4 }
  tasks.push({ ...late, id: crypto.randomUUID(), title: '更早到期', dueDate: addDays(date, -3) })
  members.push(row(self.name, 5))
  fireEvent(document, new Event('visibilitychange'))
  await screen.findByRole('radio', { name: /更早到期/ })
  await screen.findByRole('radio', { name: /你，空余/ })
  expect(screen.getByText(/只改「准备合同」/)).toBeTruthy()
  expect(screen.getByRole('cell', { name: '许宁' })).toBeTruthy()
  await click('确认改派')
  expect(writes).toHaveBeenCalledWith({ version: 4, assigneeId: available.member.id })
})

it('返回后预选任务已不能改派，必须明确选择另一件才能确认', async () => {
  const tasks = [late, { ...late, id: crypto.randomUUID(), title: '核对报价', dueDate: date }]
  await share(tasks)
  await screen.findByText(/只改「准备合同」/)
  tasks.shift()
  fireEvent(document, new Event('visibilitychange'))
  await screen.findByText(/已不能改派/)
  expect(screen.queryByText(/^只改/)).toBeNull()
  const confirm = screen.getByRole('button', { name: '确认改派' })
  expect(confirm.hasAttribute('disabled')).toBe(true)
  fireEvent.click(screen.getByRole('radio', { name: /核对报价/, checked: false }))
  expect(screen.getByText(/只改「核对报价」/)).toBeTruthy()
  expect(confirm.hasAttribute('disabled')).toBe(false)
})

it('预选同事退出候选后，即使再出现也等明确选择再改派', async () => {
  const members = [over, row(self.name, 12), available]
  const writes = await share([late], members)
  await screen.findByRole('cell', { name: '许宁' })
  members.pop()
  fireEvent(document, new Event('visibilitychange'))
  await screen.findByText('许宁现在不能选了，请重新选择')
  const confirm = screen.getByRole('button', { name: '确认改派' })
  expect(confirm.hasAttribute('disabled')).toBe(true)
  expect(screen.queryByRole('table', { name: '改派前后' })).toBeNull()
  members.push(available)
  fireEvent(document, new Event('visibilitychange'))
  await screen.findByRole('radio', { name: /许宁，空余/, checked: false })
  expect(confirm.hasAttribute('disabled')).toBe(true)
  fireEvent.click(screen.getByRole('radio', { name: /你，空余/, checked: false }))
  expect(screen.queryByText(/现在不能选了/)).toBeNull()
  await click('确认改派')
  expect(writes).toHaveBeenCalledWith({ version: late.version, assigneeId: self.id })
})

it('按截止日期排序，显示其余任务，无人有空时可从所有其他人里选择', async () => {
  const upcoming = Array.from({ length: 5 }, (_, i) => ({
    ...late, id: crypto.randomUUID(), title: '检查 ' + i, dueDate: addDays(date, 5 - i),
  }))
  await share([{ ...late, id: crypto.randomUUID(), title: '没有期限', dueDate: null }, ...upcoming, late],
    [over, row(self.name, 40), row('何苗', 40)])
  await screen.findByText(/没有.*空余/)
  expect(screen.getAllByRole('radio')).toHaveLength(5)
  expect(screen.queryByText('没有期限')).toBeNull()
  await click('显示其余 2 件')
  expect(screen.getAllByRole('radio').at(-1)?.parentElement?.textContent).toContain('没有期限')
  expect(screen.getAllByRole('radio')[1]?.parentElement?.textContent).toContain('检查 4')
  const select = screen.getByRole('combobox', { name: '交给谁' })
  expect(within(select).getAllByRole('option').map(opt => opt.textContent)).toEqual(
    expect.arrayContaining([expect.stringContaining('何苗'), expect.stringContaining('你')]))
  expect(within(select).queryByText(/周航/)).toBeNull()
})

it('没有可改派任务仍能复制真实提醒，最多列三件逾期', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { userAgent: navigator.userAgent, clipboard: { writeText } })
  const tasks = Array.from({ length: 4 }, (_, i) => ({
    ...late, id: crypto.randomUUID(), title: '任务' + i, canEdit: false,
  }))
  await share(tasks)
  await screen.findByText('没有可以改派的任务')
  expect(screen.queryByRole('button', { name: '确认改派' })).toBeNull()
  await click('复制一段提醒发给周航')
  await screen.findByText('提醒已复制，可以粘贴到飞书')
  expect(writeText).toHaveBeenCalledWith('周航，这周排了 43 小时，「任务0」、「任务1」、「任务2」等 4 件已经逾期。看看哪件可以先放一放，或者告诉我需要谁帮忙。')
})

it('复制失败后弹出选中的提醒，不编造逾期', async () => {
  await share([{ ...late, dueDate: date }], [row(other.name, 43), available])
  await screen.findByRole('radio', { name: /准备合同/ })
  await click('复制一段提醒发给周航')
  const manual = within(await screen.findByRole('dialog', { name: '没能自动复制，请手动选中' }))
  const input = manual.getByRole('textbox') as HTMLTextAreaElement
  expect(input.value.slice(input.selectionStart, input.selectionEnd)).toBe('周航，这周排了 43 小时。看看哪件可以先放一放，或者告诉我需要谁帮忙。')
})

it('同事编号不存在时给出返回链接', async () => {
  fake({ 'GET /api/team': () => team }, '#team/' + crypto.randomUUID())
  render(<App />)
  await screen.findByText('找不到这位同事')
  expect(within(screen.getByRole('main')).getByRole('link', { name: '团队' }).getAttribute('href')).toBe('#team')
})

it('从本月看安排再复制提醒，只用本周合计判断是否超出', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { userAgent: navigator.userAgent, clipboard: { writeText } })
  fake({
    'GET /api/team': (_, url) => ({ ...team, members: [row(other.name,
      url.searchParams.get('to') === team.to && url.searchParams.get('from') === team.from ? 32 : 99, 'overdue')] }),
    'GET /api/blocks': () => list(),
    'GET /api/tasks': () => list(late),
  }, '#team')
  render(<App />)
  await click('本月')
  await screen.findByRole('heading', { name: '本月一共排了 99 小时' })
  await click('看安排')
  await screen.findByText('已排 32 小时，还能排 8 小时。')
  await click('复制一段提醒发给周航')
  expect(writeText).toHaveBeenCalledWith('周航，「准备合同」已经逾期。看看哪件可以先放一放，或者告诉我需要谁帮忙。')
})

it('改派冲突按姓名对照，保留我的后撤回到被覆盖的负责人', async () => {
  const writes = vi.fn()
  const current = { ...late, version: 4, assignee: self }
  fake({
    'GET /api/team': () => ({ ...team, members: [over, row(self.name, 12), available] }),
    'GET /api/tasks': () => list(late),
    ['PATCH /api/tasks/' + late.id]: body => {
      writes(body)
      if (writes.mock.calls.length === 1) {
        return Response.json({ error: { code: 'conflict', message: '版本已更新', current } }, { status: 409 })
      }
      return { ...late, version: 5 }
    },
  }, '#team')
  render(<App />)
  await click('分担任务')
  await click('确认改派')
  const conflict = within(await screen.findByRole('dialog', { name: '保存冲突' }))
  expect(conflict.getByRole('cell', { name: self.name })).toBeTruthy()
  expect(conflict.getByRole('cell', { name: '许宁' })).toBeTruthy()
  await click('保留我的')
  await click('撤回')
  await screen.findByText('已撤回')
  expect(writes.mock.calls.map(([body]) => body)).toEqual([
    { version: 3, assigneeId: available.member.id },
    { version: 4, assigneeId: available.member.id },
    { version: 5, assigneeId: self.id },
  ])
})

it.each([
  { assignee: other, result: '已撤回' },
  { assignee: self, result: '没有撤回，版本已更新' },
])('撤回改派的响应丢失，重试遇到冲突时按当前负责人判断是否成功（$result）', async ({ assignee, result }) => {
  let current = late
  fake({
    'GET /api/team': () => ({ ...team, members: [over, row(self.name, 12)] }),
    'GET /api/tasks': () => list(current),
    ['PATCH /api/tasks/' + late.id]: body => {
      const { version, assigneeId } = body as { version: number, assigneeId: string }
      if (version !== current.version) {
        return Response.json({ error: { code: 'conflict', message: '版本已更新', current } }, { status: 409 })
      }
      current = { ...current, version: version + 1, assignee: assigneeId === other.id ? other : self }
      if (assigneeId === other.id) throw new Error('answer lost')
      return current
    },
  }, '#team')
  render(<App />)
  await click('分担任务')
  await click('确认改派')
  await click('撤回')
  await screen.findByText(/没有撤回，网络连接失败/)
  expect(current.assignee.id).toBe(other.id)
  if (assignee !== other) current = { ...current, assignee, version: current.version + 1 }
  await click('重试')
  await screen.findByText(result)
})

it('刷新失败不会继续用旧忙闲改派，可以重新读取', async () => {
  let failed = false
  fake({ 'GET /api/team': () => {
    if (failed) throw new Error('连接中断')
    return { ...team, members: [over, available] }
  } }, '#team')
  render(<App />)
  await screen.findByRole('button', { name: '分担任务' })
  failed = true
  fireEvent(window, new Event('data-changed'))
  await screen.findByText('没有读到团队数据')
  expect(screen.queryByRole('button', { name: '分担任务' })).toBeNull()
  failed = false
  await click('重新读取')
  await screen.findByRole('button', { name: '分担任务' })
})

it('候选超过五人用下拉框，换任务再改派给自己，变化表与请求一致', async () => {
  const first = { ...late, id: crypto.randomUUID(), title: '报价', dueDate: addDays(date, -3), nextBlockAt: null }
  const writes = await share([late, first], [
    over, row(self.name, 12), available, row('何苗', 0), row('李文', 20), row('苏南', 32), row('张雷', 21), row('陈一', 40),
  ])
  const select = await screen.findByRole('combobox', { name: '交给谁' })
  expect(within(select).getAllByRole('option').map(o => o.textContent)).toEqual([
    '许宁，空余 30 小时', '你，空余 28 小时', '李文，空余 20 小时', '张雷，空余 19 小时', '苏南，空余 8 小时', '何苗，没有安排记录',
  ])
  expect((select as HTMLSelectElement).value).toBe(available.member.id)
  expect(screen.getByRole('radio', { name: /报价/, checked: true })).toBeTruthy()
  expect(screen.queryByText(/不会自动取消/)).toBeNull()
  fireEvent.click(screen.getByRole('radio', { name: /准备合同/ }))
  fireEvent.change(select, { target: { value: self.id } })
  expect(screen.getByRole('cell', { name: '你' })).toBeTruthy()
  expect(screen.getByText(/只改「准备合同」/)).toBeTruthy()
  expect(screen.getByText(/不会自动取消/)).toBeTruthy()
  await click('确认改派')
  await screen.findByText('「准备合同」已交给你')
  expect(writes).toHaveBeenCalledWith({ version: 3, assigneeId: self.id })
})

it('同一范围的上限刻度对齐，超出不足一小时也显示分钟', async () => {
  show([row(other.name, 50), row('李文', 40.5), row('何苗', 1.25)])
  const heavy = await screen.findByRole('img', { name: /周航本周已排 50 小时/ })
  const half = screen.getByRole('img', { name: /李文本周已排 40.5 小时，超出 30 分钟/ })
  const light = screen.getByRole('img', { name: /何苗本周已排 1.25 小时/ })
  const mark = (bar: HTMLElement) => (bar.querySelector('.team-mark') as HTMLElement).style.left
  expect(mark(heavy)).toBe(mark(half))
  expect(mark(heavy)).toBe(mark(light))
})
