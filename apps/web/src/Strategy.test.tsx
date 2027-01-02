import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  CreateCheckin, CreateKeyResult, CreateObjective, CreateProject, CreateReview, IdempotencyKey, Project,
  type KeyResult, type Objective, type Review, type Task,
} from '@ospa/contract'
import { App } from './App'
import { refresh } from './api'
import { fake, list, me, now, other, self } from './fake'
import { Okr } from './Okr'
import { OkrButton } from './OkrForm'
import { ProjectButton } from './ProjectForm'
import { Account } from './ui'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(now))
})

afterEach(async () => {
  cleanup()
  if (history.state?.ospaPanel) await new Promise(resolve => window.addEventListener('popstate', resolve, { once: true }))
  localStorage.clear()
  sessionStorage.clear()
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
function choose(group: string, name: string) {
  fireEvent.click(within(screen.getByRole('group', { name: group })).getByRole('radio', { name }))
}

it('新建个人 OKR 并按任务计算进度，更新时只提交信心和说明', async () => {
  const id = crypto.randomUUID()
  const kr = crypto.randomUUID()
  let objective: Objective | undefined
  let checkin: CreateCheckin | undefined
  const fetcher = fake({
    'GET /api/objectives': () => objective ? list(objective) : list(),
    'POST /api/objectives': body => {
      const { title, period, visibility } = CreateObjective.parse(body)
      objective = {
        ...metadata, id, ref: 'O-1', title, period, visibility: visibility!, status: 'active',
        note: '', parent: null, progress: null, keyResults: [],
      }
      return objective
    },
    ['POST /api/objectives/' + id + '/key-results']: body => {
      const { title, metric } = CreateKeyResult.parse(body)
      objective!.progress = 0
      objective!.keyResults = [{
        ...metadata, id: kr, ref: 'K-1', title, metric, objectiveId: id, progress: 0,
        startValue: 0, targetValue: 1, currentValue: 0, unit: '', dueDate: null,
        confidence: 'on_track', tasks: { done: 0, total: 2 }, lastCheckinAt: null,
      }]
      return objective!.keyResults[0]
    },
    ['POST /api/key-results/' + kr + '/checkins']: body => {
      checkin = CreateCheckin.parse(body)
      objective!.keyResults[0]!.confidence = checkin.confidence!
      return { ...checkin, id: crypto.randomUUID(), keyResultId: kr, person: self, value: null, createdAt: now }
    },
  }, '#okr')
  render(<App />)
  await screen.findByRole('heading', { level: 1, name: '这个周期还没有 OKR' })
  expect(screen.getByText('写下这段时间最想达到的结果，再定怎么算完成。')).toBeTruthy()
  await click('新建 OKR')
  fill('目标名称', '完成一季度试点')
  fireEvent.click(screen.getByText('更多设置'))
  choose('谁能看到', '仅自己可见')
  await click('保存 OKR')
  await click('加关键结果：完成一季度试点')
  expect(objective?.visibility).toBe('private')
  fill('关键结果名称', '完成上线清单')
  choose('怎么算完成', '按关联任务')
  await click('保存关键结果')
  await click('更新：完成上线清单')
  expect(screen.queryByLabelText(/当前值/)).toBeNull()
  choose('信心', '有风险')
  fill('进展说明', '还缺一次验收')
  await click('保存进展')
  expect(await screen.findByText('有风险')).toBeTruthy()
  expect(checkin).toEqual({ confidence: 'at_risk', note: '还缺一次验收' })
  const keys = fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')
    .map(([, init]) => IdempotencyKey.parse(new Headers(init?.headers).get('Idempotency-Key')))
  expect(new Set(keys).size).toBe(3)
})

const objective: Objective = {
  ...metadata, id: crypto.randomUUID(), ref: 'O-1', title: '改善交付体验', period: '2026Q4',
  visibility: 'org', status: 'active', note: '先做好试点', parent: null, progress: null, keyResults: [],
}
function result(title: string, fields: Partial<KeyResult> = {}): KeyResult {
  return {
    ...metadata, id: crypto.randomUUID(), ref: 'K-1', title, objectiveId: objective.id, metric: 'number',
    startValue: 0, targetValue: 20, currentValue: 8, unit: '家', dueDate: null, progress: 0.4,
    confidence: 'on_track', tasks: { done: 0, total: 0 }, lastCheckinAt: now, ...fields,
  }
}

it('OKR 只汇总进行中的关键结果，区分偏离、风险和超过两周没更新，显示计算方式和进度', async () => {
  const old = '2026-12-07T09:00:00+08:00'
  const keyResults = [
    result('延长试用'),
    result('缩短交付时间', { ref: 'K-2', startValue: 20, targetValue: 12, currentValue: 17, unit: '天',
      progress: 0.375, owner: other, confidence: 'off_track', createdAt: old, lastCheckinAt: old }),
    result('完成回访', { ref: 'K-3', metric: 'tasks', tasks: { done: 1, total: 5 },
      progress: 0.2, confidence: 'at_risk', createdAt: old }),
    result('启动试点', { ref: 'K-4', metric: 'done', progress: 1 }),
  ]
  fake({ 'GET /api/objectives': () => list<Objective>(
    { ...objective, keyResults, progress: 0.45 },
    { ...objective, id: crypto.randomUUID(), ref: 'O-2', title: '已结项', keyResults, progress: 1, status: 'done' },
  ) }, '#okr')
  render(<App />)
  await screen.findByRole('heading', { level: 1, name: '1 项已偏离，1 项有风险，1 项 16 天没更新' })
  const card = within(screen.getByRole('heading', { name: objective.title }).closest('li')!)
  expect(card.getByRole('button', { name: '编辑 OKR：' + objective.title }).textContent).toBe('编辑 OKR')
  for (const k of keyResults) expect(card.getByRole('button', { name: '更新：' + k.title }).textContent).toBe('更新')
  expect(card.getByText('完成 45%')).toBeTruthy()
  for (const [label, kind] of [['有风险', 'warn'], ['已偏离', 'bad'], ['正常', 'good'], ['16 天没更新', 'warn']] as const) {
    for (const state of card.getAllByText(label)) {
      expect(state.classList.contains(kind)).toBe(true)
      expect(state.querySelector('svg[aria-hidden=true]')).toBeTruthy()
    }
  }
  for (const text of ['8 / 20 家', '按数字算', '现在 17 天，目标 12 天', '1 / 5 件', '按关联任务算', '已完成', '按是否完成算', '38%']) {
    expect(card.getAllByText(text).length).toBeGreaterThan(0)
  }
  expect(card.getByRole('progressbar', { name: '缩短交付时间' }).getAttribute('aria-valuenow')).toBe('38')
  const finished = within(screen.getByRole('heading', { name: '已结项' }).closest('li')!)
  expect(finished.queryByText(/天没更新/)).toBeNull()
  expect(finished.queryByRole('button', { name: '提醒：缩短交付时间' })).toBeNull()
  fireEvent.click(card.getByRole('button', { name: '提醒：缩短交付时间' }))
  expect((screen.getByLabelText('提醒内容') as HTMLTextAreaElement).value).toContain('周航，关键结果「缩短交付时间」已有 16 天没更新')
})

it('关键结果未更新过时从创建时算满 14 天，自己没有提醒，没关联任务不画进度', async () => {
  const createdAt = '2026-12-09T09:00:00+08:00'
  const keyResults = [
    result('交付清单', { metric: 'tasks', progress: 0, createdAt, lastCheckinAt: null }),
    result('完成验收', { ref: 'K-2', metric: 'done', progress: 0, createdAt, lastCheckinAt: null, owner: other }),
  ]
  fake({ 'GET /api/objectives': () => list({ ...objective, progress: 0, keyResults }) }, '#okr')
  render(<App />)
  await screen.findByRole('heading', { level: 1, name: '2 项超过 14 天没更新' })
  expect(screen.getAllByText('14 天没更新')).toHaveLength(2)
  expect(screen.getAllByText('还没有更新过')).toHaveLength(2)
  expect(screen.queryByText('正常')).toBeNull()
  expect(screen.getByText('还没完成')).toBeTruthy()
  const row = within(screen.getByText('交付清单').closest('li')!)
  expect(row.getByText('还没有关联任务')).toBeTruthy()
  expect(row.queryByRole('progressbar')).toBeNull()
  expect(row.queryByText('0%')).toBeNull()
  expect(row.queryByRole('button', { name: '提醒：交付清单' })).toBeNull()
  expect(screen.getByRole('button', { name: '提醒：完成验收' })).toBeTruthy()
})

it('周期内除已放弃外的目标都完成了，有进行中的空目标时仍提示缺少关键结果', async () => {
  const items: Objective[] = [
    { ...objective, status: 'done', progress: 1, keyResults: [result('完成回访', { progress: 1 })] },
    { ...objective, id: crypto.randomUUID(), ref: 'O-2', status: 'dropped' },
  ]
  fake({ 'GET /api/objectives': () => list(...items) }, '#okr')
  render(<App />)
  await screen.findByText('完成回访')
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('这个周期的目标都完成了')
  items.push({ ...objective, id: crypto.randomUUID(), ref: 'O-3' })
  await act(async () => refresh())
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('还没有关键结果')
})

it('OKR 切换公司、我的和全部，没写关键结果的目标没有百分比', async () => {
  const personal: Objective = { ...objective, visibility: 'private' }
  fake({ 'GET /api/objectives': (_, url) => url.searchParams.get('owner') === me.id ? list() : list(personal) }, '#okr')
  render(<App />)
  await screen.findByText('没有符合条件的 OKR')
  await click('看全部')
  await screen.findByRole('heading', { level: 1, name: '还没有关键结果' })
  expect(screen.getByText('仅自己可见')).toBeTruthy()
  expect(screen.queryByText(/%/)).toBeNull()
  await click('我的')
  await screen.findByText('没有符合条件的 OKR')
  expect(screen.queryByText(personal.title)).toBeNull()
})

it('OKR 先画一百行，标题包含后面的关键结果，刷新失败保留列表并撤下结论', async () => {
  const keyResults = Array.from({ length: 101 }, (_, i) => result('走访区域 ' + (i + 1), {
    ref: 'K-' + (i + 1), confidence: i === 100 ? 'off_track' : 'on_track',
  }))
  const load = vi.fn().mockReturnValueOnce(list({ ...objective, keyResults, progress: 0.4 }))
    .mockRejectedValueOnce(new Error('请稍后重试'))
  fake({ 'GET /api/objectives': load }, '#okr')
  render(<App />)
  await screen.findByRole('heading', { level: 1, name: '1 项已偏离' })
  expect(screen.getByText('走访区域 100')).toBeTruthy()
  expect(screen.queryByText('走访区域 101')).toBeNull()
  fireEvent.click(screen.getByText('再显示 1 件'))
  await act(async () => refresh())
  expect(screen.getByRole('alert').textContent).toContain('没有读到OKR')
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('OKR')
  expect(screen.getByText('走访区域 101')).toBeTruthy()
})

it('从空白页新建 OKR 时，刷新读到其他人的目标也保留正在填写的内容', async () => {
  let items: Objective[] = []
  fake({ 'GET /api/objectives': () => list(...items) }, '#okr')
  render(<App />)
  await screen.findByRole('heading', { level: 1, name: '这个周期还没有 OKR' })
  await click('新建 OKR')
  fill('目标名称', '待提交的交付目标')
  items = [{ ...objective, owner: other }]
  await act(async () => refresh())
  expect(screen.queryByRole('heading', { name: objective.title })).toBeNull()
  expect(screen.getByDisplayValue('待提交的交付目标')).toBeTruthy()
  await click('取消')
  await click('放弃修改')
  expect(screen.getByRole('heading', { name: objective.title })).toBeTruthy()
})

it('OKR 放弃后折叠且不计入标题，恢复和撤回分别使用读到和写回的版本', async () => {
  const changes: unknown[] = []
  let item: Objective = { ...objective, status: 'dropped', progress: 0.4, keyResults: [result('回访', { confidence: 'at_risk' })] }
  fake({
    'GET /api/objectives': () => list(item),
    ['PATCH /api/objectives/' + item.id]: body => {
      changes.push(body)
      return item = { ...item, version: item.version + 2, status: changes.length === 1 ? 'active' : 'dropped' }
    },
  }, '#okr')
  render(<App />)
  const dropped = await screen.findByText('已放弃 1')
  expect(dropped.closest('details')?.open).toBe(false)
  expect(screen.queryByRole('heading', { name: item.title })).toBeNull()
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('这个周期还没有 OKR')
  fireEvent.click(dropped)
  await click('恢复：' + item.title)
  await screen.findByRole('heading', { level: 1, name: '1 项有风险' })
  expect(screen.queryByText('已放弃 1')).toBeNull()
  await click('撤回')
  await screen.findByText('已放弃 1')
  expect(changes).toEqual([{ version: 1, status: 'active' }, { version: 3, status: 'dropped' }])
})

it('关键结果展开后部分读取失败时仍可看关联任务和从新到旧的更新记录，先列十条', async () => {
  const kr = result('试点客户')
  const task: Task = {
    id: crypto.randomUUID(), version: 1, createdAt: now, updatedAt: now, canEdit: false,
    title: '回访门店', ref: 'T-1', status: 'todo', note: '', doneAt: null, dueDate: null, nextBlockAt: null,
    visibility: 'org', assignee: other, creator: other, goal: null, parent: null, project: null,
    keyResult: null, subtasks: { done: 0, total: 0 },
  }
  const records = Array.from({ length: 11 }, (_, i) => ({
    id: crypto.randomUUID(), keyResultId: kr.id, person: other, confidence: 'on_track', note: '走访第 ' + i + ' 家',
    createdAt: new Date(Date.parse(now) - (10 - i) * 86400000).toISOString(), value: i,
  }))
  fake({
    'GET /api/objectives': () => list({ ...objective, progress: 0.4, keyResults: [kr] }),
    'GET /api/goals': () => { throw new Error('读取失败') },
    'GET /api/tasks': (_, url) => url.searchParams.get('keyResult') === kr.id ? list(task) : list(),
    ['GET /api/key-results/' + kr.id + '/checkins']: () => list(...records),
  }, '#okr')
  render(<App />)
  await screen.findByRole('heading', { level: 1, name: '关键结果都正常' })
  const title = screen.getByRole('button', { name: kr.title, expanded: false })
  fireEvent.click(title)
  expect(title.getAttribute('aria-expanded')).toBe('true')
  expect((await screen.findByRole('alert')).textContent).toContain('没有读到目标')
  expect(screen.getByRole('button', { name: '编辑关键结果：' + kr.title })).toBeTruthy()
  expect(screen.getAllByText(/走访第/).map(n => n.textContent)).toEqual(records.slice(1).reverse().map(r => r.note))
  expect(screen.getByText('2026-12-23 9:00').getAttribute('datetime')).toBe(records[10]!.createdAt)
  await click('看全部：' + kr.title)
  expect(screen.getAllByText(/走访第/)).toHaveLength(11)
  await click(task.title)
  expect(screen.getByRole('dialog', { name: task.title })).toBeTruthy()
})

it('只读成员能查看 OKR 关键结果，不能编辑、加结果、更新或恢复', async () => {
  const item: Objective = { ...objective, canEdit: false, owner: other, progress: 0.4,
    keyResults: [result('门店试用', { owner: other, canEdit: false })] }
  fake({ 'GET /api/objectives': () => list<Objective>(item,
    { ...item, id: crypto.randomUUID(), ref: 'O-2', status: 'dropped' }) }, '#okr', { ...me, role: 'member' })
  render(<App />)
  await click('查看：门店试用')
  await screen.findByText('更新记录')
  expect(screen.getByRole('button', { name: '收起：门店试用', expanded: true })).toBeTruthy()
  fireEvent.click(screen.getByText('已放弃 1'))
  for (const name of ['编辑 OKR：改善交付体验', '加关键结果：改善交付体验', '编辑关键结果：门店试用', '更新：门店试用', '恢复：改善交付体验']) {
    expect(screen.queryByRole('button', { name })).toBeNull()
  }
})

it('同事的 OKR 只有周期筛选，空白时不显示零，切换后显示可见的目标和数量', async () => {
  fake({ 'GET /api/objectives': (_, url) => url.searchParams.get('owner') === other.id && url.searchParams.get('period') === '2027Q1'
    ? list({ ...objective, period: '2027Q1', owner: other, canEdit: false }) : list() })
  render(<Account.Provider value={me}><Okr owner={other.id} /></Account.Provider>)
  await screen.findByText('没有你能看到的没做完的 OKR')
  expect(screen.getByText('只列出你有权限看到的内容。')).toBeTruthy()
  expect(screen.queryByRole('heading', { level: 1 })).toBeNull()
  expect(screen.queryByRole('navigation')).toBeNull()
  expect(screen.queryByRole('button')).toBeNull()
  expect(screen.queryByText('0')).toBeNull()
  fireEvent.change(screen.getByLabelText('OKR 周期'), { target: { value: '2027Q1' } })
  await screen.findByText(objective.title)
  expect(screen.getByRole('heading', { level: 2, name: 'OKR 1' })).toBeTruthy()
  expect(screen.getByText('只列出你有权限看到的内容。')).toBeTruthy()
})

const project: Project = {
  ...metadata, id: crypto.randomUUID(), ref: 'P-1', title: '试点验收', visibility: 'project', outcome: '',
  owner: other, members: [], stakeholders: [], tasks: { done: 3, total: 8 }, lifecycle: 'active', attention: 'active',
  dueDate: null, nextReview: '2026-12-23', reviewCadenceDays: null, importance: 50, urgency: 35,
  importanceReason: null, urgencyReason: null, pinnedQuadrant: null, pinnedTier: null, pinReason: null,
  quadrant: 'important_urgent', score: 73, tier: 'P1', reasons: { deadline: 12, staleReview: 6, stakeholders: 10, cooldown: 0 },
}

it.each(['项目', 'OKR'])('触屏打开原有%s时聚焦标题，新建时聚焦名称', async kind => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' }))
  fake({})
  render(<Account value={me}>{kind === '项目'
    ? <><ProjectButton project={project} /><ProjectButton /></>
    : <><OkrButton objective={objective} /><OkrButton /></>}</Account>)
  await click(kind === '项目' ? project.title : objective.title)
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: '编辑' + (kind === '项目' ? kind : ' OKR') }))
  await click('关闭')
  await waitFor(() => expect(history.state?.ospaPanel).toBeUndefined())
  await click(kind === '项目' ? '新建项目' : '新建 OKR')
  expect(document.activeElement).toBe(screen.getByLabelText(kind === '项目' ? '项目名称' : '目标名称'))
})

it('项目沿用服务端排序，按当前范围统计复盘日期，已完成、已取消和归档的项目归到已结束', async () => {
  const item = (ref: string, changes: Partial<Project>): Project => ({
    ...project, id: crypto.randomUUID(), title: ref, ref, nextReview: null, ...changes,
  })
  const read = vi.fn(() => list(project,
    item('P-2', { nextReview: '2026-12-21', attention: 'parked', canEdit: false }),
    item('P-3', { nextReview: '2026-12-28', attention: 'watch', pinnedTier: 'P0' }),
    item('P-4', { lifecycle: 'not_started', tasks: { done: 0, total: 0 } }),
    item('P-5', { lifecycle: 'done' }), item('P-6', { lifecycle: 'cancelled' }), item('P-7', { attention: 'archived' }),
  ))
  fake({ 'GET /api/projects': read }, '#projects')
  render(<App />)
  await screen.findByRole('heading', { level: 1, name: '「试点验收」该复盘了，共 2 个' })
  expect(read).toHaveBeenCalledWith(undefined, expect.objectContaining({ search: '?owner=all' }), expect.anything())
  const names = () => screen.getAllByRole('listitem').map(row => within(row).getByRole('link').textContent)
  expect(names()).toEqual([project.title, 'P-2', 'P-3', 'P-4'])
  for (const title of [project.title, 'P-3', 'P-4']) {
    expect(screen.getByRole('button', { name: '写复盘：' + title }).textContent).toBe('写复盘')
  }
  const link = screen.getByRole('link', { name: project.title })
  expect(link.getAttribute('href')).toBe('#projects/P-1')
  expect(link.closest('li')?.textContent).toContain('任务完成 3/8')
  expect(link.closest('li')?.textContent).toContain('周航负责')
  expect(screen.getByText('今天该复盘').classList.contains('warn')).toBe(true)
  const late = screen.getByText('12 月 21 日该复盘，已过 2 天')
  expect(late.classList.contains('warn')).toBe(true)
  expect(within(late.closest('li')!).queryByRole('button')).toBeNull()
  for (const text of ['暂缓', '持续关注', '已置顶', '未开始', '12 月 28 日复盘', '还没定复盘日期', '还没有关联任务']) {
    expect(screen.getByText(text)).toBeTruthy()
  }
  await click('已结束')
  expect(names()).toEqual(['P-5', 'P-6', 'P-7'])
  expect(screen.getByRole('heading', { name: '没有到复盘日期的项目' })).toBeTruthy()
  expect(screen.queryByText('还没定复盘日期')).toBeNull()
  expect(screen.getByText('已完成')).toBeTruthy()
  expect(screen.getByText('已取消')).toBeTruthy()
  await click('全部')
  expect(names()).toHaveLength(7)
  expect(read).toHaveBeenCalledTimes(1)
})

it.each([{ lifecycle: 'done' }, { lifecycle: 'cancelled' }, { attention: 'archived' }] as const)(
  '已结束的项目不计入复盘标题，列表和详情不再提示复盘（%j）', async state => {
    const ended = { ...project, ...state, nextReview: '2026-11-23' }
    const active = { ...project, id: crypto.randomUUID(), title: '新项目', ref: 'P-2' }
    fake({
      'GET /api/projects': () => list<Project>(ended, active),
      'GET /api/projects/P-1': () => ended,
    }, '#projects')
    render(<App />)
    await screen.findByText(active.title)
    await click('全部')
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('「新项目」该复盘了')
    await click('已结束')
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('没有到复盘日期的项目')
    const link = screen.getByRole('link', { name: project.title })
    expect(link.closest('li')?.textContent).toContain('任务完成 3/8')
    expect(screen.queryByText(/该复盘|已过 30 天/)).toBeNull()
    fireEvent.click(link)
    await screen.findByRole('heading', { level: 1, name: project.title })
    expect(screen.getByText('任务完成 3/8')).toBeTruthy()
    expect(screen.queryByText(/该复盘|已过 30 天/)).toBeNull()
    expect(screen.getByText('下次复盘').nextElementSibling?.textContent).toBe('11 月 23 日')
  },
)

it('项目先显示一百行，结论和数量包含下一页的复盘', async () => {
  let fail = false
  const first = Array.from({ length: 100 }, (_, index) => ({
    ...project, id: crypto.randomUUID(), ref: 'P-' + (index + 2), title: '项目 ' + (index + 2), nextReview: null,
  }))
  fake({ 'GET /api/projects': (_, url) => {
    if (fail) throw new Error('请稍后重试')
    return url.searchParams.get('cursor') === 'end' ? list(project) : { items: first, nextCursor: 'end' }
  } }, '#projects')
  render(<App />)
  await screen.findByRole('heading', { level: 1, name: '「试点验收」该复盘了' })
  expect(screen.getByRole('heading', { level: 2, name: '项目 101' })).toBeTruthy()
  expect(screen.getAllByRole('listitem')).toHaveLength(100)
  expect(screen.queryByRole('link', { name: project.title })).toBeNull()
  await click('再显示 1 件')
  expect(screen.getByRole('link', { name: project.title })).toBeTruthy()
  fail = true
  await act(async () => refresh())
  expect(screen.getByRole('alert').textContent).toContain('没有读到项目')
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('项目')
  expect(screen.getByRole('link', { name: project.title })).toBeTruthy()
})

it('项目详情支持小写编号，按时间倒序显示复盘，保留可查看的关联工作，缺少的字段有说明', async () => {
  const link = { id: project.id, ref: project.ref, title: project.title }
  const common = {
    version: 1, createdAt: now, updatedAt: now, canEdit: true,
    project: link, visibility: 'project', note: '', nextBlockAt: null, dueDate: null, doneAt: null,
    keyResult: null, parent: null,
  }
  const goal = {
    ...common, owner: other, id: crypto.randomUUID(), ref: 'G-8', title: '交付验收报告', status: 'open', bucket: 'this_week',
    quadrant: 'important_urgent', importance: 50, urgency: 50, tier: 'P1', score: 62, tasks: { done: 1, total: 2 },
  }
  const task = {
    ...common, id: crypto.randomUUID(), ref: 'T-8', title: '收集反馈', status: 'done', doneAt: now,
    assignee: other, creator: self, goal: null, subtasks: { done: 0, total: 0 },
  }
  const review: Review = {
    id: crypto.randomUUID(), projectId: project.id, createdAt: now, person: other, nextReview: null, conclusion: '寄出样品',
  }
  const goals = vi.fn((_: unknown, url: URL) => list(goal, { ...goal, id: crypto.randomUUID(), title: '取消的目标', status: 'cancelled' }))
  const tasks = vi.fn((_: unknown, url: URL) => list(task, { ...task, id: crypto.randomUUID(), title: '取消的任务', status: 'cancelled' }))
  fake({
    'GET /api/projects/P-1': () => ({ ...project, lifecycle: 'done', nextReview: null, canEdit: false }),
    ['GET /api/projects/' + project.id + '/reviews']: () => list(
      { ...review, id: crypto.randomUUID(), createdAt: '2026-12-01T10:00:00+08:00', conclusion: '确认需求' }, review),
    'GET /api/goals': goals, 'GET /api/tasks': tasks,
  }, '#projects/p-1', { ...me, role: 'member' })
  render(<App />)
  await screen.findByRole('heading', { level: 1, name: project.title })
  expect(screen.getByRole('link', { name: '项目' }).getAttribute('href')).toBe('#projects')
  expect(screen.queryByRole('button', { name: '编辑项目' })).toBeNull()
  expect(screen.queryByRole('button', { name: '写复盘' })).toBeNull()
  expect(screen.queryByText('还没定复盘日期')).toBeNull()
  const history = (await screen.findByText(review.conclusion)).closest('ul')!
  expect(within(history).getAllByRole('listitem').map(el => el.querySelector('p')?.textContent)).toEqual(['寄出样品', '确认需求'])
  for (const [field, value] of [['预期成果', '没有记录'], ['参与人', '没有记录'], ['下次复盘', '还没定'],
    ['复盘周期', '还没定'], ['截止日期', '还没定'], ['相关人', '没有记录'], ['置顶理由', '没有记录']] as const) {
    expect(screen.getByText(field).nextElementSibling?.textContent).toBe(value)
  }
  for (const [handler, key] of [[goals, 'owner'], [tasks, 'assignee']] as const) {
    const url = handler.mock.calls[0]![1]
    expect(Object.fromEntries(url.searchParams)).toEqual({ [key]: 'all', status: 'all', project: project.id })
  }
  await screen.findByRole('button', { name: task.title })
  expect(screen.getAllByRole('checkbox')).toHaveLength(2)
  expect(screen.getAllByText('周航负责')).toHaveLength(2)
  expect(screen.queryByText('取消的目标')).toBeNull()
  expect(screen.queryByText('取消的任务')).toBeNull()
  await click(goal.title)
  expect(screen.getByRole('dialog', { name: '编辑目标' })).toBeTruthy()
})

it.each(['not_found', 'forbidden'])('项目不可见时不透露详情，给出返回全部项目的入口（%s）', async code => {
  fake({
    'GET /api/projects/P-88': () => Response.json({ error: { code, message: '无法查看' } },
      { status: code === 'not_found' ? 404 : 403 }),
  }, '#projects/P-88')
  render(<App />)
  expect(await screen.findByText('没有找到这个项目')).toBeTruthy()
  expect(screen.getByText('可能已经删除，或者你没有权限查看。')).toBeTruthy()
  expect(screen.getByRole('link', { name: '看全部项目' }).getAttribute('href')).toBe('#projects')
})

it('项目读取暂时失败可以重试，刷新失败保留内容，权限撤销后清空详情', async () => {
  const failed = () => Response.json({ error: { code: 'internal', message: '暂时不可用' } }, { status: 500 })
  const read = vi.fn()
    .mockImplementationOnce(failed)
    .mockReturnValueOnce(project)
    .mockImplementationOnce(failed)
    .mockImplementationOnce(() => Response.json({ error: { code: 'forbidden', message: '无权查看' } }, { status: 403 }))
  fake({ 'GET /api/projects/P-1': read }, '#projects/P-1')
  render(<App />)
  await screen.findByRole('heading', { level: 1, name: '没有读到项目' })
  await click('重新读取')
  await screen.findByRole('heading', { level: 1, name: project.title })
  fireEvent(window, new Event('data-changed'))
  expect((await screen.findByRole('alert')).textContent).toContain('暂时不可用')
  expect(screen.getByRole('heading', { level: 1, name: project.title })).toBeTruthy()
  await click('重新读取')
  await screen.findByRole('heading', { level: 1, name: '没有找到这个项目' })
  expect(screen.queryByText(project.title)).toBeNull()
  expect(location.hash).toBe('#projects/P-1')
})

it('删除项目后从列表返回，跳过已删除的详情', async () => {
  let deleted = false
  fake({
    'GET /api/projects/P-1': () => deleted
      ? Response.json({ error: { code: 'not_found', message: '项目已删除' } }, { status: 404 }) : project,
    ['DELETE /api/projects/' + project.id]: () => { deleted = true },
  }, '#tasks')
  history.pushState(null, '', '#projects/P-1')
  render(<App />)
  await click('编辑项目')
  await click('删除项目')
  const confirm = within(screen.getByRole('dialog', { name: '删除项目？' }))
  fireEvent.click(confirm.getByRole('button', { name: '删除项目' }))
  await screen.findByRole('heading', { level: 1, name: '还没有项目' })
  expect(location.hash).toBe('#projects')
  await act(async () => {
    const back = new Promise(resolve => window.addEventListener('popstate', resolve, { once: true }))
    history.back()
    await back
  })
  expect(location.hash).toBe('#tasks')
  await screen.findByText('没有你负责的任务')
})

it('项目详情支持 UUID，取消删除仍留在详情，确认删除带版本并回到项目列表', async () => {
  let deleted = false
  const remove = vi.fn((_: unknown, url: URL) => { deleted = true })
  fake({
    ['GET /api/projects/' + project.id]: () => project,
    'GET /api/projects': () => deleted ? list() : list(project),
    ['DELETE /api/projects/' + project.id]: remove,
  }, '#projects/' + project.id)
  render(<App />)
  await click('编辑项目')
  await click('删除项目')
  const confirm = () => within(screen.getByRole('dialog', { name: '删除项目？' }))
  fireEvent.click(confirm().getByRole('button', { name: '取消' }))
  expect(location.hash).toBe('#projects/' + project.id)
  expect(remove).not.toHaveBeenCalled()
  await click('删除项目')
  fireEvent.click(confirm().getByRole('button', { name: '删除项目' }))
  await waitFor(() => expect(location.hash).toBe('#projects'))
  expect(remove.mock.calls[0]![1].searchParams.get('version')).toBe('1')
  expect(await screen.findByRole('heading', { level: 1, name: '还没有项目' })).toBeTruthy()
})

it('新建项目保留参与人和相关人，点名称进详情写复盘，留空日期沿用项目周期', async () => {
  let created: Project | undefined
  let review: Review | undefined
  let draft: CreateProject | undefined
  let submission: CreateReview | undefined
  fake({
    'GET /api/projects': () => created ? list(created) : list(),
    'GET /api/projects/P-1': () => created,
    'POST /api/projects': body => {
      draft = CreateProject.parse(body)
      const { ownerId, memberIds, stakeholders, ...fields } = draft
      return created = Project.parse({
        ...project, ...fields, owner: self, members: [other],
        stakeholders: stakeholders!.map(s => ({ ...s, id: crypto.randomUUID() })),
      })
    },
    ['GET /api/projects/' + project.id + '/reviews']: () => review ? list(review) : list(),
    ['POST /api/projects/' + project.id + '/reviews']: body => {
      submission = CreateReview.parse(body)
      return review = {
        id: crypto.randomUUID(), projectId: project.id, person: self, createdAt: now,
        conclusion: submission.conclusion, nextReview: '2026-12-30',
      }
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
  choose('态度', '支持')
  await click('保存项目')
  fireEvent.click(await screen.findByRole('link', { name: '新品试点' }))
  await screen.findByRole('heading', { level: 1, name: '新品试点' })
  expect(draft?.memberIds).toEqual([other.id])
  expect(draft?.stakeholders).toMatchObject([{ label: '客户', sentiment: 'supportive' }])
  expect(screen.getByText(/影响力 50/)).toBeTruthy()
  await click('写复盘')
  expect(screen.getByText(/按 7 天的周期安排/)).toBeTruthy()
  fill('复盘结论', '确认试点范围')
  await click('保存复盘')
  expect(await screen.findByText('确认试点范围')).toBeTruthy()
  expect(submission).toEqual({ conclusion: '确认试点范围' })
})
