import { z } from 'zod'
import { oauthError } from './feishu/http.js'

const event = z.enum([
  'login.ok', 'login.failed', 'calendar.ok', 'calendar.failed', 'sync.changed', 'sync.failed',
  'request.failed', 'event.ignored', 'event.failed', 'ws.error', 'ws.connected',
  'ws.reconnecting', 'server.failed', 'database.failed',
])
const authStage = z.enum([
  'state', 'attempt', 'cancelled', 'oauth_error', 'exchange', 'profile', 'tenant', 'person', 'save',
])
export type AuthStage = z.infer<typeof authStage>

// Never serialize the caller's object. Strip extra keys and reject non-scalar values.
const count = z.int().nonnegative().optional()
const fields = z.object({
  org: z.string().regex(/^[a-z][a-z0-9_-]*$/).optional(),
  userId: z.uuid().optional(),
  imported: count, updated: count, removed: count, pulled: count, pushed: count,
  purpose: z.enum(['login', 'calendar']).optional(),
  stage: authStage.or(z.enum(['token', 'primary', 'subscribe', 'view', 'get', 'apply',
    'create', 'patch', 'remove', 'finish', 'shape', 'config', 'database', 'migrate', 'listen'])).optional(),
  feishuCode: z.int().optional(),
  feishuError: oauthError.optional(),
  errorName: z.enum(['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'URIError',
    'AbortError', 'TimeoutError', 'AxiosError', 'AggregateError', 'DatabaseError', 'error', 'ZodError']).optional(),
  errorCode: z.string().regex(/^(?:[A-Z0-9]{5}|E[A-Z0-9_]{2,30}|FST_ERR_[A-Z_]{1,60})$/).optional(),
  status: z.int().min(100).max(599).optional(),
})
type Fields = z.infer<typeof fields> & { message?: never }
export type Logger = (key: z.infer<typeof event>, fields?: Fields) => void

export function errorFields(error: unknown) {
  const name = fields.shape.errorName.safeParse(error instanceof Error ? error.name : undefined)
  const code = fields.shape.errorCode.safeParse(
    error && typeof error === 'object' && 'code' in error ? error.code : undefined)
  return { errorName: name.data ?? 'Error', errorCode: code.data }
}

export function createLogger(write: (line: string, level: 'info' | 'error') => void): Logger {
  return (key, data = {}) => {
    if (!event.safeParse(key).success) return
    const level = key.endsWith('.failed') || key === 'ws.error' ? 'error' : 'info'
    const safe = data instanceof Error ? {} : fields.safeParse(data).data
    write(JSON.stringify({ time: new Date().toISOString(), level, event: key, ...safe }) + '\n', level)
  }
}

export const log = createLogger((line, level) => {
  const stream = level === 'error' ? process.stderr : process.stdout
  stream.write(line)
})
