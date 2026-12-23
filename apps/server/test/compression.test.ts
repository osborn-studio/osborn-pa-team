import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { CliLoginResponse, CliTokenResponse } from '@ospa/contract'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { api, app, config, db, now, origin, signIn } from './harness.js'

const scratch = process.env.OSSTACK_SCRATCH_ROOT || join(tmpdir(), 'osstack')
const immutable = 'public, max-age=31536000, immutable'
const files = {
  '/index.html': '<html>' + '首页'.repeat(200) + '</html>',
  '/assets/index-abc.js': 'console.log("hello")\n'.repeat(100),
  '/assets/index-def.css': '.title{color:red}'.repeat(100),
  '/assets/icon-abc.svg': '<svg>' + ' '.repeat(1024) + '</svg>',
  '/cli/ospa.mjs': '#!/usr/bin/env node\n' + '// cli\n'.repeat(200),
}
let root: string
let site: ReturnType<typeof buildApp>

beforeAll(() => {
  mkdirSync(scratch, { recursive: true })
  root = mkdtempSync(join(scratch, 'ospa-static-'))
  mkdirSync(join(root, 'assets'))
  mkdirSync(join(root, 'cli'))
  for (const [name, data] of Object.entries(files)) writeFileSync(join(root, name), data)
  writeFileSync(join(root, 'small.js'), 'x'.repeat(1024))
  execFileSync(process.execPath, [resolve(import.meta.dirname, '../../web/precompress.mjs'), root])
  site = buildApp({ config: { ...config, webDist: root }, db, now, fetch: api.fetch, events: { status: () => 'down' } })
})

afterAll(async () => {
  await site?.close()
  if (root) rmSync(root, { recursive: true, force: true })
})

it.each([
  ['/assets/index-abc.js', files['/assets/index-abc.js'], immutable],
  ['/assets/index-def.css', files['/assets/index-def.css'], immutable],
  ['/assets/icon-abc.svg', files['/assets/icon-abc.svg'], immutable],
  ['/cli/ospa.mjs', files['/cli/ospa.mjs'], 'no-cache'],
  ['/index.html', files['/index.html'], 'no-cache'],
  ['/', files['/index.html'], 'no-cache'],
  ['/deep/link?org=dm', files['/index.html'], 'no-cache'],
])('negotiates and revalidates %s', async (url, data, cache) => {
  for (const [accept, encoding, decode] of [
    ['gzip, br', 'br', brotliDecompressSync],
    ['gzip', 'gzip', gunzipSync],
    ['', undefined, (body: Buffer) => body],
  ] as const) {
    const headers = accept ? { 'accept-encoding': accept } : {}
    const response = await site.inject({ url, headers })
    expect(response.statusCode).toBe(200)
    expect(response.headers['content-encoding']).toBe(encoding)
    expect(response.headers.vary).toMatch(/accept-encoding/i)
    expect(response.headers['cache-control']).toBe(cache)
    expect(decode(response.rawPayload)).toEqual(Buffer.from(data))
    expect(response.headers.etag).toBeTruthy()
    const fresh = await site.inject({ url, headers: { ...headers, 'if-none-match': response.headers.etag! } })
    expect(fresh.statusCode).toBe(304)
    expect(fresh.headers['cache-control']).toBe(cache)
    expect(fresh.body).toBe('')
  }
})

it('keeps files of exactly 1 KiB uncompressed', async () => {
  const response = await site.inject({ url: '/small.js', headers: { 'accept-encoding': 'gzip, br' } })
  expect(response.headers['content-encoding']).toBeUndefined()
  expect(response.body).toBe('x'.repeat(1024))
})

it('does not fall back to the SPA for missing assets or CLI downloads', async () => {
  for (const url of ['/assets/old.js', '/cli/missing.mjs']) {
    const response = await site.inject({ url, headers: { 'accept-encoding': 'gzip, br' } })
    expect(response.statusCode).toBe(404)
    expect(response.headers['content-type']).toContain('application/json')
  }
})

const large = { text: '任务'.repeat(200) }
const gzip = { 'accept-encoding': 'gzip' }
app.get('/api/large', async () => large)
app.get('/api/encoded', async (_, reply) => reply.header('Content-Encoding', 'identity').send(large))
app.get('/api/empty', async (_, reply) => reply.code(204).send())
app.get('/auth/large', async () => large)

it('gzips large JSON by byte length only when accepted and keeps no-store', async () => {
  const url = '/api/large'
  for (const accept of ['br, GZip;q=0.8', '*']) {
    const response = await app.inject({ url, headers: { 'accept-encoding': accept } })
    expect(response.headers['cache-control']).toBe('no-store')
    expect(response.headers['content-encoding']).toBe('gzip')
    expect(response.headers.vary).toMatch(/accept-encoding/i)
    expect(gunzipSync(response.rawPayload).toString()).toBe(JSON.stringify(large))
  }
  for (const accept of ['', 'br', 'gzip;q=0, *']) {
    const response = await app.inject({ url, headers: accept ? { 'accept-encoding': accept } : {} })
    expect(response.headers['content-encoding']).toBeUndefined()
    expect(response.json()).toEqual(large)
  }
})

it('skips small, empty, encoded and auth responses', async () => {
  const small = await app.inject({ url: '/api/me', cookies: await signIn(), headers: gzip })
  expect(small.statusCode).toBe(200)
  expect(small.headers['content-encoding']).toBeUndefined()
  const empty = await app.inject({ url: '/api/empty', headers: gzip })
  expect(empty.statusCode).toBe(204)
  expect(empty.headers['content-encoding']).toBeUndefined()
  const encoded = await app.inject({ url: '/api/encoded', headers: gzip })
  expect(encoded.headers['content-encoding']).toBe('identity')
  expect(encoded.json()).toEqual(large)
  const auth = await app.inject({ url: '/auth/large', headers: gzip })
  expect(auth.headers['content-encoding']).toBeUndefined()
  expect(auth.json()).toEqual(large)
})

// Make both secret-bearing responses large enough to exercise the route exclusions.
app.addHook('preSerialization', async (req, _, payload) =>
  req.headers['x-pad'] ? { payload, ...large } : payload)

it('never compresses CLI login codes or tokens', async () => {
  const cookies = await signIn()
  const headers = { ...gzip, 'x-pad': 'yes' }
  const login = await app.inject({ method: 'POST', url: '/api/cli/login', headers, payload: { name: '电脑' } })
  const { userCode, deviceCode } = CliLoginResponse.parse(login.json().payload)
  const approved = await app.inject({ method: 'POST', url: '/api/cli/login/' + userCode + '/approve',
    cookies, headers: { origin, 'idempotency-key': 'approve-1' } })
  expect(approved.statusCode).toBe(204)
  const token = await app.inject({ method: 'POST', url: '/api/cli/token', headers, payload: { deviceCode } })
  CliTokenResponse.parse(token.json().payload)
  for (const response of [login, token]) {
    expect(response.statusCode).toBe(200)
    expect(response.rawPayload.length).toBeGreaterThan(1024)
    expect(response.headers['cache-control']).toBe('no-store')
    expect(response.headers['content-encoding']).toBeUndefined()
  }
})
