import { isDeepStrictEqual } from 'node:util'
import type { BlockStatus, Visibility } from '@ospa/contract'
import { readable } from './access.js'
import type { Context } from './api.js'
import { overlaps, pull, type Content, type Remote } from './calendar-event.js'
import type { Window } from './calendar-read.js'
import { removeImported } from './connections.js'
import { save } from './records.js'

interface Local {
  id: string
  version: number
  title: string | null
  resolved: string
  visibility: Visibility
  start_at: Date
  end_at: Date
  all_day: boolean
  status: BlockStatus
  deleted_at: Date | null
  sync: string
  remote_id: string | null
  key: string | null
  agreed: Content | null
}

async function blocks({ tx, user }: Context, id?: string) {
  // Resolve inherited titles with exactly the owner's read permissions.
  const { rows } = await tx.query<Local>(`
    SELECT b.id, b.version, b.title, b.visibility, b.start_at, b.end_at, b.all_day, b.status,
      b.deleted_at, b.sync, e.remote_id, e.key, e.agreed,
      COALESCE(b.title, t.title, g.title, '时间块') AS resolved
    FROM blocks b
    LEFT JOIN block_events e ON e.org = b.org AND e.block_id = b.id
    LEFT JOIN tasks t ON t.org = b.org AND t.id = b.task_id AND ${readable('task', 't')}
    LEFT JOIN goals g ON g.org = b.org AND g.id = b.goal_id AND ${readable('goal', 'g')}
    WHERE b.org = $1 AND b.owner_id = $2 AND b.source = 'app'
      AND ${id ? 'b.id = $3' : "(e.key IS NOT NULL OR b.sync = 'pending')"}
    ORDER BY b.id FOR UPDATE OF b`, id ? [user.org.slug, user.id, id] : [user.org.slug, user.id])
  return rows
}

function content(b: Local): Content {
  return { title: b.resolved, start: b.start_at.toISOString(), end: b.end_at.toISOString(),
    allDay: b.all_day, visibility: b.visibility === 'org' ? 'default' : 'private' }
}

function imported(e: Remote) {
  const { title, start, end, allDay, visibility } = e.content
  return { remote_id: e.id, title, start_at: start, end_at: end, all_day: allDay, url: e.url,
    visibility: visibility === 'private' ? 'private' : 'managers' }
}

async function importEvents(ctx: Context, events: Remote[]) {
  const { tx, user, now } = ctx
  const values = events.map(imported)
  const removed = await removeImported(ctx, values.map(e => e.remote_id))
  const { rows } = await tx.query<{ version: number }>(`
    INSERT INTO blocks AS b (org, owner_id, source, remote_id, title, start_at, end_at, all_day, visibility, url,
      created_at, updated_at)
    SELECT $1, $2, 'feishu', remote_id, title, start_at, end_at, all_day, visibility, url, $3, $3
    FROM jsonb_to_recordset($4::jsonb) AS x(remote_id text, title text, start_at timestamptz, end_at timestamptz,
      all_day boolean, visibility text, url text)
    ON CONFLICT (org, owner_id, source, remote_id) DO UPDATE SET
      (title, start_at, end_at, all_day, visibility, url, updated_at, version) =
      (EXCLUDED.title, EXCLUDED.start_at, EXCLUDED.end_at, EXCLUDED.all_day, EXCLUDED.visibility, EXCLUDED.url, $3,
        b.version + 1)
    WHERE (b.title, b.start_at, b.end_at, b.all_day, b.visibility, b.url) IS DISTINCT FROM
      (EXCLUDED.title, EXCLUDED.start_at, EXCLUDED.end_at, EXCLUDED.all_day, EXCLUDED.visibility, EXCLUDED.url)
    RETURNING version`, [user.org.slug, user.id, now, JSON.stringify(values)])
  const inserted = rows.filter(r => r.version === 1).length
  return { imported: inserted, updated: rows.length - inserted, removed }
}

async function unlink({ tx, user }: Context, id: string) {
  await tx.query('DELETE FROM block_events WHERE org = $1 AND block_id = $2', [user.org.slug, id])
}

async function state({ tx, user }: Context, id: string, sync: 'none' | 'synced' | 'failed') {
  await tx.query('UPDATE blocks SET sync = $3 WHERE org = $1 AND id = $2 AND sync <> $3', [user.org.slug, id, sync])
}

async function agree({ tx, user }: Context, id: string, remoteId: string, agreed: Content) {
  await tx.query(`UPDATE block_events SET remote_id = $3, agreed = $4
    WHERE org = $1 AND block_id = $2 AND (remote_id IS DISTINCT FROM $3 OR agreed IS DISTINCT FROM $4::jsonb)`,
  [user.org.slug, id, remoteId, JSON.stringify(agreed)])
}

function cancelled(b: Local) {
  return !!b.deleted_at || b.status === 'cancelled'
}

export async function reconcile(ctx: Context, window: Window, writable: boolean) {
  const { events, links, checked, from, to } = window
  const pending: { id: string, remove: boolean }[] = []
  let pulled = 0
  for (const b of await blocks(ctx)) {
    const event = links.get(b.id)
    const before = { ...b, start_at: b.start_at.toISOString(), end_at: b.end_at.toISOString() }
    const queued = writable && b.sync === 'pending'
    if (event === undefined) {
      if (queued && !b.remote_id && !checked.has(b.id)) pending.push({ id: b.id, remove: false })
      continue
    }
    if (event === null) {
      if (!b.deleted_at && b.status === 'planned') {
        await save(ctx, 'block', { status: 'cancelled' }, before, { action: 'feishu_cancel' })
        pulled++
      }
      await unlink(ctx, b.id)
      await state(ctx, b.id, 'none')
      continue
    }
    if (cancelled(b)) {
      if (event.series || (checked.has(b.id) && event.attendees?.some(a =>
        a.type !== 'resource' && a.user_id !== ctx.user.open_id && a.rsvp_status !== 'removed'))) {
        await unlink(ctx, b.id)
        await state(ctx, b.id, 'none')
        events.set(event.id, event)
        continue
      }
      events.delete(event.id)
      if (!b.remote_id) await agree(ctx, b.id, event.id, event.content)
      if (queued && checked.has(b.id) && event.attendees) pending.push({ id: b.id, remove: true })
      continue
    }
    if (event.series) {
      await save(ctx, 'block', { ...imported(event), source: 'feishu', status: 'planned',
        task_id: null, goal_id: null }, before, { action: 'feishu_update' })
      await state(ctx, b.id, 'none')
      await unlink(ctx, b.id)
      pulled++
      continue
    }
    events.delete(event.id)
    const changes = pull(b.agreed ?? event.content, event.content, content(b))
    if (changes) {
      await save(ctx, 'block', changes, before, { action: 'feishu_update' })
      pulled++
    }
    if (event.id !== b.remote_id || !isDeepStrictEqual(event.content, b.agreed)) {
      await agree(ctx, b.id, event.id, event.content)
    }
    if (queued) pending.push({ id: b.id, remove: false })
  }
  const imports = [...events.values()].filter((e): e is Remote => !!e && e.busy && overlaps(e.content, from, to))
  return { pending, counts: { ...await importEvents(ctx, imports), pulled, pushed: 0 } }
}

export async function prepare(ctx: Context, plan: { id: string, remove: boolean }, from: string) {
  const { id, remove } = plan
  const [b] = await blocks(ctx, id)
  if (!b || b.sync !== 'pending') return
  const local = content(b)
  if (!b.remote_id && (cancelled(b) || local.end <= from)) {
    await state(ctx, id, 'none')
    return
  }
  // A later cancellation must wait for its own attendee check.
  if (cancelled(b) !== remove) return
  let key = b.key
  if (!key) {
    // The first attempted body is the merge base if Feishu accepts a create but the answer is lost.
    const { rows } = await ctx.tx.query<{ key: string }>(`
      INSERT INTO block_events (org, user_id, block_id, agreed) VALUES ($1,$2,$3,$4) RETURNING key`,
    [ctx.user.org.slug, ctx.user.id, id, JSON.stringify(local)])
    key = rows[0]!.key
  }
  // Replaying a key returns the first creation, even if the block has since changed.
  const outgoing = !b.remote_id && b.agreed ? b.agreed : local
  return { id, version: b.version, outgoing, key, remoteId: b.remote_id, agreed: b.agreed, remove }
}

export type Push = NonNullable<Awaited<ReturnType<typeof prepare>>>

export async function acknowledge(ctx: Context, push: Push, remoteId: string | null, failed: boolean) {
  const [current] = await blocks(ctx, push.id)
  if (!current || current.key !== push.key) return
  if (failed) {
    if (!push.remoteId) await unlink(ctx, push.id)
  } else if (remoteId) await agree(ctx, push.id, remoteId, push.outgoing)
  else await unlink(ctx, push.id)
  // Renaming an inherited title queues a block without raising its version.
  if (current.version === push.version && isDeepStrictEqual(content(current), push.outgoing)) {
    await state(ctx, push.id, failed ? 'failed' : remoteId ? 'synced' : 'none')
  }
}
