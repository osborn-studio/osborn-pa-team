import { expect, it } from 'vitest'
import { stamp } from './fake-feishu.js'
import { advance, lines } from './harness.js'
import { setup, sql } from './sync-fixture.js'
import { request } from './viewers.js'

it('imports only busy occurrences, without activity, even with read-only consent', async () => {
  const { fake, round, list, create, me, owner, colleague, manager } = await setup(false)
  const event = fake.add({ summary: '议'.repeat(201), app_link: 'https://example.org/event' })
  const days = fake.add({ start_time: { date: '2026-12-24' }, end_time: { date: '2026-12-27' },
    summary: '', visibility: 'private', app_link: 'javascript:alert()' })
  fake.repeat(fake.add({ summary: '站会' }), 3)
  fake.add({ self_rsvp_status: 'decline' })
  fake.add({ free_busy_status: 'free' })
  fake.add({ status: 'cancelled' })
  await round()
  expect(await me()).toMatchObject({ status: 'read', failing: false })
  const base = 'https://open.feishu.cn/open-apis/calendar/v4/calendars/'
  expect(fake.calls.slice(0, 2).map(c => [c.method, c.url.href, c.token])).toEqual([
    ['POST', base + 'primary', 'Bearer access'],
    ['POST', base + 'abc%2Fdef/events/subscription', 'Bearer access'],
  ])
  const items = await list()
  expect(items).toHaveLength(5)
  expect(items[0]).toMatchObject({ title: null, allDay: true, url: null, visibility: 'private',
    source: 'feishu', canEdit: false, sync: 'none' })
  expect(Date.parse(items[0]!.start)).toBe(Date.parse('2026-12-23T16:00Z'))
  expect(Date.parse(items[0]!.end)).toBe(Date.parse('2026-12-26T16:00Z'))
  expect(items).toContainEqual(expect.objectContaining({ title: '议'.repeat(200), allDay: false,
    visibility: 'managers', url: event.app_link }))
  const path = 'blocks?from=2026-12-24&to=2026-12-24&user=' + owner
  expect(await request(colleague, 'GET', path)).toMatchObject({
    items: [{ busyOnly: true, allDay: true }, { busyOnly: true }, { busyOnly: true }],
  })
  const seen = JSON.stringify(await request(manager, 'GET', path))
  expect(seen).toContain(event.app_link)
  expect(seen).not.toContain('javascript')
  expect(await sql('SELECT * FROM activity')).toEqual([])
  await round()
  expect(await list()).toEqual(items)
  expect(lines.filter(l => l.includes('sync.changed'))).toHaveLength(1)
  expect(JSON.parse(lines.find(l => l.includes('sync.changed'))!)).toMatchObject({ imported: 5 })
  event.summary = '改期'
  days.free_busy_status = 'free'
  await round()
  expect(await list()).toHaveLength(4)
  expect(JSON.parse(lines.at(-1)!)).toMatchObject({ imported: 0, updated: 1, removed: 1 })
  await create()
  await round()
  expect(fake.writes).toHaveLength(0)
  advance(20 * 86400_000)
  await round()
  expect(await sql("SELECT * FROM blocks WHERE source = 'feishu'")).toEqual([])
})

it('halves overloaded windows, deduplicates spanning events and fetches the full 67 days', async () => {
  const { fake, round } = await setup()
  fake.limit = 2
  fake.add({ start_time: stamp('2026-12-16T08:00Z'), end_time: stamp('2026-12-16T09:00Z') })
  fake.add({ start_time: { date: '2026-12-30' }, end_time: { date: '2027-02-19' } })
  fake.add({ start_time: stamp('2027-01-15T08:00Z'), end_time: stamp('2027-01-15T09:00Z') })
  fake.add({ start_time: stamp('2027-02-21T07:00Z'), end_time: stamp('2027-02-21T09:00Z') })
  fake.add({ start_time: stamp('2027-02-21T08:00Z'), end_time: stamp('2027-02-21T09:00Z') })
  await round()
  expect(await sql('SELECT * FROM blocks')).toHaveLength(4)
  const views = fake.calls.filter(c => c.action === 'view').map(c => c.url.searchParams)
  expect(views.length).toBeGreaterThan(2)
  for (const q of views) expect(Number(q.get('end_time')) - Number(q.get('start_time'))).toBeLessThanOrEqual(35 * 86400)
})

it('uses the later version of an event spanning two parts of the window', async () => {
  const { fake, round, list } = await setup()
  const event = fake.add({ end_time: stamp('2027-02-01T08:00Z') })
  fake.after = async ({ action }) => {
    if (action === 'view') event.summary = '改期'
  }
  await round()
  expect(await list()).toMatchObject([{ source: 'feishu', title: '改期' }])
})

it.each(['empty', 'partial', 'malformed', 'direct read'])(
  'a failed or suspicious read (%s) cannot delete, cancel or export', async mode => {
    const { fake, round, list, create, edit, me } = await setup()
    fake.add()
    fake.add({ summary: '保留' })
    const b = await create({ title: '本地' })
    await round()
    fake.events.delete([...fake.keys.values()][0]!)
    const pending = await create()
    await edit(pending, { title: '等待' })
    const before = await list()
    let views = 0
    fake.before = async ({ action }) => {
      if (action === 'get' && mode === 'direct read') return Response.json({ code: 42 })
      if (action !== 'view') return
      if (mode === 'partial' && ++views === 2) return Response.json({}, { status: 500 })
      if (mode === 'empty') return Response.json({ code: 0, data: { items: [] } })
      if (mode === 'malformed') return Response.json({ code: 0, data: { items: [{ event_id: 'id' }] } })
    }
    await round()
    expect(await me()).toMatchObject({ failing: true })
    expect(await list()).toEqual(before)
    expect(fake.writes).toHaveLength(1)
    expect(await sql('SELECT * FROM block_events WHERE block_id = $1', [b.id])).toHaveLength(1)
  })

it('checks a linked event moved outside the window, including a later pending edit', async () => {
  const { fake, round, create, remote, edit } = await setup()
  const b = await create()
  await round()
  Object.assign(remote(), { start_time: stamp('2028-01-01T00:00Z'), end_time: stamp('2028-01-02T03:00Z') })
  await round()
  const [updated] = await sql('SELECT * FROM blocks')
  expect(updated).toMatchObject({ id: b.id, version: 2, start_at: new Date('2028-01-01T00:00Z') })
  await edit({ id: b.id, version: 2 }, { title: '以后' })
  await round()
  expect(remote().summary).toBe('以后')
  expect(fake.calls.filter(c => c.action === 'get')).toHaveLength(2)
})

it('trusts a non-empty view without probing missing imports', async () => {
  const { fake, round, list } = await setup()
  fake.repeat(fake.add(), 2)
  await round()
  fake.events.clear()
  fake.add({ summary: '剩下' })
  await round()
  expect(await list()).toMatchObject([{ title: '剩下' }])
  expect(fake.calls.some(c => c.action === 'get')).toBe(false)
})

it.each([true, false])('uses a linked event omitted from the view (empty: %s)', async empty => {
  const { fake, round, create, list, me, remote } = await setup()
  const b = await create()
  await round()
  remote().summary = '远端'
  const kept = empty ? [] : [fake.add()]
  fake.before = async call => {
    if (call.action === 'view') return Response.json({ code: 0, data: { items: kept } })
  }
  await round()
  expect(await me()).toMatchObject({ failing: false })
  expect(await list()).toContainEqual(expect.objectContaining({ id: b.id, title: '远端', sync: 'synced' }))
})

it('treats 193000 as gone', async () => {
  const { fake, round, create, list } = await setup()
  await create()
  await round()
  fake.events.clear()
  fake.fail('get', 404, 193000)
  await round()
  expect(await list()).toMatchObject([{ status: 'cancelled', sync: 'none' }])
})

it.each(['omitted', 'null'])('removes a cancelled event with %s attendees on a direct read', async mode => {
  const { fake, round, create, edit, remote, list } = await setup()
  const b = await create()
  await round()
  await edit(b, { status: 'cancelled' })
  if (mode === 'null') fake.before = async ({ action }) => {
    if (action === 'get') return Response.json({ code: 0, data: { event: { ...remote(), attendees: null } } })
  }
  await round()
  expect(fake.events.size).toBe(0)
  expect(await list()).toMatchObject([{ id: b.id, status: 'cancelled', sync: 'none' }])
  expect(await sql('SELECT * FROM block_events')).toHaveLength(0)
})

it.each(['missing', 'cancelled', 'malformed attendees'])('skips only the unreadable link (%s)', async mode => {
  const { fake, round, create, edit, remote, list, me } = await setup()
  const b = await create()
  await round()
  const event = remote()
  await edit(b, mode === 'missing' ? { title: '修改' } : { status: 'cancelled' })
  if (mode === 'missing') fake.events.clear()
  if (mode === 'malformed attendees') {
    fake.before = async ({ action }) => {
      if (action === 'get') return Response.json({ code: 0, data: { event: { ...event, attendees: [null] } } })
    }
  } else fake.fail('get', 403, 193002)
  await create({ title: '其他' })
  await round()
  expect(await me()).toMatchObject({ failing: false })
  expect(await list()).toContainEqual(expect.objectContaining({ id: b.id, sync: 'pending',
    status: mode === 'missing' ? 'planned' : 'cancelled' }))
  expect(await sql('SELECT remote_id FROM block_events WHERE block_id=$1', [b.id]))
    .toEqual([{ remote_id: event.event_id }])
  expect(fake.writes.map(c => c.action)).toEqual(['create', 'create'])
})

it.each([429, 503])('preserves imports when empty-view verification returns HTTP %i with a gone code', async status => {
  const { fake, round, list, me, connection } = await setup(false)
  fake.add()
  fake.add({ summary: '保留' })
  await round()
  const before = await list()
  expect(before).toHaveLength(2)
  const lastSyncAt = (await me()).lastSyncAt
  advance(1000)
  fake.before = async ({ action }) => {
    if (action === 'view') return Response.json({ code: 0, data: { items: [] } })
    if (action === 'get') return Response.json({ code: 193003 }, { status })
  }
  await round()
  expect(await list()).toEqual(before)
  expect(await connection()).toMatchObject({ failures: 1, last_error: 'get' })
  expect(await me()).toMatchObject({ failing: true, lastSyncAt })
  fake.before = undefined
  advance(5000)
  await round()
  expect(await list()).toEqual(before)
  expect(await me()).toMatchObject({ failing: false })
  expect(fake.writes).toHaveLength(0)
})

it('never treats an upstream failure as proof of deletion', async () => {
  const { fake, round, create, list, me, connection } = await setup()
  await create()
  await round()
  fake.events.clear()
  fake.fail('get', 503, 193003)
  await round()
  expect(await me()).toMatchObject({ failing: true })
  expect(await connection()).toMatchObject({ failures: 1, last_error: 'get' })
  expect(await list()).toMatchObject([{ status: 'planned', sync: 'synced' }])
})

it('does not import a stale instance if the event disappears during the attendee check', async () => {
  const { fake, round, create, edit, list } = await setup()
  const b = await create()
  await round()
  await edit(b, { status: 'cancelled' })
  fake.before = async call => {
    if (call.action === 'get') fake.events.clear()
  }
  await round()
  expect(await list()).toMatchObject([{ id: b.id, status: 'cancelled' }])
  expect(fake.writes).toHaveLength(1)
})

it.each(['free', 'refused', 'moved'])('checks just one single event for an empty view (%s)', async mode => {
  const { fake, round, list, me } = await setup()
  fake.repeat(fake.add(), 2)
  const event = fake.add()
  await round()
  if (mode === 'free') event.free_busy_status = 'free'
  if (mode === 'moved') Object.assign(event, {
    start_time: stamp('2028-01-01T00:00Z'), end_time: stamp('2028-01-02T00:00Z'),
  })
  fake.before = async call => {
    if (call.action === 'view') return Response.json({ code: 0, data: { items: [] } })
    if (mode === 'refused') return Response.json({ code: 193002 }, { status: 403 })
  }
  await round()
  expect(fake.calls.filter(c => c.action === 'get').map(c => c.url.pathname.split('/').pop()))
    .toEqual([event.event_id])
  expect(await me()).toMatchObject({ failing: false })
  expect(await list()).toEqual([])
})
