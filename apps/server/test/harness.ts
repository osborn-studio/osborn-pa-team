import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, beforeEach, expect } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { migrate } from '../src/db/migrate.js'
import { createLogger } from '../src/log.js'
import { database } from './database.js'
import { env, fakeFetch } from './fixtures.js'

const { db, close } = database()
const config = { ...loadConfig(env), webDist: fileURLToPath(new URL('./site/', import.meta.url)) }
let api = fakeFetch()
let time = 0
const now = () => new Date(time)
export const lines: string[] = []
const app = buildApp({
  log: createLogger(line => lines.push(line)),
  config, db, now, fetch: (...args) => api.fetch(...args),
  events: { status: org => org === 'dm' ? 'connected' : 'down' },
})
const session = '__Host-ospa_session'
const login = '__Host-ospa_login'
const origin = config.publicOrigin
const profile = { tenant_key: 'dm-tenant', open_id: 'ou1', name: '小王', avatar_url: 'https://example.org/a' }
const sha = (value: string) => createHash('sha256').update(value).digest()

beforeAll(async () => { await migrate(db) }, 20000)
afterAll(async () => {
  try {
    await app.close()
  } finally {
    await close()
  }
})
beforeEach(async () => {
  lines.length = 0
  api = fakeFetch()
  time = Date.parse('2026-12-23T08:00:00Z')
  await db.query('TRUNCATE users, login_attempts, probe_events, ref_counters, cli_logins CASCADE')
})

async function start(cookies: Record<string, string> = {}) {
  const url = cookies[session] ? '/auth/feishu/calendar' : '/auth/feishu/start'
  const response = await app.inject({ url, cookies })
  expect(response.statusCode).toBe(302)
  const params = new URL(response.headers.location!).searchParams
  const state = params.get('state')!
  expect(response.cookies).toContainEqual(expect.objectContaining({
    name: login, value: state, secure: true, httpOnly: true, path: '/', sameSite: 'Lax', maxAge: 600,
  }))
  return { state, cookies: { ...cookies, [login]: state }, params }
}

function callback(flow: { state: string, cookies: Record<string, string> }, extra = 'code=grant') {
  return app.inject({ url: '/auth/feishu/callback?state=' + flow.state + '&' + extra, cookies: flow.cookies })
}

function approve(user = profile) {
  api.reply({ code: 0, access_token: 'access', refresh_token: 'refresh', expires_in: 7200,
    refresh_token_expires_in: 86400, scope: 'offline_access calendar:calendar:readonly' })
  api.reply({ code: 0, data: user })
}

async function signIn() {
  const flow = await start()
  approve()
  const response = await callback(flow)
  expect(response.headers.location).toBe('/')
  const token = response.cookies.find(cookie => cookie.name === session)!.value
  return { [session]: token }
}

async function counts() {
  const { rows } = await db.query(`SELECT
    (SELECT count(*)::int FROM users) AS users,
    (SELECT count(*)::int FROM sessions) AS sessions,
    (SELECT count(*)::int FROM feishu_tokens) AS tokens`)
  return rows[0]
}

function advance(ms: number) {
  time += ms
  return now()
}

export {
  db, config, api, app, time, now, advance, session, login, origin, profile,
  sha, start, callback, approve, signIn, counts,
}
