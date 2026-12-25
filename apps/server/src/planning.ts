import type { CreateGoal, CreateTask, UpdateGoal, UpdateTask } from '@ospa/contract'
import { wallParts } from '@ospa/rules'
import { lookup, memberId, readable, requireWrite, tables, type Linked } from './access.js'
import { ApiFailure, type Context, type Register } from './api.js'
import { blocks } from './blocks.js'
import { checkVersion, lockTree, nextRef, save } from './records.js'
import { goal, goals, listGoals, listTasks, task, tasks } from './work.js'

type Work = 'goal' | 'task'
type Row = Awaited<ReturnType<typeof lookup>>

async function edit(ctx: Context, type: Work, id: string, version: number, restricted = false) {
  const before = await lookup(ctx.tx, type, id, 'update')
  requireWrite(type, ctx.user, before, restricted)
  if (before.version !== version) {
    checkVersion(version, type === 'goal' ? await goal(ctx, before.id) : await task(ctx, before.id))
  }
  return before
}

async function resolve(ctx: Context, type: Linked, id?: string | null) {
  return id == null ? id : (await lookup(ctx.tx, type, id, 'share')).id
}

// Structure includes hidden descendants. Only return whether the change is valid.
async function checkParent(ctx: Context, type: Work, parentId: string, id?: string) {
  const table = tables[type]
  const { rows: [tree] } = await ctx.tx.query<{ cycle: boolean, depth: number }>(`
    WITH RECURSIVE ancestors AS (
      SELECT id, parent_id FROM ${table} WHERE id = $1
      UNION
      SELECT p.id, p.parent_id FROM ${table} p JOIN ancestors a ON p.id = a.parent_id
    ), branch AS (
      SELECT id, 1 AS level FROM ${table} WHERE id = $2
      UNION ALL
      SELECT c.id, b.level + 1 FROM ${table} c JOIN branch b ON c.parent_id = b.id
        WHERE c.deleted_at IS NULL AND b.level < 3
    )
    SELECT EXISTS (SELECT FROM ancestors WHERE id = $2) AS cycle,
      count(*) + COALESCE((SELECT max(level) FROM branch), 1) AS depth FROM ancestors`, [parentId, id])
  if (tree!.cycle) throw new ApiFailure('invalid', '不能循环关联上级。')
  if (type === 'task' && tree!.depth > 3) throw new ApiFailure('invalid', '任务最多嵌套三层。')
}

async function common(ctx: Context, type: Work, body: CreateGoal | UpdateGoal | CreateTask | UpdateTask, before?: Row) {
  const parent = body.parentId == null ? body.parentId : await lookup(ctx.tx, type, body.parentId, 'share')
  if (parent) await checkParent(ctx, type, parent.id, before?.id)
  const inherited = !before && type === 'task' ? parent : undefined
  let project = await resolve(ctx, 'project', body.projectId)
  if (project === undefined && inherited?.visibility === 'project') project = String(inherited.project_id)
  const visibility = body.visibility ?? before?.visibility ?? inherited?.visibility ?? (project ? 'project' : 'managers')
  if (visibility === 'project' && !(project === undefined ? before?.project_id : project)) {
    throw new ApiFailure('invalid', '项目可见需要指定项目。')
  }
  const status = 'status' in body ? body.status : undefined
  const changed = status && status !== before?.status
  return {
    title: body.title, note: body.note, due_date: body.dueDate, project_id: project,
    parent_id: parent === null ? null : parent?.id, key_result_id: await resolve(ctx, 'keyResult', body.keyResultId),
    visibility, status, done_at: changed ? status === 'done' ? ctx.now.toISOString() : null : undefined,
  }
}

export async function writeGoal(ctx: Context, body: CreateGoal | UpdateGoal, id?: string) {
  if (body.parentId || body.projectId || body.keyResultId || (id && body.title)) await lockTree(ctx)
  const before = 'version' in body ? await edit(ctx, 'goal', id!, body.version) : undefined
  const fields = await common(ctx, 'goal', body, before)
  const owner = body.ownerId ? await memberId(ctx.tx, body.ownerId, true) : before?.owner_id ?? ctx.user.id
  requireWrite('goal', ctx.user, { owner_id: owner, visibility: fields.visibility })
  const anchor = !before || body.bucket !== undefined || (fields.status === 'open' && before.status !== 'open')
  const saved = await save(ctx, 'goal', {
    ...fields, ref: before ? undefined : await nextRef(ctx, 'G'), owner_id: owner,
    bucket: body.bucket, importance: body.importance, urgency: body.urgency,
    last_shift_date: anchor ? wallParts(ctx.now).date : undefined,
  }, before)
  return goal(ctx, saved)
}

async function writeTask(ctx: Context, body: CreateTask | UpdateTask, id?: string) {
  if (body.parentId || body.goalId || body.projectId || body.keyResultId || (id && body.title)) await lockTree(ctx)
  const before = 'version' in body ? await edit(ctx, 'task', id!, body.version) : undefined
  if (before && ((body.assigneeId && body.assigneeId.toLowerCase() !== before.assignee_id)
    || (body.visibility && body.visibility !== before.visibility))) {
    requireWrite('task', ctx.user, before, true)
  }
  const fields = await common(ctx, 'task', body, before)
  const creator = before?.creator_id ?? ctx.user.id
  const assignee = body.assigneeId ? await memberId(ctx.tx, body.assigneeId, true) : before?.assignee_id ?? creator
  if (fields.visibility === 'private' && creator !== assignee) {
    throw new ApiFailure('invalid', '指派给他人的任务不能设为私人。')
  }
  requireWrite('task', ctx.user, { creator_id: creator, assignee_id: assignee, visibility: fields.visibility })
  const saved = await save(ctx, 'task', {
    ...fields, ref: before ? undefined : await nextRef(ctx, 'T'), creator_id: creator,
    assignee_id: assignee, goal_id: await resolve(ctx, 'goal', body.goalId),
  }, before)
  return task(ctx, saved)
}

async function remove(ctx: Context, type: Work, id: string, version: number) {
  await lockTree(ctx)
  const before = await edit(ctx, type, id, version, true)
  await save(ctx, type, { deleted_at: ctx.now.toISOString() }, before)
  async function detach(table: string, column: string) {
    await ctx.tx.query(`UPDATE ${table} SET ${column} = NULL, version = version + 1, updated_at = $2
      WHERE ${column} = $1 AND deleted_at IS NULL`, [before.id, ctx.now])
  }
  await detach(tables[type], 'parent_id')
  if (type === 'goal') await detach('tasks', 'goal_id')
  await detach('blocks', type + '_id')
  return undefined
}

export function planningRoutes(route: Register) {
  route('GET /api/goals', listGoals)
  route('GET /api/goals/:id', async ctx => {
    const item = await goal(ctx, ctx.params.id)
    return {
      ...item,
      children: await goals(ctx, 'w.parent_id = $1', [item.id]),
      tasks: await tasks(ctx, 'w.goal_id = $1', [item.id]),
      blocks: await blocks(ctx, `b.goal_id = $1 AND ${readable('block', 'b')}`, [item.id]),
    }
  })
  route('POST /api/goals', ctx => writeGoal(ctx, ctx.body))
  route('PATCH /api/goals/:id', ctx => writeGoal(ctx, ctx.body, ctx.params.id))
  route('DELETE /api/goals/:id', ctx => remove(ctx, 'goal', ctx.params.id, ctx.query.version))

  route('GET /api/tasks', listTasks)
  route('GET /api/tasks/:id', ctx => task(ctx, ctx.params.id))
  route('POST /api/tasks', ctx => writeTask(ctx, ctx.body))
  route('PATCH /api/tasks/:id', ctx => writeTask(ctx, ctx.body, ctx.params.id))
  route('DELETE /api/tasks/:id', ctx => remove(ctx, 'task', ctx.params.id, ctx.query.version))
}
