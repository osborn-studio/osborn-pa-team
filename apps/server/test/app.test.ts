import { expect, it, onTestFinished, vi } from 'vitest'
import { buildApp } from '../src/app.js'
import { database } from './database.js'
import { api, app, approve, config, db, now, advance, login, origin, session, signIn } from './harness.js'

it('serves health and the SPA with security headers, excluding API and auth paths', async () => {
  const response = await app.inject('/healthz')
  expect(response.statusCode).toBe(200)
  expect(response.json()).toEqual({ ok: true })
  expect(response.headers).toMatchObject({
    'content-security-policy': "default-src 'self'; img-src 'self' https: data:; frame-ancestors 'self' https://*.feishu.cn",
    'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff',
  })
  for (const path of ['/', '/deep/link?org=dm']) expect((await app.inject(path)).body).toContain('test site')
  expect((await app.inject('/asset.txt')).body.trim()).toBe('asset')
  for (const path of ['/auth', '/api']) {
    expect((await app.inject(path)).statusCode).toBe(404)
  }
})

const disabled = '这家公司还没有开通 Osborn PA 团队版，请联系管理员开通。'
it.each([
  ['/auth/feishu/start?org=banyuan', 404, disabled, null],
  ['/auth/feishu/start?org=%3Cscript%3E', 404, disabled, null],
  ['/auth/feishu/start?org=dm&org=dm', 404, disabled, null],
  ['/auth/feishu/start', 404, '请从飞书工作台打开 Osborn PA 团队版。', null],
  ['/auth/feishu/calendar', 401, '登录已过期，请重新登录。', '重新登录'],
  ['/auth/feishu/start?org=dm', 500, '暂时无法登录，请稍后重试。', '重试'],
  ['/auth/no', 404, '页面不存在。', null],
] as const)('returns a non-empty HTML error for GET %s', async (url, status, message, link) => {
  if (url === '/auth/feishu/start') config.orgs.set('other', { ...config.orgs.get('dm')!, slug: 'other' })
  const query = status === 500 ? vi.spyOn(db, 'query').mockRejectedValueOnce(new Error('private')) : undefined
  try {
    const response = await app.inject(url)
    expect(response.statusCode).toBe(status)
    expect(response.body.trim()).not.toBe('')
    expect(response.headers).toMatchObject({
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    })
    expect(response.body).toContain('<html lang="zh-CN">')
    expect(response.body).toContain('<meta charset="utf-8">')
    expect(response.body).toContain('<meta name="viewport"')
    expect(response.body).toContain('<meta name="color-scheme" content="light dark">')
    expect(response.body).toMatch(/<title>[^<]+<\/title>/)
    expect(response.body).toContain(message)
    expect(response.body).not.toMatch(/banyuan|script|private|<style|style=/i)
    if (link) expect(response.body).toContain(`<a href="/">${link}</a>`)
    else expect(response.body).not.toMatch(/<a\b/i)
  } finally {
    query?.mockRestore()
    config.orgs.delete('other')
  }
})

it.each([
  ['GET', '/auth/feishu/start', { authorization: 'Bearer ospa_test' }, 401, 'unauthorized'],
  ['GET', '/auth/no', { authorization: 'Bearer ospa_test' }, 404, 'not_found'],
  ['GET', '/api/no', {}, 404, 'not_found'],
  ['POST', '/auth/no', { origin }, 404, 'not_found'],
] as const)('keeps %s %s errors in JSON', async (method, url, headers, status, code) => {
  const response = await app.inject({ method, url, headers })
  expect(response.statusCode).toBe(status)
  expect(response.headers['content-type']).toContain('application/json')
  expect(response.json().error.code).toBe(code)
})

it('rejects unauthenticated API requests', async () => {
  expect((await app.inject('/api/me')).statusCode).toBe(401)
  expect((await app.inject({ method: 'POST', url: '/api/calendar/sync', headers: { origin } })).statusCode).toBe(401)
  expect((await app.inject({ method: 'DELETE', url: '/api/calendar', headers: { origin } })).statusCode).toBe(401)
})

it('no longer serves probe routes', async () => {
  expect((await app.inject('/api/probe')).statusCode).toBe(404)
  expect((await app.inject({ method: 'POST', url: '/api/probe/subscribe', headers: { origin } })).statusCode).toBe(404)
})

it('expires the session at 30 days', async () => {
  const cookies = await signIn()
  advance(2592000_000)
  expect((await app.inject({ url: '/api/me', cookies })).statusCode).toBe(401)
})

it('blocks missing or foreign origins and invalidates the session on logout', async () => {
  const cookies = await signIn()
  for (const url of ['/auth/logout', '/api/calendar/sync']) {
    for (const headers of [{}, { origin: origin + '.evil' }]) {
      expect((await app.inject({ url, cookies, headers, method: 'POST' })).statusCode).toBe(403)
    }
  }
  expect((await app.inject({ url: '/api/me', cookies })).statusCode).toBe(200)
  const logout = await app.inject({ url: '/auth/logout', cookies, headers: { origin }, method: 'POST' })
  expect(logout.statusCode).toBe(204)
  expect(logout.cookies).toContainEqual(expect.objectContaining({ name: session, value: '', maxAge: 0 }))
  expect((await app.inject({ url: '/api/me', cookies })).statusCode).toBe(401)
})

it('keeps sign-in URLs, secure cookies and Origin checks independent of forwarded host and protocol', async () => {
  const remoteAddress = 'fd00::1'
  const server = buildApp({ config: { ...config, trustedProxy: remoteAddress }, db, now, fetch: api.fetch, log: () => {} })
  onTestFinished(() => server.close())
  const headers = {
    'x-forwarded-host': 'other.example.org', 'x-forwarded-proto': 'http', 'x-forwarded-for': '192.0.2.1',
  }
  const cli = await server.inject({
    remoteAddress, headers, method: 'POST', url: '/api/cli/login', payload: { name: '电脑' },
  })
  const { verifyUrl, userCode } = cli.json()
  expect(verifyUrl).toBe(origin + '/?cli=' + userCode)
  expect((await db.query('SELECT ip FROM cli_logins')).rows).toEqual([{ ip: '192.0.2.1' }])

  const start = await server.inject({ remoteAddress, headers, url: '/auth/feishu/start' })
  const params = new URL(start.headers.location!).searchParams
  expect(params.get('redirect_uri')).toBe(origin + '/auth/feishu/callback')
  const state = params.get('state')!
  expect(start.cookies).toContainEqual(expect.objectContaining({ name: login, secure: true, value: state }))
  approve()
  const result = await server.inject({ remoteAddress, headers, cookies: { [login]: state },
    url: '/auth/feishu/callback?state=' + state + '&code=grant' })
  expect(result.headers.location).toBe('/')
  expect(await api.requests[0]?.json()).toMatchObject({ redirect_uri: origin + '/auth/feishu/callback' })
  const cookie = result.cookies.find(c => c.name === session)!
  expect(cookie.secure).toBe(true)
  expect(cookie).not.toHaveProperty('domain')
  const logout = (origin: string) => server.inject({ remoteAddress, headers: { ...headers, origin },
    method: 'POST', url: '/auth/logout', cookies: { [session]: cookie.value } })
  expect((await logout('http://other.example.org')).statusCode).toBe(403)
  expect((await logout(origin)).statusCode).toBe(204)
})

it('returns 503 if the database is unavailable', async () => {
  const unavailable = database()
  await unavailable.close()
  const server = buildApp({ config, db: unavailable.db, now, fetch: api.fetch })
  try {
    expect((await server.inject('/healthz')).statusCode).toBe(503)
  } finally {
    await server.close()
  }
}, 20000)
