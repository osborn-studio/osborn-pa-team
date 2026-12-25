import { Bucket, PersonalEvent, PersonalGoal, type ImportCounts, type ImportPersonal, type ImportResult } from '@ospa/contract'
import { legacyGoalPriorityFromNote, stripLegacyGoalPriority, toLocalDate, wallParts, wallToInstant } from '@ospa/rules'
import type { FastifyInstance } from 'fastify'
import { readable, tables } from './access.js'
import type { Context, Register } from './api.js'
import { activity, lockCalendar, lockTree, nextRef, save } from './records.js'

type Kind = 'goal' | 'block'
type Fields = Record<string, string | number | null>
type Stored = Fields & { id: string, version: number }
const sources = { goal: 'personal_goal', block: 'personal_event' }
const invalidText = /[\0\uD800-\uDFFF]/u

function title(text: string) {
  return text.slice(0, 200).replace(/[\uD800-\uDBFF]$/, '').trimEnd()
}

function goalFields(goal: PersonalGoal) {
  const { importanceManual, urgencyManual } = legacyGoalPriorityFromNote(goal.note)
  const note = stripLegacyGoalPriority(goal.note)
  const cancelled = goal.archived || goal.status === 'archived' || goal.status === 'cancelled'
  const done = !cancelled && (goal.done || goal.status === 'done')
  return {
    title: title(goal.text), note: goal.text.length > 200 ? [goal.text, note].filter(Boolean).join('\n\n') : note,
    importance: importanceManual, urgency: urgencyManual,
    bucket: Bucket.safeParse(goal.effective_horizon).data ?? 'inbox',
    status: cancelled ? 'cancelled' : done ? 'done' : 'open',
    done_at: done && goal.done_at ? new Date(goal.done_at).toISOString() : null,
    due_date: toLocalDate(goal.due_at) ?? goal.target_date ?? null,
  }
}

function blockFields(event: PersonalEvent) {
  function instant(time: string) {
    const minute = wallToInstant(event.date + 'T' + time.slice(0, 5), event.timezone || undefined)!
    return minute + Date.parse('1970-01-01T' + time + 'Z') % 60_000
  }
  if (!event.time_start) return
  const start = instant(event.time_start)
  const end = event.time_end ? instant(event.time_end) : start + 3_600_000
  if (end <= start || end - start > 86_400_000) return
  return {
    title: title(event.title), start_at: new Date(start).toISOString(), end_at: new Date(end).toISOString(),
    status: event.status === 'cancelled' ? 'cancelled' : event.done || event.status === 'done' ? 'done' : 'planned',
  }
}

async function write(ctx: Context, type: Kind, sourceId: string, fields: Fields,
  parent: string | null, updated: string | null) {
  const { tx, user, now } = ctx
  const key = [user.org.slug, user.id, sources[type], sourceId]
  const { rows: [source] } = await tx.query<{ id: string, imported_version: number, parent_source_id: string | null }>(`
    SELECT ${type}_id AS id, imported_version, parent_source_id FROM import_sources
    WHERE org = $1 AND owner_id = $2 AND source = $3 AND source_id = $4`, key)
  let before: Stored | undefined
  if (source) {
    const { rows: [row] } = await tx.query<{ data: Stored }>(`
      SELECT to_jsonb(r) AS data FROM ${tables[type]} r
      WHERE r.id = $1 AND r.owner_id = $2 AND r.version = $3 AND ${readable(type, 'r')} FOR UPDATE`,
    [source.id, user.id, source.imported_version])
    if (!row) return 'skipped'
    before = row.data
    for (const field of ['done_at', 'start_at', 'end_at']) {
      if (before[field]) before[field] = new Date(before[field]).toISOString()
    }
    if (Object.keys(fields).every(k => fields[k] === row.data[k])) {
      if (source.parent_source_id === parent) return 'unchanged'
      await tx.query(`UPDATE import_sources SET parent_source_id = $5, source_updated_at = $6, imported_at = $7
        WHERE org = $1 AND owner_id = $2 AND source = $3 AND source_id = $4`, [...key, parent, updated, now])
      return 'unchanged'
    }
  }
  if (type === 'goal') {
    if (!before) fields.ref = await nextRef(ctx, 'G')
    fields.last_shift_date = wallParts(now).date
  }
  const id = await save(ctx, type, { ...fields, owner_id: user.id }, before)
  await tx.query(`INSERT INTO import_sources
    (org, owner_id, source, source_id, ${type}_id, imported_version, parent_source_id, source_updated_at, imported_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
    ON CONFLICT (org, owner_id, source, source_id) DO UPDATE SET
      imported_version = EXCLUDED.imported_version, parent_source_id = EXCLUDED.parent_source_id,
      source_updated_at = EXCLUDED.source_updated_at, imported_at = EXCLUDED.imported_at`,
  [...key, id, (before?.version ?? 0) + 1, parent, updated, now])
  return before ? 'updated' : 'created'
}

async function linkParents(ctx: Context, type: Kind, written: Set<string>, unchanged: Set<string>, newGoals: string[]) {
  const { tx, user, now } = ctx
  const column = type === 'goal' ? 'parent_id' : 'goal_id'
  const { rows } = await tx.query<{ id: string, source_id: string, parent: string | null, previous: string | null,
    visibility: string }>(`
    SELECT r.id, s.source_id, r.visibility, r.${column} AS previous, p.id AS parent
    FROM import_sources s JOIN ${tables[type]} r ON r.id = s.${type}_id AND r.owner_id = s.owner_id
    LEFT JOIN import_sources ps ON ps.owner_id = s.owner_id AND ps.source = $3 AND ps.source_id = s.parent_source_id
    LEFT JOIN LATERAL (SELECT g.id FROM goals g WHERE g.id = ps.goal_id AND g.owner_id = s.owner_id
      AND ${readable('goal', 'g')} FOR SHARE) p ON true
    WHERE s.owner_id = $1 AND s.source = $2 AND r.version = s.imported_version AND ${readable(type, 'r')}
      AND (s.source_id = ANY($4::text[]) OR s.parent_source_id = ANY($5::text[]))
      AND r.${column} IS DISTINCT FROM p.id
    ORDER BY p.id NULLS FIRST FOR UPDATE OF r`,
  [user.id, sources[type], sources.goal, [...written, ...unchanged], newGoals])
  let linked = 0
  // A move can become valid once another goal in this batch has changed parent.
  let pending = rows
  while (pending.length) {
    const retry = []
    for (const row of pending) {
      if (type === 'goal' && row.parent) {
        const cycle = await tx.query(`WITH RECURSIVE ancestors AS (
          SELECT id, parent_id FROM goals WHERE id = $1
          UNION SELECT g.id, g.parent_id FROM goals g JOIN ancestors a ON g.id = a.parent_id
        ) SELECT id FROM ancestors WHERE id = $2`, [row.parent, row.id])
        if (cycle.rows.length) {
          retry.push(row)
          continue
        }
      }
      const before = { id: row.id, visibility: row.visibility, [column]: row.previous }
      const change = { [column]: row.parent }
      if (written.has(row.source_id)) {
        // The current import already advanced this record's version.
        await tx.query(`UPDATE ${tables[type]} SET ${column} = $1 WHERE id = $2 AND owner_id = $3`,
          [row.parent, row.id, user.id])
        await activity(ctx, type, row.id, 'update', before, change)
      } else {
        await save(ctx, type, change, before)
        await tx.query(`UPDATE import_sources SET imported_version = imported_version + 1, imported_at = $4
          WHERE owner_id = $1 AND source = $2 AND source_id = $3`, [user.id, sources[type], row.source_id, now])
        if (unchanged.has(row.source_id)) linked++
      }
    }
    if (retry.length === pending.length) break
    pending = retry
  }
  return linked
}

async function importPersonal(ctx: Context & { body: ImportPersonal }) {
  await lockTree(ctx)
  const empty = { created: 0, updated: 0, unchanged: 0, skipped: 0 }
  const result: ImportResult = { goals: { ...empty }, events: { ...empty }, skipped: [] }
  const visibility = ctx.body.visibility ?? 'private'
  const newGoals: string[] = []
  for (const type of ['goal', 'block'] as const) {
    if (type === 'block') await lockCalendar(ctx)
    const key = type === 'goal' ? 'goals' : 'events'
    const written = new Set<string>()
    const unchanged = new Set<string>()
    for (const row of ctx.body[key]) {
      function skip(reason: string) {
        result[key].skipped++
        const sourceId = typeof row.id === 'string' ? row.id.replace(/[\0\uD800-\uDFFF]/gu, '�') : row.id
        result.skipped.push({ sourceId, reason })
      }
      const parsed = (type === 'goal' ? PersonalGoal : PersonalEvent).safeParse(row)
      if (!parsed.success) {
        skip(type === 'goal' ? '目标内容或日期格式有误。' : '日程内容或时间格式有误。')
        continue
      }
      const item = parsed.data
      const parentId = 'text' in item ? item.parent_goal_id : item.goal_id
      const parent = parentId == null ? null : String(parentId)
      const sourceId = String(item.id)
      if (Object.values(item).some(v => typeof v === 'string' && invalidText.test(v))) {
        skip('记录含有无效字符。')
        continue
      }
      if (type === 'goal' && sourceId === parent) {
        skip('目标不能设为自己的上级。')
        continue
      }
      let fields: Fields | undefined
      try {
        fields = 'text' in item ? goalFields(item) : blockFields(item)
      } catch {
        skip('日期、时区或优先级格式有误。')
        continue
      }
      if (!fields) {
        skip('日程缺少开始时间或时长无效。')
        continue
      }
      const updated = 'text' in item ? item.updated_at ?? null : null
      let outcome: keyof ImportCounts | undefined
      // A PostgreSQL data error (such as year zero or an oversized index key) must not abort valid rows.
      await ctx.tx.query('SAVEPOINT personal_row')
      try {
        outcome = await write(ctx, type, sourceId, { ...fields, visibility }, parent, updated)
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && /^(22...|54000)$/.test(String(error.code)))) throw error
        await ctx.tx.query('ROLLBACK TO SAVEPOINT personal_row')
        skip('记录的日期或编号超出支持范围。')
      }
      await ctx.tx.query('RELEASE SAVEPOINT personal_row')
      if (!outcome) continue
      if (outcome === 'skipped') {
        skip('团队版记录已修改或删除，已保留本地更改。')
        continue
      }
      result[key][outcome]++
      if (type === 'goal' && outcome === 'created') newGoals.push(sourceId)
      if (outcome === 'unchanged') unchanged.add(sourceId)
      else written.add(sourceId)
    }
    const linked = await linkParents(ctx, type, written, unchanged, newGoals)
    result[key].unchanged -= linked
    result[key].updated += linked
  }
  return result
}

export function importRoutes(app: FastifyInstance, route: Register) {
  // A full batch of Chinese notes from the gateway can exceed Fastify's default 1 MiB.
  app.addHook('onRoute', options => {
    if (options.url === '/api/import/personal') options.bodyLimit = 8 * 1024 * 1024
  })
  route('POST /api/import/personal', importPersonal)
}
