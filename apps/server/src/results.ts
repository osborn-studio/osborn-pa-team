import type { KeyResult, Objective } from '@ospa/contract'
import { canWrite, link, person, readable } from './access.js'
import { ApiFailure, type Context } from './api.js'

export const progress = `CASE k.metric
  WHEN 'number' THEN greatest(0, least(1, (k.current_value - k.start_value) / (k.target_value - k.start_value)))
  WHEN 'done' THEN (k.current_value >= 1)::int
  ELSE coalesce(counts.done::float8 / nullif(counts.total, 0), 0) END`

// Team totals reuse the same visible work. Count a task only once per result, even with both links.
export const resultCounts = `
  visible_goals AS (
    SELECT id, owner_id, status, done_at, key_result_id FROM goals g
    WHERE g.visibility <> 'private' AND ${readable('goal', 'g')}
  ), visible_tasks AS (
    SELECT assignee_id, status, done_at, due_date, key_result_id, goal_id FROM tasks t
    WHERE t.status <> 'cancelled' AND t.visibility <> 'private' AND ${readable('task', 't')}
  ), linked AS (
    SELECT key_result_id, status FROM visible_tasks WHERE key_result_id IS NOT NULL
    UNION ALL
    SELECT g.key_result_id, t.status FROM visible_goals g JOIN visible_tasks t ON t.goal_id = g.id
    WHERE g.key_result_id IS NOT NULL AND t.key_result_id IS DISTINCT FROM g.key_result_id
  ), counts AS (
    SELECT key_result_id, count(*) AS total, count(*) FILTER (WHERE status = 'done') AS done
    FROM linked GROUP BY key_result_id
  )`

export async function keyResults({ tx, user }: Context, where: string, params: unknown[]): Promise<KeyResult[]> {
  const { rows } = await tx.query<Omit<KeyResult, 'canEdit'> & Pick<Objective, 'visibility'> & { objectiveOwner: string }>(`
    WITH ${resultCounts}
    SELECT k.id, k.ref, k.version, k.title, k.objective_id AS "objectiveId", ${person('k.owner_id')} AS owner,
      o.owner_id AS "objectiveOwner", o.visibility, k.metric, k.unit, k.confidence, k.due_date::text AS "dueDate",
      k.start_value AS "startValue", k.target_value AS "targetValue", k.current_value AS "currentValue",
      to_jsonb(k.created_at) AS "createdAt", to_jsonb(k.updated_at) AS "updatedAt",
      to_jsonb(k.last_checkin_at) AS "lastCheckinAt", ${progress} AS progress,
      jsonb_build_object('done', coalesce(counts.done, 0), 'total', coalesce(counts.total, 0)) AS tasks
    FROM key_results k JOIN objectives o ON o.id = k.objective_id LEFT JOIN counts ON counts.key_result_id = k.id
    WHERE ${readable('keyResult', 'k')} AND (${where})
    ORDER BY k.created_at, length(k.ref), k.ref`, params)
  return rows.map(({ objectiveOwner, visibility, ...row }) => ({
    ...row, canEdit: canWrite('keyResult', user, { owner_id: row.owner.id, visibility, objective_owner_id: objectiveOwner }),
  }))
}

export async function keyResult(ctx: Context, id: string) {
  const [kr] = await keyResults(ctx, 'k.id = $1', [id])
  if (!kr) throw new ApiFailure('not_found')
  return kr
}

export async function objectives(ctx: Context, where: string, params: unknown[], paging = ''): Promise<Objective[]> {
  const { rows } = await ctx.tx.query<Omit<Objective, 'canEdit' | 'progress' | 'keyResults'>>(`
    SELECT o.id, o.ref, o.version, o.title, o.note, o.period, o.visibility, o.status, ${person('o.owner_id')} AS owner,
      to_jsonb(o.created_at) AS "createdAt", to_jsonb(o.updated_at) AS "updatedAt",
      coalesce(${link('objective', 'o.parent_objective_id')}, ${link('keyResult', 'o.parent_key_result_id')}) AS parent
    FROM objectives o WHERE ${readable('objective', 'o')} AND (${where})
    ORDER BY o.updated_at DESC, o.id DESC ${paging}`, params)
  if (!rows.length) return []
  const results = await keyResults(ctx, 'k.objective_id = ANY($1::uuid[])', [rows.map(o => o.id)])
  const groups = new Map<string, KeyResult[]>()
  for (const kr of results) {
    const group = groups.get(kr.objectiveId)
    if (group) group.push(kr)
    else groups.set(kr.objectiveId, [kr])
  }
  return rows.map(row => {
    const keyResults = groups.get(row.id) ?? []
    const progress = keyResults.length ? keyResults.reduce((sum, k) => sum + k.progress, 0) / keyResults.length : null
    const canEdit = canWrite('objective', ctx.user, { owner_id: row.owner.id, visibility: row.visibility })
    return { ...row, keyResults, progress, canEdit }
  })
}

export async function objective(ctx: Context, id: string) {
  const [row] = await objectives(ctx, 'o.id = $1', [id])
  if (!row) throw new ApiFailure('not_found')
  return row
}
