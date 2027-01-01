import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { me, testHome, token } from './fake.js'

const old = 'https://osborn-pa.tailb3422a.ts.net'
const current = 'https://team.osbornstudio.ai'
const other = 'https://other.test'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

async function setup(env?: string, envToken?: string) {
  const { home, config } = testHome()
  mkdirSync(dirname(config), { recursive: true })
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  vi.stubEnv('OSPA_SERVER', env)
  vi.stubEnv('OSPA_TOKEN', envToken)
  const fetch = vi.fn(async (url: URL, init: RequestInit) => Response.json(me))
  vi.stubGlobal('fetch', fetch)
  // The client resolves the config path when the module is loaded.
  vi.resetModules()
  const { Client, hasLogin } = await import('../src/api.js')
  return { Client, hasLogin, config, fetch }
}

it.each([
  { source: 'default', envToken: 'override', expected: current },
  { source: 'old saved address', saved: old, expected: current },
  { source: 'other saved address', saved: other, expected: other },
  { source: 'OSPA_SERVER after migration', saved: old, env: current, expected: current },
  { source: 'OSPA_SERVER', saved: other, env: old, envToken: 'override', expected: old },
  { source: '--server', saved: current, env: other, envToken: 'override', server: old, expected: old },
])('uses the server from $source without rewriting the config', async ({ saved, env, envToken, server, expected }) => {
  const { Client, hasLogin, config, fetch } = await setup(env, envToken)
  const original = JSON.stringify({ server: saved, token })
  if (saved) writeFileSync(config, original)
  expect(hasLogin()).toBe(true)
  await new Client(server).call('GET /api/me')
  expect(fetch).toHaveBeenCalledOnce()
  const [url, init] = fetch.mock.calls[0]!
  expect(url.href).toBe(expected + '/api/me')
  expect(new Headers(init.headers).get('Authorization') === 'Bearer ' + (envToken ?? token)).toBe(true)
  if (saved) expect(readFileSync(config, 'utf8')).toBe(original)
  else expect(existsSync(config)).toBe(false)
})

it.each([current, undefined])('refuses a saved login for %s when OSPA_SERVER differs', async server => {
  const { Client, hasLogin, config, fetch } = await setup(other)
  writeFileSync(config, JSON.stringify({ server, token }))
  await expect(new Client().call('GET /api/me')).rejects.toMatchObject({
    code: 4, message: '登录信息属于另一台服务器。请运行 ospa login 重新登录，或同时设置 OSPA_TOKEN。',
  })
  expect(fetch).not.toHaveBeenCalled()
  expect(hasLogin()).toBe(false)
  vi.stubEnv('OSPA_SERVER', current)
  expect(hasLogin()).toBe(true)
})

it('keeps the saved login when logout used OSPA_TOKEN even if the values match', async () => {
  const { Client, config, fetch } = await setup(other, token)
  writeFileSync(config, JSON.stringify({ server: current, token }))
  fetch.mockResolvedValueOnce(new Response(null, { status: 204 }))
  await new Client().logout()
  expect(existsSync(config)).toBe(true)
})
