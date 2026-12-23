import type {
  Checkin, CreateKeyResult, CreateObjective, UpdateKeyResult, UpdateObjective, Visibility,
} from '@ospa/contract'
import { lookup, matches, memberId, person, readable, requireWrite } from './access.js'
import { ApiFailure, type Context, type Register } from './api.js'
import { activity, checkVersion, lockTree, nextRef, page, save } from './records.js'
import { keyResult, objective, objectives } from './results.js'

type Row = Awaited<ReturnType<typeof lookup>>

async function edit(ctx: Context, type: 'objective' | 'keyResult', id: string, version?: number) {
  const row = await lookup(ctx.tx, type, id, 'update')
  requireWrite(type, ctx.user, row)
  if (version !== undefined && version !== row.version) {
    checkVersion(version, type === 'objective' ? await objective(ctx, row.id) : await keyResult(ctx, row.id))
  }
  return row
}

async function alignment({ tx }: Context, parent: string | null, id?: string) {
  if (parent === null) return { parent_objective_id: null, parent_key_result_id: null }
  const { rows: [target] } = await tx.query<{ objective: string, result: string | null }>(`
    SELECT o.id AS objective, NULL::uuid AS result FROM objectives o
      WHERE ${matches('objective', 'o', parent)} AND ${readable('objective', 'o')}
    UNION ALL
    SELECT k.objective_id, k.id FROM key_results k
      WHERE ${matches('keyResult', 'k', parent)} AND ${readable('keyResult', 'k')}`, [parent])
  if (!target) throw new ApiFailure('not_found')
  if (id) {
    // A link to a result also connects its objective, even through hidden ancestors.
    const cycle = await tx.query(`
      WITH RECURSIVE ancestors(id) AS (
        SELECT $1::uuid
        UNION
        SELECT coalesce(o.parent_objective_id, k.objective_id) FROM ancestors a
        JOIN objectives o ON o.id = a.id LEFT JOIN key_results k ON k.id = o.parent_key_result_id
      )
      SELECT FROM ancestors WHERE id = $2`, [target.objective, id])
    if (cycle.rows.length) throw new ApiFailure('invalid', '不能循环对齐上级目标。')
  }
  return { parent_objective_id: target.result ? null : target.objective, parent_key_result_id: target.result }
}

const privateError = '私人目标的关键结果只能由本人负责。'

async function writeResult(ctx: Context, body: CreateKeyResult | UpdateKeyResult, objectiveId: string,
  objectiveOwner: string, visibility: Visibility, before?: Row, nested = false) {
  const owner = body.ownerId ? await memberId(ctx.tx, body.ownerId, true) : before?.owner_id ?? objectiveOwner
  if (visibility === 'private' && owner !== objectiveOwner) throw new ApiFailure('invalid', privateError)
  requireWrite('keyResult', ctx.user, { owner_id: owner, objective_owner_id: objectiveOwner, visibility })
  const metric = body.metric ?? before?.metric
  if (metric === 'number' && (body.startValue ?? before?.start_value) === (body.targetValue ?? before?.target_value)) {
    throw new ApiFailure('invalid', '数字型关键结果的目标值必须与起始值不同。')
  }
  return save(ctx, 'keyResult', {
    ref: before ? undefined : await nextRef(ctx, 'K'), objective_id: objectiveId, owner_id: owner,
    title: body.title, metric, unit: body.unit, confidence: body.confidence, due_date: body.dueDate,
    start_value: body.startValue, target_value: body.targetValue,
    current_value: body.currentValue ?? (!before && metric === 'number' ? body.startValue : undefined),
  }, before, { isPrivate: visibility === 'private', nested })
}

async function writeObjective(ctx: Context, body: CreateObjective | UpdateObjective, id?: string) {
  if (body.parentId) await lockTree(ctx)
  const before = 'version' in body ? await edit(ctx, 'objective', id!, body.version) : undefined
  const owner = body.ownerId ? await memberId(ctx.tx, body.ownerId, true) : before?.owner_id ?? ctx.user.id
  const visibility = body.visibility ?? before?.visibility ?? 'org'
  requireWrite('objective', ctx.user, { owner_id: owner, visibility })
  if (before && visibility === 'private') {
    const other = await ctx.tx.query(`SELECT FROM key_results WHERE objective_id = $1 AND owner_id <> $2
      AND deleted_at IS NULL LIMIT 1`, [before.id, owner])
    if (other.rows.length) throw new ApiFailure('invalid', privateError)
  }
  const parent = body.parentId === undefined ? {} : await alignment(ctx, body.parentId, before?.id)
  const keyResults = 'keyResults' in body ? body.keyResults : undefined
  const saved = await save(ctx, 'objective', {
    ref: before ? undefined : await nextRef(ctx, 'O'), owner_id: owner, visibility,
    title: body.title, note: body.note, period: body.period, ...parent, status: 'status' in body ? body.status : undefined,
  }, before, { after: { keyResults } })
  for (const kr of keyResults ?? []) await writeResult(ctx, kr, saved, owner, visibility, undefined, true)
  return objective(ctx, saved)
}

async function remove(ctx: Context, type: 'objective' | 'keyResult', id: string, version: number) {
  await lockTree(ctx)
  const before = await edit(ctx, type, id, version)
  await save(ctx, type, { deleted_at: ctx.now.toISOString() }, before)
  let results = [before.id]
  if (type === 'objective') {
    const { rows } = await ctx.tx.query<{ id: string }>(`
      UPDATE key_results SET deleted_at = $2, updated_at = $2, version = version + 1
      WHERE objective_id = $1 AND deleted_at IS NULL RETURNING id`, [before.id, ctx.now])
    results = rows.map(k => k.id)
  }
  await ctx.tx.query(`
    UPDATE objectives SET parent_objective_id = NULL, parent_key_result_id = NULL,
      version = version + 1, updated_at = $3 WHERE deleted_at IS NULL
      AND (parent_objective_id = $1 OR parent_key_result_id = ANY($2::uuid[]))`,
  [type === 'objective' ? before.id : null, results, ctx.now])
  for (const table of ['goals', 'tasks']) {
    await ctx.tx.query(`UPDATE ${table} SET key_result_id = NULL, version = version + 1, updated_at = $2
      WHERE key_result_id = ANY($1::uuid[]) AND deleted_at IS NULL`, [results, ctx.now])
  }
  return undefined
}

const checkinFields = `c.id, c.key_result_id AS "keyResultId", ${person('c.user_id')} AS person,
  c.value, c.confidence, c.note, to_jsonb(c.created_at) AS "createdAt"`

export function okrRoutes(route: Register) {
  route('GET /api/objectives', async ctx => {
    const { query } = ctx
    const pagination = page(query)
    const owner = query.owner && query.owner !== 'all' ? await memberId(ctx.tx, query.owner) : null
    return pagination.result(await objectives(ctx, `($1::uuid IS NULL OR o.owner_id = $1)
      AND ($2::text IS NULL OR o.period = $2) AND ($3::text IS NULL OR o.status = $3)`,
    [owner, query.period, query.status], pagination.sql))
  })
  route('POST /api/objectives', ctx => writeObjective(ctx, ctx.body))
  route('PATCH /api/objectives/:id', ctx => writeObjective(ctx, ctx.body, ctx.params.id))
  route('DELETE /api/objectives/:id', ctx => remove(ctx, 'objective', ctx.params.id, ctx.query.version))

  route('POST /api/objectives/:id/key-results', async ctx => {
    const parent = await edit(ctx, 'objective', ctx.params.id)
    const id = await writeResult(ctx, ctx.body, parent.id, parent.owner_id!, parent.visibility!)
    return keyResult(ctx, id)
  })
  route('PATCH /api/key-results/:id', async ctx => {
    const row = await edit(ctx, 'keyResult', ctx.params.id, ctx.body.version)
    const id = await writeResult(ctx, ctx.body, String(row.objective_id), row.objective_owner_id!, row.visibility!, row)
    return keyResult(ctx, id)
  })
  route('DELETE /api/key-results/:id', ctx => remove(ctx, 'keyResult', ctx.params.id, ctx.query.version))

  route('GET /api/key-results/:id/checkins', async ({ tx, params, query }) => {
    const { id } = await lookup(tx, 'keyResult', params.id)
    const pagination = page(query)
    const { rows } = await tx.query<Checkin>(`
      SELECT ${checkinFields} FROM checkins c WHERE c.key_result_id = $1 AND ${readable('checkin', 'c')}
      ORDER BY c.created_at DESC, c.id DESC ${pagination.sql}`, [id])
    return pagination.result(rows)
  })
  route('POST /api/key-results/:id/checkins', async ctx => {
    const { tx, params, user, now, body } = ctx
    const kr = await edit(ctx, 'keyResult', params.id)
    if (body.value !== undefined && kr.metric === 'tasks') {
      throw new ApiFailure('invalid', '按任务计算的关键结果不能手动填值。')
    }
    const confidence = body.confidence ?? kr.confidence
    const { rows: [checkin] } = await tx.query<Checkin>(`
      INSERT INTO checkins AS c (org, key_result_id, user_id, value, confidence, note, created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING ${checkinFields}`,
    [user.org.slug, kr.id, user.id, body.value, confidence, body.note ?? '', now])
    await tx.query(`UPDATE key_results SET current_value = coalesce($2, current_value), confidence = $3,
      last_checkin_at = $4, updated_at = $4, version = version + 1 WHERE id = $1`, [kr.id, body.value, confidence, now])
    await activity(ctx, 'checkin', checkin!.id, 'create', { ...kr, value: kr.current_value },
      { key_result_id: kr.id, ...body })
    return checkin!
  })
}
