import { readFileSync } from 'node:fs'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CreateGoal, CreateTask, IdempotencyKey, UpdateBlock, UpdateGoal, UpdateTask, type Block, type Goal, type Task } from '@ospa/contract'
import { App } from './App'
import { addDays, today } from './dates'
import { fake, list, me, now, other, self } from './fake'
import { Account, Notify, useNotice } from './ui'
import { GoalButton, TaskButton, WorkForm } from './WorkForm'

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
const goal: Goal = {
  ...base, id: crypto.randomUUID(), ref: 'G-1', title: '渠道合作签约', bucket: 'today', owner: self,
  importance: 50, urgency: 35, tier: 'P1', quadrant: 'important_not_urgent', score: 62,
  status: 'open', tasks: { done: 0, total: 1 },
}
const task: Task = {
  ...base, id: crypto.randomUUID(), ref: 'T-1', title: '准备合同', status: 'todo',
  assignee: self, creator: self, subtasks: { done: 0, total: 0 }, goal: null,
}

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
  expect(document.activeElement).toBe(screen.getByLabelText('目标名称'))
  fireEvent.click(within(dialog).getByText('更多设置'))
  expect(within(dialog).getByText(/周航.*可以看到/)).toBeTruthy()
  fill('目标名称', '签订试点协议')
  fireEvent.click(within(dialog).getByRole('radio', { name: '仅自己可见' }))
  expect(within(dialog).getByText(/其他人只能看到忙碌时间/)).toBeTruthy()
  fill('计划什么时候做', 'this_week')
  await click('保存目标')
  expect(await screen.findByRole('button', { name: '签订试点协议' })).toBeTruthy()
  expect(created).toMatchObject({ title: '签订试点协议', visibility: 'private', bucket: 'this_week' })
  const post = fetcher.mock.calls.find(([, init]) => init?.method === 'POST')
  IdempotencyKey.parse(new Headers(post?.[1]?.headers).get('Idempotency-Key'))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(fetcher.mock.calls.map(([path]) => path)).toEqual([
    '/api/me', '/api/goals', '/api/today', '/api/goals', '/api/goals', '/api/today',
  ])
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
  fill('任务名称', '整理报价')
  fireEvent.click(screen.getByText('更多设置'))
  fill('备注', '先找供应商')
  await click('保存任务')
  expect((await screen.findByRole('alert')).textContent).toContain('保存失败')
  expect(screen.getByDisplayValue('整理报价')).toBeTruthy()
  expect(screen.getByDisplayValue('先找供应商')).toBeTruthy()
  await click('保存任务')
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
  fill('任务名称', task.title)
  await click('保存任务')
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
  fill('任务名称', '草稿')
  await click('保存任务')
  const error = await screen.findByRole('alert')
  const title = screen.getByDisplayValue('草稿')
  expect(error.textContent).toContain('请换一个标题。')
  expect(title.getAttribute('aria-invalid')).toBe('true')
  expect(title.getAttribute('aria-errormessage')).toBe(error.id)
  expect(screen.getByLabelText('备注').hasAttribute('aria-invalid')).toBe(false)
  fill('任务名称', task.title)
  await click('保存任务')
  await screen.findByText('任务已建好')
  expect(create).toHaveBeenCalledTimes(2)
})

it('弹窗焦点循环，退出时可以放弃或继续编辑', async () => {
  fake({}, '#goals')
  render(<App />)
  await click('新建目标')
  fill('目标名称', '草稿')
  const save = screen.getByRole('button', { name: '保存目标' })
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
  fill('目标名称', '我写的标题')
  await click('保存目标')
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
  await click('删除这个任务')
  const prompt = screen.getByRole('dialog', { name: /删除「准备合同」/ })
  expect(prompt.textContent).not.toMatch(/子任务|日历|未命名安排/)
  await click('删除任务')
  await click('仍然删除')
  expect(versions).toEqual(['1', '2'])
  expect(screen.getByRole('button', { name: '正在删除', busy: true }).matches(':disabled')).toBe(true)
  expect(screen.getByRole('button', { name: '保存任务' }).matches(':disabled')).toBe(true)
  await act(async () => finish())
  expect(screen.queryByRole('dialog')).toBeNull()
})

function RecordButton({ item, member = false }: { item: Task | Goal, member?: boolean }) {
  const { notify, toast } = useNotice()
  return <Account value={member ? { ...me, role: 'member' } : me}>
    <Notify value={notify}>
      {'bucket' in item ? <GoalButton goal={item} label="查看记录" /> : <TaskButton task={item} label="查看记录" />}
      {toast}
    </Notify>
  </Account>
}

it.each([
  [task, '(pointer: coarse)', '关闭', '保存任务'],
  [goal, '(max-width:760px)', '返回', '保存目标'],
] as const)('打开已有记录时聚焦标题，Tab 留在侧栏，关闭回到原按钮（%s）', async (item, media, action, save) => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === media }))
  fake({})
  render(<RecordButton item={item} />)
  const opener = screen.getByText('查看记录')
  opener.focus()
  await act(async () => { fireEvent.click(opener) })
  const heading = within(screen.getByRole('dialog')).getByRole('heading', { level: 2 })
  expect(document.activeElement).toBe(heading)
  expect(heading.getAttribute('tabindex')).toBe('-1')
  fireEvent.keyDown(heading, { key: 'Tab', shiftKey: true })
  expect(document.activeElement).toBe(screen.getByText(save))
  fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
  expect(document.activeElement).toBe(screen.getByRole('button', { name: action }))
  await click(action)
  expect(document.activeElement).toBe(opener)
})

it('电脑打开已有任务仍聚焦名称', async () => {
  fake({})
  render(<RecordButton item={task} />)
  await click('查看记录')
  expect(document.activeElement).toBe(screen.getByLabelText('任务名称'))
})

it('目标按轻重缓急切换象限，准确数值保留到保存', async () => {
  let saved: UpdateGoal | undefined
  fake({ ['PATCH /api/goals/' + goal.id]: body => {
    saved = UpdateGoal.parse(body)
    return { ...goal, ...saved }
  } })
  render(<RecordButton item={goal} />)
  await click('查看记录')
  expect(screen.getByRole('button', { name: '重要', pressed: true })).toBeTruthy()
  await click('重要')
  await click('紧急')
  expect(screen.getByText(/紧急不重要/)).toBeTruthy()
  fireEvent.click(screen.getByText('更多设置'))
  expect(screen.getByDisplayValue('25')).toBeTruthy()
  expect(screen.getByDisplayValue('75')).toBeTruthy()
  fill('重要性（0 到 100）', '63')
  expect(screen.getByText(/重要且紧急/)).toBeTruthy()
  await click('保存目标')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(saved).toMatchObject({ importance: 63, urgency: 75, version: 1 })
  expect(saved).not.toHaveProperty('parentId')
})

it.each([task, goal])('放弃 $title 后可撤回，已放弃的记录可以恢复', async item => {
  const isGoal = 'bucket' in item
  const kind = isGoal ? '目标' : '任务'
  const update = vi.fn((body: unknown) => {
    const patch = isGoal ? UpdateGoal.parse(body) : UpdateTask.parse(body)
    return { ...item, ...patch, version: patch.version + 1 }
  })
  fake({ ['PATCH /api/' + (isGoal ? 'goals/' : 'tasks/') + item.id]: update })
  const view = render(<RecordButton item={item} />)
  await click('查看记录')
  await click('放弃这个' + kind)
  expect(await screen.findByText('已放弃「' + item.title + '」，在「已放弃」里可以恢复')).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(update.mock.calls[0]![0]).toEqual({ status: 'cancelled', version: 1 })
  await click('撤回')
  await screen.findByText('已撤回')
  expect(update.mock.calls[1]![0]).toEqual({ status: item.status, version: 2 })
  view.rerender(<RecordButton item={{ ...item, status: 'cancelled', version: 4 }} />)
  await click('查看记录')
  await click('恢复' + kind)
  await screen.findByText('已恢复「' + item.title + '」')
  expect(update.mock.calls[2]![0]).toEqual({ status: item.status, version: 4 })
})

it.each([['任务', task], ['目标', goal]] as const)('删除%s的三个操作按顺序靠右排列', async (kind, item) => {
  fake({})
  const styles = ['style', 'form'].map(name => readFileSync(`${import.meta.dirname}/${name}.css`, 'utf8')).join('\n')
  render(<><style>{styles}</style><RecordButton item={item} /></>)
  await click('查看记录')
  await click('删除这个' + kind)
  const question = screen.getByRole('dialog', { name: '删除「' + item.title + '」？' })
  const footer = question.querySelector('footer')!
  const buttons = within(footer).getAllByRole('button')
  expect(buttons.map(button => button.textContent)).toEqual(['取消', '改成放弃', '删除' + kind])
  expect(getComputedStyle(footer).justifyContent).toBe('flex-end')
  expect(getComputedStyle(buttons[2]!).marginRight).toBe('0px')
})

it('删除可以取消或改成放弃，保留子任务和日历安排的说明准确', async () => {
  const remove = vi.fn()
  const update = vi.fn(() => ({ ...task, status: 'cancelled', version: 2 }))
  fake({ ['DELETE /api/tasks/' + task.id]: remove, ['PATCH /api/tasks/' + task.id]: update })
  render(<RecordButton item={{ ...task, subtasks: { done: 0, total: 1 }, nextBlockAt: now }} />)
  await click('查看记录')
  fill('任务名称', '草稿')
  await click('删除这个任务')
  const prompt = within(await screen.findByRole('dialog', { name: /删除「准备合同」/ }))
  expect(prompt.getByText(/删除后找不回来/)).toBeTruthy()
  expect(prompt.getByText(/子任务.*保留/)).toBeTruthy()
  expect(prompt.getByText(/日历.*未命名安排/)).toBeTruthy()
  expect(prompt.getByText(/只是不想做了，可以改成放弃，以后还能恢复/)).toBeTruthy()
  fireEvent.click(prompt.getByRole('button', { name: '取消' }))
  expect(screen.getByDisplayValue('草稿')).toBeTruthy()
  expect(remove).not.toHaveBeenCalled()
  await click('删除这个任务')
  await click('改成放弃')
  await screen.findByText(/已放弃「准备合同」/)
  expect(remove).not.toHaveBeenCalled()
  expect(update).toHaveBeenCalledOnce()
})

it('删除没有排期的目标，只说明子目标和关联任务会保留', async () => {
  fake({})
  render(<RecordButton item={goal} />)
  await click('查看记录')
  await click('删除这个目标')
  const prompt = screen.getByRole('dialog', { name: /删除「渠道合作签约」/ })
  expect(prompt.textContent).toMatch(/子目标和关联的任务.*保留/)
  expect(prompt.textContent).not.toMatch(/日历|未命名安排/)
})

it('已知有排期的目标，即使没有下次排期也说明日历上的新名称', async () => {
  fake({})
  const item = { ...goal, blocks: [{ ...upcoming, task: null, goal }] }
  render(<RecordButton item={item} />)
  await click('查看记录')
  await click('删除这个目标')
  const prompt = screen.getByRole('dialog', { name: /删除「渠道合作签约」/ })
  expect(prompt.textContent).toMatch(/日历.*未命名安排/)
})

it('受指派的成员能改任务状态，不能改负责人、可见范围或删除，未显示的关联不写入', async () => {
  let saved: UpdateTask | undefined
  const mine = { ...task, creator: other, dueDate: addDays(today(), -1) }
  fake({ ['PATCH /api/tasks/' + task.id]: body => {
    saved = UpdateTask.parse(body)
    return { ...mine, ...saved }
  } })
  render(<RecordButton item={mine} member />)
  await click('查看记录')
  expect(screen.getByText(/已逾期/)).toBeTruthy()
  expect(screen.getByText(/周航.*指派/)).toBeTruthy()
  expect(screen.getByText(/别人指派给你的任务不能设为仅自己可见/).textContent).toContain('任务创建人周航也能看到这项任务')
  expect(screen.queryByText('删除这个任务')).toBeNull()
  expect(screen.queryByRole('group', { name: '谁能看到' })).toBeNull()
  expect(screen.queryByRole('combobox', { name: '负责人' })).toBeNull()
  fireEvent.click(screen.getByText('更多设置'))
  fireEvent.click(screen.getByRole('radio', { name: '进行中' }))
  await click('保存任务')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(saved).toMatchObject({ status: 'doing', version: 1 })
  for (const key of ['visibility', 'assigneeId', 'parentId', 'goalId', 'keyResultId', 'projectId']) {
    expect(saved).not.toHaveProperty(key)
  }
})

it('不能编辑时列明负责人、截止、状态、关联和可修改的人', async () => {
  fake({})
  render(<RecordButton item={{ ...task, assignee: other, canEdit: false, goal }} member />)
  await click('查看记录')
  const dialog = screen.getByRole('dialog', { name: task.title })
  expect(dialog.querySelector('form')).toBeNull()
  expect(dialog.classList.contains('side')).toBe(true)
  for (const label of ['负责人', '截止', '状态', '关联', '未开始']) {
    expect(within(dialog).getByText(label)).toBeTruthy()
  }
  expect(dialog.textContent).toContain(goal.title)
  expect(within(dialog).getByText(/周航.*修改/)).toBeTruthy()
  fireEvent.click(within(dialog).getByText('关闭'))
  expect(screen.queryByRole('dialog')).toBeNull()
})

const tomorrow = addDays(today(), 1)
const at = (clock: string) => tomorrow + 'T' + clock + ':00+08:00'
const upcoming = {
  id: crypto.randomUUID(), owner: self, title: task.title, busyOnly: false, allDay: false,
  status: 'planned', canEdit: true, version: 3, createdAt: now, updatedAt: now,
  start: at('10:00'), end: at('10:30'), goal: null,
  task: { id: task.id, title: task.title, ref: task.ref },
  visibility: 'managers', source: 'app', sync: 'synced', url: null,
} as const satisfies Block
const scheduled = { ...task, nextBlockAt: upcoming.start }

it('移动超过一天的原排期时先要求缩短时长，不会先保存任务', async () => {
  const long = { ...upcoming, end: addDays(tomorrow, 1) + 'T11:00:00+08:00' }
  const patch = vi.fn(() => ({ ...scheduled, version: 2 }))
  fake({ 'GET /api/blocks': () => list(long), ['PATCH /api/tasks/' + task.id]: patch })
  render(<RecordButton item={scheduled} />)
  await click('查看记录')
  fireEvent.click(await screen.findByRole('radio', { name: '别的时间' }))
  fill('几点开始', '11:00')
  await click('保存任务')
  expect(patch).not.toHaveBeenCalled()
  expect(screen.getByText(/请选择不超过 24 小时的时长/)).toBeTruthy()
  fireEvent.click(screen.getByRole('radio', { name: '1 小时' }))
  expect(screen.queryByText(/请选择不超过 24 小时的时长/)).toBeNull()
})

it.each(['移动', '取消'])('从任务中%s最近一段排期，撤回按新版本写回原值', async action => {
  const second = { ...upcoming, id: crypto.randomUUID(), start: at('11:00'), end: at('11:30') }
  const colleague = { ...upcoming, id: crypto.randomUUID(), owner: other, canEdit: false, start: at('09:00') }
  const updates: UpdateBlock[] = []
  const patch = vi.fn((body: unknown) => {
    const change = UpdateBlock.parse(body)
    updates.push(change)
    return { ...upcoming, ...change, overlaps: [], version: change.version + 1 }
  })
  fake({
    'GET /api/blocks': () => list(second, colleague, upcoming),
    ['PATCH /api/tasks/' + task.id]: () => ({ ...scheduled, version: 2 }),
    ['PATCH /api/blocks/' + upcoming.id]: patch,
  })
  render(<RecordButton item={scheduled} />)
  await click('查看记录')
  expect(await screen.findByRole('radio', { name: '明天 10:00–10:30', checked: true })).toBeTruthy()
  expect(screen.getByText(/2 段.*只/)).toBeTruthy()
  const move = action === '移动'
  if (move) {
    fireEvent.click(screen.getByRole('radio', { name: '别的时间' }))
    fill('哪天', tomorrow)
    fill('几点开始', '12:00')
  } else fireEvent.click(screen.getByRole('radio', { name: '先不排' }))
  await click('保存任务')
  await click('撤回')
  await screen.findByText('已撤回')
  expect(updates).toHaveLength(2)
  expect(updates[0]).toMatchObject({ version: 3, ...(move
    ? { start: at('12:00'), end: at('12:30') } : { status: 'cancelled' }) })
  expect(updates[1]).toMatchObject({ version: 4, ...(move
    ? { start: upcoming.start, end: upcoming.end } : { status: 'planned' }) })
})

it.each([2, 3])('任务已保存但响应丢失，无差异的版本 %i 仅在紧邻时自动重试，只改一次时间', async latest => {
  const versions: number[] = []
  const moves: UpdateBlock[] = []
  const current = { ...scheduled, title: '补充合同', version: latest }
  fake({
    'GET /api/blocks': () => list(upcoming),
    ['PATCH /api/tasks/' + task.id]: body => {
      const { version } = UpdateTask.parse(body)
      versions.push(version)
      if (versions.length === 1) throw new TypeError('Failed to fetch')
      if (version !== current.version) return Response.json({
        error: { code: 'conflict', message: '已有更新', current },
      }, { status: 409 })
      return { ...current, version: latest + 1 }
    },
    ['PATCH /api/blocks/' + upcoming.id]: body => {
      const move = UpdateBlock.parse(body)
      moves.push(move)
      return { ...upcoming, ...move, version: 4, overlaps: [] }
    },
  })
  render(<RecordButton item={scheduled} />)
  await click('查看记录')
  fill('任务名称', current.title)
  fireEvent.click(await screen.findByRole('radio', { name: '1 小时' }))
  await click('保存任务')
  await screen.findByText(/任务没有保存/)
  expect(moves).toHaveLength(0)
  await click('保存任务')
  if (latest === 3) {
    const conflict = within(await screen.findByRole('dialog', { name: '保存冲突' }))
    expect(conflict.getByText('你的修改和最新版本没有差异。')).toBeTruthy()
    expect(moves).toHaveLength(0)
    fireEvent.click(conflict.getByRole('button', { name: '保存' }))
  }
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(versions).toEqual([1, 1, latest])
  expect(moves).toHaveLength(1)
  expect(moves[0]).toMatchObject({ version: 3, start: upcoming.start, end: at('11:00') })
})

it('编辑时新增排期失败，说清已保存的名称和未排上的时间，可先不排', async () => {
  const patch = vi.fn(() => ({ ...task, title: '修改合同', version: 2 }))
  fake({
    ['PATCH /api/tasks/' + task.id]: patch,
    'POST /api/blocks': () => Response.json({ error: { code: 'internal', message: '写入失败' } }, { status: 500 }),
  })
  render(<RecordButton item={task} />)
  await click('查看记录')
  fill('任务名称', '修改合同')
  fireEvent.click(screen.getByRole('radio', { name: '别的时间' }))
  fill('哪天', tomorrow)
  fill('几点开始', '15:00')
  await click('保存任务')
  const dialog = await screen.findByRole('dialog', { name: '任务已保存，时间没排上' })
  expect(dialog.textContent).toContain('「修改合同」已经保存')
  expect(dialog.textContent).toContain('明天 15:00–15:30 没有排上')
  expect(dialog.textContent).toContain('写入失败')
  expect(within(dialog).getByRole('button', { name: '再排一次' })).toBeTruthy()
  await click('先不排')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(patch).toHaveBeenCalledOnce()
})

it('任务和时间同时修改，只重试失败的时间，沿用原版本', async () => {
  const updates: UpdateBlock[] = []
  const patch = vi.fn(() => ({ ...scheduled, title: '修改合同', version: 2 }))
  fake({
    'GET /api/blocks': () => list(upcoming),
    ['PATCH /api/tasks/' + task.id]: patch,
    ['PATCH /api/blocks/' + upcoming.id]: body => {
      updates.push(UpdateBlock.parse(body))
      if (updates.length === 1) return Response.json({ error: { code: 'internal', message: '修改时间失败' } }, { status: 500 })
      return { ...upcoming, ...UpdateBlock.parse(body), overlaps: [], version: 4 }
    },
  })
  render(<RecordButton item={scheduled} />)
  await click('查看记录')
  const longer = await screen.findByRole('radio', { name: '1 小时' })
  fill('任务名称', '修改合同')
  fireEvent.click(longer)
  await click('保存任务')
  const dialog = await screen.findByRole('dialog', { name: '任务已保存，时间没改' })
  expect(dialog.textContent).toContain('「修改合同」已经保存')
  expect(dialog.textContent).toContain('还是原来的 明天 10:00–10:30')
  expect(screen.getByText(/修改时间失败/)).toBeTruthy()
  expect(within(dialog).getByRole('button', { name: '保留原来的时间' })).toBeTruthy()
  await click('再改一次')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(patch).toHaveBeenCalledOnce()
  expect(updates).toHaveLength(2)
  expect(updates[0]).toMatchObject({ version: 3, end: at('11:00') })
  expect(updates[1]).toEqual(updates[0])
})

it('新建任务预选同事，关联上级任务、目标时继承可见范围，不能设为私人', async () => {
  const post = vi.fn(() => ({ ...task, assignee: other }))
  fake({
    'GET /api/tasks': () => list({ ...task, visibility: 'org' }),
    'GET /api/goals': () => list(goal),
    'POST /api/tasks': post,
  })
  render(<Account value={me}><TaskButton label="指派任务" assignee={other} /></Account>)
  await click('指派任务')
  fill('任务名称', '整理合同')
  fireEvent.click(screen.getByText('更多设置'))
  expect((await screen.findByRole<HTMLOptionElement>('option', { name: other.name })).selected).toBe(true)
  expect(screen.getByRole<HTMLSelectElement>('combobox', { name: '负责人' }).value).toBe(other.id)
  expect(screen.queryByRole('radio', { name: '仅自己可见' })).toBeNull()
  expect(screen.getByText(/指派给别人的任务不能设为仅自己可见/).textContent).toContain('可以看到这条内容')
  fireEvent.click(screen.getByText('关联'))
  await screen.findByRole('option', { name: /准备合同/ })
  await screen.findByRole('option', { name: /渠道合作签约/ })
  for (const name of ['所属目标', '上级任务', '所属项目', '关键结果']) {
    expect(screen.getByRole('combobox', { name })).toBeTruthy()
  }
  fill('上级任务', task.id)
  fill('所属目标', goal.id)
  expect(screen.getByRole('radio', { name: '全公司可见', checked: true })).toBeTruthy()
  await click('保存任务')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(post).toHaveBeenCalledWith(expect.objectContaining({
    title: '整理合同', assigneeId: other.id, goalId: goal.id, parentId: task.id, visibility: 'org',
  }), expect.anything(), expect.anything())
})

it('直接打开没有记录的任务表单也支持切换类型和排时间', async () => {
  const close = vi.fn()
  const post = vi.fn(() => ({ ...upcoming, overlaps: [] }))
  fake({ 'POST /api/tasks': () => task, 'POST /api/blocks': post })
  render(<Account value={me}><WorkForm kind="任务" slot={{ start: upcoming.start, end: upcoming.end }} close={close} /></Account>)
  expect(screen.getByRole('radio', { name: '任务', checked: true })).toBeTruthy()
  fill('任务名称', task.title)
  await click('保存任务')
  await waitFor(() => expect(close).toHaveBeenCalledOnce())
  expect(post).toHaveBeenCalledWith(expect.objectContaining({
    taskId: task.id, start: upcoming.start, end: upcoming.end,
  }), expect.anything(), expect.anything())
})

it('编辑任务未改动时，浏览器返回关闭侧栏并回到打开它的按钮', async () => {
  fake({}, '#tasks')
  render(<RecordButton item={task} />)
  const button = screen.getByRole('button', { name: '查看记录' })
  button.focus()
  fireEvent.click(button)
  await screen.findByRole('radio', { name: '先不排', checked: true })
  await act(async () => {
    const popped = new Promise(resolve => window.addEventListener('popstate', resolve, { once: true }))
    history.back()
    await popped
  })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(button)
  expect(location.hash).toBe('#tasks')
})

it('负责人编辑同事自己的任务可以设为私人，改派给自己时说明创建人也能查看', async () => {
  const theirs = { ...task, creator: other, assignee: other }
  const patch = vi.fn(() => ({ ...theirs, visibility: 'private', version: 2 }))
  fake({ ['PATCH /api/tasks/' + task.id]: patch })
  render(<RecordButton item={theirs} />)
  await click('查看记录')
  await screen.findByRole('option', { name: other.name })
  expect(screen.getByRole('radio', { name: '仅周航可见' })).toBeTruthy()
  fill('负责人', self.id)
  expect(screen.queryByRole('radio', { name: /仅.*可见/ })).toBeNull()
  const explanation = screen.getByText(/别人指派给你的任务不能设为仅自己可见/)
  expect(explanation.textContent).toContain('任务创建人周航也能看到这项任务')
  expect(explanation.textContent).toContain('可以看到这条内容')
  fill('负责人', other.id)
  fireEvent.click(screen.getByRole('radio', { name: '仅周航可见' }))
  await click('保存任务')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(patch).toHaveBeenCalledWith(expect.objectContaining({ visibility: 'private' }), expect.anything(), expect.anything())
})

it('修改他人的目标时可设为仅本人可见，保留导入的长备注及隐藏关联', async () => {
  const imported = { ...goal, owner: other, note: '原始记录'.repeat(3000) }
  const patch = vi.fn((_body: unknown) => imported)
  fake({ ['PATCH /api/goals/' + goal.id]: patch })
  render(<RecordButton item={imported} />)
  await click('查看记录')
  expect(screen.getByRole('radio', { name: '仅周航可见' })).toBeTruthy()
  fireEvent.click(screen.getByText('关联'))
  await screen.findByRole('combobox', { name: '上级目标' })
  fill('目标名称', '继续联系渠道')
  await click('保存目标')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  const body = patch.mock.calls[0]?.[0]
  expect(body).toMatchObject({ title: '继续联系渠道', importance: 50, urgency: 35 })
  for (const key of ['note', 'parentId', 'projectId', 'keyResultId', 'visibility']) {
    expect(body).not.toHaveProperty(key)
  }
})

it('改选的空档容不下新时长时不自动取消原排期', async () => {
  const change = vi.fn()
  fake({
    'GET /api/blocks': () => list(upcoming),
    'GET /api/today': (_, url) => ({
      date: url.searchParams.get('date'), blocks: [], focus: null, goals: [], dueTasks: [], reviews: [],
      freeSlots: url.searchParams.get('date') === tomorrow ? [{ start: at('13:00'), end: at('13:30') }] : [],
    }),
    ['PATCH /api/tasks/' + task.id]: () => scheduled,
    ['PATCH /api/blocks/' + upcoming.id]: change,
  })
  render(<RecordButton item={scheduled} />)
  await click('查看记录')
  fireEvent.click(await screen.findByRole('radio', { name: '明天 13:00–13:30' }))
  fireEvent.click(screen.getByRole('radio', { name: '1 小时' }))
  expect(screen.getByRole('radio', { name: '先不排', checked: false })).toBeTruthy()
  await click('保存任务')
  await screen.findByText(/请选择一个时间/)
  expect(change).not.toHaveBeenCalled()
})

it('任务改为已完成后即使离开清单，仍能处理取消排期失败', async () => {
  let done = false
  const patch = vi.fn(() => {
    done = true
    return { ...scheduled, status: 'done', version: 2 }
  })
  const cancel = vi.fn().mockImplementationOnce(() =>
    Response.json({ error: { code: 'internal', message: '取消排期失败' } }, { status: 500 }))
    .mockImplementation(() => ({ ...upcoming, status: 'cancelled', version: 4, overlaps: [] }))
  fake({
    'GET /api/tasks': () => done ? list() : list(scheduled),
    'GET /api/blocks': () => list(upcoming),
    ['PATCH /api/tasks/' + task.id]: patch,
    ['PATCH /api/blocks/' + upcoming.id]: cancel,
  }, '#tasks')
  render(<App />)
  await click(task.title)
  fireEvent.click(await screen.findByRole('radio', { name: '先不排' }))
  fireEvent.click(screen.getByText('更多设置'))
  fireEvent.click(screen.getByRole('radio', { name: '已完成' }))
  await click('保存任务')
  await screen.findByRole('dialog', { name: '任务已保存，排期没取消' })
  expect(screen.getByText(/取消排期失败/)).toBeTruthy()
  expect(screen.getByRole('button', { name: '保留原排期' })).toBeTruthy()
  await click('重新取消')
  await screen.findByText('已取消排期，任务还在')
  expect(patch).toHaveBeenCalledOnce()
  expect(cancel).toHaveBeenCalledTimes(2)
  await waitFor(() => expect(screen.queryByRole('button', { name: task.title })).toBeNull())
})

it('同时改任务和排期时先解决任务冲突，选择保留我的才写排期', async () => {
  const versions: number[] = []
  const move = vi.fn(() => ({ ...upcoming, version: 4, overlaps: [] }))
  fake({
    'GET /api/blocks': () => list(upcoming),
    ['PATCH /api/tasks/' + task.id]: body => {
      versions.push(UpdateTask.parse(body).version)
      const current = { ...scheduled, title: '刚更新的标题', version: 2 }
      if (versions.length === 1) return Response.json({
        error: { code: 'conflict', message: '已有更新', current },
      }, { status: 409 })
      return { ...scheduled, version: 3 }
    },
    ['PATCH /api/blocks/' + upcoming.id]: move,
  })
  render(<RecordButton item={scheduled} />)
  await click('查看记录')
  fill('任务名称', '修改后的标题')
  fireEvent.click(await screen.findByRole('radio', { name: '1 小时' }))
  await click('保存任务')
  await screen.findByText('刚更新的标题')
  expect(move).not.toHaveBeenCalled()
  await click('保留我的')
  await waitFor(() => expect(move).toHaveBeenCalledOnce())
  expect(versions).toEqual([1, 2])
  expect(screen.queryByRole('dialog')).toBeNull()
})
