import {
  BlockWrite, Goal, Objective, Project, SearchList, Task, Team, Today,
} from '@ospa/contract'
import { expect, it } from 'vitest'
import { advance } from './harness.js'
import { request, seed } from './viewers.js'

const hour = (time: string) => '2026-12-23T' + time + ':00+08:00'

it('aggregates team work by owner, Shanghai dates and viewer, with distinct tasks and merged busy time', async () => {
  const { owner, manager, lead, member, colleague, outsider } = await seed()
  const post = (path: string, data: Record<string, unknown>) => request(owner, 'POST', path, 201, data)
  const patch = (path: string, status: string) => request(owner, 'PATCH', path, 200, { status, version: 1 })
  await request(manager, 'PATCH', 'members/' + lead, 200, { active: false })
  const period = '2026Q4'
  const target = { title: '交付', period }
  advance(-14 * 86400000)
  const objective = Objective.parse(await post('objectives', { ...target, keyResults: [
    { title: '执行', metric: 'tasks' },
    { title: '耗时', metric: 'number', startValue: 10, targetValue: 0 },
    { title: '验收', metric: 'done', ownerId: member },
  ] }))
  const keyResultId = objective.keyResults[0]!.ref
  await post('key-results/' + objective.keyResults[1]!.ref + '/checkins', { value: 7.5, confidence: 'off_track' })
  const past = Task.parse(await post('tasks', { title: '此前完成' }))
  await patch('tasks/' + past.id, 'done')
  advance(14 * 86400000)
  await post('key-results/' + keyResultId + '/checkins', { note: '按计划执行' })
  const keyResults = [{ title: '完工', metric: 'done', confidence: 'at_risk' }]
  await post('objectives', { ...target, keyResults, visibility: 'private' })
  await post('objectives', { ...target, keyResults, period: '2026' })
  const project = Project.parse(await post('projects', { title: '协作', memberIds: [member] }))
  const goal = Goal.parse(await post('goals', { title: '上线', keyResultId, visibility: 'org' }))
  const done = Goal.parse(await post('goals', { title: '准备' }))
  await patch('goals/' + done.id, 'done')
  await post('goals', { title: '私人事项', visibility: 'private' })
  const linked = { goalId: goal.id, visibility: 'org' }
  await post('tasks', { ...linked, title: '逾期', keyResultId, dueDate: '2026-12-22' })
  const completed = Task.parse(await post('tasks', { ...linked, title: '完成' }))
  await patch('tasks/' + completed.id, 'done')
  const cancelled = Task.parse(await post('tasks', { ...linked, title: '取消', dueDate: '2026-12-23' }))
  await patch('tasks/' + cancelled.id, 'cancelled')
  await post('tasks', { ...linked, title: '私人', visibility: 'private', dueDate: '2026-12-21' })
  const projectTask = Task.parse(await post('tasks', { title: '跟进', projectId: project.id, dueDate: '2026-12-27' }))
  await post('blocks', { start: hour('09:00'), end: hour('10:00'), visibility: 'org' })
  await post('blocks', { start: hour('09:30'), end: hour('10:30'), taskId: projectTask.ref })
  await post('blocks', { start: hour('10:15'), end: hour('11:00'), visibility: 'private' })
  const block = BlockWrite.parse(await post('blocks', { start: hour('11:00'), end: hour('12:00') }))
  await patch('blocks/' + block.id, 'cancelled')
  await post('blocks', { start: '2026-12-20T23:45:00+08:00', end: '2026-12-21T00:15:00+08:00' })
  await post('blocks', { start: '2026-12-27T23:30:00+08:00', end: '2026-12-28T00:30:00+08:00' })

  for (const viewer of [manager, member, colleague, owner]) {
    const team = Team.parse(await request(viewer, 'GET', 'team'))
    expect(team).toMatchObject({ from: '2026-12-21', to: '2026-12-27', period })
    expect(team.members.map(row => row.member.id).sort()).toEqual([manager, owner, member, colleague].sort())
    const row = (id: string) => team.members.find(r => r.member.id === id)!
    expect(row(owner)).toMatchObject({
      okr: { keyResults: 2, progress: 0.375, atRisk: 1, stale: 1 },
      goals: { open: 1, done: viewer === owner || viewer === manager ? 1 : 0 },
      tasks: { open: viewer === colleague ? 1 : 2, due: viewer === colleague ? 1 : 2, overdue: 1, done: 1 },
      plannedMinutes: viewer === colleague ? 60 : viewer === member ? 90 : 135, busyMinutes: 165,
    })
    expect(row(member).okr).toEqual({ keyResults: 1, progress: 0, stale: 1, atRisk: 0 })
    expect(row(colleague)).toMatchObject({ plannedMinutes: 0, busyMinutes: 0, okr: { progress: null } })
  }
  const day = Team.parse(await request(manager, 'GET', 'team?from=2026-12-23&to=2026-12-23&period=2026'))
  expect(day.members.find(r => r.member.id === owner)).toMatchObject({
    okr: { keyResults: 1, atRisk: 1, stale: 0 }, tasks: { due: 0, done: 1 }, plannedMinutes: 90, busyMinutes: 120,
  })
  expect(Team.parse(await request(outsider, 'GET', 'team')).members).toMatchObject([{ member: { id: outsider } }])
}, 20000)

it('keeps private titles out of today, search and linked records while reserving busy intervals', async () => {
  const { owner, manager, outsider } = await seed()
  const post = (path: string, data: Record<string, unknown>) => request(owner, 'POST', path, 201, data)
  const hidden = { visibility: 'private' }
  const project = Project.parse(await post('projects', { ...hidden, title: '保密项目', nextReview: '2026-12-23' }))
  const objective = Objective.parse(await post('objectives', { ...hidden, title: '保密方向', period: '2026',
    keyResults: [{ title: '保密指标', metric: 'done' }] }))
  const links = { projectId: project.ref, keyResultId: objective.keyResults[0]!.ref }
  const goal = Goal.parse(await post('goals', { ...hidden, ...links, title: '保密目标', bucket: 'today' }))
  const task = Task.parse(await post('tasks', { ...hidden, ...links, title: '保密任务', dueDate: '2026-12-22' }))
  await post('blocks', { goalId: goal.id, start: hour('08:00'), end: hour('09:30') })
  await post('blocks', { taskId: task.id, start: hour('10:00'), end: hour('11:00') })
  await post('blocks', { ...hidden, title: '保密日程', start: hour('10:30'), end: hour('12:00') })
  await post('blocks', { ...hidden, start: hour('12:20'), end: hour('13:00') })
  await post('blocks', { visibility: 'org', taskId: task.id, start: hour('18:30'), end: hour('20:00') })
  await post('goals', { ...links, title: '次要', visibility: 'managers', bucket: 'today', importance: 10 })
  await post('goals', { title: '重点', bucket: 'today', importance: 90 })
  await post('tasks', { ...links, visibility: 'org', title: '交付', dueDate: '2026-12-23' })
  await post('tasks', { title: '未来', dueDate: '2026-12-24' })
  await post('projects', { title: '待复盘', nextReview: '2026-12-22' })
  const day = Today.parse(await request(manager, 'GET', 'today?user=' + owner))
  expect(day.date).toBe('2026-12-23')
  expect(day.focus?.title).toBe('重点')
  expect(day.goals.map(g => g.title)).toEqual(['重点', '次要'])
  expect(day.dueTasks.map(t => t.title)).toEqual(['交付'])
  expect(day.reviews.map(p => p.title)).toEqual(['待复盘'])
  expect(day.blocks.filter(b => b.busyOnly)).toHaveLength(4)
  expect(day.blocks[4]).toMatchObject({ task: null, title: null })
  expect(day.freeSlots.map(s => [Date.parse(s.start), Date.parse(s.end)])).toEqual([
    ['09:30', '10:00'], ['13:00', '18:30'],
  ].map(pair => pair.map(t => Date.parse(hour(t)))))
  const matches = SearchList.parse(await request(manager, 'GET', 'search?q=' + encodeURIComponent('保密')))
  expect(matches.items).toEqual([])
  expect(JSON.stringify({ day, activity: await request(manager, 'GET', 'activity') })).not.toContain('保密')
  expect(Today.parse(await request(owner, 'GET', 'today')).dueTasks.map(t => t.title)).toEqual(['保密任务', '交付'])
  await request(outsider, 'GET', 'today?user=' + owner, 404)
})

it('paginates literal search across record types with at most twenty hits per page', async () => {
  const { owner } = await seed()
  for (let i = 0; i < 21; i++) {
    await request(owner, 'POST', i % 2 ? 'goals' : 'tasks', 201, { title: '计划%' + i })
  }
  const search = async (query: string) => SearchList.parse(await request(owner, 'GET', 'search?q=' + query))
  const page = await search('%25&limit=100')
  expect(page.items).toHaveLength(20)
  const rest = await search('%25&cursor=' + page.nextCursor)
  expect(rest.nextCursor).toBeNull()
  expect(new Set([...page.items, ...rest.items].map(item => item.id)).size).toBe(21)
  expect((await search('g-1')).items.map(i => i.ref)).toEqual(['G-1'])
  expect((await search('_')).items).toEqual([])
})
