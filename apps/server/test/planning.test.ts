import { randomUUID } from 'node:crypto'
import { ActivityList, ApiError, BlockList, BlockWrite, Goal, GoalDetail, GoalList, Task, TaskList } from '@ospa/contract'
import { expect, it } from 'vitest'
import { advance, app, now, origin, signIn } from './harness.js'

async function client() {
  const cookies = await signIn()
  return async (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, payload?: object,
    code = method === 'POST' ? 201 : method === 'DELETE' ? 204 : 200) => {
    const response = await app.inject({ url: '/api/' + path, cookies, method, payload,
      headers: { origin, 'idempotency-key': randomUUID() } })
    expect(response.statusCode, method + ' ' + path + ' ' + response.body).toBe(code)
    const result: unknown = response.body ? response.json() : undefined
    if (code >= 400) ApiError.parse(result)
    return result
  }
}

const times = { start: '2026-12-24T00:00:00+08:00', end: '2026-12-24T01:00:00+08:00' }

it('returns readable counts and detail, then detaches live children without deleting them', async () => {
  const send = await client()
  const first = Goal.parse(await send('POST', 'goals', { title: '季度目标', note: '备忘' }))
  const child = Goal.parse(await send('POST', 'goals', { title: '分解目标', parentId: first.ref }))
  const task = Task.parse(await send('POST', 'tasks', { title: '实施', goalId: first.ref }))
  const sub = Task.parse(await send('POST', 'tasks', { title: '准备', parentId: task.id }))
  const block = BlockWrite.parse(await send('POST', 'blocks', { ...times, goalId: first.id, taskId: task.ref }))
  expect(block.title).toBe(task.title)
  const done = Task.parse(await send('PATCH', 'tasks/' + task.ref, { version: 1, status: 'done' }))
  expect(Date.parse(done.doneAt!)).toBe(now().getTime())
  expect(done.subtasks).toEqual({ done: 0, total: 1 })
  expect(Date.parse(done.nextBlockAt!)).toBe(Date.parse(times.start))
  const list = GoalList.parse(await send('GET', 'goals'))
  expect(list.items.find(g => g.id === first.id)?.tasks).toEqual({ done: 1, total: 1 })
  const detail = GoalDetail.parse(await send('GET', 'goals/' + first.ref))
  expect(detail.children).toEqual([child])
  expect(detail.tasks).toEqual([done])
  expect(detail.blocks.map(b => b.id)).toEqual([block.id])

  await send('DELETE', 'goals/' + first.ref, undefined, 400)
  await send('DELETE', 'goals/' + first.ref + '?version=1')
  await send('GET', 'goals/' + first.id, undefined, 404)
  expect(await send('GET', 'goals/' + child.id)).toMatchObject({ version: 2, parent: null })
  expect(await send('GET', 'tasks/' + task.ref)).toMatchObject({ version: 3, goal: null })
  await send('DELETE', 'tasks/' + task.ref + '?version=2', undefined, 409)
  await send('DELETE', 'tasks/' + task.ref + '?version=3')
  expect(await send('GET', 'tasks/' + sub.id)).toMatchObject({ version: 2, parent: null })
  const path = 'blocks?from=2026-12-24&to=2026-12-24'
  expect(BlockList.parse(await send('GET', path)).items).toMatchObject([
    { id: block.id, title: null, task: null, goal: null, version: 3 },
  ])
  await send('DELETE', 'blocks/' + block.id + '?version=3')
  expect(BlockList.parse(await send('GET', path)).items).toEqual([])
})

it('rejects cycles and reparenting that would push a descendant past depth three', async () => {
  const send = await client()
  for (const type of ['tasks', 'goals']) {
    const create = async (title: string, parentId?: string) => {
      const data = await send('POST', type, { title, parentId, visibility: 'org' })
      return type === 'tasks' ? Task.parse(data) : Goal.parse(data)
    }
    const root = await create('一级')
    const second = await create('二级', root.ref)
    const third = await create('三级', second.ref)
    await send('PATCH', type + '/' + root.id, { version: 1, parentId: third.id }, 400)
    if (type === 'tasks') {
      await send('POST', type, { title: '四级', parentId: third.id }, 400)
      const other = await create('另一棵树')
      await send('PATCH', type + '/' + root.id, { version: 1, parentId: other.id }, 400)
      expect(await send('PATCH', type + '/' + second.ref, { version: 1, parentId: other.id }))
        .toMatchObject({ parent: { id: other.id } })
    }
  }
})

it('filters Shanghai dates, paginates lists and excludes notes from the change history', async () => {
  const send = await client()
  const goal = Goal.parse(await send('POST', 'goals', { title: '甲', bucket: 'today', note: '私密文字' }))
  expect(goal).toMatchObject({ importance: 50, urgency: 35, visibility: 'managers' })
  for (const dueDate of ['2026-12-22', '2026-12-23', '2026-12-27', '2026-12-28']) {
    advance(1)
    await send('POST', 'tasks', { title: dueDate, dueDate, goalId: goal.ref.toLowerCase() })
  }
  for (const [due, count] of [['overdue', 1], ['today', 1], ['week', 3]]) {
    const data = TaskList.parse(await send('GET', 'tasks?due=' + due + '&goal=' + goal.ref))
    expect(data.items).toHaveLength(Number(count))
  }
  const a = TaskList.parse(await send('GET', 'tasks?limit=2'))
  const b = TaskList.parse(await send('GET', 'tasks?limit=2&cursor=' + a.nextCursor))
  expect(b.nextCursor).toBeNull()
  expect(new Set([...a.items, ...b.items].map(t => t.id)).size).toBe(4)
  for (const path of ['tasks?cursor=-2', 'goals?limit=201', 'goals?bucket=bad', 'members?unknown=1']) {
    await send('GET', path, undefined, 400)
  }
  const changed = Goal.parse(await send('PATCH', 'goals/' + goal.id, { version: 1, note: '修改文字', status: 'done' }))
  expect(changed.doneAt).toBeTruthy()
  expect(GoalList.parse(await send('GET', 'goals')).items).toEqual([])
  expect(GoalList.parse(await send('GET', 'goals?status=done&bucket=today')).items).toEqual([changed])
  const history = ActivityList.parse(await send('GET', 'activity?record=' + goal.id))
  expect(history.items[0]?.changes).toContainEqual({ field: 'note' })
  expect(JSON.stringify(history)).not.toContain('文字')
  expect(await send('PATCH', 'goals/' + goal.ref, { version: 2, status: 'open' })).toMatchObject({ doneAt: null })
})

it('uses half-open time ranges, includes overlaps and validates merged block times', async () => {
  const send = await client()
  const first = BlockWrite.parse(await send('POST', 'blocks', times))
  const overlap = BlockWrite.parse(await send('POST', 'blocks', { ...times, start: '2026-12-23T23:30:00+08:00' }))
  expect(overlap.overlaps.map(b => b.id)).toEqual([first.id])
  const next = BlockWrite.parse(await send('POST', 'blocks', { start: times.end, end: '2026-12-24T02:00:00+08:00' }))
  expect(next.overlaps).toEqual([])
  const path = 'blocks/' + first.id
  await send('PATCH', path, { version: 1, start: times.end }, 400)
  await send('PATCH', path, { version: 1, end: '2026-12-25T00:00:01+08:00' }, 400)
  await send('PATCH', path, { version: 1, end: '2026-12-25T00:00:00+08:00' })
  await send('PATCH', path, { version: 1, status: 'done' }, 409)
  const prior = BlockList.parse(await send('GET', 'blocks?from=2026-12-23&to=2026-12-23'))
  expect(prior.items.map(b => b.id)).toEqual([overlap.id])
  await send('GET', 'blocks?from=2026-12-23&to=2027-03-01', undefined, 400)
})
