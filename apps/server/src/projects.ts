import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  Project, Uuid, type CreateProject, type Review, type Stakeholder, type UpdateProject,
} from '@ospa/contract'
import { addDays, compareProjects, scoreProject, wallParts } from '@ospa/rules'
import { canWrite, lookup, matches, memberId, person, readable, requireWrite } from './access.js'
import { ApiFailure, type Context, type Register } from './api.js'
import { activity, checkVersion, lockTree, nextRef, page, save } from './records.js'
import { taskCounts } from './work.js'

export async function projects({ tx, user, now }: Context, where: string, params: unknown[]): Promise<Project[]> {
  const { rows } = await tx.query<Omit<Project, 'score' | 'quadrant' | 'tier' | 'reasons' | 'canEdit'>>(`
    SELECT p.id, p.ref, p.version, p.title, p.outcome, p.lifecycle, p.attention, p.visibility,
      to_jsonb(p.created_at) AS "createdAt", to_jsonb(p.updated_at) AS "updatedAt",
      p.due_date::text AS "dueDate", p.importance, p.urgency, p.importance_reason AS "importanceReason",
      p.urgency_reason AS "urgencyReason", p.next_review::text AS "nextReview",
      p.review_cadence_days AS "reviewCadenceDays", p.pinned_quadrant AS "pinnedQuadrant",
      p.pinned_tier AS "pinnedTier", p.pin_reason AS "pinReason", ${person('p.owner_id')} AS owner,
      COALESCE((SELECT jsonb_agg(${person('m.user_id')} ORDER BY m.user_id)
        FROM project_members m WHERE m.project_id = p.id), '[]') AS members,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'label', s.label, 'influence', s.influence,
        'sentiment', s.sentiment, 'nextTouchpoint', s.next_touchpoint) ORDER BY s.id)
        FROM stakeholders s WHERE s.project_id = p.id), '[]') AS stakeholders,
      ${taskCounts('child.project_id = p.id')} AS tasks
    FROM projects p WHERE ${readable('project', 'p')} AND (${where}) ORDER BY p.id`, params)
  return rows.map(row => {
    const { score, quadrant, tier, deadlinePressure, staleReviewPressure, stakeholderHeat, cooldown } = scoreProject({
      ...row, importanceManual: row.importance, urgencyManual: row.urgency, attentionState: row.attention,
    }, now)
    const reasons = Project.shape.reasons.parse({
      deadline: deadlinePressure, staleReview: staleReviewPressure, stakeholders: stakeholderHeat, cooldown,
    })
    const canEdit = canWrite('project', user, { owner_id: row.owner.id, visibility: row.visibility })
    return { ...row, score, quadrant, tier, reasons, canEdit }
  }).sort(compareProjects)
}

async function project(ctx: Context, id: string) {
  const [item] = await projects(ctx, matches('project', 'p', id), [id])
  if (!item) throw new ApiFailure('not_found')
  return item
}

async function edit(ctx: Context, id: string, version?: number) {
  const row = await lookup(ctx.tx, 'project', id, 'update')
  requireWrite('project', ctx.user, row)
  if (version !== undefined && row.version !== version) checkVersion(version, await project(ctx, row.id))
  return row
}

async function writeProject(ctx: Context, body: CreateProject | UpdateProject, id?: string) {
  const { user, tx } = ctx
  const before = 'version' in body ? await edit(ctx, id!, body.version) : undefined
  const owner = body.ownerId ? await memberId(tx, body.ownerId, true) : before?.owner_id ?? user.id
  const visibility = body.visibility ?? before?.visibility ?? 'project'
  requireWrite('project', user, { owner_id: owner, visibility })

  const previous = before && (body.memberIds || body.stakeholders || visibility === 'private')
    ? await project(ctx, before.id) : undefined
  const oldIds = previous?.members.map(m => m.id) ?? []
  const memberIds = body.memberIds && [...new Set(body.memberIds.map(id => id.toLowerCase()))].sort()
  if (visibility === 'private' && (memberIds ?? oldIds).length) {
    throw new ApiFailure('invalid', '有成员的项目不能设为私人。')
  }
  if (memberIds?.length) {
    if (memberIds.some(id => !Uuid.safeParse(id).success)) throw new ApiFailure('not_found')
    const { rows } = await tx.query<{ active: boolean }>(`
      SELECT active FROM users m WHERE ${readable('member', 'm')}
        AND m.app_access IS NULL AND m.id = ANY($1::uuid[])`, [memberIds])
    if (rows.length !== memberIds.length) throw new ApiFailure('not_found')
    if (rows.some(m => !m.active)) throw new ApiFailure('invalid', '该成员已停用。')
  }
  const oldStakeholders = previous?.stakeholders ?? []
  const known = new Set(oldStakeholders.map(s => s.id))
  const stakeholders = body.stakeholders?.map((s): Stakeholder => {
    const id = s.id?.toLowerCase() ?? randomUUID()
    if (s.id && !known.delete(id)) throw new ApiFailure('invalid', '相关人不存在或重复。')
    return { id, label: s.label, influence: s.influence ?? 50, sentiment: s.sentiment ?? null,
      nextTouchpoint: s.nextTouchpoint ?? null }
  }).sort((a, b) => a.id.localeCompare(b.id))
  const changes = {
    memberIds: isDeepStrictEqual(memberIds, oldIds) ? undefined : memberIds,
    stakeholders: isDeepStrictEqual(stakeholders, oldStakeholders) ? undefined : stakeholders,
  }
  const saved = await save(ctx, 'project', {
    ref: before ? undefined : await nextRef(ctx, 'P'), owner_id: owner, visibility,
    title: body.title, outcome: body.outcome, lifecycle: body.lifecycle, attention: body.attention,
    due_date: body.dueDate, importance: body.importance, urgency: body.urgency,
    importance_reason: body.importanceReason, urgency_reason: body.urgencyReason,
    next_review: body.nextReview, review_cadence_days: body.reviewCadenceDays,
    pinned_quadrant: body.pinnedQuadrant, pinned_tier: body.pinnedTier, pin_reason: body.pinReason,
  }, before, { before: { memberIds: oldIds, stakeholders: oldStakeholders }, after: changes })
  if (changes.memberIds) {
    await tx.query('DELETE FROM project_members WHERE project_id = $1', [saved])
    await tx.query(`INSERT INTO project_members (org, project_id, user_id)
      SELECT $1, $2, unnest($3::uuid[])`, [user.org.slug, saved, changes.memberIds])
  }
  if (changes.stakeholders) {
    await tx.query('DELETE FROM stakeholders WHERE project_id = $1', [saved])
    await tx.query(`INSERT INTO stakeholders (org, project_id, id, label, influence, sentiment, next_touchpoint)
      SELECT $1, $2, id, label, influence, sentiment, "nextTouchpoint"
      FROM jsonb_to_recordset($3::jsonb) AS s(id uuid, label text, influence int, sentiment text, "nextTouchpoint" date)`,
    [user.org.slug, saved, JSON.stringify(changes.stakeholders)])
  }
  return project(ctx, saved)
}

const reviewFields = `r.id, r.project_id AS "projectId", ${person('r.user_id')} AS person,
  r.conclusion, r.next_review::text AS "nextReview", to_jsonb(r.created_at) AS "createdAt"`

export function projectRoutes(route: Register) {
  route('GET /api/projects', async ctx => {
    const { query } = ctx
    const pagination = page(query)
    const owner = query.owner && query.owner !== 'all' ? await memberId(ctx.tx, query.owner) : null
    const items = await projects(ctx, '($1::uuid IS NULL OR p.owner_id = $1) AND ($2::text IS NULL OR p.lifecycle = $2)',
      [owner, query.lifecycle])
    return pagination.result(items.slice(pagination.offset))
  })
  route('GET /api/projects/:id', ctx => project(ctx, ctx.params.id))
  route('POST /api/projects', ctx => writeProject(ctx, ctx.body))
  route('PATCH /api/projects/:id', ctx => writeProject(ctx, ctx.body, ctx.params.id))
  route('DELETE /api/projects/:id', async ctx => {
    await lockTree(ctx)
    const before = await edit(ctx, ctx.params.id, ctx.query.version)
    await save(ctx, 'project', { deleted_at: ctx.now.toISOString() }, before)
    for (const table of ['goals', 'tasks']) {
      await ctx.tx.query(`UPDATE ${table} SET project_id = NULL, version = version + 1, updated_at = $2,
        visibility = CASE WHEN visibility = 'project' THEN 'managers' ELSE visibility END
        WHERE project_id = $1 AND deleted_at IS NULL`, [before.id, ctx.now])
    }
    return undefined
  })
  route('GET /api/projects/:id/reviews', async ({ tx, params, query }) => {
    const { id } = await lookup(tx, 'project', params.id)
    const pagination = page(query)
    const { rows } = await tx.query<Review>(`
      SELECT ${reviewFields} FROM reviews r WHERE r.project_id = $1 AND ${readable('review', 'r')}
      ORDER BY r.created_at DESC, r.id DESC ${pagination.sql}`, [id])
    return pagination.result(rows)
  })
  route('POST /api/projects/:id/reviews', async ctx => {
    const { tx, params, user, now, body } = ctx
    const before = await edit(ctx, params.id)
    const cadence = before.review_cadence_days
    const next = body.nextReview !== undefined ? body.nextReview
      : typeof cadence === 'number' ? addDays(wallParts(now).date, cadence) : null
    const { rows: [review] } = await tx.query<Review>(`
      INSERT INTO reviews AS r (org, project_id, user_id, conclusion, next_review, created_at)
      VALUES ($1,$2,$3,$4,$5,$6) RETURNING ${reviewFields}`,
    [user.org.slug, before.id, user.id, body.conclusion, next, now])
    await tx.query('UPDATE projects SET next_review = $2, updated_at = $3, version = version + 1 WHERE id = $1',
      [before.id, next, now])
    await activity(ctx, 'review', review!.id, 'create', before,
      { project_id: before.id, conclusion: body.conclusion, next_review: next })
    return review!
  })
}
