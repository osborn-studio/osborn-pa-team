import { Goal, GoalDetail, Project, Task } from '@ospa/contract'
import { expect, it } from 'vitest'
import { stamp, times } from './fake-feishu.js'
import { advance, app, lines, now, origin } from './harness.js'
import { setup, sql } from './sync-fixture.js'
import { request } from './viewers.js'

it('shares one in-flight create and leaves a new sync request for the following round', async () => {
  const { owner, round, create, fake, connection } = await setup()
  await create()
  let overlap: Promise<void> | undefined
  fake.before = async ({ action }) => {
    if (action !== 'create') return
    overlap = round()
    await request(owner, 'POST', 'calendar/sync', 204)
  }
  const first = round()
  await first
  expect(overlap).toBe(first)
  expect(await connection()).toMatchObject({ requested_at: now(), failures: 0 })
  advance(1000)
  await round()
  expect(await connection()).toMatchObject({ requested_at: null, last_sync_at: now(), failures: 0 })
  expect(fake.writes.map(w => w.action)).toEqual(['create'])
})

it('lets an assignee complete and reopen project work without changing the linked event', async () => {
  const { owner, lead, member, colleague, outsider, create, round, fake, list } = await setup()
  const project = Project.parse(await request(lead, 'POST', 'projects', 201, {
    title: '交付', memberIds: [owner, member],
  }))
  const goal = Goal.parse(await request(lead, 'POST', 'goals', 201, { title: '验收', projectId: project.ref }))
  const task = Task.parse(await request(lead, 'POST', 'tasks', 201, {
    title: '联调', projectId: project.ref, goalId: goal.id, assigneeId: owner,
  }))
  const block = await create({ taskId: task.ref, goalId: goal.ref })
  await round()
  const path = 'tasks/' + task.id
  const complete = { version: 1, status: 'done' }
  const anonymous = await app.inject({ method: 'PATCH', url: '/api/' + path, headers: { origin }, payload: complete })
  expect(anonymous.statusCode).toBe(401)
  await request(member, 'PATCH', path, 403, complete)
  for (const viewer of [colleague, outsider]) {
    await request(viewer, 'PATCH', path, 404, complete)
    await request(viewer, 'GET', 'tasks?project=' + project.id + '&goal=' + goal.id, 404)
    expect(await request(viewer, 'GET', 'activity?record=' + task.id)).toMatchObject({ items: [] })
  }
  const done = Task.parse(await request(owner, 'PATCH', path, 200, complete))
  expect(Date.parse(done.doneAt!)).toBe(+now())
  expect(await request(member, 'GET', 'projects/' + project.id)).toMatchObject({ tasks: { done: 1, total: 1 } })
  await request(owner, 'PATCH', path, 409, complete)
  advance(1000)
  const reopened = Task.parse(await request(owner, 'PATCH', path, 200, { version: done.version, status: 'todo' }))
  expect(reopened).toMatchObject({ version: 3, doneAt: null, status: 'todo', project: { id: project.id },
    goal: { id: goal.id }, creator: { id: lead }, assignee: { id: owner } })
  expect(await request(owner, 'GET', 'tasks?project=' + project.id + '&goal=' + goal.ref))
    .toMatchObject({ items: [reopened] })
  const detail = GoalDetail.parse(await request(member, 'GET', 'goals/' + goal.id))
  expect(detail.tasks).toMatchObject([{ id: task.id, status: 'todo', canEdit: false }])
  expect(await request(member, 'GET', 'projects/' + project.id)).toMatchObject({ tasks: { done: 0, total: 1 } })
  await round()
  expect(await list()).toMatchObject([{ id: block.id, task: { id: task.id }, goal: { id: goal.id },
    version: 1, status: 'planned', sync: 'synced' }])
  expect(fake.writes.map(w => w.action)).toEqual(['create'])
})

it('reconciles a missed remote edit once after reconnecting without rewriting the task', async () => {
  const { owner, round, fake, create, remote, list, connect } = await setup()
  const task = Task.parse(await request(owner, 'POST', 'tasks', 201, { title: '复核' }))
  const block = await create({ taskId: task.id })
  await round()
  const id = remote().event_id
  await request(owner, 'DELETE', 'calendar', 204)
  await request(owner, 'POST', 'calendar/sync', 403)
  remote().summary = '改期复核'
  const calls = fake.calls.length
  await round()
  expect(fake.calls).toHaveLength(calls)
  expect(await list()).toMatchObject([{ id: block.id, title: task.title, sync: 'none' }])
  await connect()
  await Promise.all([round(), round()])
  await round()
  expect(await list()).toMatchObject([{ id: block.id, task: { id: task.id }, title: '改期复核',
    version: 2, sync: 'synced' }])
  expect(await request(owner, 'GET', 'tasks/' + task.id)).toEqual({ ...task, nextBlockAt: block.start })
  expect(await sql('SELECT block_id, remote_id FROM block_events')).toEqual([{ block_id: block.id, remote_id: id }])
  expect(await sql("SELECT record_id FROM activity WHERE action = 'feishu_update'")).toEqual([{ record_id: block.id }])
  expect(fake.writes.map(w => w.action)).toEqual(['create'])
})

it('keeps a manual retry requested while another block is being pushed', async () => {
  const { owner, create, fake, round, list, connection } = await setup()
  const block = await create()
  fake.fail('create', 400, 193100)
  await round()
  expect(await list()).toMatchObject([{ sync: 'failed' }])

  await create()
  fake.after = async ({ action }) => {
    if (action === 'create') await request(owner, 'POST', 'calendar/sync', 204)
  }
  await round()
  expect((await list()).find(b => b.id === block.id)?.sync).toBe('pending')
  expect(await connection()).toMatchObject({ requested_at: now(), next_run_at: new Date(+now() + 300_000) })
})

it('converges after 50 random edits on both sides and performs no writes on the third round', async () => {
  const { create, edit, fake, list, round, me } = await setup()
  let seed = 1225
  function pick(n: number) {
    seed = seed * 48271 % 2147483647
    return seed % n
  }
  const ids: string[] = []
  for (let i = 0; i < 4; i++) ids.push((await create({ title: '计划' + i })).id)
  const native = fake.add()
  await round()
  expect(fake.events.size).toBe(5)
  const events = ids.map(id => [...fake.events.values()].find(e => e.description?.includes(id))!)
  events.push(native)
  const imported = (await list()).find(b => b.source === 'feishu')!
  ids.push(imported.id)

  // Mix concurrent edits with rounds that establish a new agreed state.
  for (let batch = 0; batch < 10; batch++) {
    const versions = new Map((await list()).map(b => [b.id, b.version!]))
    for (let j = 0; j < 5; j++) {
      advance(1000)
      const index = pick(ids.length)
      const event = events[index]!
      const id = ids[index]!
      const rename = pick(2) === 0
      const title = '安排' + (batch * 5 + j)
      const time = Date.parse(times.start) + pick(200) * 3_600_000
      const start = new Date(time).toISOString()
      const end = new Date(time + 3_600_000).toISOString()
      if (event === native || pick(2) === 0) {
        if (rename) event.summary = title
        else Object.assign(event, { start_time: stamp(start), end_time: stamp(end) })
      } else {
        const block = await edit({ id, version: versions.get(id)! }, rename ? { title } : { start, end })
        versions.set(id, block.version)
      }
    }
    await round()
  }
  await round()
  const blocks = await list()
  expect(await me()).toMatchObject({ failing: false })
  expect(blocks).toHaveLength(ids.length)
  expect(fake.events.size).toBe(ids.length)
  expect(await sql('SELECT * FROM block_events')).toHaveLength(ids.length - 1)
  for (const [index, id] of ids.entries()) {
    const event = events[index]!
    const block = blocks.find(b => b.id === id)!
    expect(block).toMatchObject({ title: event.summary, sync: event === native ? 'none' : 'synced' })
    expect(event.start_time).toEqual(stamp(block.start))
    expect(event.end_time).toEqual(stamp(block.end))
  }

  const writes = fake.writes.length
  const calls = fake.calls.length
  const changes = lines.filter(line => line.includes('sync.changed')).length
  advance(1000)
  await round()
  expect(await me()).toMatchObject({ failing: false })
  expect(fake.calls.slice(calls).filter(c => c.action === 'view').length).toBeGreaterThanOrEqual(2)
  expect(await list()).toEqual(blocks)
  expect(fake.writes).toHaveLength(writes)
  expect(lines.filter(line => line.includes('sync.changed'))).toHaveLength(changes)
}, 20000)
