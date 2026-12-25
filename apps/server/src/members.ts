import type { Activity, CalendarState, Me, Member } from '@ospa/contract'
import { lookup, matches, person, readable, requireWrite, tables, type Kind } from './access.js'
import { ApiFailure, type Context, type Register } from './api.js'
import { activity, page } from './records.js'

export async function me({ tx, user }: Context) {
  const { rows: [calendar] } = await tx.query<CalendarState>(`
    SELECT CASE WHEN status = 'expired' THEN 'expired' WHEN can_write THEN 'write' ELSE 'read' END AS status,
      to_jsonb(last_sync_at) AS "lastSyncAt", failures > 0 AS failing
    FROM calendar_connections WHERE user_id = $1`, [user.id])
  const { rows } = await tx.query<Me['canSeeMe'][number]>(`
    SELECT id, name, avatar_url AS "avatarUrl", app_access IS NOT NULL AS app FROM users m
    WHERE ${readable('member', 'm')} AND active AND role = 'manager' ORDER BY name, id`)
  return {
    id: user.id, name: user.name, avatarUrl: user.avatar_url, role: user.role, org: user.org.slug,
    orgName: user.org.name, app: user.app, canSeeMe: rows,
    calendar: calendar ?? { status: 'off' as const, lastSyncAt: null, failing: false },
  }
}

export const memberFields = `id, name, avatar_url AS "avatarUrl", role, active,
  to_jsonb(last_active_at) AS "lastActiveAt"`

export function memberRoutes(route: Register) {
  route('GET /api/me', me)

  route('GET /api/members', async ({ tx, query }) => {
    const pagination = page(query)
    const { rows } = await tx.query<Member>(`
      SELECT ${memberFields} FROM users m WHERE ${readable('member', 'm')} AND app_access IS NULL
        AND ($1::text IS NULL OR union_id = $1) ORDER BY name, id ${pagination.sql}`, [query.unionId])
    return pagination.result(rows)
  })

  route('PATCH /api/members/:id', async ctx => {
    const { tx, params, body, user } = ctx
    await tx.query('SELECT pg_advisory_xact_lock(728315, hashtext($1))', [user.org.slug])
    const member = await lookup(tx, 'member', params.id, 'update')
    if (member.app_access) throw new ApiFailure('not_found')
    requireWrite('member', user, member)
    if (!member.active && body.active) {
      const duplicate = await tx.query('SELECT FROM users WHERE active AND app_access IS NOT NULL AND name = $1',
        [member.name])
      if (duplicate.rows.length) throw new ApiFailure('invalid', '请先给同名的对接应用改名。')
    }
    const { rows: managers } = await tx.query<{ id: string }>(`
      SELECT id FROM users m WHERE ${readable('member', 'm')} AND app_access IS NULL AND active AND role = 'manager'`)
    if (!managers.some(m => m.id === user.id)) throw new ApiFailure('forbidden')
    if ((body.role === 'member' || body.active === false) && managers.every(m => m.id === member.id)) {
      throw new ApiFailure('invalid', '企业必须至少保留一名在职管理者。')
    }
    const { rows: [updated] } = await tx.query<Member>(`
      UPDATE users SET role = COALESCE($2, role), active = COALESCE($3, active)
      WHERE id = $1 RETURNING ${memberFields}`, [member.id, body.role, body.active])
    await activity(ctx, 'member', member.id, 'update', member, body)
    return updated!
  })

  route('GET /api/activity', async ({ tx, query }) => {
    const pagination = page(query)
    const record = query.record
    const args = record ? [record] : []
    const since = query.since ? `AND a.created_at >= $${args.push(query.since)}` : ''
    const conditions = (Object.keys(tables) as Kind[]).map(type => `(a.record_type = '${type}' AND
      EXISTS (SELECT FROM ${tables[type]} r WHERE r.id = a.record_id AND ${readable(type, 'r')}
        ${record ? 'AND ' + matches(type, 'r', record) : ''}))`)
    const { rows } = await tx.query<Activity>(`
      SELECT a.id, ${person('a.actor_id')} AS actor, a.record_id AS record, action, changes,
        to_jsonb(a.created_at) AS "createdAt"
      FROM activity a WHERE (${conditions.join(' OR ')}) ${since}
      ORDER BY a.created_at DESC, a.id DESC ${pagination.sql}`, args)
    return pagination.result(rows)
  })
}
