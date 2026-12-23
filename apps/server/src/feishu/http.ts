import { z } from 'zod'

export class FeishuError extends Error {
  constructor(readonly code?: number, readonly error?: z.infer<typeof oauthError>) {
    super('Feishu request failed')
  }
}

export const oauthError = z.enum([
  'invalid_request', 'invalid_client', 'invalid_grant', 'unauthorized_client',
  'unsupported_grant_type', 'invalid_scope', 'access_denied', 'server_error',
  'temporarily_unavailable', 'invalid_token', 'insufficient_scope',
])
const envelope = z.object({ code: z.number().optional(), error: oauthError.optional().catch(undefined) })

export async function request<T>(
  fetch: typeof globalThis.fetch, url: string, init: RequestInit, schema: z.ZodType<T>,
): Promise<T> {
  try {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000), redirect: 'error' })
    const body: unknown = await response.json()
    const { code, error } = envelope.parse(body)
    const result = schema.safeParse(body)
    if (response.status !== 200 || (code !== undefined && code !== 0) || !result.success) {
      throw new FeishuError(code, error)
    }
    return result.data
  } catch (err) {
    // Neither transport errors nor validation details are safe to propagate.
    if (err instanceof FeishuError) throw err
    throw new FeishuError()
  }
}
