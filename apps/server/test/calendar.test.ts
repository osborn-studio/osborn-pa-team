import { expect, it } from 'vitest'
import { unseal } from '../src/crypto/seal.js'
import {
  lines, db, config, api, app, time, advance, session, login, origin, profile, start, callback, approve, signIn, counts,
} from './harness.js'

it('rejects calendar consent from another person or without a live session', async () => {
  const cookies = await signIn()
  const flow = await start(cookies)
  approve({ ...profile, open_id: 'ou2' })
  const response = await callback(flow)
  expect(response.statusCode).toBe(403)
  expect(response.body).toContain('请使用当前登录的飞书账号授权日历。')
  const second = await start(cookies)
  const before = api.requests.length
  const missing = await callback({ ...second, cookies: { [login]: second.state } })
  expect(missing.statusCode).toBe(403)
  expect(missing.body).toContain('请重新登录后再授权日历。')
  expect(lines.slice(-2).map(line => JSON.parse(line))).toMatchObject([
    { event: 'calendar.failed', stage: 'person' }, { event: 'calendar.failed', stage: 'person' },
  ])
  expect(api.requests).toHaveLength(before)
  expect(await counts()).toEqual({ users: 1, sessions: 1, tokens: 0 })
})

it('stores encrypted calendar consent and subscribes using the primary calendar', async () => {
  const cookies = await signIn()
  const subscribe = () => app.inject({ url: '/api/probe/subscribe', method: 'POST', cookies, headers: { origin } })
  expect((await subscribe()).statusCode).toBe(403)
  const flow = await start(cookies)
  expect(flow.params.get('scope')).toBe('offline_access calendar:calendar:readonly')
  approve()
  expect((await callback(flow)).headers.location).toBe('/')
  const { rows: [row] } = await db.query<{
    user_id: string, access_token_enc: Uint8Array, refresh_token_enc: Uint8Array,
  }>('SELECT * FROM feishu_tokens')
  expect(row).toMatchObject({ scopes: ['offline_access', 'calendar:calendar:readonly'],
    access_expires_at: new Date(time + 7200_000), refresh_expires_at: new Date(time + 86400_000) })
  expect(unseal(config.tokenKey, row!.user_id, row!.access_token_enc)).toBe('access')
  expect(unseal(config.tokenKey, row!.user_id, row!.refresh_token_enc)).toBe('refresh')
  expect((await app.inject({ url: '/api/me', cookies })).json().calendarConnected).toBe(true)
  api.reply({ code: 0, data: { calendars: [{ calendar: { calendar_id: 'abc/def' } }] } })
  api.reply({ code: 0 })
  expect((await subscribe()).statusCode).toBe(204)
  expect(lines.map(line => JSON.parse(line).event)).toEqual(['login.ok', 'calendar.ok', 'subscribe.ok'])
  expect(api.requests.slice(-2).map(r => [r.method, r.url, r.headers.get('authorization')]))
    .toEqual(['primary', 'abc%2Fdef/events/subscription'].map(path =>
      ['POST', 'https://open.feishu.cn/open-apis/calendar/v4/calendars/' + path, 'Bearer access']))
  api.reply({ code: 41 })
  expect((await subscribe()).statusCode).toBe(502)
  api.reply({ code: 0, data: { calendars: [{ calendar: { calendar_id: 'abc' } }] } })
  api.reply({ code: 42 })
  expect((await subscribe()).statusCode).toBe(502)
  expect(lines.slice(-2).map(line => JSON.parse(line))).toMatchObject([
    { event: 'subscribe.failed', stage: 'primary', feishuCode: 41 },
    { event: 'subscribe.failed', stage: 'subscribe', feishuCode: 42 },
  ])
})

it('exposes only the five latest events for this org and user', async () => {
  const cookies = await signIn()
  for (const [org, id, kind] of [...Array.from({ length: 6 }, (_, i) => ['dm', 'ou1', String(i)]),
    ['dm', 'ou2', 'foreign'], ['other', 'ou1', 'foreign']]) {
    await db.query(`INSERT INTO probe_events (org, open_id, change_type, event_type, has_event_id, received_at)
      VALUES ($1, $2, $3, 'event', false, $4)`, [org, id, kind, advance(1)])
  }
  const response = await app.inject({ url: '/api/probe', cookies })
  expect(response.json()).toMatchObject({
    connection: 'connected', lastEvents: ['5', '4', '3', '2', '1'].map(changeType => ({ changeType })),
  })
})

it('issues fresh login tokens and refuses consent after switching users in the browser', async () => {
  const first = await signIn()
  const repeat = await signIn()
  expect(first[session]).not.toBe(repeat[session])
  expect(await counts()).toEqual({ users: 1, sessions: 2, tokens: 0 })
  const calendar = await start(first)
  const other = await start()
  const second = { ...profile, open_id: 'ou2' }
  approve(second)
  const loginResponse = await callback(other)
  const switched = loginResponse.cookies.find(c => c.name === session)!.value
  approve(second)
  const response = await callback({ ...calendar, cookies: { ...calendar.cookies, [session]: switched } })
  expect(response.statusCode).toBe(403)
  expect(await counts()).toEqual({ users: 2, sessions: 3, tokens: 0 })
})

it('does not replace existing consent after a tenant mismatch', async () => {
  const cookies = await signIn()
  approve()
  expect((await callback(await start(cookies))).headers.location).toBe('/')
  const before = await db.query('SELECT * FROM feishu_tokens')
  approve({ ...profile, tenant_key: 'wrong' })
  expect((await callback(await start(cookies))).statusCode).toBe(403)
  expect(await db.query('SELECT * FROM feishu_tokens')).toEqual(before)
})

it('does not send expired calendar credentials upstream', async () => {
  const cookies = await signIn()
  approve()
  expect((await callback(await start(cookies))).headers.location).toBe('/')
  advance(7200_000)
  expect((await app.inject({ url: '/api/me', cookies })).json().calendarConnected).toBe(false)
  const before = api.requests.length
  const response = await app.inject({ method: 'POST', url: '/api/probe/subscribe', cookies, headers: { origin } })
  expect(response.statusCode).toBe(403)
  expect(api.requests).toHaveLength(before)
})
