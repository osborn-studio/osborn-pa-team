import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { App } from './App'
import {
  CreateBlock, CreateGoal, CreateTask, IdempotencyKey, UpdateGoal, UpdateMember,
  type Goal, type Me, type Member, type Task, type TeamRow,
} from '@ospa/contract'
import { fake, list, me, now, other, self } from './fake'
import { addDays, today } from './dates'

afterEach(() => {
  cleanup()
  localStorage.clear()
  sessionStorage.clear()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function signedOut(search: string) {
  const replace = vi.fn()
  vi.stubGlobal('location', { search, replace })
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 401 })))
  return replace
}

it.each(['failed', 'cancelled'])('登录返回 %s 时等待手动重试', async login => {
  const replace = signedOut('?login=' + login)
  await act(async () => { render(<App />) })
  expect(screen.getByRole('button', { name: '重新登录' })).toBeTruthy()
  expect(replace).not.toHaveBeenCalled()
})

it('同一页只跳转一次，保留公司', async () => {
  const replace = signedOut('?org=dingmeng&extra=x')
  for (let n = 0; n < 2; n++) {
    await act(async () => { render(<StrictMode><App /></StrictMode>) })
    cleanup()
  }
  expect(replace).toHaveBeenCalledExactlyOnceWith('/auth/feishu/start?org=dingmeng')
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

async function click(name: string | RegExp) {
  fireEvent.click(await screen.findByRole('button', { name }))
}
function fill(label: string, value: string) {
  fireEvent.change(within(screen.getByRole('dialog')).getByLabelText(label), { target: { value } })
}

it('新建目标，按选择说明可见范围，写入后刷新看板', async () => {
  let created: CreateGoal | undefined
  const fetcher = fake({
    'GET /api/goals': () => created ? list({ ...goal, ...created }) : list(),
    'POST /api/goals': body => {
      created = CreateGoal.parse(body)
      return { ...goal, ...created }
    },
  }, '#goals')
  render(<App />)
  await click('新建目标')
  const dialog = screen.getByRole('dialog')
  expect(document.activeElement).toBe(screen.getByLabelText('标题'))
  expect(within(dialog).getByText(/周航.*可以看到/)).toBeTruthy()
  fill('标题', '签订试点协议')
  fill('可见范围', 'private')
  expect(within(dialog).getByText(/其他人只能看到忙碌时间/)).toBeTruthy()
  fill('计划时间', 'this_week')
  await click('保存')
  expect(await screen.findByRole('button', { name: '签订试点协议' })).toBeTruthy()
  expect(created).toMatchObject({ title: '签订试点协议', visibility: 'private', bucket: 'this_week' })
  const post = fetcher.mock.calls.find(([, init]) => init?.method === 'POST')
  IdempotencyKey.parse(new Headers(post?.[1]?.headers).get('Idempotency-Key'))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(fetcher.mock.calls.map(([path]) => path)).toEqual(['/api/me', '/api/goals', '/api/goals', '/api/goals'])
})

it('创建任务失败保留输入，再次保存沿用同一操作号', async () => {
  const keys: string[] = []
  let created: CreateTask | undefined
  fake({
    'GET /api/tasks': () => created ? list({ ...task, title: created.title }) : list(),
    'POST /api/tasks': (body, _, init) => {
      keys.push(IdempotencyKey.parse(new Headers(init.headers).get('Idempotency-Key')))
      if (keys.length === 1) return Response.json({ error: { code: 'internal', message: '保存失败' } }, { status: 500 })
      created = CreateTask.parse(body)
      return { ...task, title: created.title }
    },
  }, '#tasks')
  render(<App />)
  await click('新建任务')
  fill('标题', '整理报价')
  fill('备注', '先找供应商')
  await click('保存')
  expect((await screen.findByRole('alert')).textContent).toContain('保存失败')
  expect(screen.getByDisplayValue('整理报价')).toBeTruthy()
  expect(screen.getByDisplayValue('先找供应商')).toBeTruthy()
  await click('保存')
  expect(await screen.findByRole('button', { name: '整理报价' })).toBeTruthy()
  expect(created).toMatchObject({ title: '整理报价', assigneeId: self.id, note: '先找供应商' })
  expect(keys).toHaveLength(2)
  expect(keys[0]).toBe(keys[1])
})

it('保存过程中显示进度，不能重复提交', async () => {
  let finish: () => void
  const create = vi.fn(() => new Promise<Task>(resolve => { finish = () => resolve(task) }))
  fake({ 'POST /api/tasks': create }, '#tasks')
  render(<App />)
  await click('新建任务')
  fill('标题', task.title)
  await click('保存')
  const saving = screen.getByRole<HTMLButtonElement>('button', { name: '正在保存', busy: true })
  expect(saving.disabled).toBe(true)
  expect(saving.querySelector('[aria-hidden=true]')).toBeTruthy()
  fireEvent.click(saving)
  expect(create).toHaveBeenCalledOnce()
  await act(async () => { finish() })
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('保存错误关联到对应输入框，保留填写的内容，改正后可以重试', async () => {
  const create = vi.fn().mockResolvedValueOnce(Response.json({
    error: { code: 'invalid', message: '没有保存任务。', fields: { title: '请换一个标题。' } },
  }, { status: 400 })).mockResolvedValueOnce(task)
  fake({ 'POST /api/tasks': create }, '#tasks')
  render(<App />)
  await click('新建任务')
  fill('标题', '草稿')
  await click('保存')
  const error = await screen.findByRole('alert')
  const title = screen.getByDisplayValue('草稿')
  expect(error.textContent).toContain('请换一个标题。')
  expect(title.getAttribute('aria-invalid')).toBe('true')
  expect(title.getAttribute('aria-errormessage')).toBe(error.id)
  expect(screen.getByLabelText('备注').hasAttribute('aria-invalid')).toBe(false)
  fill('标题', task.title)
  await click('保存')
  await screen.findByText('任务已创建')
  expect(create).toHaveBeenCalledTimes(2)
})

it('任务逾期和今天到期都有文字和图形，已完成的任务不再提示逾期', async () => {
  const late = { ...task, dueDate: addDays(date, -1) }
  fake({ 'GET /api/tasks': () => list(late,
    { ...task, id: crypto.randomUUID(), dueDate: date },
    { ...late, id: crypto.randomUUID(), status: 'done', doneAt: now },
  ) }, '#tasks')
  render(<App />)
  const tasks = within(await screen.findByRole('table'))
  for (const text of ['昨天到期，已逾期', '今天到期', '已完成']) {
    const status = tasks.getByText(text)
    expect(status.querySelector('svg[aria-hidden=true]')).toBeTruthy()
  }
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

it('弹窗焦点循环，退出时可以放弃或继续编辑', async () => {
  fake({}, '#goals')
  render(<App />)
  await click('新建目标')
  fill('标题', '草稿')
  const save = screen.getByRole('button', { name: '保存' })
  save.focus()
  fireEvent.keyDown(save, { key: 'Tab' })
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '关闭' }))
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  await click('继续编辑')
  expect(screen.getByDisplayValue('草稿')).toBeTruthy()
  await click('关闭')
  await click('放弃修改')
  expect(screen.queryByRole('dialog')).toBeNull()
})

it.each(['保留我的', '保留最新的'])('保存冲突并列显示两个版本，选择%s', async choice => {
  const latest = { ...goal, version: 2, title: '同事刚改的标题' }
  const changes: UpdateGoal[] = []
  let current = goal
  fake({
    'GET /api/goals': () => list(current),
    ['PATCH /api/goals/' + goal.id]: body => {
      const change = UpdateGoal.parse(body)
      changes.push(change)
      current = latest
      if (change.version === 1) return Response.json({ error: { message: '版本已更新', code: 'conflict', current } }, { status: 409 })
      return current = { ...current, title: change.title!, version: 3 }
    },
  }, '#goals')
  render(<App />)
  await click(goal.title)
  fill('标题', '我写的标题')
  await click('保存')
  const dialog = within(await screen.findByRole('dialog', { name: '保存冲突' }))
  expect(dialog.getByText(latest.title)).toBeTruthy()
  expect(dialog.getByText('我写的标题')).toBeTruthy()
  await click(choice)
  const keep = choice === '保留我的'
  expect(await screen.findByRole('button', { name: keep ? '我写的标题' : latest.title })).toBeTruthy()
  expect(changes.map(c => c.version)).toEqual(keep ? [1, 2] : [1])
})

it('删除冲突确认后按最新版本删除，只有删除按钮显示忙碌', async () => {
  const versions: string[] = []
  let finish: () => void
  fake({
    'GET /api/tasks': () => list(task),
    ['DELETE /api/tasks/' + task.id]: (_, url) => {
      versions.push(url.searchParams.get('version')!)
      if (versions.length === 1) return Response.json({
        error: { message: '版本已更新', code: 'conflict', current: { ...task, version: 2 } },
      }, { status: 409 })
      return new Promise<void>(resolve => { finish = resolve })
    },
  }, '#tasks')
  render(<App />)
  await click(task.title)
  await click('删除')
  expect(screen.getByText(/关联的子项会保留/)).toBeTruthy()
  await click('删除任务')
  await click('仍然删除')
  expect(versions).toEqual(['1', '2'])
  expect(screen.getByRole('button', { name: '正在删除', busy: true }).matches(':disabled')).toBe(true)
  expect(screen.getByRole('button', { name: '保存' }).matches(':disabled')).toBe(true)
  await act(async () => finish())
  expect(screen.queryByRole('dialog')).toBeNull()
})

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
  await click('排期')
  fill('开始时间', date + 'T10:00')
  fill('结束时间', date + 'T11:00')
  await click('保存')
  expect(await screen.findByText(/与另外 1 段安排重叠/)).toBeTruthy()
  expect(saved).toMatchObject({ taskId: task.id, visibility: 'managers', ...slot })
})

const colleague: Member = { ...other, active: true, lastActiveAt: null, role: 'manager' }
function row(name: string, needs: 'stale' | 'overdue' | 'risk' | 'none'): TeamRow {
  return {
    member: { ...colleague, name, id: name === other.name ? other.id : crypto.randomUUID() },
    goals: { open: 1, done: 0 }, tasks: { open: 2, overdue: Number(needs === 'overdue'), done: 0, due: 0 },
    okr: { progress: 0.2, keyResults: 1, stale: Number(needs === 'stale'), atRisk: Number(needs === 'risk') },
    plannedMinutes: 0, busyMinutes: 60,
  }
}
const team = {
  from: date, to: date, period: '2026Q4',
  members: [row('陈一', 'none'), row(other.name, 'risk'), row('李文', 'stale'), row('苏南', 'overdue')],
}

it('团队将风险、逾期、未更新排在前面，点姓名复用四个页面且私人安排只显示忙碌', async () => {
  const fetcher = fake({
    'GET /api/team': () => team, 'GET /api/blocks': () => list(busy),
    'GET /api/goals': () => list({ ...goal, owner: other, canEdit: false }),
    'GET /api/tasks': () => list({ ...task, assignee: other, canEdit: false }),
  }, '#team')
  render(<App />)
  const table = within(await screen.findByRole('table'))
  expect(table.getAllByRole('button').map(b => b.textContent)).toEqual(['李文', '苏南', '周航', '陈一'])
  await click(other.name)
  await click(/^忙碌/)
  const details = within(screen.getByRole('dialog'))
  expect(details.getByText(/私人安排/)).toBeTruthy()
  expect(details.queryByText('保存')).toBeNull()
  await click('关闭')
  const paths = fetcher.mock.calls.map(([path]) => new URL(path, location.href))
  for (const [resource, filter] of [['blocks', 'user'], ['objectives', 'owner'], ['goals', 'owner'], ['tasks', 'assignee']] as const) {
    expect(paths.find(u => u.pathname === '/api/' + resource)?.searchParams.get(filter)).toBe(other.id)
  }
  await click(goal.title)
  expect(screen.queryByRole('button', { name: '保存' })).toBeNull()
  await click('关闭')
  await click('指派任务')
  expect((screen.getByLabelText('负责人') as HTMLSelectElement).value).toBe(other.id)
})

it('成员在同事页面和设置中没有管理入口', async () => {
  const fetcher = fake({ 'GET /api/team': () => team }, '#team/' + other.id, member)
  render(<App />)
  await screen.findByRole('heading', { name: other.name })
  expect(screen.queryByText('指派任务')).toBeNull()
  await click('设置')
  await screen.findByRole('heading', { name: '命令行和 AI 工具' })
  expect(screen.queryByText('成员管理')).toBeNull()
  expect(screen.queryByText('对接其他产品')).toBeNull()
  expect(screen.queryByText('新建对接')).toBeNull()
  expect(fetcher.mock.calls.some(([path]) => path === '/api/members' || path === '/api/apps')).toBe(false)
  expect(screen.getByText('ospa mcp config').parentElement?.textContent).toContain('MCP 设置')
})

it.each([
  ['Macintosh', 'Mac 或 Linux', 'Windows'],
  ['Windows NT 10.0', 'Windows', 'Mac 或 Linux'],
] as const)('设置页根据 %s 预选安装命令，也能切换系统', async (agent, initial, next) => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent)
  fake({}, '#settings')
  render(<App />)
  const url = location.origin + '/cli/ospa.mjs'
  const commands = {
    'Mac 或 Linux': 'curl -fsSLo "${TMPDIR:-/tmp}/ospa.mjs" --compressed ' + url + ' && node "${TMPDIR:-/tmp}/ospa.mjs" install',
    Windows: 'curl.exe -fsSLo "$env:TEMP\\ospa.mjs" ' + url + '; if ($?) { node "$env:TEMP\\ospa.mjs" install }',
  }
  await screen.findByRole('button', { name: initial, pressed: true })
  expect(screen.getByText(/^curl/).textContent).toBe(commands[initial])
  expect(screen.getByRole('link', { name: /Node.js 22/ }).getAttribute('href')).toBe('https://nodejs.org/zh-cn/download')
  await click(next)
  expect(screen.getByRole('button', { name: next, pressed: true })).toBeTruthy()
  expect(screen.getByText(/^curl/).textContent).toBe(commands[next])
  expect(screen.getByText('ospa login')).toBeTruthy()
})

it.each(['允许', '拒绝'])('命令行确认码和设备名称核对后可%s登录', async label => {
  const code = 'ABCD-EFGH'
  const path = '/api/cli/login/' + code
  const post = vi.fn(() => undefined)
  const fetcher = fake({
    ['GET ' + path]: () => ({ name: '办公室电脑', userCode: code, expiresAt: new Date(Date.now() + 60000).toISOString() }),
    ['POST ' + path + (label === '允许' ? '/approve' : '/deny')]: post,
  }, '?cli=' + code)
  render(<App />)
  await screen.findByText(/办公室电脑/)
  expect(screen.getByText(code)).toBeTruthy()
  expect(post).not.toHaveBeenCalled()
  await click(label)
  await screen.findByText('已' + label + '登录')
  expect(post).toHaveBeenCalledOnce()
  expect(fetcher.mock.calls.some(([path]) => path === '/api/today')).toBe(false)
})

it('登录请求刷新失败，重新读取期间不能用上一次的内容批准登录', async () => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const login = { name: '测试电脑', userCode: 'ABCD-EFGH', expiresAt: new Date(Date.now() + 60000).toISOString() }
  const load = vi.fn().mockResolvedValueOnce(login)
    .mockResolvedValueOnce(Response.json({ error: { code: 'internal', message: '暂时无法读取' } }, { status: 500 }))
    .mockImplementationOnce(() => new Promise(() => {}))
  fake({ 'GET /api/cli/login/ABCD-EFGH': load }, '?cli=ABCD-EFGH')
  render(<App />)
  await screen.findByRole('button', { name: '允许' })
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  await click('重新读取')
  expect(load).toHaveBeenCalledTimes(3)
  expect(screen.queryByRole('button', { name: '允许' })).toBeNull()
})

it('可见时刷新今日，隐藏时不刷新，首次登录提示按账号记住', async () => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const load = vi.fn(() => ({ date, goals: [], blocks: [], focus: goal, dueTasks: [], reviews: [], freeSlots: [] }))
  fake({ 'GET /api/today': load })
  render(<App />)
  await click('知道了')
  expect(load).toHaveBeenCalledTimes(1)
  visibility.mockReturnValue('hidden')
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(load).toHaveBeenCalledTimes(1)
  visibility.mockReturnValue('visible')
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(load).toHaveBeenCalledTimes(2)
  cleanup()
  render(<App />)
  await screen.findByText(goal.title)
  expect(screen.queryByText('知道了')).toBeNull()
})

it('负责人可以调整角色并撤销命令行登录', async () => {
  const id = crypto.randomUUID()
  const patch = vi.fn((body: unknown) => ({ ...colleague, ...UpdateMember.parse(body) }))
  const revoke = vi.fn(() => undefined)
  fake({
    'GET /api/members': () => list(colleague),
    ['PATCH /api/members/' + other.id]: patch,
    'GET /api/cli/tokens': () => list({ id, name: '测试电脑', createdAt: now, lastUsedAt: null, expiresAt: now }),
    ['DELETE /api/cli/tokens/' + id]: revoke,
  }, '#settings')
  render(<App />)
  await click('设为成员')
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '设为成员' }))
  await waitFor(() => expect(patch).toHaveBeenCalledOnce())
  expect(patch.mock.calls[0]?.[0]).toEqual({ role: 'member' })
  await click('撤销登录')
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '撤销登录' }))
  await screen.findByText('已撤销登录')
  expect(revoke).toHaveBeenCalledOnce()
})

it('今日刷新移除到期任务时保留编辑器，关闭后显示新列表', async () => {
  vi.useFakeTimers()
  let dueTasks = [task]
  const load = vi.fn(() => ({ date, goals: [], blocks: [], focus: null, dueTasks, reviews: [], freeSlots: [] }))
  fake({ 'GET /api/today': load })
  await act(async () => { render(<App />) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: task.title })) })
  dueTasks = []
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
  expect(load).toHaveBeenCalledTimes(2)
  expect(screen.getByDisplayValue(task.title)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '关闭' }))
  expect(screen.queryByRole('button', { name: task.title })).toBeNull()
})

it('移动菜单和拖动都用当前版本更新目标的计划时间', async () => {
  let active = goal
  const changes: UpdateGoal[] = []
  fake({
    'GET /api/goals': () => list(active),
    ['PATCH /api/goals/' + goal.id]: body => {
      const change = UpdateGoal.parse(body)
      changes.push(change)
      return active = { ...active, bucket: change.bucket!, version: active.version + 1 }
    },
  }, '#goals')
  render(<App />)
  fireEvent.change(await screen.findByLabelText(/移动「渠道合作签约」到/), { target: { value: 'this_week' } })
  const week = screen.getByRole('heading', { name: /本周/ }).parentElement!
  const card = await within(week).findByText(goal.title)
  const inbox = screen.getByRole('heading', { name: /收件箱/ }).parentElement!
  fireEvent.dragStart(card)
  fireEvent.dragOver(inbox)
  fireEvent.drop(inbox)
  await within(inbox).findByText(goal.title)
  expect(changes).toEqual([{ bucket: 'this_week', version: 1 }, { bucket: 'inbox', version: 2 }])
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

it('分页列表在重新可见时更新，保留正在编辑的表单', async () => {
  const later = { ...task, id: crypto.randomUUID(), ref: 'T-2', title: '第二页任务' }
  const load = vi.fn((_: unknown, url: URL) => url.searchParams.get('cursor') === 'next'
    ? list(later) : { items: [task], nextCursor: 'next' })
  fake({ 'GET /api/tasks': load }, '#tasks')
  render(<App />)
  await click(later.title)
  fill('标题', '还没保存')
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(load).toHaveBeenCalledTimes(4)
  expect(screen.getByDisplayValue('还没保存')).toBeTruthy()
})

const syncWarning = '上次同步没有成功，系统会自动重试。如果一直不成功，请重新授权。'

it.each([
  ['off', '', '连接日历', '连接后，飞书里的日程会显示在这里，你在这里排的时间也会写进飞书日历。'],
  ['read', '只读', '重新授权', '飞书日程已显示在日历里。重新授权后可双向同步，你排的时间也会写进飞书。'],
  ['write', '双向同步', '重新授权', '上次同步 2026-12-23 09:00'],
  ['expired', '授权已失效', '重新授权', '请重新授权，同步会从上次的位置继续。'],
] as const)('飞书日历 %s 显示授权入口和可见范围', async (status, tag, action, description) => {
  const failing = status === 'read' || status === 'write'
  fake({}, '#settings', { ...member, calendar: { status, lastSyncAt: status === 'write' ? now : null, failing } })
  const assign = vi.fn()
  vi.stubGlobal('location', { hash: '#settings', search: '', href: location.href, assign })
  render(<App />)
  const button = await screen.findByRole('button', { name: action })
  if (tag) expect(screen.getByText(tag)).toBeTruthy()
  expect(screen.getByText(description)).toBeTruthy()
  expect(screen.getByText('同事只看到你忙碌的时间。负责人能看到飞书日程的标题，飞书里设为私密的除外。标为空闲或已拒绝的日程不会显示。')).toBeTruthy()
  expect(!!screen.queryByRole('button', { name: '断开连接' })).toBe(status !== 'off')
  expect(!!screen.queryByRole('button', { name: '立即同步' })).toBe(status === 'write')
  expect(!!screen.queryByText('正在进行第一次同步')).toBe(status === 'read')
  expect(!!screen.queryByText(syncWarning)).toBe(failing)
  expect(button.classList.contains('primary')).toBe(status !== 'write')
  fireEvent.click(button)
  expect(assign).toHaveBeenCalledExactlyOnceWith('/auth/feishu/calendar')
  expect(sessionStorage.getItem('ospa.calendar')).toBe('pending')
})

it.each([0, 60000])('立即同步后飞书日历延迟 %i 毫秒更新，自动刷新至新时间', async delay => {
  let calendar = { ...me.calendar, failing: true }
  const load = vi.fn(() => ({ ...me, calendar }))
  const sync = vi.fn(() => undefined)
  fake({ 'GET /api/me': load, 'POST /api/calendar/sync': sync }, '#settings')
  render(<App />)
  const button = await screen.findByRole('button', { name: '立即同步' })
  expect(screen.getByText('双向同步')).toBeTruthy()
  expect(screen.getByText('上次同步 2026-12-23 09:00')).toBeTruthy()
  expect(screen.getByText(syncWarning)).toBeTruthy()
  vi.useFakeTimers()
  await act(async () => { fireEvent.click(button) })
  expect(sync).toHaveBeenCalledOnce()
  expect(load).toHaveBeenCalledTimes(2)
  await act(async () => { await vi.advanceTimersByTimeAsync(delay) })
  calendar = { ...calendar, lastSyncAt: '2026-12-23T02:00:00Z', failing: false }
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(screen.getByText('上次同步 2026-12-23 10:00')).toBeTruthy()
  expect(screen.queryByText(syncWarning)).toBeNull()
  expect(screen.queryByRole('button', { name: '重新授权' })).toBeNull()
  const calls = load.mock.calls.length
  await act(async () => { await vi.advanceTimersByTimeAsync(60000) })
  expect(load).toHaveBeenCalledTimes(calls)
})

it.each(['expired', 'read'] as const)('立即同步被拒后刷新授权状态为 %s，保留错误且不轮询', async status => {
  let calendar = me.calendar
  const load = vi.fn(() => ({ ...me, calendar }))
  const message = '请重新授权飞书日历。'
  fake({
    'GET /api/me': load,
    'POST /api/calendar/sync': () => Response.json({ error: { code: 'forbidden', message } }, { status: 403 }),
  }, '#settings')
  render(<App />)
  const button = await screen.findByRole('button', { name: '立即同步' })
  calendar = { ...calendar, status }
  vi.useFakeTimers()
  await act(async () => { fireEvent.click(button) })
  expect(screen.getByRole('button', { name: '重新授权' })).toBeTruthy()
  expect(screen.queryByText('双向同步')).toBeNull()
  expect(screen.getByRole('alert').textContent).toContain(message)
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(load).toHaveBeenCalledTimes(2)
})

it('断开飞书日历先在页面内确认，取消不提交，确认后更新连接状态', async () => {
  let calendar = me.calendar
  const disconnect = vi.fn(() => { calendar = { status: 'off', lastSyncAt: null, failing: false } })
  fake({ 'GET /api/me': () => ({ ...me, calendar }), 'DELETE /api/calendar': disconnect }, '#settings')
  render(<App />)
  await click('断开连接')
  const dialog = within(screen.getByRole('dialog', { name: '断开连接' }))
  expect(dialog.getByText('断开后，飞书日程不再显示在这里，你排的时间也不再写入飞书。已写进飞书的日程会保留。')).toBeTruthy()
  await click('取消')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(disconnect).not.toHaveBeenCalled()
  await click('断开连接')
  await click('确认断开')
  await screen.findByRole('button', { name: '连接日历' })
  expect(disconnect).toHaveBeenCalledOnce()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('飞书日历授权后回到设置页，能看到连接结果', async () => {
  sessionStorage.setItem('ospa.calendar', 'pending')
  fake({}, '')
  render(<App />)
  expect(await screen.findByText('飞书日历已连接，正在同步。')).toBeTruthy()
  expect(location.hash).toBe('#settings')
  expect(screen.queryByRole('button', { name: '开始订阅' })).toBeNull()
  expect(sessionStorage.getItem('ospa.calendar')).toBeNull()
})

it('无效或已过期的命令行请求不能批准', async () => {
  fake({
    'GET /api/cli/login/ABCD-EFGH': () => ({
      userCode: 'ABCD-EFGH', name: '旧电脑', expiresAt: new Date(Date.now() - 60000).toISOString(),
    }),
  }, '?cli=ABCD-EFGH')
  render(<App />)
  await screen.findByText(/重新运行 ospa login/)
  expect(screen.queryByRole('button', { name: '允许' })).toBeNull()
})

it('今日跨午夜、重叠安排只算当日一次，私人时间不显示内容', async () => {
  fake({
    'GET /api/today': () => ({
      date: '2026-12-23', goals: [], focus: null, dueTasks: [], reviews: [], freeSlots: [],
      blocks: [
        { ...busy, start: '2026-12-23T00:30:00+08:00', end: '2026-12-23T02:00:00+08:00' },
        { ...busy, id: crypto.randomUUID(), start: '2026-12-22T23:00:00+08:00', end: '2026-12-23T01:00:00+08:00' },
      ],
    }),
  })
  render(<App />)
  expect(await screen.findByText(/安排了 2 小时/)).toBeTruthy()
  expect(screen.getAllByRole('button', { name: '忙碌' })).toHaveLength(2)
  expect(screen.queryByRole('button', { name: '完成' })).toBeNull()
})
