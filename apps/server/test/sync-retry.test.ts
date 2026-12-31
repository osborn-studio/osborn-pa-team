import { expect, it, vi } from 'vitest'
import { advance, config, db, lines, now } from './harness.js'
import { setup, sql } from './sync-fixture.js'
import { request } from './viewers.js'

it.each(['before', 'after'] as const)('recovers a network error %s creation without echoing a block', async when => {
  const { fake, create, round, edit, list, me } = await setup()
  const b = await create({ title: '初稿' })
  fake.fail('create', when)
  await round()
  expect(await me()).toMatchObject({ failing: true })
  expect(await list()).toMatchObject([{ sync: 'pending' }])
  await edit(b, { title: '修改' })
  if (when === 'after') fake.keys.clear()
  await round()
  await round()
  expect(fake.events.size).toBe(1)
  expect([...fake.events.values()][0]!.summary).toBe('修改')
  expect(await list()).toMatchObject([{ id: b.id, sync: 'synced', title: '修改' }])
  const attempts = fake.writes.filter(c => c.action === 'create').map(c => c.url.searchParams.get('idempotency_key'))
  expect(attempts).toHaveLength(when === 'before' ? 2 : 1)
  expect(new Set(attempts).size).toBe(1)
})

it('replays the original creation when the marker is hidden, then patches the edited block', async () => {
  const { fake, create, round, edit, list, remote } = await setup()
  const b = await create({ title: '原稿' })
  fake.fail('create', 'after')
  await round()
  await edit(b, { title: '改稿' })
  fake.before = async ({ action }) => {
    if (action === 'view') return Response.json({ code: 0, data: { items: [] } })
  }
  await round()
  expect(fake.writes[1]!.body).toEqual(fake.writes[0]!.body)
  expect(fake.keys.size).toBe(1)
  expect(await list()).toMatchObject([{ title: '改稿', sync: 'pending' }])
  fake.before = undefined
  await round()
  expect(fake.writes.map(c => c.action)).toEqual(['create', 'create', 'patch'])
  expect(remote().summary).toBe('改稿')
  expect(await list()).toMatchObject([{ title: '改稿', sync: 'synced' }])
})

it('drops a refused creation key so an edit uses the current content', async () => {
  const { fake, create, round, edit, remote } = await setup()
  const b = await create({ title: '原稿' })
  fake.fail('create', 400, 193100)
  await round()
  expect(await sql('SELECT * FROM block_events')).toEqual([])
  await edit(b, { title: '改稿' })
  await round()
  const keys = fake.writes.map(c => c.url.searchParams.get('idempotency_key'))
  expect(new Set(keys).size).toBe(2)
  expect(remote().summary).toBe('改稿')
})

it('recovers lost patch and delete responses with no further writes', async () => {
  const { fake, create, round, edit, list } = await setup()
  const b = await create()
  await round()
  const updated = await edit(b, { title: '已写入' })
  fake.fail('patch', 'after')
  await round()
  await round()
  expect(await list()).toMatchObject([{ version: 2, sync: 'synced' }])
  await edit(updated, { status: 'cancelled' })
  fake.fail('remove', 'after')
  await round()
  await round()
  expect(fake.writes.map(c => c.action)).toEqual(['create', 'patch', 'remove'])
  expect(await sql('SELECT * FROM block_events')).toHaveLength(0)
})

it('keeps edits made after a push pending until their own acknowledgement', async () => {
  const { fake, create, round, edit, list, remote } = await setup()
  let b = await create({ title: '旧' })
  for (const action of ['create', 'patch']) {
    fake.after = async call => {
      if (call.action === action) b = await edit(b, { title: action })
    }
    await round()
    expect(await list()).toMatchObject([{ sync: 'pending', title: action }])
  }
  fake.after = undefined
  await round()
  expect(remote().summary).toBe('patch')
  expect(await list()).toMatchObject([{ sync: 'synced' }])
})

it.each(['disconnect', 'deactivate'])('stops at the next transaction after %s during creation', async mode => {
  const { fake, create, round, owner, manager, connect, list, me } = await setup()
  fake.add()
  await create()
  await create()
  fake.after = async call => {
    if (call.action !== 'create') return
    if (mode === 'disconnect') await request(owner, 'DELETE', 'calendar', 204)
    else await request(manager, 'PATCH', 'members/' + owner, 200, { active: false })
  }
  await round()
  expect(fake.writes).toHaveLength(1)
  fake.after = undefined
  if (mode === 'disconnect') {
    expect(await me()).toMatchObject({ status: 'off' })
    expect(await sql('SELECT * FROM feishu_tokens')).toEqual([])
    expect(await list()).toMatchObject([{ sync: 'none' }, { sync: 'none' }])
    await connect()
  } else await request(manager, 'PATCH', 'members/' + owner, 200, { active: true })
  await round()
  expect(fake.events.size).toBe(3)
  expect(await list()).toHaveLength(3)
  await request(owner, 'DELETE', 'calendar', 204)
  expect(await sql('SELECT * FROM block_events')).toHaveLength(2)
  await connect()
  await round()
  expect(fake.writes).toHaveLength(2)
  expect(await list()).toHaveLength(3)
})

it.each([
  [403, 193002], [404, 193999], [400, 190002], [422, 42],
])('isolates a content rejection (%i, %i), then retries it on demand', async (status, code) => {
  const { fake, create, round, list, owner, me } = await setup()
  await create()
  await create()
  fake.fail('create', status, code)
  await round()
  expect(await list()).toEqual(expect.arrayContaining([
    expect.objectContaining({ sync: 'failed' }), expect.objectContaining({ sync: 'synced' }),
  ]))
  expect(await me()).toMatchObject({ failing: false })
  await request(owner, 'POST', 'calendar/sync', 204)
  await round()
  expect(await list()).toMatchObject([{ sync: 'synced' }, { sync: 'synced' }])
})

it.each([190001, 191001, 195001, 99991663])('keeps a failed write pending for a shared error (%i)', async code => {
  const { fake, create, round, list, me } = await setup()
  await create()
  fake.fail('create', 400, code)
  await round()
  expect(await list()).toMatchObject([{ sync: 'pending' }])
  expect(await me()).toMatchObject({ failing: true })
})

it('uses the new token pair after a later 5xx, then stops only on revoked consent', async () => {
  const { fake, round, me, connect } = await setup()
  advance(7000_000)
  fake.fail('view', 503)
  await round()
  expect(await me()).toMatchObject({ status: 'write', failing: true })
  await round()
  expect(fake.calls.filter(c => c.action === 'refresh')).toHaveLength(1)
  expect(fake.calls.at(-1)!.token).toBe('Bearer new')
  advance(7200_000)
  fake.fail('refresh', 400, 20073)
  await round()
  expect(await me()).toMatchObject({ status: 'expired', failing: true })
  const calls = fake.calls.length
  await round()
  expect(fake.calls).toHaveLength(calls)
  await connect()
  expect(await me()).toMatchObject({ status: 'write', failing: false })
})

it('backs off transient failures, respects rate limits and subscribes at most daily even after failure', async () => {
  const { fake, round, connection, me } = await setup()
  fake.fail('subscribe', 503)
  await round()
  expect(await me()).toMatchObject({ status: 'write', failing: false })
  expect(lines.some(l => l.includes('subscribe') && l.includes('sync.failed'))).toBe(true)
  expect((await connection())!.next_run_at).toEqual(new Date(now().getTime() + 300_000))
  for (const seconds of [5, 30, 120, 600, 600, 960]) {
    if (seconds === 960) fake.fail('view', 429, 190004, seconds)
    else fake.fail('view', 500)
    await round()
    expect((await connection())!.next_run_at).toEqual(new Date(now().getTime() + seconds * 1000))
    advance(seconds * 1000)
  }
  expect(fake.calls.filter(c => c.action === 'subscribe')).toHaveLength(1)
  advance(86400_000)
  await round()
  expect(fake.calls.filter(c => c.action === 'subscribe')).toHaveLength(2)
})

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { resolve, promise }
}

it('polls only active, due configured users, coalesces concurrent rounds and drains all four on close', async () => {
  const { start, round, connect, fake, owner, manager, lead, member, colleague, outsider } = await setup()
  for (const id of [manager, lead, member, colleague]) await connect(id)
  await connect(outsider, 'other')
  config.orgs.delete('other')
  await db.query('UPDATE users SET active=false WHERE id=$1', [colleague])
  await db.query(`UPDATE calendar_connections SET requested_at=$1,next_run_at=$2 WHERE user_id=$3`,
    [now(), new Date(now().getTime() + 300_000), owner])
  const gate = deferred()
  const started = deferred()
  fake.before = async ({ action }) => {
    if (action !== 'primary') return
    if (fake.calls.length === 4) started.resolve()
    await gate.promise
  }
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const worker = start()
  try {
    advance(1000)
    await vi.advanceTimersByTimeAsync(1000)
    await started.promise
    const same = round()
    await vi.advanceTimersByTimeAsync(2000)
    let closed = false
    const closing = worker.close().then(() => { closed = true })
    await Promise.resolve()
    expect(closed).toBe(false)
    gate.resolve()
    await Promise.all([closing, same])
    expect(fake.calls.filter(c => c.action === 'primary')).toHaveLength(4)
    expect((await db.query('SELECT * FROM calendar_connections WHERE last_sync_at IS NOT NULL')).rows).toHaveLength(4)
  } finally {
    gate.resolve()
    await worker.close()
    vi.useRealTimers()
  }
})

it('recovers the reservation if the local transaction rolls back after creation', async () => {
  const { fake, round, create, list, me } = await setup()
  await create()
  await sql(`CREATE FUNCTION reject_ack() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'commit failed'; END $$;
    CREATE TRIGGER abort_ack BEFORE UPDATE OF remote_id ON block_events
      FOR EACH ROW EXECUTE FUNCTION reject_ack()`)
  try {
    await round()
    expect(await me()).toMatchObject({ failing: true })
    const failure = lines.find(line => line.includes('sync.failed'))!
    expect(JSON.parse(failure)).toMatchObject({ errorName: expect.any(String), errorCode: 'P0001' })
    expect(failure).not.toContain('commit failed')
    expect(await sql('SELECT remote_id FROM block_events')).toEqual([{ remote_id: null }])
  } finally {
    await sql('DROP TRIGGER abort_ack ON block_events; DROP FUNCTION reject_ack()')
  }
  fake.keys.clear()
  await round()
  expect(fake.writes).toHaveLength(1)
  expect(await list()).toMatchObject([{ source: 'app', sync: 'synced' }])
})

it('does not let a new connection acknowledge a write from the previous grant', async () => {
  const { fake, owner, connect, round, create, list, me } = await setup()
  await create()
  fake.after = async call => {
    if (call.action !== 'create') return
    await request(owner, 'DELETE', 'calendar', 204)
    await connect()
  }
  await round()
  expect(await list()).toMatchObject([{ sync: 'pending' }])
  expect(await me()).toMatchObject({ lastSyncAt: null })
  await round()
  expect(fake.writes).toHaveLength(1)
  expect(await list()).toMatchObject([{ sync: 'synced' }])
})

it('leaves a round to the server that already holds the calendar lock', async () => {
  const { fake, round } = await setup()
  const query = db.query.bind(db)
  const session = vi.spyOn(db, 'session').mockImplementation(fn => fn(db))
  const locked = vi.spyOn(db, 'query').mockImplementation((text, args) =>
    text.includes('pg_try_advisory_lock') ? Promise.resolve({ rows: [{ acquired: false }], rowCount: 1 }) :
      query(text, args))
  try {
    await round()
    expect(fake.calls).toHaveLength(0)
  } finally {
    locked.mockRestore()
    session.mockRestore()
  }
})

it.each([190004, 190005, 190010])('leaves a throttled write pending for the reset (%s)', async code => {
  const { fake, create, round, list, connection } = await setup()
  await create()
  fake.fail('create', 400, code, 70)
  await round()
  expect(await list()).toMatchObject([{ sync: 'pending' }])
  expect(await connection()).toMatchObject({ failures: 1, next_run_at: new Date(+now() + 70_000) })
})

it.each([[429, 70], [503, 5]])('retains the create reservation on HTTP %i with an event error code', async (status, wait) => {
  const { fake, round, create, list, connection } = await setup()
  const block = await create()
  fake.fail('create', status, 193100, 70)
  await round()
  expect(await list()).toMatchObject([{ id: block.id, sync: 'pending' }])
  expect(await connection()).toMatchObject({ last_error: 'create', failures: 1,
    next_run_at: new Date(+now() + wait * 1000) })
  const key = fake.writes[0]!.url.searchParams.get('idempotency_key')
  expect(await sql('SELECT key, remote_id FROM block_events')).toEqual([{ key, remote_id: null }])
  advance(wait * 1000)
  await round()
  await round()
  expect(fake.writes.map(w => w.url.searchParams.get('idempotency_key'))).toEqual([key, key])
  expect(fake.events.size).toBe(1)
  expect(await list()).toMatchObject([{ id: block.id, sync: 'synced' }])
})

it('retries a cancellation after HTTP 503 even if the error body says the event is gone', async () => {
  const { fake, create, edit, round, list, remote, connection } = await setup()
  const block = await create()
  await round()
  const remoteId = remote().event_id
  await edit(block, { status: 'cancelled' })
  fake.fail('remove', 503, 193003)
  await round()
  expect(await connection()).toMatchObject({ last_error: 'remove', failures: 1 })
  expect(await list()).toMatchObject([{ id: block.id, status: 'cancelled', sync: 'pending' }])
  expect(await sql('SELECT remote_id FROM block_events')).toEqual([{ remote_id: remoteId }])
  advance(5000)
  await round()
  await round()
  expect(fake.writes.map(w => w.action)).toEqual(['create', 'remove', 'remove'])
  expect(fake.events.size).toBe(0)
  expect(await sql('SELECT * FROM block_events')).toEqual([])
  expect(await list()).toMatchObject([{ id: block.id, status: 'cancelled', sync: 'none' }])
})

it('honours the one-second delay, backoff and expiry when polling', async () => {
  const { start, create, round, fake, owner } = await setup()
  await round()
  await create()
  const query = db.query.bind(db)
  const due: number[] = []
  let polled = deferred()
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const spy = vi.spyOn(db, 'query').mockImplementation(async (text, args) => {
    const result = await query(text, args)
    if (text.includes('next_run_at')) {
      due.push(result.rows.length)
      polled.resolve()
    }
    return result
  })
  async function poll(ms: number) {
    advance(ms)
    polled = deferred()
    const worker = start()
    try {
      await vi.advanceTimersByTimeAsync(1000)
      await polled.promise
      await new Promise<void>(resolve => setImmediate(resolve))
    } finally {
      await worker.close()
    }
  }
  try {
    await poll(999)
    fake.fail('view', 429, 190010, 42)
    await poll(1)
    expect(fake.calls.at(-1)!.action).toBe('view')
    await db.query('UPDATE calendar_connections SET requested_at=$1 WHERE user_id=$2', [now(), owner])
    await poll(41000)
    await poll(1000)
    await db.query("UPDATE calendar_connections SET status='expired' WHERE user_id=$1", [owner])
    await poll(301000)
    expect(due).toEqual([0, 1, 0, 1, 0])
  } finally {
    spy.mockRestore()
    vi.useRealTimers()
  }
})

it('recovers a lost creation outside the import window even after the idempotency key has expired', async () => {
  const { fake, create, round, edit, remote } = await setup()
  const b = await create({ start: '2027-07-17T08:00Z', end: '2027-07-17T09:00Z' })
  fake.fail('create', 'after')
  await round()
  fake.keys.clear()
  await edit(b, { title: '变更' })
  await round()
  expect(fake.events.size).toBe(1)
  expect(remote().summary).toBe('变更')
  expect(await sql('SELECT * FROM blocks')).toHaveLength(1)
})

it('holds missing primary calendar consent without deleting the queue and resumes after consent', async () => {
  const { fake, create, round, me, connect, list, owner } = await setup()
  await create()
  fake.fail('primary', 403, 99991679)
  await round()
  expect(await me()).toMatchObject({ status: 'expired', failing: true })
  const calls = fake.calls.length
  await request(owner, 'POST', 'calendar/sync', 403)
  await round()
  expect(fake.calls).toHaveLength(calls)
  expect(await list()).toMatchObject([{ sync: 'pending' }])
  expect(await sql('SELECT 1 FROM block_events')).toHaveLength(0)
  await connect()
  await round()
  await round()
  expect(fake.writes).toHaveLength(1)
  expect(await list()).toMatchObject([{ sync: 'synced' }])
})

it.each([429, 503])('does not infer missing consent from transient HTTP %i', async status => {
  const { fake, me, round } = await setup()
  fake.fail('primary', status, 99991679)
  await round()
  expect(await me()).toMatchObject({ status: 'write', failing: true })
  await round()
  expect(await me()).toMatchObject({ status: 'write', failing: false })
})
