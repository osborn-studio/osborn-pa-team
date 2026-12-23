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
const now = () => new Date('2026-12-22T10:00:01Z')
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

it('records each user, delivery timestamps and event id presence', async () => {
  await dispatcher.invoke({ schema: '2.0', header, event })
  expect(JSON.parse(lines[0]!)).toEqual({ event: 'event.recorded', org: 'dm', level: 'info', time: expect.any(String) })
  expect((await db.query('select * from probe_events order by open_id')).rows).toMatchObject(
    ['a', 'b'].map(open_id => ({
      org: 'dm', open_id, event_type: header.event_type, change_type: 'create',
      has_event_id: true, received_at: now(), feishu_created_at: new Date(Number(header.create_time)),
    })),
  )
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
