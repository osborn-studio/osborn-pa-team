import { expect, it, vi } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { env } from './fixtures.js'
import {
  lines, signIn, db, api, app, time, now, advance, session, login, origin, profile, sha, start, callback, approve, counts,
} from './harness.js'

it('binds PKCE and org to the attempt, then sets a hashed 30-day session', async () => {
  const flow = await start()
  expect(flow.params.has('scope')).toBe(false)
  const { rows: [attempt] } = await db.query<{ code_verifier: string, expires_at: Date }>(
    'SELECT * FROM login_attempts WHERE state_hash = $1', [sha(flow.state)])
  expect(attempt?.expires_at.getTime()).toBe(time + 600_000)
  expect(sha(attempt!.code_verifier).toString('base64url')).toBe(flow.params.get('code_challenge'))
  approve()
  const result = await callback(flow, 'code=grant&org=other')
  expect(result.statusCode).toBe(302)
  expect(result.headers.location).toBe('/')
  expect(await api.requests[0]?.json()).toMatchObject({
    code_verifier: attempt?.code_verifier, client_id: 'cli_dm', redirect_uri: origin + '/auth/feishu/callback',
  })
  const cookie = result.cookies.find(c => c.name === session)!
  expect(cookie).toMatchObject({ secure: true, httpOnly: true, path: '/', sameSite: 'Lax', maxAge: 2592000 })
  expect(cookie).not.toHaveProperty('domain')
  expect(Buffer.from(cookie.value, 'base64url')).toHaveLength(32)
  const { rows } = await db.query<{ user_id: string, expires_at: Date }>(
    'SELECT user_id, expires_at FROM sessions WHERE token_hash = $1', [sha(cookie.value)])
  expect(rows).toEqual([{ user_id: expect.any(String), expires_at: new Date(time + 2592000_000) }])
  const person = { id: rows[0]!.user_id, name: '小王', avatarUrl: profile.avatar_url }
  const me = await app.inject({ url: '/api/me', cookies: { [session]: cookie.value } })
  expect(me.json()).toEqual({
    ...person, org: 'dm', orgName: '町萌', role: 'manager', app: null, canSeeMe: [{ ...person, app: false }],
    calendar: { status: 'off', lastSyncAt: null, failing: false },
  })
  expect(await counts()).toEqual({ users: 1, sessions: 1, tokens: 0 })
})

it.each(['wrong cookie', 'unknown', 'expired', 'reused'])('rejects %s state before exchange', async reason => {
  const flow = await start()
  if (reason === 'wrong cookie') flow.cookies[login] = 'x'.repeat(43)
  if (reason === 'unknown') flow.cookies[login] = flow.state = 'x'.repeat(43)
  if (reason === 'expired') advance(600_000)
  if (reason === 'reused') {
    approve()
    await callback(flow)
  }
  const before = api.requests.length
  expect((await callback(flow)).headers.location).toBe('/?login=failed')
  expect(JSON.parse(lines.at(-1)!)).toMatchObject({
    event: 'login.failed', stage: reason === 'wrong cookie' ? 'state' : 'attempt',
  })
  expect(api.requests).toHaveLength(before)
})

it('consumes state atomically during concurrent callbacks', async () => {
  const flow = await start()
  approve()
  approve()
  const responses = await Promise.all([callback(flow), callback(flow)])
  expect(responses.map(r => r.headers.location).sort()).toEqual(['/', '/?login=failed'])
  expect(await counts()).toEqual({ users: 1, sessions: 1, tokens: 0 })
  expect(api.requests).toHaveLength(2)
})

it('consumes access_denied without exchange and distinguishes cancellation from failure', async () => {
  const flow = await start()
  expect((await callback(flow, 'error=access_denied')).headers.location).toBe('/?login=cancelled')
  expect((await callback(flow)).headers.location).toBe('/?login=failed')
  expect(JSON.parse(lines[0]!)).toMatchObject({ event: 'login.failed', stage: 'cancelled' })
  expect(api.requests).toHaveLength(0)
  api.reply({ code: 42 })
  expect((await callback(await start())).headers.location).toBe('/?login=failed')
})

it('writes nothing for a foreign tenant', async () => {
  approve({ ...profile, tenant_key: 'wrong' })
  const response = await callback(await start())
  expect(response.statusCode).toBe(403)
  expect(response.headers['content-type']).toBe('text/html; charset=utf-8')
  expect(response.body).toContain('<html lang="zh-CN">')
  expect(response.body).toContain('<meta name="color-scheme" content="light dark">')
  expect(response.body).toContain('该飞书账号不属于此企业。')
  expect(response.body).not.toMatch(/<a\b/i)
  expect(await counts()).toEqual({ users: 0, sessions: 0, tokens: 0 })
})

it('uses the selected org for both exchange and tenant validation with multiple orgs', async () => {
  const second = loadConfig({ ...env, ORGS: 'dm,two', ORG_TWO_NAME: 'Two', ORG_TWO_APP_ID: 'cli_two',
    ORG_TWO_APP_SECRET: 'secret-two', ORG_TWO_TENANT_KEY: 'tenant-two' })
  const multi = buildApp({ config: second, db, now, fetch: api.fetch })
  try {
    expect((await multi.inject('/auth/feishu/start')).statusCode).toBe(404)
    const start = await multi.inject('/auth/feishu/start?org=two')
    const state = new URL(start.headers.location!).searchParams.get('state')!
    approve({ ...profile, tenant_key: 'tenant-two' })
    const response = await multi.inject({ url: '/auth/feishu/callback?org=dm&state=' + state + '&code=grant',
      cookies: { [login]: state } })
    expect(response.headers.location).toBe('/')
    expect(await api.requests[0]?.json()).toMatchObject({ client_id: 'cli_two', client_secret: 'secret-two' })
    expect((await db.query('SELECT org FROM users')).rows).toEqual([{ org: 'two' }])
  } finally {
    await multi.close()
  }
})

it('logs exchange, tenant and storage failures without disclosing callback secrets', async () => {
  const code = 'private-grant'
  const foreign = 'foreign-tenant'
  const flows = [await start(), await start(), await start()] as const
  const { rows } = await db.query<{ code_verifier: string }>('SELECT code_verifier FROM login_attempts')
  const secrets = [code, ...flows.map(f => f.state), ...rows.map(r => r.code_verifier), 'access', 'refresh',
    env.ORG_DM_APP_SECRET, profile.tenant_key, foreign, profile.open_id, profile.name, profile.avatar_url]
  const details = secrets.join(' ')
  api.reply({ code: 42, error: 'invalid_grant', error_description: details })
  await callback(flows[0], 'code=' + code)
  approve({ ...profile, tenant_key: foreign })
  await callback(flows[1], 'code=' + code)
  approve()
  const tx = vi.spyOn(db, 'tx').mockRejectedValueOnce(Object.assign(new Error(details), { code: '23505' }))
  try {
    await callback(flows[2], 'code=' + code)
  } finally {
    tx.mockRestore()
  }
  expect(lines.map(line => JSON.parse(line))).toMatchObject([
    { event: 'login.failed', stage: 'exchange', feishuCode: 42, feishuError: 'invalid_grant' },
    { event: 'login.failed', stage: 'tenant' },
    { event: 'login.failed', stage: 'save' },
  ])
  for (const secret of secrets) expect(lines.join('')).not.toContain(secret)
})

it('reports only safe error metadata on unhandled route failures', async () => {
  const query = vi.spyOn(db, 'query').mockRejectedValueOnce(Object.assign(new Error('private'), { code: '23505' }))
  try {
    const response = await app.inject('/auth/feishu/start')
    expect(response.statusCode).toBe(500)
    expect(response.body).not.toMatch(/private|23505|Error/)
    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0]!)).toEqual({ time: expect.any(String), level: 'error',
      event: 'request.failed', errorName: 'Error', errorCode: '23505' })
  } finally {
    query.mockRestore()
  }
})

it.each(['login', 'calendar'])('prunes only expired attempts when starting %s', async purpose => {
  const cookies = await signIn()
  await start()
  advance(1)
  const live = await start(cookies)
  advance(599999)
  const fresh = await start(purpose === 'calendar' ? cookies : {})
  const { rows } = await db.query<{ state_hash: Uint8Array }>('SELECT state_hash FROM login_attempts ORDER BY expires_at')
  expect(rows.map(r => Buffer.from(r.state_hash))).toEqual([live, fresh].map(flow => sha(flow.state)))
})

it('distinguishes OAuth redirects from profile failures without echoing provider text', async () => {
  await callback(await start(), 'error=private')
  api.reply({ code: 0, access_token: 'private' })
  api.reply({ code: 43, error: 'private' })
  await callback(await start())
  expect(lines.map(line => JSON.parse(line))).toMatchObject([
    { event: 'login.failed', stage: 'oauth_error' },
    { event: 'login.failed', stage: 'profile', feishuCode: 43 },
  ])
  expect(lines.join('')).not.toContain('private')
})

it('prevents enrollment or identity changes in restored-member mode while keeping authorized sign-in', async () => {
  const guarded = buildApp({ config: loadConfig({ ...env, EXISTING_MEMBERS_ONLY: 'true' }), db, now, fetch: api.fetch })
  const attempt = async (person: typeof profile & { union_id?: string }) => {
    const start = await guarded.inject('/auth/feishu/start')
    const state = new URL(start.headers.location!).searchParams.get('state')!
    approve(person)
    return guarded.inject({ url: '/auth/feishu/callback?state=' + state + '&code=grant', cookies: { [login]: state } })
  }
  try {
    expect((await attempt(profile)).headers.location).toBe('/?login=failed')
    expect(await counts()).toEqual({ users: 0, sessions: 0, tokens: 0 })
    await signIn()
    await db.query("UPDATE users SET union_id = 'original'")
    for (const person of [{ ...profile, open_id: 'not_enrolled' }, { ...profile, union_id: 'different' }]) {
      expect((await attempt(person)).headers.location).toBe('/?login=failed')
    }
    expect((await attempt(profile)).headers.location).toBe('/')
    expect((await db.query('SELECT role,union_id FROM users')).rows).toEqual([{ role: 'manager', union_id: 'original' }])
    await db.query('UPDATE users SET active = false')
    expect((await attempt(profile)).headers.location).toBe('/?login=failed')
    expect(await counts()).toEqual({ users: 1, sessions: 2, tokens: 0 })
  } finally { await guarded.close() }
})

it('limits an explicitly selected primary read scope to separate calendar consent', async () => {
  expect(() => loadConfig({ ...env, FEISHU_PRIMARY_SCOPE: 'unrelated' })).toThrow('FEISHU_PRIMARY_SCOPE')
  const config = loadConfig({ ...env, FEISHU_PRIMARY_SCOPE: 'calendar:calendar:readonly' })
  const custom = buildApp({ config, db, now, fetch: api.fetch })
  try {
    const cookies = await signIn()
    const enter = await custom.inject('/auth/feishu/start')
    expect(new URL(enter.headers.location!).searchParams.has('scope')).toBe(false)
    const consent = await custom.inject({ url: '/auth/feishu/calendar', cookies })
    expect(new URL(consent.headers.location!).searchParams.get('scope'))
      .toBe('offline_access calendar:calendar calendar:calendar:readonly')
  } finally { await custom.close() }
})
