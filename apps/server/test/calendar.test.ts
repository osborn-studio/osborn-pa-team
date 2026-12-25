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

it('stores encrypted consent, reports the granted scope and removes the probe routes', async () => {
  const cookies = await signIn()
  const headers = { origin, 'idempotency-key': 'calendar-sync' }
  const me = async () => (await app.inject({ url: '/api/me', cookies })).json().calendar
  expect(await me()).toEqual({ status: 'off', lastSyncAt: null, failing: false })
  expect((await app.inject({ url: '/api/calendar/sync', method: 'POST', cookies, headers })).statusCode).toBe(403)
  const flow = await start(cookies)
  expect(flow.params.get('scope')).toBe('offline_access calendar:calendar')
  approve()
  expect((await callback(flow)).headers.location).toBe('/')
  const { rows: [row] } = await db.query<{
    user_id: string, access_token_enc: Uint8Array, refresh_token_enc: Uint8Array,
  }>('SELECT * FROM feishu_tokens')
  expect(row).toMatchObject({ scopes: ['offline_access', 'calendar:calendar:readonly'],
    access_expires_at: new Date(time + 7200_000), refresh_expires_at: new Date(time + 86400_000) })
  expect(unseal(config.tokenKey, row!.user_id, row!.access_token_enc)).toBe('access')
  expect(unseal(config.tokenKey, row!.user_id, row!.refresh_token_enc)).toBe('refresh')
  advance(7200_000)
  expect(await me()).toEqual({ status: 'read', lastSyncAt: null, failing: false })
  expect((await app.inject({ url: '/api/calendar/sync', method: 'POST', cookies, headers })).statusCode).toBe(204)
  expect((await app.inject({ url: '/api/probe', cookies })).statusCode).toBe(404)
  expect((await app.inject({ url: '/api/probe/subscribe', method: 'POST', cookies, headers })).statusCode).toBe(404)
  expect(lines.map(line => JSON.parse(line).event)).toEqual(['login.ok', 'calendar.ok'])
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
