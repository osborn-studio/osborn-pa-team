import type { ApiError, Change, PageQuery } from '@ospa/contract'
import { tables, type Kind, type Linked } from './access.js'
import { ApiFailure, type Context } from './api.js'

export function page(query: PageQuery) {
  const limit = query.limit ?? 100
  const offset = Number(query.cursor ?? 0)
  if (query.cursor && (!/^\d+$/.test(query.cursor) || !Number.isSafeInteger(offset + limit))) {
    throw new ApiFailure('invalid', '分页位置无效。')
  }
  return {
    offset,
    sql: `LIMIT ${limit + 1} OFFSET ${offset}`,
    result<T>(rows: T[]) {
      return { items: rows.slice(0, limit), nextCursor: rows.length > limit ? String(offset + limit) : null }
    },
  }
}

export async function nextRef({ tx, user }: Context, prefix: 'G' | 'T' | 'O' | 'K' | 'P') {
  const { rows: [row] } = await tx.query<{ value: number }>(`
    INSERT INTO ref_counters (org, prefix, value) VALUES ($1, $2, 1)
    ON CONFLICT (org, prefix) DO UPDATE SET value = ref_counters.value + 1 RETURNING value`,
  [user.org.slug, prefix])
  return prefix + '-' + row!.value
}

export function checkVersion(version: number, current: NonNullable<ApiError['error']['current']>) {
  if (version !== current.version) throw new ApiFailure('conflict', undefined, { current })
}

export async function lockTree(ctx: Context) {
  // Concurrent reparenting must not turn two individually valid edits into a cycle.
  await ctx.tx.query('SELECT pg_advisory_xact_lock(728316, hashtext($1))', [ctx.user.org.slug])
}

type Fields = Record<string, unknown>
export async function activity({ tx, user, now }: Context, type: Kind, id: string,
  action: string, before: Fields, after: Fields, isPrivate = false) {
  const changes: Change[] = []
  for (const [key, value] of Object.entries(after)) {
    if (value === before[key] || value === undefined || key === 'last_shift_date') continue
    const field = key === 'start_at' ? 'start' : key === 'end_at' ? 'end' :
      key.replace(/_([a-z])/g, (_, char: string) => char.toUpperCase())
    if (isPrivate || before.visibility === 'private' || after.visibility === 'private' || field === 'note') {
      changes.push({ field })
    } else {
      changes.push({ field, old: before[key] as Change['old'] ?? null, new: value as Change['new'] })
    }
  }
  await tx.query(`INSERT INTO activity (org, actor_id, record_type, record_id, action, changes, created_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7)`, [user.org.slug, user.id, type, id, action, JSON.stringify(changes), now])
}

// Only pass server-selected column names. Values always go through bind parameters.
export async function save(ctx: Context, type: Linked | 'block', fields: Fields, before?: Fields & { id: string },
  extra?: { before?: Fields, after?: Fields, isPrivate?: boolean, nested?: boolean }) {
  const { tx, user, now } = ctx
  const data = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined))
  const values: Fields = { ...data, updated_at: now }
  if (!before) Object.assign(values, { org: user.org.slug, created_at: now })
  const columns = Object.keys(values)
  const params = Object.values(values)
  const slots = columns.map((_, i) => '$' + (i + 1))
  let sql: string
  if (before) {
    const set = columns.map((column, i) => column + ' = ' + slots[i])
    params.push(before.id)
    sql = `UPDATE ${tables[type]} SET ${set}, version = version + 1 WHERE id = $${params.length}`
  } else {
    sql = `INSERT INTO ${tables[type]} (${columns}) VALUES (${slots})`
  }
  const { rows: [row] } = await tx.query<{ id: string }>(sql + ' RETURNING id', params)
  if (!row) throw new ApiFailure('not_found')
  // Results submitted with an objective are logged in that one creation event.
  if (extra?.nested) return row.id
  const action = fields.deleted_at ? 'delete' : before ? 'update' : 'create'
  await activity(ctx, type, row.id, action, { ...before, ...extra?.before }, { ...data, ...extra?.after }, extra?.isPrivate)
  return row.id
}
