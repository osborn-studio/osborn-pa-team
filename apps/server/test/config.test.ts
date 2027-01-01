import { expect, it } from 'vitest'
import { loadConfig } from '../src/config.js'
import { env } from './fixtures.js'

it('reports all missing and invalid keys together without values', () => {
  const read = () => loadConfig({
    ORGS: 'dm,other', PORT: 'private-port', TOKEN_KEY: 'private-key', TRUSTED_PROXY: 'private-gateway',
  })
  for (const key of ['PUBLIC_ORIGIN', 'TRUSTED_PROXY', 'DATABASE_URL', 'TOKEN_KEY', 'PORT',
    ...['DM', 'OTHER'].flatMap(org => ['NAME','APP_ID','APP_SECRET','TENANT_KEY'].map(k => `ORG_${org}_${k}`))]) {
    expect(read).toThrow(key)
  }
  expect(read).not.toThrow(/private/)
  expect(() => loadConfig({})).toThrow('ORGS')
})

it('allows http localhost only outside production', () => {
  const local = { ...env, PUBLIC_ORIGIN: 'http://localhost:5173' }
  expect(loadConfig(local).port).toBe(3000)
  expect(() => loadConfig({ ...local, NODE_ENV: 'production' })).toThrow('PUBLIC_ORIGIN')
})

it('trusts no proxy by default or with an empty setting', () => {
  expect(loadConfig(env).trustedProxy).toBeUndefined()
  expect(loadConfig({ ...env, TRUSTED_PROXY: '' }).trustedProxy).toBeUndefined()
})

it.each(['172.18.0.2', '172.18.0.0/16', '192.0.2.1/32', '::1', 'fd00::/64', '2001:db8::1/128'])(
  'accepts a single trusted proxy address or range %s', TRUSTED_PROXY => {
    expect(loadConfig({ ...env, TRUSTED_PROXY }).trustedProxy).toBe(TRUSTED_PROXY)
  })

it.each([
  'true', '1', 'loopback', 'gateway', ' ', '10.0.0.1,10.0.0.2', '10.0.0.1:80', '256.0.0.1', '::g',
  '0.0.0.0/0', '10.0.0.0/0', '::/0', 'fd00::/0', '10.0.0.0/33', 'fd00::/129', 'fd00::/1.5',
  '10.0.0.1/', '10.0.0.1/24/8', '10.0.0.1/255.255.255.0',
])('rejects invalid TRUSTED_PROXY %s', TRUSTED_PROXY => {
  expect(() => loadConfig({ ...env, TRUSTED_PROXY })).toThrow('Invalid configuration keys: TRUSTED_PROXY')
})

it.each(['http://example.org', 'https://example.org/path', 'https://user@example.org', 'https://example.org?x'])(
  'rejects %s as an origin', PUBLIC_ORIGIN => {
    expect(() => loadConfig({ ...env, PUBLIC_ORIGIN })).toThrow('PUBLIC_ORIGIN')
  })

it('lists malformed URLs together with unrelated errors', () => {
  const read = () => loadConfig({ ...env, DATABASE_URL: 'sensitive', PORT: '0' })
  expect(read).toThrow(/DATABASE_URL.*PORT/)
  expect(read).not.toThrow(/sensitive/)
})

it('reports missing fields of valid orgs even if a different slug is malformed', () => {
  const read = () => loadConfig({ ...env, ORGS: 'dm,other,bad?' })
  expect(read).toThrow('ORGS')
  expect(read).toThrow('ORG_OTHER_APP_SECRET')
  expect(read).not.toThrow('bad?')
})
