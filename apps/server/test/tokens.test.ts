import { expect, it } from 'vitest'
import { unseal } from '../src/crypto/seal.js'
import { accessToken, MissingGrant } from '../src/tokens.js'
import { advance, api, approve, callback, config, db, now, signIn, start } from './harness.js'

async function connect() {
  const cookies = await signIn()
  approve()
  expect((await callback(await start(cookies))).headers.location).toBe('/')
  const { rows: [user] } = await db.query<{ id: string }>('SELECT id FROM users')
  return () => accessToken({ db, config, now, fetch: api.fetch, log: () => {} }, user!.id)
}

it('uses the single-use refresh token once and stores a new sealed pair without changing the queue', async () => {
  const token = await connect()
  const before = await db.query('SELECT * FROM calendar_connections')
  const count = api.requests.length
  advance(6900_000 - 1)
  expect(await token()).toBe('access')
  expect(api.requests).toHaveLength(count)
  advance(1)
  api.reply({ code: 0, access_token: 'new access', expires_in: 7200, refresh_token: 'new refresh',
    refresh_token_expires_in: 36000 })
  expect(await Promise.all([token(), token()])).toEqual(['new access', 'new access'])
  expect(api.requests).toHaveLength(count + 1)
  const request = api.requests.at(-1)!
  expect(request.url).toBe('https://open.feishu.cn/open-apis/authen/v2/oauth/token')
  expect(request.method).toBe('POST')
  expect(await request.json()).toEqual({
    grant_type: 'refresh_token', client_id: 'cli_dm', client_secret: 'private-value', refresh_token: 'refresh',
  })
  const { rows: [row] } = await db.query<{
    user_id: string, access_token_enc: Uint8Array, refresh_token_enc: Uint8Array,
  }>('SELECT * FROM feishu_tokens')
  expect(unseal(config.tokenKey, row!.user_id, row!.access_token_enc)).toBe('new access')
  expect(unseal(config.tokenKey, row!.user_id, row!.refresh_token_enc)).toBe('new refresh')
  expect(row).toMatchObject({ scopes: ['offline_access', 'calendar:calendar:readonly'],
    access_expires_at: new Date(+now() + 7200_000), refresh_expires_at: new Date(+now() + 36000_000) })
  expect(await db.query('SELECT * FROM calendar_connections')).toEqual(before)
})

it('leaves the stored pair intact on a failed refresh and refuses expired refresh tokens locally', async () => {
  const token = await connect()
  const before = await db.query('SELECT * FROM feishu_tokens')
  advance(7200_000)
  api.reply({ code: 20064 }, 400)
  await expect(token()).rejects.toMatchObject({ code: 20064, status: 400 })
  api.reply({ code: 0, access_token: 'incomplete', expires_in: 1000 })
  await expect(token()).rejects.toThrow()
  expect(await db.query('SELECT * FROM feishu_tokens')).toEqual(before)
  advance(86400_000)
  const count = api.requests.length
  await expect(token()).rejects.toBeInstanceOf(MissingGrant)
  expect(api.requests).toHaveLength(count)
})

it('queues only future app blocks on write consent and restores an expired connection', async () => {
  const cookies = await signIn()
  const grant = async (scope: string) => {
    const flow = await start(cookies)
    expect(flow.params.get('scope')).toBe('offline_access calendar:calendar')
    approve(undefined, scope)
    expect((await callback(flow)).headers.location).toBe('/')
  }
  const queue = () => db.tx(async tx => {
    await tx.query("SELECT set_config('app.org', 'dm', true)")
    return (await tx.query('SELECT title, sync, version FROM blocks ORDER BY title')).rows
  })
  await db.tx(async tx => {
    await tx.query("SELECT set_config('app.org', 'dm', true)")
    await tx.query(`INSERT INTO blocks (org, owner_id, title, source, start_at, end_at)
      SELECT org, id, title, source, ends - interval '1 hour', ends FROM users CROSS JOIN (VALUES
        ('ended', 'app', $1::timestamptz),
        ('future', 'app', $1::timestamptz + interval '1 day'),
        ('import', 'feishu', $1::timestamptz + interval '1 day')
      ) AS data(title, source, ends)`, [now()])
  })
  await grant('offline_access calendar:calendar:readonly')
  expect(await queue()).toMatchObject([{ sync: 'none' }, { sync: 'none' }, { sync: 'none' }])
  await db.query(`UPDATE calendar_connections SET status = 'expired', failures = 2,
    last_error = 'token', subscribed_at = $1`, [now()])
  advance(100)
  await grant('offline_access calendar:calendar')
  expect((await db.query('SELECT * FROM calendar_connections')).rows).toMatchObject([
    { can_write: true, status: 'ok', failures: 0, next_run_at: now(), last_error: null, subscribed_at: null },
  ])
  expect(await queue()).toEqual([
    { title: 'ended', sync: 'none', version: 1 },
    { title: 'future', sync: 'pending', version: 1 },
    { title: 'import', sync: 'none', version: 1 },
  ])
})
