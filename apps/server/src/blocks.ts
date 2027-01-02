import type { CreateBlock, UpdateBlock } from '@ospa/contract'
import { addDays } from '@ospa/rules'
import {
  canWrite, link, lookup, matches, memberId, person, readable, redactBlock, requireWrite, type VisibleBlock,
} from './access.js'
import { ApiFailure, type Context, type Register } from './api.js'
import { checkVersion, lockCalendar, lockTree, page, save } from './records.js'

export async function blocks({ tx, user }: Context, where: string, params: unknown[], paging = '') {
  const { rows } = await tx.query<Omit<VisibleBlock, 'canEdit' | 'busyOnly'> & { visible: boolean }>(`
    SELECT b.id, b.version, b.title, b.status, b.source, b.sync, b.visibility, b.all_day AS "allDay", b.url,
      to_jsonb(b.start_at) AS start, to_jsonb(b.end_at) AS "end",
      to_jsonb(b.created_at) AS "createdAt", to_jsonb(b.updated_at) AS "updatedAt",
      ${person('b.owner_id')} AS owner, ${link('goal', 'b.goal_id')} AS goal,
      ${link('task', 'b.task_id')} AS task, ${readable('block', 'b')} AS visible
    FROM blocks b WHERE b.deleted_at IS NULL AND (${where})
      AND (b.status <> 'cancelled' OR ${readable('block', 'b')})
    ORDER BY b.start_at, b.id ${paging}`, params)
  return rows.map(({ visible, ...row }) => redactBlock({
    ...row, busyOnly: false, canEdit: row.source === 'app' && canWrite('block', user, { owner_id: row.owner.id }),
  }, visible))
}

async function getBlock(ctx: Context, id: string) {
  const [block] = await blocks(ctx, matches('block', 'b', id), [id])
  if (!block) throw new ApiFailure('not_found')
  return block
}

async function current(ctx: Context, id: string) {
  const block = await getBlock(ctx, id)
  if (block.busyOnly) throw new ApiFailure('not_found')
  return block
}

async function edit(ctx: Context, id: string, version: number) {
  await lockCalendar(ctx)
  const row = await lookup(ctx.tx, 'block', id, 'update')
  if (row.source !== 'app') throw new ApiFailure('forbidden', '这是飞书里的日程，请在飞书中修改。')
  requireWrite('block', ctx.user, row)
  if (row.version !== version) checkVersion(version, await current(ctx, row.id))
  return row
}

async function writeBlock(ctx: Context, body: CreateBlock | UpdateBlock, id?: string) {
  if (body.taskId || body.goalId) await lockTree(ctx)
  const before = 'version' in body ? await edit(ctx, id!, body.version) : undefined
  const goal = body.goalId != null ? await lookup(ctx.tx, 'goal', body.goalId, 'share') : body.goalId
  const task = body.taskId != null ? await lookup(ctx.tx, 'task', body.taskId, 'share') : body.taskId
  const start = body.start ?? String(before?.start_at)
  const end = body.end ?? String(before?.end_at)
  const duration = Date.parse(end) - Date.parse(start)
  const timed = body.start !== undefined || body.end !== undefined
  if (timed && (duration <= 0 || duration > 86400000)) {
    throw new ApiFailure('invalid', '时间块时长必须大于零且不超过 24 小时。')
  }
  const saved = await save(ctx, 'block', {
    owner_id: before ? undefined : ctx.user.id, title: body.title, start_at: body.start, end_at: body.end,
    all_day: timed && before?.all_day ? false : undefined,
    goal_id: goal === null ? null : goal?.id, task_id: task === null ? null : task?.id,
    status: 'status' in body ? body.status : undefined,
    visibility: body.visibility ?? (before ? undefined : task?.visibility ?? goal?.visibility ?? 'managers'),
  }, before)
  const block = await current(ctx, saved)
  const overlaps = await blocks(ctx, `b.owner_id = $1 AND b.id <> $2 AND b.status <> 'cancelled'
    AND b.start_at < $3 AND b.end_at > $4`, [ctx.user.id, saved, end, start])
  return { ...block, overlaps }
}

export function blockRoutes(route: Register) {
  route('GET /api/blocks', async ctx => {
    const { query, tx, user } = ctx
    const target = query.user ?? (user.app ? 'all' : user.id)
    const owner = target === 'all' ? null : query.user ? await memberId(tx, query.user) : user.id
    const pagination = page(query)
    return pagination.result(await blocks(ctx,
      'b.start_at < $2 AND b.end_at > $1 AND ($3::uuid IS NULL OR b.owner_id = $3)',
      [query.from + 'T00:00:00+08:00', addDays(query.to, 1) + 'T00:00:00+08:00', owner], pagination.sql))
  })
  route('GET /api/blocks/:id', ctx => getBlock(ctx, ctx.params.id))
  route('POST /api/blocks', ctx => writeBlock(ctx, ctx.body))
  route('PATCH /api/blocks/:id', ctx => writeBlock(ctx, ctx.body, ctx.params.id))
  route('DELETE /api/blocks/:id', async ctx => {
    const before = await edit(ctx, ctx.params.id, ctx.query.version)
    await save(ctx, 'block', { deleted_at: ctx.now.toISOString() }, before)
    return undefined
  })
}
