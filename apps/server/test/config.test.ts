import { expect, it } from 'vitest'
import { loadConfig } from '../src/config.js'
import { env } from './fixtures.js'

it('reports all missing and invalid keys together without values', () => {
  const read = () => loadConfig({ ORGS: 'dm,other', PORT: 'private-port', TOKEN_KEY: 'private-key' })
  for (const key of ['PUBLIC_ORIGIN', 'DATABASE_URL', 'TOKEN_KEY', 'PORT',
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
