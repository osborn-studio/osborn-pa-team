import type { Block, FreeSlot, Link } from '@ospa/contract'
import { addDays, compareGoals, wallParts } from '@ospa/rules'
import { memberId, readable, tables } from './access.js'
import { ApiFailure, type Register } from './api.js'
import { blocks } from './blocks.js'
import { projects } from './projects.js'
import { page } from './records.js'
import { team } from './team.js'
import { goals, tasks } from './work.js'

function freeSlots(date: string, schedule: Block[]) {
  const slots: FreeSlot[] = []
  let cursor = Date.parse(date + 'T09:00:00+08:00')
  const close = Date.parse(date + 'T19:00:00+08:00')
  function gap(end: number) {
    if (end - cursor >= 30 * 60_000) slots.push({
      start: new Date(cursor).toISOString(), end: new Date(end).toISOString(),
    })
  }
  // blocks() orders by start. A shorter overlapping block cannot move the cursor back.
  for (const block of schedule) {
    if (Date.parse(block.start) >= close) break
    gap(Date.parse(block.start))
    cursor = Math.max(cursor, Date.parse(block.end))
  }
  gap(close)
  return slots
}

export function overviewRoutes(route: Register) {
  route('GET /api/team', team)

  route('GET /api/today', async ctx => {
    const { tx, query, user, now } = ctx
    const date = query.date ?? wallParts(now).date
    if (user.app && !query.user) {
      throw new ApiFailure('invalid', '请指定成员。', { fields: { user: '请指定成员。' } })
    }
    const owner = query.user ? await memberId(tx, query.user) : user.id
    const schedule = await blocks(ctx, `b.owner_id = $1 AND b.status <> 'cancelled'
      AND b.start_at < $3 AND b.end_at > $2`,
    [owner, date + 'T00:00:00+08:00', addDays(date, 1) + 'T00:00:00+08:00'])
    const list = await goals(ctx, `w.owner_id = $1 AND w.status = 'open'
      AND (w.bucket = 'today' OR w.due_date <= $2)`, [owner, date])
    list.sort(compareGoals)
    const dueTasks = await tasks(ctx, `w.assignee_id = $1 AND w.status IN ('todo','doing')
      AND w.due_date <= $2`, [owner, date])
    dueTasks.sort((a, b) => a.dueDate!.localeCompare(b.dueDate!))
    const reviews = await projects(ctx, `p.owner_id = $1 AND p.next_review <= $2
      AND p.lifecycle IN ('not_started','active') AND p.attention <> 'archived'`, [owner, date])
    return { date, focus: list[0] ?? null, blocks: schedule, dueTasks, goals: list, reviews,
      freeSlots: freeSlots(date, schedule) }
  })

  route('GET /api/search', async ({ tx, query }) => {
    const pagination = page({ ...query, limit: Math.min(query.limit ?? 20, 20) })
    const types = ['goal', 'task', 'project', 'objective'] as const
    const sources = types.map(type => `SELECT r.id, r.ref, r.title, r.updated_at
      FROM ${tables[type]} r WHERE ${readable(type, 'r')}
        AND (strpos(lower(r.title), lower($1)) > 0 OR r.ref = upper($1))`)
    const { rows } = await tx.query<Link>(`
      SELECT id, ref, title FROM (${sources.join(' UNION ALL ')}) results
      ORDER BY (ref = upper($1)) DESC, updated_at DESC, id DESC ${pagination.sql}`, [query.q])
    return pagination.result(rows)
  })
}
