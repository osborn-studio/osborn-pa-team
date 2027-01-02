import { readFileSync } from 'node:fs'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  CreateCheckin, CreateKeyResult, CreateObjective, CreateProject, CreateReview, UpdateObjective, UpdateProject,
  type KeyResult, type Objective, type Project,
} from '@ospa/contract'
import { addDays, dayName, today } from './dates'
import { fake, list, me, now, other, self } from './fake'
import { CheckinForm, OkrButton, ResultForm } from './OkrForm'
import { ProjectButton, ReviewButton } from './ProjectForm'
import { Account, Notify } from './ui'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const base = { version: 3, createdAt: now, updatedAt: now, canEdit: true, owner: self }
const objective: Objective = {
  ...base, id: crypto.randomUUID(), ref: 'O-1', title: '减少返工', period: '2027Q2', visibility: 'org',
  status: 'active', note: '', parent: null, progress: null, keyResults: [],
}
const result: KeyResult = {
  ...base, id: crypto.randomUUID(), ref: 'K-1', title: '完成验收', metric: 'tasks', objectiveId: objective.id,
  startValue: 0, targetValue: 1, currentValue: 0, unit: '', dueDate: null, progress: 0,
  confidence: 'on_track', tasks: { done: 0, total: 2 }, lastCheckinAt: null,
}
const project: Project = {
  ...base, id: crypto.randomUUID(), ref: 'P-1', title: '验收方案', outcome: '', members: [], stakeholders: [],
  visibility: 'project', lifecycle: 'active', attention: 'watch', dueDate: null, nextReview: '2027-03-27',
  reviewCadenceDays: 7, importance: 58, urgency: 37, importanceReason: null, urgencyReason: null,
  pinnedQuadrant: null, pinnedTier: null, pinReason: null, score: 70, tier: 'P1', quadrant: 'important_not_urgent',
  tasks: { done: 0, total: 2 }, reasons: { deadline: 0, staleReview: 0, stakeholders: 0, cooldown: 0 },
}

function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }))
}
function choose(name: string) {
  fireEvent.click(screen.getByRole('radio', { name }))
}
function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}
function more() {
  fireEvent.click(screen.getByText(/更多设置/))
}

it('新建 OKR 切换为项目再切回，保留名称和入口周期，数字关键结果随目标一次保存', async () => {
  const onSaved = vi.fn()
  const notify = vi.fn()
  let draft: CreateObjective | undefined
  fake({ 'POST /api/objectives': body => {
    draft = CreateObjective.parse(body)
    return objective
  } }, '#okr')
  render(<Account value={me}><Notify value={notify}><OkrButton cycle={objective.period} onSaved={onSaved} /></Notify></Account>)
  click('新建 OKR')
  expect(screen.getByRole('dialog').classList.contains('side')).toBe(true)
  fill('目标名称', objective.title)
  choose('项目')
  expect(document.activeElement).toBe(screen.getByLabelText('项目名称'))
  choose('OKR')
  expect(screen.getByDisplayValue(objective.title)).toBe(document.activeElement)
  fill('关键结果', '降低返工率')
  fill('从', '10')
  fill('到', '10')
  fill('单位', '%')
  click('保存 OKR')
  expect(document.activeElement).toBe(screen.getByLabelText('到'))
  expect(screen.getByRole('alert').textContent).toContain('不同')
  fill('到', '5')
  more()
  choose('仅自己可见')
  click('保存 OKR')
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(objective.period, 'private', self.id))
  expect(notify).toHaveBeenCalledWith('OKR 已建好')
  expect(draft).toMatchObject({
    title: objective.title, visibility: 'private', period: objective.period,
    keyResults: [{ title: '降低返工率', metric: 'number', startValue: 10, targetValue: 5, unit: '%' }],
  })
})

it('可以先建 OKR 再按关联任务创建关键结果，更新时只提交信心和说明', async () => {
  let draft: CreateObjective | undefined
  let created: CreateKeyResult | undefined
  let checked: CreateCheckin | undefined
  fake({
    'POST /api/objectives': body => {
      draft = CreateObjective.parse(body)
      return objective
    },
    ['POST /api/objectives/' + objective.id + '/key-results']: body => {
      created = CreateKeyResult.parse(body)
      return result
    },
    ['POST /api/key-results/' + result.id + '/checkins']: body => {
      checked = CreateCheckin.parse(body)
      return { ...checked, id: crypto.randomUUID(), keyResultId: result.id, person: self, value: null, createdAt: now }
    },
  }, '#okr')
  const { rerender } = render(<Account value={me}><OkrButton /></Account>)
  click('新建 OKR')
  fill('目标名称', objective.title)
  click('保存 OKR')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(draft?.keyResults).toBeUndefined()
  const close = vi.fn()
  rerender(<Account value={me}><ResultForm objective={objective} close={close} /></Account>)
  fill('关键结果名称', result.title)
  choose('按关联任务')
  more()
  expect(screen.getByRole('combobox', { name: '负责人' })).toBeTruthy()
  click('保存关键结果')
  await waitFor(() => expect(close).toHaveBeenCalledOnce())
  expect(created).toEqual({ title: result.title, metric: 'tasks', ownerId: self.id, dueDate: null })
  rerender(<Account value={me}><CheckinForm result={result} visibility="org" close={close} /></Account>)
  expect(screen.queryByLabelText(/当前值/)).toBeNull()
  expect(screen.getByRole('radio', { name: '正常', checked: true })).toBeTruthy()
  choose('有风险')
  fill('进展说明', '还缺一次验收')
  click('保存进展')
  await waitFor(() => expect(close).toHaveBeenCalledTimes(2))
  expect(checked).toEqual({ confidence: 'at_risk', note: '还缺一次验收' })
})

it('从带记录的按钮编辑 OKR，放弃写入 dropped，不覆盖不可见的上级', async () => {
  let patch: UpdateObjective | undefined
  fake({ ['PATCH /api/objectives/' + objective.id]: body => {
    patch = UpdateObjective.parse(body)
    return objective
  } })
  render(<Account value={me}><OkrButton objective={objective} label="查看目标" /></Account>)
  click('查看目标')
  expect(screen.getByRole('dialog', { name: '编辑 OKR' })).toBeTruthy()
  expect(screen.queryByRole('group', { name: '要新建什么' })).toBeNull()
  more()
  choose('已放弃')
  click('保存 OKR')
  await waitFor(() => expect(patch).toMatchObject({ version: objective.version, status: 'dropped', period: objective.period }))
  expect(patch).not.toHaveProperty('parentId')
})

it('项目能选两周后复盘，保存参与人、复盘周期和相关人', async () => {
  let draft: CreateProject | undefined
  fake({ 'POST /api/projects': body => {
    draft = CreateProject.parse(body)
    return project
  } }, '#projects')
  render(<Account value={me}><ProjectButton /></Account>)
  click('新建项目')
  fill('项目名称', project.title)
  choose('两周后')
  more()
  expect(screen.getByRole('combobox', { name: '负责人' })).toBeTruthy()
  const members = within(await screen.findByRole('group', { name: '参与人' }))
  fireEvent.click(await members.findByRole('button', { name: other.name }))
  expect(screen.queryByRole('radio', { name: '仅自己可见' })).toBeNull()
  choose('上级可见')
  expect(screen.getByText(/可以看到这条内容。项目参与人也能查看本项目。/)).toBeTruthy()
  fireEvent.click(screen.getByText('状态和复盘周期'))
  fill('复盘周期（天）', '7')
  fireEvent.click(screen.getByText('相关人（0）'))
  click('添加相关人')
  render(<style>{readFileSync(import.meta.dirname + '/form.css', 'utf8')}</style>)
  expect(getComputedStyle(screen.getByRole('button', { name: '移除相关人' })).justifySelf).toBe('start')
  fill('姓名或组织', '客户')
  choose('支持')
  click('保存项目')
  await waitFor(() => expect(draft).toMatchObject({
    title: project.title, nextReview: addDays(today(), 14), reviewCadenceDays: 7, memberIds: [other.id],
    stakeholders: [{ label: '客户', sentiment: 'supportive' }],
  }))
})

it('相关人姓名为空时，保存项目展开更多设置和相关人，聚焦并提示必填', () => {
  const post = vi.fn(() => project)
  fake({ 'POST /api/projects': post })
  render(<Account value={me}><ProjectButton /></Account>)
  click('新建项目')
  fill('项目名称', project.title)
  more()
  fireEvent.click(screen.getByText('相关人（0）'))
  click('添加相关人')
  const name = screen.getByLabelText('姓名或组织')
  const people = name.closest('details')!
  const settings = screen.getByText(/更多设置/).closest('details')!
  fireEvent.click(screen.getByText('相关人（1）'))
  more()
  expect(people.open).toBe(false)
  expect(settings.open).toBe(false)
  click('保存项目')
  expect(settings.open).toBe(true)
  expect(people.open).toBe(true)
  expect(document.activeElement).toBe(name)
  expect(screen.getByRole('alert').textContent).toContain('请填写姓名或组织。')
  expect(post).not.toHaveBeenCalled()
})

it('超过五个可选参与人时用下拉框，改成负责人后不再列为参与人', async () => {
  const people = [self, other, ...Array.from({ length: 5 }, (_, i) =>
    ({ ...other, id: crypto.randomUUID(), name: '同事' + i }))]
  let draft: CreateProject | undefined
  fake({
    'GET /api/members': () => list(...people.map(p => ({ ...p, role: 'member', active: true, lastActiveAt: null }))),
    'POST /api/projects': body => {
      draft = CreateProject.parse(body)
      return project
    },
  })
  render(<Account value={me}><ProjectButton /></Account>)
  click('新建项目')
  fill('项目名称', project.title)
  more()
  const owner = screen.getByRole('combobox', { name: '负责人' })
  await within(owner).findByRole('option', { name: other.name })
  const members = await screen.findByRole('combobox', { name: '添加参与人' })
  fireEvent.change(members, { target: { value: other.id } })
  expect(screen.getByRole('button', { name: '移除 ' + other.name })).toBeTruthy()
  fireEvent.change(owner, { target: { value: other.id } })
  expect(screen.queryByRole('button', { name: '移除 ' + other.name })).toBeNull()
  click('保存项目')
  await waitFor(() => expect(draft).toMatchObject({ ownerId: other.id, memberIds: [] }))
})

it('编辑项目保留原日期和版本，写复盘未选日期时沿用周期', async () => {
  let patch: UpdateProject | undefined
  let review: CreateReview | undefined
  fake({
    ['PATCH /api/projects/' + project.id]: body => {
      patch = UpdateProject.parse(body)
      return project
    },
    ['POST /api/projects/' + project.id + '/reviews']: body => {
      review = CreateReview.parse(body)
      return { id: crypto.randomUUID(), projectId: project.id, person: self, createdAt: now,
        conclusion: review.conclusion, nextReview: addDays(today(), 7) }
    },
  })
  render(<Account value={me}><ProjectButton project={project} label="打开" /><ReviewButton project={project} /></Account>)
  click('打开')
  expect(screen.getByRole('dialog', { name: '编辑项目' })).toBeTruthy()
  click('保存项目')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(patch).toMatchObject({ nextReview: project.nextReview, version: project.version, attention: 'watch' })
  click('写复盘')
  expect(screen.getByRole('dialog').classList.contains('side')).toBe(true)
  expect(screen.getByText(/按 7 天的周期安排/)).toBeTruthy()
  fill('复盘结论', '确认试点范围')
  click('保存复盘')
  await waitFor(() => expect(review).toEqual({ conclusion: '确认试点范围' }))
})

it.each([
  [1, '选择日期'], [7, '一周后'], [0, '先不定'], [-1, '先不定'],
] as const)('无周期项目写复盘，距原定日期 %i 天时默认选中「%s」并保存', async (days, name) => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(now))
  const nextReview = addDays(today(), days)
  let review: CreateReview | undefined
  fake({ ['POST /api/projects/' + project.id + '/reviews']: body => {
    review = CreateReview.parse(body)
    return { id: crypto.randomUUID(), projectId: project.id, person: self, createdAt: now, ...review }
  } })
  render(<Account value={me}><ReviewButton project={{ ...project, reviewCadenceDays: null, nextReview }} /></Account>)
  click('写复盘')
  expect(screen.getByRole('radio', { name, checked: true })).toBeTruthy()
  if (name === '选择日期') expect(screen.getByLabelText('下次复盘日期')).toHaveProperty('value', nextReview)
  fill('复盘结论', '确认试点范围')
  click('保存复盘')
  await waitFor(() => expect(review).toEqual({ conclusion: '确认试点范围', nextReview: days > 0 ? nextReview : null }))
})

it('编辑中刷新清单，保留对齐草稿并使用打开时的版本', async () => {
  const parent = { ...objective, id: crypto.randomUUID(), ref: 'O-2', title: '缩短交期' }
  let patch: UpdateObjective | undefined
  fake({
    'GET /api/objectives': () => list(parent),
    ['PATCH /api/objectives/' + objective.id]: body => {
      patch = UpdateObjective.parse(body)
      return objective
    },
  })
  const { rerender } = render(<Account value={me}><OkrButton objective={objective} /></Account>)
  click(objective.title)
  more()
  expect(screen.getByRole('combobox', { name: '负责人' })).toBeTruthy()
  const alignment = screen.getByRole('combobox', { name: '对齐上级目标或关键结果' })
  await within(alignment).findByRole('option', { name: /缩短交期/ })
  fireEvent.change(alignment, { target: { value: parent.id } })
  fill('备注', '待复核')
  rerender(<Account value={me}><OkrButton objective={{ ...objective, version: 4 }} /></Account>)
  click('保存 OKR')
  await waitFor(() => expect(patch).toBeTruthy())
  expect(patch).toMatchObject({ version: objective.version, parentId: parent.id, note: '待复核' })
})

it('月底新建项目，一个月后取下月末，选其他日期时必填', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2027-01-31T12:00:00+08:00'))
  let draft: CreateProject | undefined
  fake({ 'POST /api/projects': body => {
    draft = CreateProject.parse(body)
    return project
  } })
  render(<Account value={me}><ProjectButton /></Account>)
  click('新建项目')
  fill('项目名称', project.title)
  choose('选择日期')
  const field = screen.getByLabelText('下次复盘日期')
  const description = () => document.getElementById(field.getAttribute('aria-describedby') ?? '')?.textContent
  expect(description()).toBe(dayName(addDays(today(), 7)))
  fill('下次复盘日期', '2027-01-30')
  expect(description()).toBe('昨天，1 月 30 日，周六')
  fill('下次复盘日期', today())
  expect(description()).toBe('今天，1 月 31 日，周日')
  fill('下次复盘日期', '2028-01-04')
  expect(description()).toBe('2028-01-04，周二')
  fill('下次复盘日期', '')
  expect(description()).toBe('没有选日期')
  click('保存项目')
  expect(document.activeElement).toBe(screen.getByLabelText('下次复盘日期'))
  expect(screen.getByRole('alert').textContent).toContain('下次复盘日期')
  choose('一个月后')
  click('保存项目')
  await waitFor(() => expect(draft?.nextReview).toBe('2027-02-28'))
})

it('无权编辑项目和 OKR 时只展示信息，不读可选的上级目标和成员', async () => {
  const fetcher = fake({})
  const { rerender } = render(<Account value={me}><OkrButton objective={{ ...objective, canEdit: false }} /></Account>)
  click(objective.title)
  expect(screen.getByRole('dialog').textContent).toContain('2027 年第 2 季度')
  expect(screen.queryByRole('button', { name: '保存 OKR' })).toBeNull()
  fireEvent.click(screen.getByText('关闭'))
  expect(screen.queryByRole('dialog')).toBeNull()
  rerender(<Account value={me}><ProjectButton project={{ ...project, canEdit: false }} /></Account>)
  click(project.title)
  expect(screen.getByRole('dialog').textContent).toContain('进行中')
  expect(screen.queryByRole('button', { name: '保存项目' })).toBeNull()
  fireEvent.click(screen.getByText('关闭'))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(fetcher).not.toHaveBeenCalled()
})

it.each([
  ['OKR', <OkrButton objective={objective} label="打开" />, '所有关键结果会一起删除，'],
  ['关键结果', <ResultForm objective={objective} initial={result} close={vi.fn()} />, ''],
  ['项目', <ProjectButton project={project} label="打开" />, ''],
] as const)('删除%s只问一次，说明关联的目标和任务会保留', (kind, editor, prefix) => {
  fake({})
  render(<Account value={me}>{editor}</Account>)
  if (kind !== '关键结果') click('打开')
  const action = kind === 'OKR' ? '删除 OKR' : '删除' + kind
  click(action)
  const question = screen.getByRole('dialog', { name: action + '？' })
  expect(within(question).getByText(prefix + '已关联的目标和任务会保留。删除后不能撤回。')).toBeTruthy()
})
