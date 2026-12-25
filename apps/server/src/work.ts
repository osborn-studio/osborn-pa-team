import type { Goal, GoalQuery, Task, TaskQuery } from '@ospa/contract'
import { addDays, scoreGoal, wallParts } from '@ospa/rules'
import { canWrite, link, lookup, matches, memberId, person, readable, type Linked } from './access.js'
import { ApiFailure, type Context } from './api.js'
import { page } from './records.js'

export function taskCounts(where: string) {
  return `(SELECT jsonb_build_object('total', count(*), 'done', count(*) FILTER (WHERE child.status = 'done'))
    FROM tasks child WHERE ${readable('task', 'child')} AND child.status <> 'cancelled' AND (${where}))`
}

function shared(type: 'goal' | 'task', now: string) {
  return `w.id, w.ref, w.version, w.title, w.note, w.status, w.visibility, w.due_date::text AS "dueDate",
    to_jsonb(w.created_at) AS "createdAt", to_jsonb(w.updated_at) AS "updatedAt", to_jsonb(w.done_at) AS "doneAt",
    ${link(type, 'w.parent_id')} AS parent, ${link('project', 'w.project_id')} AS project,
    ${link('keyResult', 'w.key_result_id')} AS "keyResult",
    (SELECT to_jsonb(min(b.start_at)) FROM blocks b WHERE b.${type}_id = w.id AND b.status = 'planned'
      AND b.start_at >= ${now} AND ${readable('block', 'b')}) AS "nextBlockAt"`
}

export async function goals({ tx, user, now }: Context, where: string, params: unknown[], paging = ''): Promise<Goal[]> {
  const { rows } = await tx.query<Omit<Goal, 'score' | 'quadrant' | 'tier' | 'canEdit'>>(`
    SELECT ${shared('goal', '$' + (params.length + 1))}, w.bucket, w.importance, w.urgency,
      ${person('w.owner_id')} AS owner, ${taskCounts('child.goal_id = w.id')} AS tasks
    FROM goals w WHERE ${readable('goal', 'w')} AND (${where})
    ORDER BY w.updated_at DESC, w.id DESC ${paging}`, [...params, now])
  return rows.map(row => {
    const { score, quadrant, tier } = scoreGoal({ importanceManual: row.importance, urgencyManual: row.urgency })
    const canEdit = canWrite('goal', user, { owner_id: row.owner.id, visibility: row.visibility })
    return { ...row, score, quadrant, tier, canEdit }
  })
}

export async function tasks({ tx, user, now }: Context, where: string, params: unknown[], paging = ''): Promise<Task[]> {
  const { rows } = await tx.query<Omit<Task, 'canEdit'>>(`
    SELECT ${shared('task', '$' + (params.length + 1))}, ${link('goal', 'w.goal_id')} AS goal,
      ${person('w.creator_id')} AS creator, ${person('w.assignee_id')} AS assignee,
      ${taskCounts('child.parent_id = w.id')} AS subtasks
    FROM tasks w WHERE ${readable('task', 'w')} AND (${where})
    ORDER BY w.updated_at DESC, w.id DESC ${paging}`, [...params, now])
  return rows.map(row => ({
    ...row, canEdit: canWrite('task', user, {
      creator_id: row.creator.id, assignee_id: row.assignee.id, visibility: row.visibility,
    }),
  }))
}

export async function goal(ctx: Context, id: string) {
  const [row] = await goals(ctx, matches('goal', 'w', id), [id])
  if (!row) throw new ApiFailure('not_found')
  return row
}

export async function task(ctx: Context, id: string) {
  const [row] = await tasks(ctx, matches('task', 'w', id), [id])
  if (!row) throw new ApiFailure('not_found')
  return row
}

async function filters(ctx: Context, query: GoalQuery | TaskQuery) {
  const parts = ['TRUE']
  const params: unknown[] = []
  function bind(value: unknown) {
    return '$' + params.push(value)
  }
  async function byPerson(column: string, id: string | undefined) {
    if (!id || id === 'all') return
    const userId = column === 'creator_id' ? (await lookup(ctx.tx, 'member', id)).id : await memberId(ctx.tx, id)
    parts.push(`w.${column} = ${bind(userId)}`)
  }
  async function byRecord(column: string, type: Linked, id: string | undefined) {
    if (id) parts.push(`w.${column} = ${bind((await lookup(ctx.tx, type, id)).id)}`)
  }
  if (query.q) {
    const q = bind(query.q)
    parts.push(`(strpos(lower(w.title), lower(${q})) > 0 OR strpos(lower(w.note), lower(${q})) > 0)`)
  }
  await byRecord('project_id', 'project', query.project)
  await byRecord('key_result_id', 'keyResult', query.keyResult)
  return { parts, params, bind, byPerson, byRecord }
}

export async function listGoals(ctx: Context & { query: GoalQuery }) {
  const { query } = ctx
  const { parts, params, bind, byPerson } = await filters(ctx, query)
  await byPerson('owner_id', query.owner ?? (ctx.user.app ? 'all' : ctx.user.id))
  if (query.bucket) parts.push('w.bucket = ' + bind(query.bucket))
  if (query.status !== 'all') parts.push('w.status = ' + bind(query.status ?? 'open'))
  const pagination = page(query)
  return pagination.result(await goals(ctx, parts.join(' AND '), params, pagination.sql))
}

export async function listTasks(ctx: Context & { query: TaskQuery }) {
  const { query } = ctx
  const { parts, params, bind, byPerson, byRecord } = await filters(ctx, query)
  await byPerson('assignee_id', query.assignee ?? (ctx.user.app ? 'all' : ctx.user.id))
  await byPerson('creator_id', query.creator)
  await byRecord('goal_id', 'goal', query.goal)
  await byRecord('parent_id', 'task', query.parent)
  if (!query.status || query.status === 'open') parts.push("w.status IN ('todo','doing')")
  else if (query.status !== 'all') parts.push('w.status = ' + bind(query.status))
  const { date, weekday } = wallParts(ctx.now)
  if (query.due === 'overdue') parts.push('w.due_date < ' + bind(date))
  if (query.due === 'today') parts.push('w.due_date = ' + bind(date))
  if (query.due === 'week') {
    const monday = addDays(date, 1 - (weekday || 7))
    parts.push(`w.due_date BETWEEN ${bind(monday)} AND ${bind(addDays(monday, 6))}`)
  }
  const pagination = page(query)
  return pagination.result(await tasks(ctx, parts.join(' AND '), params, pagination.sql))
}
