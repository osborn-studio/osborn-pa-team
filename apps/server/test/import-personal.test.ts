import { randomUUID } from 'node:crypto'
import { ActivityList, BlockList, Goal, GoalList, ImportResult, Me, type ImportPersonal } from '@ospa/contract'
import { expect, it } from 'vitest'
import { createSession } from '../src/session.js'
import { app, db, now, origin, session, signIn } from './harness.js'

const url = '/api/import/personal'
const event = { id: 1, title: '复查', date: '2026-12-24', time_start: '13:00', goal_id: 1 }
const child = { id: '1', text: '资料', parent_goal_id: 'p' }
const parent = { id: 'p', text: '季度计划' }
const empty = { created: 0, updated: 0, unchanged: 0, skipped: 0 }

function client(cookies: Record<string, string>) {
  return {
    async send(payload: ImportPersonal, key = randomUUID()) {
      const res = await app.inject({ method: 'POST', url, cookies, payload, headers: { origin, 'idempotency-key': key } })
      expect(res.statusCode, res.body).toBe(201)
      return ImportResult.parse(res.json())
    },
    async goals() {
      return GoalList.parse((await app.inject({ url: '/api/goals?status=all', cookies })).json()).items
    },
    async events() {
      const url = '/api/blocks?from=2026-12-23&to=2026-12-26'
      return BlockList.parse((await app.inject({ url, cookies })).json()).items
    },
  }
}

it('replays the same key, detects unchanged records with a new key and updates only unedited records', async () => {
  const cookies = await signIn()
  const api = client(cookies)
  const body = { goals: [child, parent], events: [event] }
  const key = randomUUID()
  const first = await api.send(body, key)
  expect(first).toEqual({ goals: { ...empty, created: 2 }, events: { ...empty, created: 1 }, skipped: [] })
  expect(await api.send(body, key)).toEqual(first)
  expect(await api.send(body)).toEqual({ goals: { ...empty, unchanged: 2 }, events: { ...empty, unchanged: 1 }, skipped: [] })
  const goals = await api.goals()
  expect(goals).toHaveLength(2)
  const item = goals.find(g => g.title === child.text)!
  expect(item).toMatchObject({ version: 1, parent: { title: parent.text }, visibility: 'private' })
  const blocks = await api.events()
  expect(blocks).toMatchObject([{ goal: { id: item.id }, version: 1, visibility: 'private', status: 'planned' }])
  const edit = await app.inject({ url: '/api/goals/' + item.ref, method: 'PATCH', cookies, headers: { origin },
    payload: { version: item.version, title: '已在团队版编辑' } })
  expect(Goal.parse(edit.json()).version).toBe(2)
  const next = { goals: [{ ...child, text: '旧版修改', parent_goal_id: null }, { ...parent, text: '年度计划' }],
    events: [{ ...event, done: true, time_end: '14:30' }] }
  expect(await api.send(next)).toMatchObject({
    goals: { ...empty, skipped: 1, updated: 1 }, events: { ...empty, updated: 1 }, skipped: [{ sourceId: '1' }],
  })
  expect((await api.goals()).find(g => g.id === item.id)).toMatchObject({
    title: '已在团队版编辑', version: 2, parent: { title: '年度计划' },
  })
  expect(await api.events()).toMatchObject([{ id: blocks[0]!.id, status: 'done', version: 2 }])
  expect((await api.send(next)).events).toEqual({ ...empty, unchanged: 1 })
  const history = ActivityList.parse((await app.inject({ url: '/api/activity', cookies })).json())
  expect(history.items.flatMap(item => item.changes).every(change => Object.keys(change).length === 1)).toBe(true)
})

it('links later parents and events only within the same owner, preserving the new import version', async () => {
  const manager = client(await signIn())
  const member = client({ [session]: await createSession(db, 'dm', { name: '小李', open_id: 'ou2' }, now()) })
  await member.send({ goals: [parent, { id: 1, text: '同事的资料' }], events: [], visibility: 'managers' })
  await manager.send({ goals: [], events: [event] })
  expect(await manager.events()).toMatchObject([{ goal: null }])
  await manager.send({ goals: [child], events: [] })
  expect(await manager.goals()).toMatchObject([{ parent: null }])
  expect(await manager.events()).toMatchObject([{ goal: { title: child.text }, version: 2 }])
  await manager.send({ goals: [{ ...parent, text: '自己的计划' }], events: [] })
  expect((await manager.goals()).find(g => g.title === child.text)).toMatchObject({ parent: { title: '自己的计划' } })
  expect((await manager.send({ goals: [child], events: [event] })).goals).toEqual({ ...empty, unchanged: 1 })
  const changed = await manager.send({ goals: [{ ...child, text: '新资料', parent_goal_id: null }], events: [] })
  expect(changed.goals).toEqual({ ...empty, updated: 1 })
  expect((await manager.goals()).find(g => g.title === '新资料')!.parent).toBeNull()
  expect((await member.goals()).every(g => g.parent === null)).toBe(true)
})

it('maps priority, long text, status, Shanghai dates and event time zones while reporting bad rows individually', async () => {
  const api = client(await signIn())
  const text = '长'.repeat(10_001)
  const note = '原备注\n<!-- osborn:goal-priority {"importanceManual":86,"urgencyManual":41} -->'
  const body = {
    visibility: 'managers' as const,
    goals: [
      { id: 1, text, note, effective_horizon: 'today', done: true, done_at: '2026-12-22T04:00Z',
        due_at: '2026-12-23T16:30:00Z', updated_at: '2026-12-23T04:00:00Z' },
      { id: 'empty', text: '  ' }, { id: 'bad', text: '日期', target_date: '2026-02-29' },
      { id: 2, text: '归档', archived: true, done: true, effective_horizon: 'unknown', priority_score: 99 },
      { id: 3, text: '取消', status: 'cancelled', target_date: '2026-12-25' },
    ],
    events: [
      { ...event, id: 4, time_start: null }, { ...event, id: 5, time_end: '10:00' },
      { ...event, id: 6, timezone: 'Invalid/Zone' }, { ...event, id: 7, date: '2026-02-29' },
      { ...event, time_start: '13:00:30', timezone: 'UTC' },
      { ...event, id: 8, title: '取消的日程', time_end: '13:30', status: 'cancelled' },
    ],
  }
  const first = await api.send(body)
  expect(first.goals).toEqual({ ...empty, created: 3, skipped: 2 })
  expect(first.events).toEqual({ ...empty, created: 2, skipped: 4 })
  expect(first.skipped.map(s => s.sourceId)).toEqual(['empty', 'bad', 4, 5, 6, 7])
  for (const skip of first.skipped) expect(skip.reason).toMatch(/[\u4e00-\u9fff]/)
  const goals = await api.goals()
  const done = goals.find(g => g.status === 'done')!
  expect(done).toMatchObject({ title: text.slice(0, 200), note: text + '\n\n原备注', visibility: 'managers',
    importance: 86, urgency: 41, bucket: 'today', dueDate: '2026-12-24' })
  expect(Date.parse(done.doneAt!)).toBe(Date.parse('2026-12-22T04:00Z'))
  expect(goals.find(g => g.title === '归档')).toMatchObject({ bucket: 'inbox', status: 'cancelled', importance: 50, urgency: 35 })
  expect(goals.find(g => g.title === '取消')).toMatchObject({ dueDate: '2026-12-25', status: 'cancelled' })
  const [cancelled, planned] = await api.events()
  expect(cancelled).toMatchObject({ status: 'cancelled', visibility: 'managers' })
  expect(Date.parse(cancelled!.start)).toBe(Date.parse('2026-12-24T05:00Z'))
  expect(Date.parse(planned!.start)).toBe(Date.parse('2026-12-24T13:00:30Z'))
  expect(Date.parse(planned!.end) - Date.parse(planned!.start)).toBe(3_600_000)
  expect(await api.send(body)).toMatchObject({ goals: { unchanged: 3 }, events: { unchanged: 2 } })
})

it('never links a transferred goal or overwrites an edited event', async () => {
  const cookies = await signIn()
  const api = client(cookies)
  const other = { [session]: await createSession(db, 'dm', { open_id: 'ou2', name: '小李' }, now()) }
  const member = Me.parse((await app.inject({ url: '/api/me', cookies: other })).json())
  await api.send({ goals: [parent], events: [event], visibility: 'managers' })
  const [goal] = await api.goals()
  const [block] = await api.events()
  const patch = (path: string, payload: object) => app.inject({ url: '/api/' + path, cookies, headers: { origin },
    method: 'PATCH', payload: { version: 1, ...payload } })
  expect((await patch('goals/' + goal!.id, { ownerId: member.id })).statusCode).toBe(200)
  expect((await patch('blocks/' + block!.id, { title: '手动修改' })).statusCode).toBe(200)
  const next = await api.send({ goals: [parent, child], events: [event], visibility: 'managers' })
  expect(next.goals).toEqual({ ...empty, skipped: 1, created: 1 })
  expect(next.events).toEqual({ ...empty, skipped: 1 })
  expect(await api.goals()).toMatchObject([{ title: child.text, parent: null }])
  expect(await api.events()).toMatchObject([{ title: '手动修改', goal: null }])
})

it('limits each collection to 500 and serializes imports with different keys', async () => {
  const cookies = await signIn()
  for (const payload of [{ goals: Array(501).fill(child), events: [] }, { goals: [], events: Array(501).fill(event) }]) {
    const res = await app.inject({ method: 'POST', url, cookies, payload, headers: { origin, 'idempotency-key': randomUUID() } })
    expect(res.statusCode).toBe(400)
  }
  const api = client(cookies)
  const body = { goals: [child], events: [event] }
  const results = await Promise.all([api.send(body), api.send(body)])
  for (const key of ['events', 'goals'] as const) {
    expect(results.map(r => r[key])).toEqual(expect.arrayContaining([{ ...empty, created: 1 }, { ...empty, unchanged: 1 }]))
  }
})

it('can reverse a parent link, counting newly resolved links as updates only for submitted rows', async () => {
  const api = client(await signIn())
  await api.send({ goals: [child], events: [] })
  expect((await api.send({ goals: [parent, child], events: [] })).goals)
    .toEqual({ ...empty, created: 1, updated: 1 })
  const reverse = { goals: [{ ...parent, parent_goal_id: child.id }, { ...child, parent_goal_id: null }], events: [] }
  expect((await api.send(reverse)).goals).toEqual({ ...empty, updated: 2 })
  const goals = await api.goals()
  expect(goals.find(g => g.title === parent.text)?.parent?.title).toBe(child.text)
  expect(goals.find(g => g.title === child.text)?.parent).toBeNull()
  expect((await api.send(reverse)).goals).toEqual({ ...empty, unchanged: 2 })
})

it('keeps valid rows on both sides of a database-incompatible value', async () => {
  const api = client(await signIn())
  const result = await api.send({
    goals: [parent, { id: 9, text: '异常日期', target_date: '0000-01-01' }, { id: 10, text: '异常\0字符' }, child],
    events: [event],
  })
  expect(result.goals).toEqual({ ...empty, created: 2, skipped: 2 })
  expect(result.skipped.map(s => s.sourceId)).toEqual([9, 10])
  expect(await api.events()).toMatchObject([{ goal: { title: child.text } }])
})

it('accepts 500 goals and 500 events together with full-length gateway notes', async () => {
  const api = client(await signIn())
  const note = '文'.repeat(2000)
  const goals = Array.from({ length: 500 }, (_, id) => ({ id, text: '目标' + id, note }))
  const events = goals.map(({ id }) => ({ ...event, id, goal_id: id }))
  const result = await api.send({ goals, events })
  expect(result).toEqual({ goals: { ...empty, created: 500 }, events: { ...empty, created: 500 }, skipped: [] })
}, 60_000)
