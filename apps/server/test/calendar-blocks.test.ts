import { BlockList, BlockWrite, Goal, Task, Team, Today } from '@ospa/contract'
import { expect, it } from 'vitest'
import { save } from '../src/records.js'
import { advance, config, db, now } from './harness.js'
import { request, seed } from './viewers.js'

const day = 'from=2026-12-23&to=2026-12-23'
const times = { start: '2026-12-23T09:00:00+08:00', end: '2026-12-23T10:00:00+08:00' }

function company(sql: string, params: unknown[] = []) {
  return db.tx(async tx => {
    await tx.query("SELECT set_config('app.org', 'dm', true)")
    return (await tx.query(sql, params)).rows
  })
}

async function connected() {
  const users = await seed()
  await company(`INSERT INTO calendar_connections (org, user_id, can_write, next_run_at)
    VALUES ('dm', $1, true, $3), ('dm', $2, false, $3)`, [users.owner, users.member, now()])
  return users
}

async function resetQueue() {
  await company("UPDATE blocks SET sync = 'synced' WHERE sync = 'pending'")
  await company('UPDATE calendar_connections SET requested_at = NULL')
}

it.each(['expired', 'missing'])('leaves the queue untouched when manual sync finds the connection %s', async status => {
  const { owner } = await connected()
  await request(owner, 'POST', 'blocks', 201, times)
  await company("UPDATE blocks SET sync = 'failed' WHERE owner_id = $1", [owner])
  if (status === 'expired') {
    await company("UPDATE calendar_connections SET status = 'expired' WHERE user_id = $1", [owner])
  } else {
    await company('DELETE FROM calendar_connections WHERE user_id = $1', [owner])
  }
  const connection = () => company('SELECT * FROM calendar_connections WHERE user_id = $1', [owner])
  const blocks = () => company('SELECT * FROM blocks WHERE owner_id = $1', [owner])
  const before = await connection()
  const failed = await blocks()
  advance(60_000)
  expect(await request(owner, 'POST', 'calendar/sync', 403)).toEqual({
    error: { code: 'forbidden', message: '请先连接飞书日历或重新授权。' },
  })
  expect(await connection()).toEqual(before)
  expect(await blocks()).toEqual(failed)
})

it('queues writes, cancellations, deletions and personal imports only for writable connections', async () => {
  const { owner, member, colleague } = await connected()
  for (const user of [member, colleague]) {
    expect(await request(user, 'POST', 'blocks', 201, times)).toMatchObject({ sync: 'none' })
  }
  const block = BlockWrite.parse(await request(owner, 'POST', 'blocks', 201, times))
  expect(block).toMatchObject({ sync: 'pending', version: 1, allDay: false, url: null, canEdit: true })
  const first = now()
  advance(300)
  await request(owner, 'POST', 'import/personal', 201, {
    goals: [], events: [{ id: 1, title: '复查', date: '2026-12-23', time_start: '13:00' }],
  })
  expect(await company('SELECT sync FROM blocks WHERE owner_id = $1', [owner]))
    .toEqual([{ sync: 'pending' }, { sync: 'pending' }])
  const requested = () => company('SELECT user_id, requested_at FROM calendar_connections WHERE requested_at IS NOT NULL')
  expect(await requested()).toEqual([{ user_id: owner, requested_at: first }])
  await resetQueue()
  const path = 'blocks/' + block.id
  expect(await request(owner, 'PATCH', path, 200, { version: 1, status: 'cancelled' }))
    .toMatchObject({ version: 2, sync: 'pending' })
  expect(await requested()).toEqual([{ user_id: owner, requested_at: now() }])
  await resetQueue()
  await request(owner, 'DELETE', path + '?version=2', 204)
  expect(await company('SELECT sync, version FROM blocks WHERE id = $1', [block.id]))
    .toEqual([{ sync: 'pending', version: 3 }])
  expect(await requested()).toEqual([{ user_id: owner, requested_at: now() }])
})

it.each(['goal', 'task'])('queues only untitled blocks when another user renames a %s', async type => {
  const { owner, manager, member } = await connected()
  const data = await request(manager, 'POST', type + 's', 201, { title: '原计划', visibility: 'org' })
  const parent = (type === 'goal' ? Goal : Task).parse(data)
  const fields = { ...times, [type + 'Id']: parent.id, visibility: 'private' }
  const linked = BlockWrite.parse(await request(owner, 'POST', 'blocks', 201, fields))
  await request(owner, 'POST', 'blocks', 201, { ...fields, title: '自己的安排' })
  await request(member, 'POST', 'blocks', 201, fields)
  await resetQueue()
  await request(manager, 'PATCH', type + 's/' + parent.id, 200, { version: 1, title: '新计划' })
  expect(await company("SELECT id, version FROM blocks WHERE sync = 'pending'")).toEqual([{ id: linked.id, version: 1 }])
  expect(await company('SELECT user_id FROM calendar_connections WHERE requested_at IS NOT NULL'))
    .toEqual([{ user_id: owner }])
  await resetQueue()
  await request(manager, 'DELETE', type + 's/' + parent.id + '?version=2', 204)
  expect(await company("SELECT id FROM blocks WHERE sync = 'pending'")).toEqual([{ id: linked.id }])
})

it('limits Feishu pulls to the owner’s company, hides private changes and avoids another push', async () => {
  const { owner, outsider } = await connected()
  const fields = { title: '私事', visibility: 'private' }
  const { id } = BlockWrite.parse(await request(owner, 'POST', 'blocks', 201, { ...times, ...fields }))
  await resetQueue()
  await db.tx(async tx => {
    await tx.query("SELECT set_config('app.org', 'other', true)")
    await tx.query(`INSERT INTO blocks (org, owner_id, id, start_at, end_at)
      VALUES ('other',$1,$2,$3,$4)`, [outsider, id, times.start, times.end])
    await tx.query("SELECT set_config('app.org', 'dm', true)")
    const user = { id: owner, role: 'member' as const, org: config.orgs.get('dm')!,
      name: '小张', avatar_url: null, open_id: 'owner', token_id: null, app: null }
    await save({ tx, user, now: now() }, 'block', { title: '休假' }, { id, ...fields }, { action: 'feishu_update' })
    await tx.query("SELECT set_config('app.org', 'other', true)")
    expect((await tx.query("SELECT title FROM blocks WHERE org = 'other'")).rows).toEqual([{ title: null }])
  })
  expect(await company("SELECT actor_id, changes FROM activity WHERE action = 'feishu_update'"))
    .toEqual([{ actor_id: owner, changes: [{ field: 'title' }] }])
  expect(await company('SELECT sync FROM blocks WHERE owner_id = $1', [owner])).toEqual([{ sync: 'synced' }])
  expect(await company('SELECT user_id FROM calendar_connections WHERE requested_at IS NOT NULL')).toEqual([])
})

it('keeps long all-day app blocks intact on status edits and clears allDay when given new times', async () => {
  const { owner } = await seed()
  const [row] = await company(`INSERT INTO blocks (org, owner_id, start_at, end_at, all_day)
    VALUES ('dm', $1, '2026-12-21T00:00:00+08', '2026-12-24T00:00:00+08', true) RETURNING id`, [owner])
  const path = 'blocks/' + row!.id
  expect(await request(owner, 'PATCH', path, 200, { version: 1, status: 'done' }))
    .toMatchObject({ version: 2, allDay: true, status: 'done' })
  await request(owner, 'PATCH', path, 400, { version: 2, end: times.end })
  expect(await request(owner, 'PATCH', path, 200, { version: 2, ...times }))
    .toMatchObject({ version: 3, allDay: false })
})

it('redacts imported titles and URLs, and refuses edits even from the owner', async () => {
  const { owner, manager, colleague } = await seed()
  const url = 'https://applink.feishu.cn/calendar/event'
  await company(`INSERT INTO blocks (org, owner_id, source, title, start_at, end_at, all_day, visibility, url)
    VALUES ('dm', $1, 'feishu', '私事', '2026-12-21T00:00:00+08', '2026-12-24T00:00:00+08', true, 'private', $2),
      ('dm', $1, 'feishu', '例会', $3, $4, false, 'managers', $2)`, [owner, url, times.start, times.end])
  const calendar = 'blocks?' + day + '&user=' + owner
  const list = async (user: string) => BlockList.parse(await request(user, 'GET', calendar)).items
  const own = await list(owner)
  expect(own).toMatchObject([{ title: '私事', canEdit: false, url }, { title: '例会', canEdit: false, url }])
  const busy = own.map(({ id, owner, start, end, allDay }) => ({ id, owner, start, end, allDay, busyOnly: true }))
  expect(await list(colleague)).toEqual(busy)
  expect(await list(manager)).toEqual([busy[0], own[1]])
  const path = 'blocks/' + own[1]!.id
  const denied = { error: { message: '这是飞书里的日程，请在飞书中修改。' } }
  expect(await request(owner, 'PATCH', path, 403, { version: 1, title: '改名' })).toMatchObject(denied)
  expect(await request(owner, 'DELETE', path + '?version=1', 403)).toMatchObject(denied)
})

it('includes long events in today, clips team minutes and uses all-day events only for availability', async () => {
  const { owner, manager } = await seed()
  await company(`INSERT INTO blocks (org, owner_id, source, start_at, end_at, all_day)
    VALUES ('dm', $1, 'feishu', '2026-12-21T00:00:00+08', '2026-12-24T00:00:00+08', true),
      ('dm', $1, 'feishu', '2026-12-21T10:00:00+08', $2, false)`, [owner, times.end])
  const today = Today.parse(await request(manager, 'GET', 'today?user=' + owner))
  expect(today.blocks).toMatchObject([{ allDay: true }, { allDay: false }])
  expect(today.freeSlots).toEqual([])
  const team = Team.parse(await request(manager, 'GET', 'team?' + day))
  expect(team.members.find(m => m.member.id === owner)).toMatchObject({ plannedMinutes: 600, busyMinutes: 600 })
})
