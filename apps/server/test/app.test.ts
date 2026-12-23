import { expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { database } from './database.js'
import { api, app, config, now, advance, origin, session, signIn } from './harness.js'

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
  for (const path of ['/auth', '/api', '/api/no', '/auth/no']) {
    expect((await app.inject(path)).statusCode).toBe(404)
  }
})

it('rejects unknown orgs and unauthenticated calendar and probe requests', async () => {
  expect((await app.inject('/auth/feishu/start?org=unknown')).statusCode).toBe(404)
  for (const path of ['/auth/feishu/calendar', '/api/me', '/api/probe']) {
    expect((await app.inject(path)).statusCode).toBe(401)
  }
  expect((await app.inject({ method: 'POST', url: '/api/probe/subscribe', headers: { origin } })).statusCode).toBe(401)
})

it('expires the session at 30 days', async () => {
  const cookies = await signIn()
  advance(2592000_000)
  expect((await app.inject({ url: '/api/me', cookies })).statusCode).toBe(401)
})

it('blocks missing or foreign origins and invalidates the session on logout', async () => {
  const cookies = await signIn()
  for (const url of ['/auth/logout', '/api/probe/subscribe']) {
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

it('returns 503 if the database is unavailable', async () => {
  const unavailable = database()
  await unavailable.close()
  const server = buildApp({ config, db: unavailable.db, now, fetch: api.fetch, events: { status: () => 'down' } })
  try {
    expect((await server.inject('/healthz')).statusCode).toBe(503)
  } finally {
    await server.close()
  }
}, 20000)
