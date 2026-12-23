import { randomUUID } from 'node:crypto'
import {
  ActivityList, ApiError, Checkin, CheckinList, Goal, KeyResult, Objective, ObjectiveList, SearchList, Task, Visibility,
} from '@ospa/contract'
import { expect, it } from 'vitest'
import { advance, app, origin, session } from './harness.js'
import { request, seed } from './viewers.js'

const objective = { title: '战略规划', period: '2027Q1' }
const result = { title: '战略落地', metric: 'done' }

it.each(Visibility.options)('applies %s access to objectives, results, check-ins, links and search', async visibility => {
  const { owner, member, manager, colleague, outsider, lead } = await seed()
  await request(owner, 'POST', 'projects', 201, { title: '项目', memberIds: [member] })
  const parent = Objective.parse(await request(owner, 'POST', 'objectives', 201, { ...objective, visibility }))
  const ownerId = visibility === 'private' ? owner : lead
  const kr = KeyResult.parse(await request(owner, 'POST', 'objectives/' + parent.ref + '/key-results', 201, {
    ...result, ownerId,
  }))
  expect(kr.owner.id).toBe(ownerId)
  const path = 'key-results/' + kr.ref.toLowerCase()
  const checkins = path + '/checkins'
  const first = Checkin.parse(await request(owner, 'POST', checkins, 201, { value: 1, note: '更新说明' }))
  const task = Task.parse(await request(owner, 'POST', 'tasks', 201, {
    title: '公开任务', visibility: 'org', keyResultId: kr.id,
  }))
  const alignments = [['对齐目标', parent], ['对齐结果', kr]] as const
  for (const [title, target] of alignments) {
    await request(owner, 'POST', 'objectives', 201, { title, period: '2027', parentId: target.ref.toLowerCase() })
  }
  for (const viewer of [outsider, member, colleague, lead, manager, owner]) {
    const edit = viewer === owner || (viewer === manager && visibility !== 'private')
    const editResult = edit || viewer === ownerId
    const read = editResult || (visibility === 'org' && viewer !== outsider)
    const list = ObjectiveList.parse(await request(viewer, 'GET', 'objectives')).items
    const current = list.find(o => o.id === parent.id)
    expect(!!current).toBe(read)
    if (read) expect(current).toMatchObject({ canEdit: edit, keyResults: [{ id: kr.id, canEdit: editResult }] })
    if (viewer !== outsider) {
      for (const [childTitle, { id, ref, title }] of alignments) {
        expect(list.find(o => o.title === childTitle)?.parent).toEqual(read ? { id, ref, title } : null)
      }
      const linked = Task.parse(await request(viewer, 'GET', 'tasks/' + task.id))
      expect(linked.keyResult).toEqual(read ? { id: kr.id, ref: kr.ref, title: kr.title } : null)
    }
    const search = SearchList.parse(await request(viewer, 'GET', 'search?q=' + encodeURIComponent('战略')))
    expect(search.items.map(item => item.id)).toEqual(read ? [parent.id] : [])
    const history = await request(viewer, 'GET', checkins, read ? 200 : 404)
    if (read) expect(CheckinList.parse(history).items).toContainEqual(first)
    const log = ActivityList.parse(await request(viewer, 'GET', 'activity'))
    expect(JSON.stringify(log)).not.toContain('更新说明')
    for (const id of [parent.id, kr.id, first.id]) {
      const event = log.items.find(item => item.record === id)
      expect(!!event).toBe(read)
      if (event && visibility === 'private') {
        for (const change of event.changes) expect(Object.keys(change)).toEqual(['field'])
      }
    }
    const denied = read ? 403 : 404
    await request(viewer, 'PATCH', 'objectives/' + parent.id, edit ? 200 : denied,
      { version: current?.version ?? 1, note: viewer })
    await request(viewer, 'PATCH', path, editResult ? 200 : denied,
      { version: current?.keyResults[0]?.version ?? 1, unit: '项' })
    await request(viewer, 'POST', checkins, editResult ? 201 : denied, { confidence: 'at_risk' })
  }
}, 20000)

it('rejects private objectives with another owner’s result, including partial updates', async () => {
  const { owner, member } = await seed()
  const other = { ...result, ownerId: member }
  await request(owner, 'POST', 'objectives', 400, { ...objective, visibility: 'private', keyResults: [other] })
  const parent = Objective.parse(await request(owner, 'POST', 'objectives', 201, { ...objective, visibility: 'private' }))
  expect(parent.progress).toBeNull()
  const path = 'objectives/' + parent.id
  await request(owner, 'POST', path + '/key-results', 400, other)
  const kr = KeyResult.parse(await request(owner, 'POST', path + '/key-results', 201, result))
  await request(owner, 'PATCH', 'key-results/' + kr.id, 400, { version: 1, ownerId: member })
  await request(owner, 'PATCH', path, 200, { version: 1, visibility: 'managers' })
  const assigned = KeyResult.parse(await request(owner, 'POST', path + '/key-results', 201, other))
  await request(owner, 'PATCH', path, 400, { version: 2, visibility: 'private' })
  await request(member, 'PATCH', 'key-results/' + kr.id, 403, { version: 1, title: '另一项' })
  const resultPath = 'key-results/' + assigned.ref
  await request(member, 'PATCH', resultPath, 403, { version: 1, ownerId: owner })
  await request(owner, 'PATCH', resultPath, 200, { version: 1, ownerId: owner })
  await request(member, 'GET', resultPath + '/checkins', 404)
  await request(member, 'POST', 'objectives', 404, { ...objective, parentId: parent.id })
})

it('clamps descending numbers and counts direct and goal tasks once, excluding private and cancelled tasks', async () => {
  const { owner } = await seed()
  const numeric = { title: '投诉量', metric: 'number', startValue: 20, targetValue: 10, currentValue: 15 }
  const parent = Objective.parse(await request(owner, 'POST', 'objectives', 201, {
    ...objective, keyResults: [numeric, result, { title: '执行', metric: 'tasks' }],
  }))
  expect(parent.visibility).toBe('org')
  expect(parent.progress).toBeCloseTo(0.5 / 3)
  const path = (metric: string) => 'key-results/' + parent.keyResults.find(k => k.metric === metric)!.ref
  await request(owner, 'PATCH', path('number'), 400, { version: 1, targetValue: 20 })
  await request(owner, 'POST', path('tasks') + '/checkins', 400, { value: 1 })
  await request(owner, 'POST', path('done') + '/checkins', 201, { value: 1 })
  const checks = path('number') + '/checkins'
  await request(owner, 'POST', checks, 201, { value: 25 })
  const current = async () => ObjectiveList.parse(await request(owner, 'GET',
    'objectives?period=2027Q1&status=active&owner=' + owner)).items[0]!
  expect((await current()).keyResults.find(k => k.metric === 'number')?.progress).toBe(0)
  advance(1000)
  const last = Checkin.parse(await request(owner, 'POST', checks, 201, { value: 5, confidence: 'off_track' }))
  expect(CheckinList.parse(await request(owner, 'GET', checks + '?limit=1')).items).toEqual([last])
  const keyResultId = parent.keyResults.find(k => k.metric === 'tasks')!.ref
  const goal = Goal.parse(await request(owner, 'POST', 'goals', 201, { title: '执行目标', keyResultId }))
  const goalId = goal.id
  for (const fields of [{ goalId }, { keyResultId }, { goalId, keyResultId }, { keyResultId, visibility: 'private' }]) {
    const task = Task.parse(await request(owner, 'POST', 'tasks', 201, { title: '执行任务', ...fields }))
    if (fields.goalId) await request(owner, 'PATCH', 'tasks/' + task.id, 200, { version: 1, status: 'done' })
  }
  const task = Task.parse(await request(owner, 'POST', 'tasks', 201, { title: '放弃', goalId }))
  await request(owner, 'PATCH', 'tasks/' + task.ref, 200, { version: 1, status: 'cancelled' })
  const updated = await current()
  expect(updated.keyResults.find(k => k.metric === 'tasks')).toMatchObject({ tasks: { done: 2, total: 3 }, progress: 2 / 3 })
  expect(updated.keyResults.find(k => k.metric === 'number')).toMatchObject({
    currentValue: 5, progress: 1, confidence: 'off_track', lastCheckinAt: last.createdAt,
  })
  expect(updated.progress).toBeCloseTo((1 + 1 + 2 / 3) / 3)
})

it.each(['objective', 'keyResult'])('prevents alignment cycles and detaches links on %s deletion', async type => {
  const { owner } = await seed()
  const create = async (parentId?: string) => Objective.parse(await request(owner, 'POST', 'objectives', 201,
    { ...objective, keyResults: [result], parentId }))
  const root = await create()
  const kr = root.keyResults[0]!
  const child = await create(kr.id)
  const aligned = await create(root.ref.toLowerCase())
  expect(child.parent?.id).toBe(kr.id)
  expect(aligned.parent?.id).toBe(root.id)
  for (const parentId of [root.ref, kr.id, child.keyResults[0]!.ref, aligned.id]) {
    await request(owner, 'PATCH', 'objectives/' + root.id, 400, { version: 1, parentId })
  }
  const goal = Goal.parse(await request(owner, 'POST', 'goals', 201, { title: '目标', keyResultId: kr.ref }))
  const task = Task.parse(await request(owner, 'POST', 'tasks', 201, { title: '任务', keyResultId: kr.id }))
  const path = type === 'objective' ? 'objectives/' + root.ref : 'key-results/' + kr.id
  await request(owner, 'DELETE', path + '?version=1', 204)
  await request(owner, 'GET', 'key-results/' + kr.ref + '/checkins', 404)
  const list = ObjectiveList.parse(await request(owner, 'GET', 'objectives')).items
  expect(list.find(o => o.id === child.id)).toMatchObject({ version: 2, parent: null })
  if (type === 'objective') {
    expect(list.find(o => o.id === root.id)).toBeUndefined()
    expect(list.find(o => o.id === aligned.id)).toMatchObject({ version: 2, parent: null })
  } else expect(list.find(o => o.id === root.id)).toMatchObject({ keyResults: [], progress: null })
  expect(await request(owner, 'GET', 'goals/' + goal.ref)).toMatchObject({ version: 2, keyResult: null })
  expect(await request(owner, 'GET', 'tasks/' + task.ref)).toMatchObject({ version: 2, keyResult: null })
})

it('serializes retries and concurrent edits to objectives, results and check-ins', async () => {
  const { owner } = await seed()
  async function duplicate(path: string, payload: Record<string, unknown>) {
    const key = randomUUID()
    const send = () => request(owner, 'POST', path, 201, payload, key)
    const [created, replay] = await Promise.all([send(), send()])
    expect(replay).toEqual(created)
    return created
  }
  const parent = Objective.parse(await duplicate('objectives', objective))
  const kr = KeyResult.parse(await duplicate('objectives/' + parent.ref + '/key-results', result))
  const checks = 'key-results/' + kr.ref + '/checkins'
  const checkin = Checkin.parse(await duplicate(checks, { value: 1 }))
  expect(CheckinList.parse(await request(owner, 'GET', checks)).items).toEqual([checkin])
  const list = ObjectiveList.parse(await request(owner, 'GET', 'objectives'))
  expect(list.items).toMatchObject([{ id: parent.id, keyResults: [{ id: kr.id, version: 2 }] }])
  const records = [['objectives/' + parent.id, 1, Objective], ['key-results/' + kr.id, 2, KeyResult]] as const
  for (const [path, version, schema] of records) {
    const edits = await Promise.all(['初稿', '二稿'].map(title => app.inject({
      method: 'PATCH', url: '/api/' + path, cookies: { [session]: owner }, headers: { origin }, payload: { version, title },
    })))
    expect(edits.map(r => r.statusCode).sort()).toEqual([200, 409])
    const current = schema.parse(edits.find(r => r.statusCode === 200)!.json())
    expect(current.version).toBe(version + 1)
    const conflict = ApiError.parse(edits.find(r => r.statusCode === 409)!.json())
    expect(conflict.error).toMatchObject({ code: 'conflict', current })
  }
})
