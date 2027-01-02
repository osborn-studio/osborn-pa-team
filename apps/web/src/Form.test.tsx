import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CreateGoal, CreateTask, IdempotencyKey, UpdateGoal, type Goal, type Task } from '@ospa/contract'
import { App } from './App'
import { fake, list, now, self } from './fake'

afterEach(() => {
  cleanup()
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
