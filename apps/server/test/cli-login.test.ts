import { randomUUID } from 'node:crypto'
import { ApiError, CliLoginInfo, CliLoginResponse, CliTokenList, CliTokenResponse, Me } from '@ospa/contract'
import { expect, it, onTestFinished } from 'vitest'
import { setCompany } from '../src/api.js'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { createSession } from '../src/session.js'
import { env } from './fixtures.js'
import { advance, api, app, config, db, lines, now, origin, session, sha, signIn } from './harness.js'

const name = '办公电脑'
const login = '/api/cli/login'
const tokens = '/api/cli/tokens'
const tenMinutes = 600_000
const lifetime = 90 * 86_400_000
const write = () => ({ origin, 'idempotency-key': randomUUID() })

function start(remoteAddress = '192.0.2.1') {
  return app.inject({ method: 'POST', url: login, remoteAddress, payload: { name } })
}

function poll(deviceCode: string, headers?: Record<string, string>) {
  return app.inject({ method: 'POST', url: '/api/cli/token', payload: { deviceCode }, headers })
}

async function issue(cookies: Record<string, string>) {
  const { userCode, deviceCode } = CliLoginResponse.parse((await start()).json())
  const url = login + '/' + userCode + '/approve'
  expect((await app.inject({ method: 'POST', url, cookies, headers: write() })).statusCode).toBe(204)
  const { token, user } = CliTokenResponse.parse((await poll(deviceCode)).json())
  return { headers: { authorization: 'Bearer ' + token }, user }
}

it('approves by session and issues exactly one token under concurrent polls without caching it', async () => {
  const cookies = await signIn()
  const response = await start()
  expect(response.statusCode).toBe(200)
  const { userCode, deviceCode, expiresAt, verifyUrl } = CliLoginResponse.parse(response.json())
  expect(verifyUrl).toBe(origin + '/?cli=' + userCode)
  expect(Date.parse(expiresAt)).toBe(now().getTime() + tenMinutes)
  const url = login + '/' + userCode
  expect((await app.inject({ url })).statusCode).toBe(401)
  const info = CliLoginInfo.parse((await app.inject({ url, cookies })).json())
  expect(info).toMatchObject({ name, userCode })
  expect(Date.parse(info.expiresAt)).toBe(Date.parse(expiresAt))
  expect((await poll(deviceCode)).statusCode).toBe(202)
  const approve = (headers: Record<string, string>) => app.inject({
    method: 'POST', url: url + '/approve', cookies, headers,
  })
  expect((await approve({ origin })).statusCode).toBe(400)
  const headers = write()
  expect((await approve(headers)).statusCode).toBe(204)
  expect((await approve(headers)).statusCode).toBe(204)
  const key = { 'idempotency-key': randomUUID() }
  const polls = await Promise.all([poll(deviceCode, key), poll(deviceCode, key)])
  expect(polls.map(r => r.statusCode).sort()).toEqual([200, 410])
  const success = polls.find(r => r.statusCode === 200)!
  expect(success.headers['cache-control']).toBe('no-store')
  const result = CliTokenResponse.parse(success.json())
  expect(result.user).toEqual(Me.parse((await app.inject({ url: '/api/me', cookies })).json()))
  expect(Date.parse(result.expiresAt)).toBe(now().getTime() + lifetime)
  const { rows } = await db.query<{ token_hash: Uint8Array }>('SELECT token_hash FROM cli_tokens')
  expect(rows).toHaveLength(1)
  expect(Buffer.from(rows[0]!.token_hash)).toEqual(sha(result.token))
  const saved = await db.tx(async tx => {
    await setCompany(tx, result.user.org)
    return tx.query('SELECT body FROM operations UNION ALL SELECT changes FROM activity')
  })
  expect(JSON.stringify([saved.rows, lines]).includes(result.token)).toBe(false)
  const read = () => app.inject({ url: '/api/me', headers: { authorization: 'Bearer ' + result.token } })
  advance(tenMinutes)
  await start()
  expect((await approve(headers)).statusCode).toBe(204)
  advance(lifetime - tenMinutes - 1)
  expect((await read()).statusCode).toBe(200)
  advance(1)
  expect((await read()).statusCode).toBe(401)
})

it('rejects a Bearer even with cookies, and distinguishes denial from expiration', async () => {
  const cookies = await signIn()
  const { headers } = await issue(cookies)
  const denied = CliLoginResponse.parse((await start()).json())
  const url = login + '/' + denied.userCode
  expect((await app.inject({ url, cookies, headers })).statusCode).toBe(401)
  for (const action of ['approve', 'deny']) {
    const result = await app.inject({ method: 'POST', url: url + '/' + action, cookies, headers: { ...write(), ...headers } })
    expect(result.statusCode).toBe(401)
  }
  expect((await app.inject({ method: 'POST', url: url + '/deny', cookies, headers: write() })).statusCode).toBe(204)
  expect((await poll(denied.deviceCode)).statusCode).toBe(403)
  const pending = CliLoginResponse.parse((await start()).json())
  advance(tenMinutes)
  const expired = await poll(pending.deviceCode)
  expect(expired.statusCode).toBe(410)
  expect(ApiError.parse(expired.json()).error.code).toBe('expired')
})

it('updates token usage only when the previous use is more than a minute old', async () => {
  const cookies = await signIn()
  const { headers } = await issue(cookies)
  async function lastUsed() {
    expect((await app.inject({ url: '/api/me', headers })).statusCode).toBe(200)
    const response = await app.inject({ url: tokens, cookies })
    return Date.parse(CliTokenList.parse(response.json()).items[0]!.lastUsedAt!)
  }
  const initial = advance(1000)
  expect(await lastUsed()).toBe(initial.getTime())
  advance(60_000)
  expect(await lastUsed()).toBe(initial.getTime())
  advance(1)
  expect(await lastUsed()).toBe(now().getTime())
})

it('limits token management to the owner and stops access on revocation, logout or deactivation', async () => {
  const manager = await signIn()
  const cookies = { [session]: await createSession(db, 'dm', { open_id: 'ou2', name: '小李' }, now()) }
  const first = await issue(cookies)
  const list = async (cookies: Record<string, string>) =>
    CliTokenList.parse((await app.inject({ url: tokens, cookies })).json()).items
  const [token] = await list(cookies)
  expect(token?.name).toBe(name)
  expect(await list(manager)).toEqual([])
  const revoke = (cookies: Record<string, string>) =>
    app.inject({ method: 'DELETE', url: tokens + '/' + token!.id, cookies, headers: { origin } })
  expect((await revoke(manager)).statusCode).toBe(404)
  const read = (headers: typeof first.headers) => app.inject({ url: '/api/me', headers, cookies: manager })
  expect((await read(first.headers)).statusCode).toBe(200)
  expect((await revoke(cookies)).statusCode).toBe(204)
  expect((await read(first.headers)).statusCode).toBe(401)
  expect(await list(cookies)).toEqual([])
  const second = await issue(cookies)
  const third = await issue(cookies)
  const logout = await app.inject({ method: 'POST', url: '/api/cli/logout',
    headers: { ...second.headers, 'idempotency-key': randomUUID() } })
  expect(logout.statusCode).toBe(204)
  expect((await read(second.headers)).statusCode).toBe(401)
  expect((await read(third.headers)).statusCode).toBe(200)
  const disabled = await app.inject({ method: 'PATCH', url: '/api/members/' + third.user.id,
    cookies: manager, headers: { origin }, payload: { active: false } })
  expect(disabled.statusCode).toBe(200)
  expect((await read(third.headers)).statusCode).toBe(401)
})

it('caps pending logins at twenty per IP even when two requests race for the last slot', async () => {
  for (let i = 0; i < 19; i++) expect((await start()).statusCode).toBe(200)
  const pair = await Promise.all([start(), start()])
  expect(pair.map(r => r.statusCode).sort()).toEqual([200, 429])
  expect((await start('192.0.2.2')).statusCode).toBe(200)
  advance(tenMinutes)
  expect((await start()).statusCode).toBe(200)
})

function forwardedLogin(remoteAddress: string, TRUSTED_PROXY?: string) {
  const server = buildApp({
    config: { ...loadConfig({ ...env, TRUSTED_PROXY }), webDist: config.webDist }, db, now, fetch: api.fetch,
  })
  onTestFinished(() => server.close())
  return (forwarded: string) => server.inject({
    method: 'POST', url: login, remoteAddress, headers: { 'x-forwarded-for': forwarded }, payload: { name },
  })
}

it('allows twenty pending logins per visitor behind a trusted gateway and stops at the first untrusted hop', async () => {
  const login = forwardedLogin('172.18.0.2', '172.18.0.0/16')
  for (const visitor of ['192.0.2.1', '2001:db8::2']) {
    for (let i = 0; i < 20; i++) expect((await login(visitor)).statusCode).toBe(200)
    expect((await login(visitor)).statusCode).toBe(429)
    expect((await login('198.51.100.1, ' + visitor)).statusCode).toBe(429)
  }
})

it.each([undefined, 'fd00::2'])('ignores forwarded addresses from an untrusted peer with TRUSTED_PROXY=%s',
  async trustedProxy => {
    const login = forwardedLogin('fd00::1', trustedProxy)
    for (let i = 0; i < 20; i++) expect((await login('192.0.2.1')).statusCode).toBe(200)
    expect((await login('192.0.2.2')).statusCode).toBe(429)
    expect((await db.query('SELECT DISTINCT ip FROM cli_logins')).rows).toEqual([{ ip: 'fd00::1' }])
  })

it('counts wrong codes across lookups and decisions per user for ten minutes', async () => {
  const cookies = await signIn()
  const other = { [session]: await createSession(db, 'dm', { open_id: 'ou2', name: '小李' }, now()) }
  const url = login + '/ABCD-EFGH'
  const wrong = () => app.inject({ method: 'POST', url: url + '/approve', cookies, headers: write() })
  for (let i = 0; i < 9; i++) expect((await app.inject({ url, cookies })).statusCode).toBe(404)
  expect((await wrong()).statusCode).toBe(404)
  const limited = await app.inject({ url, cookies })
  expect(limited.statusCode).toBe(429)
  expect(ApiError.parse(limited.json()).error.code).toBe('rate_limited')
  expect((await app.inject({ url, cookies: other })).statusCode).toBe(404)
  advance(tenMinutes + 1)
  expect((await wrong()).statusCode).toBe(404)
})
