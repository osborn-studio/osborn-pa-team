import { z } from 'zod'

export class FeishuError extends Error {
  constructor(readonly code?: number, readonly error?: z.infer<typeof oauthError>,
    readonly status?: number, readonly retryAfter?: number) {
    super('Feishu request failed')
  }
}

export const oauthError = z.enum([
  'invalid_request', 'invalid_client', 'invalid_grant', 'unauthorized_client',
  'unsupported_grant_type', 'invalid_scope', 'access_denied', 'server_error',
  'temporarily_unavailable', 'invalid_token', 'insufficient_scope',
])
const envelope = z.object({ code: z.number().optional(), error: oauthError.optional().catch(undefined) })
const limited = new Set([190004, 190005, 190010])

function retryAfter(response?: Response, code?: number) {
  if (!response || (response.status !== 429 && !limited.has(code ?? 0))) return
  const reset = Number(response.headers.get('x-ogw-ratelimit-reset'))
  if (Number.isSafeInteger(reset) && reset > 0) return Math.min(reset, 3600)
}

export async function request<T>(
  fetch: typeof globalThis.fetch, url: string, init: RequestInit, schema: z.ZodType<T>,
): Promise<T> {
  let response: Response | undefined
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000), redirect: 'error' })
    const body: unknown = await response.json()
    const { code, error } = envelope.parse(body)
    const result = schema.safeParse(body)
    if (response.status !== 200 || (code !== undefined && code !== 0) || !result.success) {
      throw new FeishuError(code, error, response.status, retryAfter(response, code))
    }
    return result.data
  } catch (err) {
    // Neither transport errors nor validation details are safe to propagate.
    if (err instanceof FeishuError) throw err
    throw new FeishuError(undefined, undefined, response?.status, retryAfter(response))
  }
}
