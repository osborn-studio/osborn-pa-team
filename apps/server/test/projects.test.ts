import { randomUUID } from 'node:crypto'
import {
  ActivityList, ApiError, Goal, Project, ProjectList, Review, ReviewList, SearchList, Task, Visibility,
} from '@ospa/contract'
import { expect, it } from 'vitest'
import { advance, app, origin, session } from './harness.js'
import { request, seed } from './viewers.js'

it.each(Visibility.options)('applies %s project permissions to reviews, search, links and activity', async visibility => {
  const { owner, manager, member, colleague, outsider } = await seed()
  const project = Project.parse(await request(owner, 'POST', 'projects', 201, {
    title: '月度结算', visibility, memberIds: visibility === 'private' ? [] : [member],
  }))
  const path = 'projects/' + project.ref.toLowerCase()
  const reviews = path + '/reviews'
  const review = Review.parse(await request(owner, 'POST', reviews, 201, { conclusion: '财务已确认' }))
  const links = { visibility: 'org', projectId: project.ref.toLowerCase() }
  const goal = Goal.parse(await request(owner, 'POST', 'goals', 201, { ...links, title: '对账' }))
  const task = Task.parse(await request(owner, 'POST', 'tasks', 201, { ...links, title: '复核' }))
  let version = 2
  for (const viewer of [outsider, colleague, member, manager, owner]) {
    const read = viewer === owner || viewer !== outsider && (visibility === 'org'
      || visibility !== 'private' && (viewer === member || viewer === manager))
    const edit = read && (viewer === owner || viewer === manager)
    const current = await request(viewer, 'GET', path, read ? 200 : 404)
    if (read) expect(Project.parse(current)).toMatchObject({ id: project.id, canEdit: edit, version })
    const list = ProjectList.parse(await request(viewer, 'GET', 'projects'))
    expect(list.items).toEqual(read ? [current] : [])
    const search = SearchList.parse(await request(viewer, 'GET', 'search?q=' + encodeURIComponent('结算')))
    expect(search.items.map(p => p.id)).toEqual(read ? [project.id] : [])
    const history = await request(viewer, 'GET', reviews, read ? 200 : 404)
    if (read) expect(ReviewList.parse(history).items).toContainEqual(review)
    const log = ActivityList.parse(await request(viewer, 'GET', 'activity?record=' + review.id))
    expect(log.items).toHaveLength(read ? 1 : 0)
    if (read && visibility === 'private') expect(log.items[0]?.changes).toContainEqual({ field: 'conclusion' })
    if (viewer !== outsider) {
      for (const child of ['goals/' + goal.id, 'tasks/' + task.ref]) {
        expect(await request(viewer, 'GET', child)).toMatchObject({ project: read ? { title: project.title } : null })
      }
    }
    if (!read) await request(viewer, 'POST', 'tasks', 404, { title: '新任务', projectId: project.id })
    await request(viewer, 'PATCH', path, edit ? 200 : read ? 403 : 404, { version, outcome: '完成对账' })
    await request(viewer, 'POST', reviews, edit ? 201 : read ? 403 : 404, { conclusion: '收尾' })
    if (edit) version += 2
  }
}, 20000)

it('replaces members and stakeholders atomically, scores before pagination and validates merged privacy', async () => {
  const { owner, member, lead, outsider } = await seed()
  const low = Project.parse(await request(owner, 'POST', 'projects', 201,
    { title: '存档', attention: 'archived', importance: 0, urgency: 0 }))
  const high = Project.parse(await request(owner, 'POST', 'projects', 201, {
    title: '交付', lifecycle: 'active', attention: 'parked', dueDate: '2026-12-23', nextReview: '2026-12-22',
    importance: 80, urgency: 50, pinnedQuadrant: 'not_important_urgent', pinnedTier: 'P3',
    memberIds: [member.toUpperCase()], stakeholders: [
      { label: '采购', sentiment: 'blocked', influence: 90, nextTouchpoint: '2026-12-23' }, { label: '财务' },
    ],
  }))
  expect(high).toMatchObject({
    visibility: 'project', members: [{ id: member }], score: 80, tier: 'P3', quadrant: 'not_important_urgent',
    reasons: { deadline: 30, staleReview: 3, stakeholders: 28, cooldown: 10 },
  })
  const first = ProjectList.parse(await request(member, 'GET', 'projects?limit=1'))
  expect(first.items.map(p => p.id)).toEqual([high.id])
  const list = ProjectList.parse(await request(owner, 'GET', 'projects?limit=1'))
  expect(list.items).toEqual([high])
  const rest = ProjectList.parse(await request(owner, 'GET', 'projects?limit=1&cursor=' + list.nextCursor))
  expect(rest).toEqual({ items: [low], nextCursor: null })
  expect(ProjectList.parse(await request(owner, 'GET', 'projects?lifecycle=active&owner=' + owner)).items).toEqual([high])

  const path = 'projects/' + high.id
  const existing = high.stakeholders.find(s => s.label === '采购')!
  await request(owner, 'PATCH', path, 400, { version: 1, visibility: 'private' })
  await request(owner, 'PATCH', path, 404, { version: 1, memberIds: [outsider] })
  await request(owner, 'PATCH', path, 400, { version: 1, stakeholders: [existing, existing] })
  expect(await request(owner, 'GET', path)).toEqual(high)
  const replacement = { ...existing, label: '渠道' }
  const updated = Project.parse(await request(owner, 'PATCH', path, 200, {
    version: 1, memberIds: [lead], stakeholders: [replacement], pinnedQuadrant: null, pinnedTier: null,
  }))
  expect(updated).toMatchObject({
    members: [{ id: lead }], stakeholders: [replacement], version: 2, quadrant: 'important_urgent', tier: 'P0',
  })
  await request(member, 'GET', path, 404)
  await request(lead, 'GET', path)
  const history = ActivityList.parse(await request(owner, 'GET', 'activity?record=' + high.ref))
  expect(history.items.flatMap(a => a.changes)).toContainEqual({ field: 'memberIds', old: [member], new: [lead] })
  expect(await request(owner, 'PATCH', path, 200, {
    version: 2, visibility: 'private', memberIds: [], stakeholders: [],
  })).toMatchObject({ members: [], stakeholders: [], version: 3, visibility: 'private' })
  await request(owner, 'PATCH', path, 400, { version: 3, memberIds: [lead] })
  await request(lead, 'GET', path, 404)
})

it('counts visible tasks, uses Shanghai review cadence and detaches children on soft deletion', async () => {
  const { owner, manager } = await seed()
  const project = Project.parse(await request(owner, 'POST', 'projects', 201, { title: '交付', reviewCadenceDays: 7 }))
  const path = 'projects/' + project.ref
  const goal = Goal.parse(await request(owner, 'POST', 'goals', 201, { title: '验收', projectId: project.id }))
  const task = Task.parse(await request(owner, 'POST', 'tasks', 201, { title: '质检', projectId: project.id }))
  await request(owner, 'PATCH', 'tasks/' + task.ref, 200, { version: 1, status: 'done' })
  await request(owner, 'POST', 'tasks', 201, { title: '准备', projectId: project.ref, visibility: 'private' })
  expect(await request(manager, 'GET', path)).toMatchObject({ tasks: { done: 1, total: 1 } })
  expect(await request(owner, 'GET', path)).toMatchObject({ tasks: { done: 1, total: 2 } })
  advance(9 * 3600000)
  const reviews = path + '/reviews'
  const key = randomUUID()
  const post = () => request(owner, 'POST', reviews, 201, { conclusion: '验收通过' }, key)
  const [a, b] = await Promise.all([post(), post()])
  expect(a).toEqual(b)
  expect(a).toMatchObject({ nextReview: '2026-12-31', person: { id: owner } })
  expect(await request(owner, 'GET', path)).toMatchObject({ nextReview: '2026-12-31', version: 2 })
  advance(1)
  const last = await request(manager, 'POST', reviews, 201, { conclusion: '终止复盘', nextReview: null })
  expect(ReviewList.parse(await request(owner, 'GET', reviews)).items).toEqual([last, a])
  expect(await request(owner, 'GET', path)).toMatchObject({ nextReview: null, version: 3 })
  await request(owner, 'DELETE', path + '?version=2', 409)
  await request(owner, 'DELETE', path + '?version=3', 204)
  await request(owner, 'GET', path, 404)
  await request(owner, 'GET', reviews, 404)
  expect(await request(owner, 'GET', 'goals/' + goal.id)).toMatchObject({ project: null, version: 2, visibility: 'managers' })
  expect(await request(owner, 'GET', 'tasks/' + task.id)).toMatchObject({ project: null, version: 3, visibility: 'managers' })
})

it('commits one project on retry and returns the winning version for competing edits', async () => {
  const { owner } = await seed()
  const key = randomUUID()
  const post = () => request(owner, 'POST', 'projects', 201, { title: '立项' }, key)
  const [a, b] = await Promise.all([post(), post()])
  expect(a).toEqual(b)
  expect(ProjectList.parse(await request(owner, 'GET', 'projects')).items).toEqual([a])
  const edits = await Promise.all(['甲', '乙'].map(title => app.inject({
    method: 'PATCH', url: '/api/projects/' + Project.parse(a).ref, headers: { origin }, cookies: { [session]: owner },
    payload: { title, version: 1 },
  })))
  expect(edits.map(e => e.statusCode).sort()).toEqual([200, 409])
  const current = Project.parse(edits.find(e => e.statusCode === 200)!.json())
  expect(current.version).toBe(2)
  expect(ApiError.parse(edits.find(e => e.statusCode === 409)!.json()).error.current).toEqual(current)
})
