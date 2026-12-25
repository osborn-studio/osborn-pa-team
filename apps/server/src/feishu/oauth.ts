import { z } from 'zod'
import { request } from './http.js'

interface Client {
  appId: string
  redirectUri: string
}

export function authorizeUrl(input: Client & { state: string, codeChallenge: string, scopes: string[] }) {
  const params = new URLSearchParams({
    client_id: input.appId,
    redirect_uri: input.redirectUri,
    response_type: 'code',
    state: input.state,
    code_challenge: input.codeChallenge,
    code_challenge_method: 'S256',
  })
  if (input.scopes.length) params.set('scope', input.scopes.join(' '))
  return 'https://accounts.feishu.cn/open-apis/authen/v1/authorize?' + params
}

const tokens = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.int().positive().optional(),
  refresh_token_expires_in: z.int().positive().optional(),
  scope: z.string().optional(),
})
const tokenUrl = 'https://open.feishu.cn/open-apis/authen/v2/oauth/token'

export type Tokens = z.infer<typeof tokens>

export function exchangeCode(
  input: Client & { appSecret: string, code: string, codeVerifier: string },
  fetch: typeof globalThis.fetch,
) {
  // Feishu currently supports PKCE only on v2 (v3 returns 20049).
  return request(fetch, tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'authorization_code', client_id: input.appId, client_secret: input.appSecret,
      code: input.code, redirect_uri: input.redirectUri, code_verifier: input.codeVerifier,
    }),
  }, tokens)
}

export function refresh(
  client: { appId: string, appSecret: string }, refreshToken: string, fetch: typeof globalThis.fetch,
) {
  return request(fetch, tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'refresh_token', client_id: client.appId, client_secret: client.appSecret,
      refresh_token: refreshToken,
    }),
  }, tokens.required({ refresh_token: true, expires_in: true }))
}

const profile = z.object({
  open_id: z.string().min(1),
  tenant_key: z.string().optional(),
  union_id: z.string().optional(),
  name: z.string(),
  avatar_url: z.string().optional(),
})

export type Profile = z.infer<typeof profile>

export async function getUserInfo(accessToken: string, fetch: typeof globalThis.fetch) {
  const { data } = await request(fetch, 'https://open.feishu.cn/open-apis/authen/v1/user_info', {
    method: 'GET', headers: { Authorization: 'Bearer ' + accessToken },
  }, z.object({ data: profile }))
  return data
}
