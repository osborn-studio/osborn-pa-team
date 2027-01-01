import type { Context } from './api.js'
import type { Deps } from './app.js'
import { acknowledge, prepare, reconcile, type Push } from './calendar-blocks.js'
import { blockUrl, createFields, patchFields } from './calendar-event.js'
import { readWindow, stored, verify } from './calendar-read.js'
import { calendar, primaryCalendar, refusal, subscribe, type Calendar } from './feishu/calendar.js'
import { FeishuError } from './feishu/http.js'
import { errorFields } from './log.js'
import type { User } from './session.js'
import { accessToken, MissingGrant } from './tokens.js'

interface Connection {
  org: string
  can_write: boolean
  calendar_id: string | null
  subscribed_at: Date | null
  failures: number
}
class Stopped extends Error {}

const expired = new Set([20037, 20064, 20073, 20026, 20024, 20010, 20008, 20066])
const retry = [5, 30, 120, 600]
type Stage = 'token' | 'primary' | 'subscribe' | 'view' | 'get' | 'apply' | 'create' | 'patch' | 'remove' | 'finish'

async function send(api: Calendar, push: Push, origin: string) {
  const { outgoing, remoteId, agreed, key, id } = push
  if (!remoteId) {
    return { id: await api.create(key, createFields(outgoing, blockUrl(origin, id))), changed: true }
  }
  if (push.remove) {
    await api.remove(remoteId)
    return { id: null, changed: true }
  }
  const fields = patchFields(outgoing, agreed ?? undefined)
  const changed = Object.keys(fields).length > 0
  if (changed) await api.patch(remoteId, { ...fields, need_notification: false })
  return { id: remoteId, changed }
}

async function round(deps: Deps, userId: string) {
  const { db, config, fetch, log, now } = deps
  let org: string | undefined
  let calendarId: string | null = null
  let sealedToken: Uint8Array | null = null
  let stage: Stage = 'token'
  let counts: Awaited<ReturnType<typeof reconcile>>['counts'] | undefined

  function locked<T>(run: (ctx: Context, connection: Connection) => Promise<T>) {
    return db.tx(async tx => {
      const { rows: [row] } = await tx.query<Connection & Omit<User, 'org' | 'token_id'>>(`
        SELECT c.org, c.can_write, c.calendar_id, c.subscribed_at, c.failures,
          u.id, u.open_id, u.name, u.avatar_url, u.role, u.app_access AS app
        FROM calendar_connections c JOIN users u ON u.org = c.org AND u.id = c.user_id
        WHERE c.user_id = $1 AND c.status = 'ok' AND u.active FOR UPDATE OF c`, [userId])
      const company = row && config.orgs.get(row.org)
      if (!row || !company || (calendarId && row.calendar_id !== calendarId)) throw new Stopped()
      org = row.org
      await tx.query(`SELECT set_config('app.org', $1, true), set_config('app.viewer', $2, true),
        set_config('app.role', $3, true)`, [org, userId, row.role])
      const user = { ...row, org: company, token_id: null }
      return run({ tx, user, now: now() }, row)
    })
  }

  function failure(error: unknown) {
    const fields = error instanceof FeishuError ? { feishuCode: error.code, status: error.status } : errorFields(error)
    log('sync.failed', { org, userId, stage, ...fields })
  }

  try {
    const { token, connection, grant } = await locked(async ({ tx }, connection) => {
      const token = await accessToken({ ...deps, db: tx }, userId)
      // Capture this grant after any refresh so a late failure cannot penalize renewed consent.
      const { rows: [grant] } = await tx.query<{ access_token_enc: Uint8Array }>(`
        UPDATE calendar_connections c SET requested_at = NULL FROM feishu_tokens t
        WHERE c.user_id = $1 AND t.user_id = c.user_id RETURNING t.access_token_enc`, [userId])
      return { token, connection, grant }
    })
    sealedToken = grant!.access_token_enc
    calendarId = connection.calendar_id
    if (!calendarId || !connection.subscribed_at || +now() - +connection.subscribed_at >= 86400_000) {
      stage = 'primary'
      const id = await primaryCalendar(fetch, token)
      // Remember the attempt, including failures, so notifications never trigger a subscription loop.
      await locked(({ tx, now }) => tx.query(`UPDATE calendar_connections SET calendar_id = $2, subscribed_at = $3
        WHERE user_id = $1`, [userId, id, now]))
      calendarId = id
      stage = 'subscribe'
      try {
        await subscribe(fetch, token, id)
      } catch (error) {
        failure(error)
      }
    }

    const api = calendar(fetch, token, calendarId)
    stage = 'view'
    const window = await readWindow(api, now())
    stage = 'get'
    const snapshot = await locked(ctx => stored(ctx, window))
    await verify(api, window, snapshot)
    stage = 'apply'
    const result = await locked((ctx, c) => reconcile(ctx, window, c.can_write))
    counts = result.counts

    for (const plan of result.pending) {
      stage = 'apply'
      const push = await locked(async (ctx, c) => c.can_write && await prepare(ctx, plan, window.from))
      if (!push) continue
      stage = push.remove ? 'remove' : push.remoteId ? 'patch' : 'create'
      let sent
      try {
        sent = await send(api, push, config.publicOrigin)
      } catch (error) {
        if (!refusal(error)) throw error
        failure(error)
        await locked(ctx => acknowledge(ctx, push, null, true))
        continue
      }
      await locked(ctx => acknowledge(ctx, push, sent.id, false))
      if (sent.changed) counts.pushed++
    }

    stage = 'finish'
    await locked(({ tx, now }) => tx.query(`UPDATE calendar_connections SET last_sync_at = $2,
      next_run_at = $3, failures = 0, last_error = NULL WHERE user_id = $1`,
    [userId, now, new Date(+now + 300_000)]))
  } catch (error) {
    if (error instanceof Stopped) return
    failure(error)
    const e = error instanceof FeishuError ? error : undefined
    const stop = error instanceof MissingGrant || e?.code === 99991679 ||
      (stage === 'token' && expired.has(e?.code ?? 0))
    try {
      await locked(({ tx, now }, c) => {
        const wait = Math.max(retry[c.failures] ?? 600, e?.retryAfter ?? 0)
        return tx.query(`UPDATE calendar_connections SET status = $2, failures = failures + 1, last_error = $3,
          next_run_at = $4 WHERE user_id = $1 AND ($5::bytea IS NULL OR
            EXISTS (SELECT FROM feishu_tokens WHERE user_id = $1 AND access_token_enc = $5))`,
        [userId, stop ? 'expired' : 'ok', stage, new Date(+now + wait * 1000), sealedToken])
      })
    } catch (cause) {
      if (!(cause instanceof Stopped)) throw cause
    }
  } finally {
    if (counts && Object.values(counts).some(Boolean)) log('sync.changed', { org, userId, ...counts })
  }
}

const running = new Map<string, Promise<void>>()
export function syncRound(deps: Deps, userId: string) {
  const existing = running.get(userId)
  if (existing) return existing
  // This lock spans several commits and is released on connection loss.
  const work = deps.db.session(async db => {
    const { rows } = await db.query<{ acquired: boolean }>(
      'SELECT pg_try_advisory_lock(728317, hashtext($1)) AS acquired', [userId])
    if (!rows[0]?.acquired) return
    try {
      await round({ ...deps, db }, userId)
    } finally {
      await db.query('SELECT pg_advisory_unlock(728317, hashtext($1))', [userId])
    }
  }).finally(() => running.delete(userId))
  running.set(userId, work)
  return work
}

export function startSync(deps: Deps) {
  let polling: Promise<void> | undefined
  let closed = false
  const active = new Set<Promise<void>>()
  const failed = (error: unknown) => deps.log('database.failed', errorFields(error))
  async function poll() {
    const { rows } = await deps.db.query<{ user_id: string }>(`
      SELECT c.user_id FROM calendar_connections c JOIN users u ON u.org = c.org AND u.id = c.user_id
      WHERE u.active AND c.status = 'ok' AND c.org = ANY($1::text[]) AND c.user_id <> ALL($2::uuid[])
        AND (c.next_run_at <= $3 OR (c.failures = 0 AND c.requested_at <= $3::timestamptz - interval '1 second'))
      ORDER BY c.next_run_at, c.user_id LIMIT $4`,
    [[...deps.config.orgs.keys()], [...running.keys()], deps.now(), 4 - active.size])
    if (closed) return
    for (const { user_id } of rows) {
      const work = syncRound(deps, user_id).catch(failed).finally(() => active.delete(work))
      active.add(work)
    }
  }
  const timer = setInterval(() => {
    if (!polling && active.size < 4) polling = poll().catch(failed).finally(() => { polling = undefined })
  }, 1000).unref()
  return {
    async close() {
      closed = true
      clearInterval(timer)
      await polling
      await Promise.all(active)
    },
  }
}
