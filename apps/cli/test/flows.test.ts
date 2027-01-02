import { expect, it } from 'vitest'
import { BlockQuery, CreateBlock, UpdateBlock } from '@ospa/contract'
import { fake, member, metadata, person, start } from './fake.js'

const goal = { id: 'eb1292c5-4347-4f0a-b972-613bb031b099', ref: 'G-5', title: '完成预算' }
const block = {
  ...metadata, owner: person, title: goal.title, start, end: '2026-12-24T07:00:00Z', status: 'planned',
  goal, task: null, visibility: 'managers', source: 'app', sync: 'none', busyOnly: false, allDay: false, url: null,
}

it('schedules a goal using Shanghai time even when the shell uses another zone', async () => {
  const { run, calls } = await fake(() => ({ data: { ...block, overlaps: [] } }))
  const result = await run(['schedule', goal.ref, '--start', '2026-12-24 14:00', '--minutes', '60'])
  expect(result.code, result.stderr).toBe(0)
  expect(result.stdout).toContain('14:00')
  expect(calls[0]?.route).toBe('POST /api/blocks')
  const body = CreateBlock.parse(calls[0]?.body)
  expect(body.goalId).toBe(goal.ref)
  expect(Date.parse(body.start)).toBe(Date.parse(start))
  expect(Date.parse(body.end)).toBe(Date.parse(block.end))
})

it('finds a block on a later page and moves it without losing its duration or version', async () => {
  const { run, calls } = await fake(({ route, query, body }) => {
    if (route === 'GET /api/blocks') return { data: query.cursor === 'next'
      ? { items: [{ ...block, version: 4 }], nextCursor: null } : { items: [], nextCursor: 'next' } }
    return { data: { ...block, ...body, version: 5, overlaps: [] } }
  })
  const result = await run(['block', 'edit', block.id, '--date', '2026-12-24', '--start', '2026-12-25 09:30'])
  expect(result.code, result.stderr).toBe(0)
  expect(calls[0]?.query).toMatchObject({ from: '2026-12-24', to: '2026-12-24' })
  expect(calls[2]?.route).toBe('PATCH /api/blocks/' + block.id)
  const body = UpdateBlock.parse(calls[2]?.body)
  expect(body.version).toBe(4)
  expect(Date.parse(body.start!)).toBe(Date.parse('2026-12-25T01:30:00Z'))
  expect(Date.parse(body.end!) - Date.parse(body.start!)).toBe(3_600_000)
})

it('reads a block by ID without a date limit and deletes the version it read', async () => {
  const path = '/api/blocks/' + block.id
  const { run, calls } = await fake(({ route }) => route === 'GET ' + path
    ? { data: { ...block, start: '2024-01-01T01:00:00Z', end: '2024-01-01T02:00:00Z', version: 7 } }
    : { status: 204 })
  const result = await run(['block', 'rm', block.id])
  expect(result.code, result.stderr).toBe(0)
  expect(calls).toMatchObject([
    { route: 'GET ' + path, query: {} },
    { route: 'DELETE ' + path, query: { version: '7' } },
  ])
})

it.each(['busy', 'missing', 'wrong date'])('keeps the missing block message without writing (%s)', async state => {
  const { run, calls } = await fake(() => {
    if (state === 'busy') return { data: { id: block.id, start, end: block.end, owner: person, busyOnly: true, allDay: false } }
    if (state === 'missing') return { status: 404, data: { error: { code: 'not_found', message: '找不到该记录。' } } }
    return { data: { items: [], nextCursor: null } }
  })
  const date = state === 'wrong date' ? ['--date', '2026-12-25'] : []
  const result = await run(['block', 'rm', block.id, ...date])
  expect(result).toEqual({ code: 1, stdout: '', stderr: '没有找到该日程，请用 --date 指定原日期\n' })
  expect(calls.map(call => call.route)).toEqual([date.length ? 'GET /api/blocks' : 'GET /api/blocks/' + block.id])
})

it('requests a complete Monday to Sunday calendar and shows private time as busy', async () => {
  const busy = { id: block.id, start, end: block.end, owner: person, busyOnly: true, allDay: false }
  const { run, calls } = await fake(() => ({ data: { items: [busy], nextCursor: null } }))
  const result = await run(['cal', '--week', '--user', 'all'])
  expect(result.code, result.stderr).toBe(0)
  expect(result.stdout).toContain('忙碌')
  const query = BlockQuery.parse(calls[0]?.query)
  expect(query.user).toBe('all')
  expect(new Date(query.from).getUTCDay()).toBe(1)
  expect(Date.parse(query.to) - Date.parse(query.from)).toBe(6 * 86_400_000)
})

it('shows sources, inclusive Shanghai dates and sync status only in the calendar table', async () => {
  const allDay = { ...block, start: '2026-12-23T16:00:00Z', end: '2026-12-25T16:00:00Z', allDay: true }
  const data = { items: [
    { ...allDay, source: 'feishu', canEdit: false, url: 'https://example.com/event' },
    { ...block, source: 'google', canEdit: false, title: null },
    { ...block, sync: 'pending' }, { ...block, sync: 'failed' },
    { id: block.id, start: allDay.start, end: '2026-12-24T16:00:00Z', owner: person, busyOnly: true, allDay: true },
  ], nextCursor: null }
  const { run } = await fake(() => ({ data }))
  const result = await run(['cal', '--date', '2026-12-24'])
  expect(result.code, result.stderr).toBe(0)
  const rows = result.stdout.split('\n')
  expect(rows[0]).toMatch(/来源.*状态.*编号/)
  expect(rows[1]).toMatch(/2026-12-24 全天.*2026-12-25.*飞书 +已安排/)
  expect(rows[2]).toMatch(/14:00.*15:00.*谷歌 +已安排/)
  expect(rows[3]).toMatch(/完成预算 +待同步/)
  expect(rows[4]).toMatch(/完成预算 +同步失败/)
  expect(rows[5]).toMatch(/2026-12-24 全天.*忙碌/)
  expect(result.stdout).not.toContain('00:00')
  const json = await run(['block', 'list', '--date', '2026-12-24', '--json'])
  expect(JSON.parse(json.stdout)).toEqual(data)
})

it('passes on the server’s refusal to edit a Feishu event', async () => {
  const event = { ...block, source: 'feishu', canEdit: false }
  const message = '这是飞书里的日程，请在飞书中修改。'
  const { run, calls } = await fake(({ route }) => route === 'GET /api/blocks'
    ? { data: { items: [event], nextCursor: null } }
    : { status: 403, raw: JSON.stringify({ error: { code: 'forbidden', message, extra: true } }) })
  const result = await run(['block', 'edit', block.id, '--date', '2026-12-24', '--title', '调整'])
  expect(result).toEqual({ code: 1, stdout: '', stderr: message + '\n' })
  expect(calls.at(-1)?.route).toBe('PATCH /api/blocks/' + block.id)
})

it('resolves the assignee and links a new task to its goal', async () => {
  const task = {
    ...metadata, title: '整理报价', ref: 'T-1', note: '', creator: person, assignee: person, status: 'todo',
    doneAt: null, dueDate: '2026-12-30', goal, project: null, keyResult: null, parent: null,
    visibility: 'managers', subtasks: { done: 0, total: 0 }, nextBlockAt: null,
  }
  const { run, calls } = await fake(({ route }) =>
    ({ data: route === 'GET /api/members' ? { items: [member], nextCursor: null } : task }))
  const result = await run(['task', 'add', task.title, '--assignee', person.name, '--goal', goal.ref, '--due', task.dueDate])
  expect(result.code, result.stderr).toBe(0)
  expect(calls[1]).toMatchObject({ route: 'POST /api/tasks',
    body: { title: task.title, assigneeId: person.id, goalId: goal.ref, dueDate: task.dueDate } })
})

it('posts numeric check-ins and review dates to the corresponding records', async () => {
  const checkin = { value: 0, confidence: 'at_risk', note: '等待报价' }
  const review = { conclusion: '继续跟进', nextReview: '2027-01-10' }
  const { run, calls } = await fake(({ route }) => ({
    data: { id: metadata.id, person, createdAt: start, ...route.endsWith('/checkins')
      ? { keyResultId: goal.id, ...checkin } : { projectId: goal.id, ...review } },
  }))
  const kr = await run(['kr', 'update', 'K-2', '--value', '0', '--confidence', checkin.confidence, '--note', checkin.note])
  const project = await run(['review', 'add', 'P-3', '--conclusion', review.conclusion, '--next', review.nextReview])
  expect(kr.code, kr.stderr).toBe(0)
  expect(project.code, project.stderr).toBe(0)
  expect(calls[0]).toMatchObject({ route: 'POST /api/key-results/K-2/checkins', body: checkin })
  expect(calls[1]).toMatchObject({ route: 'POST /api/projects/P-3/reviews', body: review })
})

it('filters the team by name while sending only range and period to the API', async () => {
  const range = { from: '2027-01-01', to: '2027-01-07', period: '2027Q1' }
  const row = {
    member, okr: { progress: null, keyResults: 0, atRisk: 0, stale: 0 }, goals: { open: 0, done: 0 },
    tasks: { open: 0, overdue: 0, due: 0, done: 0 }, plannedMinutes: 0, busyMinutes: 30,
  }
  const other = { ...row, member: { ...member, name: '李四', id: metadata.id } }
  const { run, calls } = await fake(() => ({ data: { ...range, members: [other, row] } }))
  const result = await run(['team', member.name, '--from', range.from, '--to', range.to, '--period', range.period, '--json'])
  expect(result.code, result.stderr).toBe(0)
  expect(calls[0]?.query).toEqual(range)
  expect(JSON.parse(result.stdout)).toEqual({ ...range, members: [row] })
})

it('preserves the latest duration when --force moves a block after a conflict', async () => {
  const current = { ...block, end: '2026-12-24T08:15:00Z', version: 2 }
  const { run, calls } = await fake(({ route, body }) => {
    if (route === 'GET /api/blocks/' + block.id) return { data: block }
    if (route === 'GET /api/activity') return { data: { items: [], nextCursor: null } }
    if (body.version === 1) return { status: 409, data: { error: { code: 'conflict', message: '时间已变更', current } } }
    return { data: { ...block, ...body, version: 3, overlaps: [] } }
  })
  const result = await run(['block', 'edit', block.id, '--start', '2026-12-26 10:00', '--force'])
  expect(result.code, result.stderr).toBe(0)
  expect(calls[0]?.route).toBe('GET /api/blocks/' + block.id)
  const patch = UpdateBlock.parse(calls.at(-1)?.body)
  expect(patch.version).toBe(2)
  expect(Date.parse(patch.end!) - Date.parse(patch.start!)).toBe(135 * 60_000)
})

it('shows free slots in Shanghai time and requests the named member’s day', async () => {
  const { run, calls } = await fake(({ route }) => route === 'GET /api/members'
    ? { data: { items: [member], nextCursor: null } }
    : { data: { date: '2026-12-24', focus: null, goals: [], blocks: [], reviews: [], dueTasks: [],
      freeSlots: [{ start, end: block.end }] } })
  const result = await run(['today', '--date', '2026-12-24', '--user', member.name])
  expect(result.code, result.stderr).toBe(0)
  expect(result.stdout).toContain('14:00–15:00')
  expect(calls[1]).toMatchObject({ route: 'GET /api/today', query: { date: '2026-12-24', user: member.id } })
})

it('creates a project with a member and edits its review cadence', async () => {
  const project = {
    ...metadata, ref: 'P-1', title: '年度预算', owner: person, members: [person], outcome: '', visibility: 'project',
    lifecycle: 'active', attention: 'active', dueDate: null, importance: 50, urgency: 35, importanceReason: null,
    urgencyReason: null, nextReview: null, reviewCadenceDays: null, pinnedQuadrant: null, pinnedTier: null, pinReason: null,
    stakeholders: [], score: 42, tier: 'P2', quadrant: 'important_not_urgent', tasks: { done: 0, total: 0 },
    reasons: { deadline: 0, staleReview: 0, stakeholders: 0, cooldown: 0 },
  }
  const { run, calls } = await fake(({ route }) => {
    if (route === 'GET /api/members') return { data: { items: [member], nextCursor: null } }
    return { data: route.startsWith('PATCH') ? { ...project, version: 2, reviewCadenceDays: 7 } : project }
  })
  const created = await run(['project', 'add', project.title, '--members', person.name, '--visibility', 'project'])
  expect(created.code, created.stderr).toBe(0)
  expect(calls[1]?.body).toEqual({ title: project.title, memberIds: [person.id], visibility: 'project' })
  const edited = await run(['project', 'edit', 'P-1', '--review-cadence-days', '7'])
  expect(edited.code, edited.stderr).toBe(0)
  expect(calls[3]).toMatchObject({ route: 'PATCH /api/projects/P-1', body: { version: 1, reviewCadenceDays: 7 } })
})

it('creates an objective and numeric key result and prints their joint progress', async () => {
  const objective = { ...metadata, ref: 'O-2', title: '交付', owner: person, period: '2027Q1', status: 'active',
    parent: null, note: '', visibility: 'org', progress: null, keyResults: [] }
  const kr = { ...metadata, id: goal.id, objectiveId: objective.id, title: '签约', ref: 'K-1', owner: person,
    metric: 'number', startValue: 0, targetValue: 10, currentValue: 3, unit: '家', progress: 0.3,
    confidence: 'on_track', dueDate: null, tasks: { done: 0, total: 0 }, lastCheckinAt: null }
  const { run, calls } = await fake(({ route }) => {
    if (route === 'GET /api/objectives') return { data: {
      items: [{ ...objective, keyResults: [kr], progress: 0.3 }], nextCursor: null } }
    return { data: route.endsWith('/key-results') ? kr : objective }
  })
  expect((await run(['okr', 'add', objective.title, '--period', objective.period])).code).toBe(0)
  const added = await run(['kr', 'add', 'O-2', kr.title, '--metric', 'number', '--start', '0', '--target', '10'])
  expect(added.code, added.stderr).toBe(0)
  expect(calls[1]).toMatchObject({ route: 'POST /api/objectives/O-2/key-results',
    body: { title: kr.title, startValue: 0, targetValue: 10, metric: 'number' } })
  const text = await run(['okr', '--period', objective.period])
  expect(text.stdout).toMatch(/O-2.*30%.*2027Q1.*\nK-1.*签约.*30%.*3\/10家/)
})
