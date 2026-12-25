import { Goal, Task } from '@ospa/contract'
import { expect, it } from 'vitest'
import { stamp, times } from './fake-feishu.js'
import { lines, origin } from './harness.js'
import { setup, sql } from './sync-fixture.js'
import { request } from './viewers.js'

it('sends only the intended details, hides non-org titles and leaves old blocks alone', async () => {
  const { fake, round, create, edit, owner } = await setup()
  const a = await create({ title: '个人秘密', visibility: 'private' })
  await create({ title: '内部', visibility: 'managers' })
  const c = await create({ title: '公开', visibility: 'org' })
  await edit(c, { status: 'done' })
  await create()
  await create({ start: '2025-12-10T00:00Z', end: '2025-12-10T01:00Z' })
  await round()
  expect(fake.writes).toHaveLength(4)
  const bodies = fake.writes.map(w => w.body)
  expect(bodies.find(b => b.summary === '个人秘密')).toEqual({
    summary: '个人秘密', start_time: stamp(times.start), end_time: stamp(times.end),
    visibility: 'private', free_busy_status: 'busy', need_notification: false,
    description: '来自 Osborn PA 团队版\n' + origin + '/?block=' + a.id + '#cal', vchat: { vc_type: 'no_meeting' },
  })
  expect(bodies).toEqual(expect.arrayContaining([
    expect.objectContaining({ summary: '内部', visibility: 'private' }),
    expect.objectContaining({ summary: '公开', visibility: 'default' }),
    expect.objectContaining({ summary: '时间块', visibility: 'private' }),
  ]))
  expect(lines.join('')).not.toContain('个人秘密')
  expect(await sql("SELECT * FROM blocks WHERE owner_id=$1 AND sync='pending'", [owner])).toEqual([])
  await round()
  expect(fake.writes).toHaveLength(4)
})

it('merges independent changes, saves the losing title as owner, and patches just the changed pair', async () => {
  const { round, create, remote, edit, list, owner, fake } = await setup()
  const b = await create({ title: '原', visibility: 'org' })
  await round()
  await edit(b, { title: '应用', end: '2026-12-24T04:00Z' })
  Object.assign(remote(), { summary: '飞书', description: '手写' })
  await round()
  expect(await list()).toMatchObject([{ title: '飞书', version: 3, sync: 'synced' }])
  expect(remote().description).toBe('手写')
  expect(fake.writes[1]!.body).toEqual({ start_time: stamp(times.start),
    end_time: stamp('2026-12-24T04:00Z'), need_notification: false })
  expect(await sql("SELECT actor_id, changes FROM activity WHERE action='feishu_update'")).toEqual([
    { actor_id: owner, changes: [{ field: 'title', old: '应用', new: '飞书' }] },
  ])
  await edit({ ...b, version: 3 }, { title: '新标题', end: '2026-12-24T05:00Z' })
  remote().end_time = stamp('2026-12-26T00:00Z')
  await round()
  expect(fake.writes[2]!.body).toEqual({ summary: '新标题', need_notification: false })
  expect(Date.parse((await list())[0]!.end)).toBe(Date.parse('2026-12-26T00:00Z'))
  await round()
  expect(fake.writes).toHaveLength(3)
})

it('pulls all-day times and private changes with no title in activity, then accepts new local times', async () => {
  const { round, create, remote, edit, list } = await setup()
  const b = await create({ title: '保密', visibility: 'private' })
  await round()
  Object.assign(remote(), { summary: '隐私', start_time: { date: '2026-12-24' }, end_time: { date: '2026-12-26' } })
  await round()
  expect(await list()).toMatchObject([{ title: '隐私', allDay: true, version: 2 }])
  expect(JSON.stringify(await sql('SELECT * FROM activity'))).not.toMatch(/保密|隐私/)
  const updated = await edit({ ...b, version: 2 }, { status: 'done' })
  expect((await edit(updated, times)).allDay).toBe(false)
  await round()
  expect(remote().start_time).toEqual(stamp(times.start))
})

it('cancels planned events, leaves done and related records intact and creates a fresh link on edit', async () => {
  const { fake, round, create, edit, list, owner } = await setup()
  const goal = Goal.parse(await request(owner, 'POST', 'goals', 201, { title: '目标' }))
  const task = Task.parse(await request(owner, 'POST', 'tasks', 201, { title: '任务', goalId: goal.id }))
  const b = await create({ goalId: goal.id, taskId: task.id })
  const done = await create({ goalId: goal.id })
  await edit(done, { status: 'done' })
  await round()
  expect([...fake.events.values()].map(e => e.summary).sort()).toEqual(['任务', '目标'])
  for (const event of fake.events.values()) {
    if (event.summary === '目标') event.status = 'cancelled'
    else fake.events.delete(event.event_id)
  }
  await round()
  expect(await list()).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: b.id, status: 'cancelled', version: 2 }),
    expect.objectContaining({ id: done.id, status: 'done', version: 2 }),
  ]))
  expect(await sql('SELECT * FROM block_events')).toHaveLength(0)
  expect(await sql("SELECT * FROM activity WHERE action='feishu_cancel'")).toHaveLength(1)
  expect(await sql('SELECT version FROM tasks UNION ALL SELECT version FROM goals')).toEqual([{ version: 1 }, { version: 1 }])
  await edit({ ...b, version: 2 }, { status: 'planned' })
  await round()
  expect(fake.keys.size).toBe(3)
})

it('turns our block into its own occurrence when made repeating and imports the remaining instances', async () => {
  const { fake, round, create, remote, list, owner } = await setup()
  const b = await create()
  await round()
  const [first] = fake.repeat(remote(), 3)
  await round()
  expect(await list()).toHaveLength(3)
  expect((await list())[0]).toMatchObject({ id: b.id, canEdit: false, source: 'feishu' })
  expect(await sql('SELECT * FROM block_events')).toHaveLength(0)
  fake.events.delete(first!.event_id)
  await round()
  expect(await list()).toHaveLength(2)
  await request(owner, 'DELETE', 'calendar', 204)
  expect(await list()).toEqual([])
})

it.each(['delete', 'cancel', 'invited'])('handles %s even if Feishu was edited too', async mode => {
  const { fake, create, round, remote, owner, edit, list } = await setup()
  const b = await create()
  await round()
  remote().summary = '远端'
  remote().attendees = [{ user_id: 'owner' }, { type: 'resource' }, { user_id: 'former', rsvp_status: 'removed' }]
  if (mode === 'invited') remote().attendees!.push({ user_id: 'other' })
  if (mode === 'delete') await request(owner, 'DELETE', 'blocks/' + b.id + '?version=1', 204)
  else await edit(b, { status: 'cancelled' })
  await round()
  expect(await sql('SELECT * FROM block_events')).toHaveLength(0)
  if (mode === 'invited') {
    expect(fake.events.size).toBe(1)
    expect(await list()).toContainEqual(expect.objectContaining({ title: '远端', source: 'feishu' }))
  } else {
    expect(fake.events.size).toBe(0)
    expect(fake.writes.at(-1)!.url.searchParams.get('need_notification')).toBe('false')
  }
  expect(await sql("SELECT * FROM activity WHERE action='feishu_update'")).toEqual([])
})

it('keeps pending when another person renames the inherited title during export', async () => {
  const { fake, manager, create, round, list, remote } = await setup()
  const goal = Goal.parse(await request(manager, 'POST', 'goals', 201, { title: '原计划', visibility: 'org' }))
  await create({ goalId: goal.id })
  fake.after = async call => {
    if (call.action === 'create') {
      await request(manager, 'PATCH', 'goals/' + goal.id, 200, { version: goal.version, title: '新计划' })
    }
  }
  await round()
  expect(await list()).toMatchObject([{ version: 1, sync: 'pending' }])
  expect(remote().summary).toBe('原计划')
  await round()
  expect(remote().summary).toBe('新计划')
  expect(await list()).toMatchObject([{ version: 1, sync: 'synced' }])
})

it('uses the original occurrence id even after moving that occurrence and reordering the view', async () => {
  const { fake, round, create, remote } = await setup()
  const b = await create()
  await round()
  const [own] = fake.repeat(remote(), 2)
  fake.events.delete(own!.event_id)
  fake.add({ ...own, start_time: stamp('2026-12-29T08:00Z'), end_time: stamp('2026-12-29T09:00Z') })
  await round()
  expect(await sql('SELECT remote_id FROM blocks WHERE id = $1', [b.id])).toEqual([{ remote_id: own!.event_id }])
})

it('does not delete an invited event when cancellation arrives after its out-of-window read', async () => {
  const { create, fake, round, edit } = await setup()
  const early = await create({ title: '开头' })
  const late = await create({ title: '结尾' })
  await round()
  const [first, second] = [early, late].sort((a, b) => a.id.localeCompare(b.id))
  const event = [...fake.events.values()].find(e => e.description?.includes(second!.id))!
  event.attendees = [{ user_id: 'guest' }]
  const update = { title: '新' }
  await edit(first!, update)
  const pending = await edit(second!, update)
  Object.assign(event, { start_time: stamp('2028-01-02T02:00Z'), end_time: stamp('2028-01-02T03:00Z') })
  fake.after = async call => {
    if (call.action === 'patch') await edit({ ...pending, version: pending.version + 1 }, { status: 'cancelled' })
  }
  await round()
  expect(fake.events.has(event.event_id)).toBe(true)
  expect(fake.writes.some(w => w.action === 'remove')).toBe(false)
})
