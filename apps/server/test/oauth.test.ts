import { expect, it } from 'vitest'
import { authorizeUrl, exchangeCode, getUserInfo } from '../src/feishu/oauth.js'
import { fakeFetch } from './fixtures.js'

const client = { appId: 'cli', redirectUri: 'https://pa.example.org/auth/feishu/callback' }
const grant = { ...client, appSecret: 'secret-value', code: 'private-code', codeVerifier: 'verifier' }

it('builds the exact PKCE URL, omitting empty scope', () => {
  const start = { ...client, state: 'abc', codeChallenge: 'challenge' }
  const url = 'https://accounts.feishu.cn/open-apis/authen/v1/authorize?client_id=cli&redirect_uri=https%3A%2F%2Fpa.example.org%2Fauth%2Ffeishu%2Fcallback&response_type=code&state=abc&code_challenge=challenge&code_challenge_method=S256'
  expect(authorizeUrl({ ...start, scopes: [] })).toBe(url)
  expect(authorizeUrl({ ...start, scopes: ['offline_access', 'calendar:calendar:readonly'] }))
    .toBe(url + '&scope=offline_access+calendar%3Acalendar%3Areadonly')
})

it('exchanges with PKCE and uses the bearer token for user info', async () => {
  const api = fakeFetch()
  api.reply({ access_token: 'abc' })
  api.reply({ code: 0, data: { open_id: 'ou', tenant_key: 't', name: '李' } })
  const tokens = await exchangeCode(grant, api.fetch)
  await getUserInfo(tokens.access_token, api.fetch)
  const [post, get] = api.requests
  expect(post?.url).toBe('https://open.feishu.cn/open-apis/authen/v2/oauth/token')
  expect(post?.method).toBe('POST')
  expect(post?.headers.get('content-type')).toBe('application/json')
  expect(await post?.json()).toEqual({
    grant_type: 'authorization_code', client_id: 'cli', client_secret: 'secret-value',
    redirect_uri: client.redirectUri, code: 'private-code', code_verifier: 'verifier',
  })
  expect(get?.url).toBe('https://open.feishu.cn/open-apis/authen/v1/user_info')
  expect(get?.method).toBe('GET')
  expect(get?.headers.get('authorization')).toBe('Bearer abc')
})

it('rejects business errors on 200 and keeps only safe error identifiers', async () => {
  const api = fakeFetch()
  api.reply({ code: 123, error: 'invalid_grant', access_token: 'token-value',
    error_description: 'private-code secret-value token-value' })
  const result = exchangeCode(grant, api.fetch)
  await expect(result).rejects.toMatchObject({ code: 123, error: 'invalid_grant' })
  await expect(result).rejects.not.toThrow(/private-code|secret-value|token-value/)
})

it('requires HTTP 200 and a nonempty token, and sanitizes transport errors', async () => {
  const api = fakeFetch()
  api.reply({ access_token: 'abc' }, 201)
  api.reply({ code: 0 })
  await expect(exchangeCode(grant, api.fetch)).rejects.toThrow()
  await expect(exchangeCode(grant, api.fetch)).rejects.toThrow()
  await expect(getUserInfo('token-value', async () => { throw new Error('token-value') }))
    .rejects.not.toThrow('token-value')
})

it('does not expose a credential echoed as the OAuth error identifier', async () => {
  const api = fakeFetch()
  api.reply({ code: 99, error: 'private_token', access_token: 'private_token' })
  const failure = exchangeCode({ ...grant, code: 'private_token' }, api.fetch)
  await expect(failure).rejects.toMatchObject({ code: 99, error: undefined })
})

it('preserves status and retry seconds even without a JSON error body', async () => {
  const headers = { 'x-ogw-ratelimit-reset': '36' }
  await expect(exchangeCode(grant, async () => new Response('private', { status: 429, headers })))
    .rejects.toMatchObject({ status: 429, retryAfter: 36 })
  await expect(exchangeCode(grant, async () => Response.json({ code: 190004 }, { headers })))
    .rejects.toMatchObject({ status: 200, code: 190004, retryAfter: 36 })
  await expect(exchangeCode(grant, async () => new Response('', {
    status: 503, headers: { 'x-ogw-ratelimit-reset': 'private' },
  }))).rejects.toMatchObject({ status: 503, retryAfter: undefined })
})
