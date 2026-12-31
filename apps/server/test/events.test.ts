import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { migrate } from '../src/db/migrate.js'
import { createLogger } from '../src/log.js'
import { CalendarDispatcher, startEvents } from '../src/feishu/events.js'
import { database } from './database.js'

const ws = vi.hoisted(() => vi.fn())
vi.mock('@larksuiteoapi/node-sdk', () => ({
  EventDispatcher: class {},
  WSClient: class {
    constructor(options: unknown) { ws(options) }
    async start() {}
  },
}))

const lines: string[] = []
const log = createLogger(line => lines.push(line))
const { db, close } = database()
beforeAll(async () => { await migrate(db) }, 20000)
beforeEach(async () => { lines.length = 0; await db.query('TRUNCATE probe_events') })
afterAll(close)
let time = Date.parse('2026-12-22T10:00:01Z')
const now = () => new Date(time)
const dispatcher = new CalendarDispatcher(db, { slug: 'dm', tenantKey: 'tenant' }, now, log)
const header = {
  event_type: 'calendar.calendar.event.changed_v4', tenant_key: 'tenant',
  create_time: String(now().getTime() - 1000),
}
const event = {
  change_type: 'create', calendar_event_id: '123',
  user_id_list: [{ open_id: 'a' }, { open_id: 'b' }],
}

it('ignores wrong header tenant even if the event body claims the right tenant', async () => {
  await dispatcher.invoke({ schema: '2.0', header: { ...header, tenant_key: 'wrong' },
    event: { ...event, tenant_key: 'tenant' } })
  await dispatcher.invoke({})
  expect(lines.map(line => JSON.parse(line))).toMatchObject([
    { event: 'event.ignored', stage: 'tenant' }, { event: 'event.ignored', stage: 'shape' },
  ])
  expect((await db.query('select * from probe_events')).rows).toHaveLength(0)
})

it('requests a round only for named people in this company and keeps the first request time', async () => {
  await db.query(`INSERT INTO users (org, open_id, name, last_login_at)
    VALUES ('dm', 'a', 'A', now()), ('dm', 'b', 'B', now()), ('dm', 'c', 'C', now()), ('other', 'a', 'A', now());
    INSERT INTO calendar_connections (org, user_id, can_write)
      SELECT org, id, false FROM users;`)
  const first = now()
  await dispatcher.invoke({ schema: '2.0', header, event })
  time += 900
  await dispatcher.invoke({ schema: '2.0', header, event })
  await dispatcher.invoke({ schema: '2.0', header: { ...header, tenant_key: 'wrong' },
    event: { user_id_list: [{ open_id: 'c' }] } })
  expect((await db.query(`SELECT u.org, u.open_id, requested_at FROM calendar_connections c
    JOIN users u ON u.id = c.user_id ORDER BY u.org, u.open_id`)).rows).toEqual([
    { org: 'dm', open_id: 'a', requested_at: first }, { org: 'dm', open_id: 'b', requested_at: first },
    { org: 'dm', open_id: 'c', requested_at: null }, { org: 'other', open_id: 'a', requested_at: null },
  ])
  expect((await db.query('SELECT * FROM probe_events')).rows).toHaveLength(0)
})

it('contains storage errors', async () => {
  const unavailable = database()
  await unavailable.close()
  const offline = new CalendarDispatcher(unavailable.db, { slug: 'dm', tenantKey: 'tenant' }, now, log)
  await expect(offline.invoke({ schema: '2.0', header, event })).resolves.toBeUndefined()
  expect(JSON.parse(lines[0]!)).toMatchObject({ event: 'event.failed' })
})

it('logs SDK transitions and only the error name on failure', () => {
  startEvents([{ slug: 'dm', name: 'private', appId: 'private', appSecret: 'private', tenantKey: 'private' }],
    db, now, log)
  const callbacks = ws.mock.calls[0]![0]
  callbacks.onReady()
  callbacks.onReconnecting()
  callbacks.onReconnected()
  callbacks.onError(Object.assign(new TypeError('private'), { code: '23505' }))
  expect(lines.map(line => JSON.parse(line).event)).toEqual([
    'ws.connected', 'ws.reconnecting', 'ws.connected', 'ws.error',
  ])
  expect(JSON.parse(lines[3]!)).toEqual({
    event: 'ws.error', errorName: 'TypeError', level: 'error', time: expect.any(String),
  })
  expect(lines.join('')).not.toContain('private')
})

it('detects a silent Feishu connection after a 30 second ping timeout', () => {
  startEvents([{ slug: 'dm', name: '测试', appId: 'app', appSecret: 'secret', tenantKey: 'tenant' }], db, now, log)
  expect(ws.mock.lastCall?.[0].wsConfig).toEqual({ pingTimeout: 30 })
})

it('drains pending Feishu writes before database shutdown and stops accepting callbacks', async () => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const query = vi.fn(async () => { await gate; return { rows: [], rowCount: 0 } })
  const listener = new CalendarDispatcher({ ...db, query }, { slug: 'dm', tenantKey: 'tenant' }, now, log)
  const pending = listener.invoke({ header, event })
  let drained = false
  const closed = listener.drain().then(() => { drained = true })
  await listener.invoke({ header, event })
  expect(drained).toBe(false)
  expect(query).toHaveBeenCalledTimes(1)
  release()
  await Promise.all([pending, closed])
  expect(drained).toBe(true)
})
