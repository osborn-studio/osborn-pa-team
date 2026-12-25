import { Uuid, type Block, type Link, type Visibility } from '@ospa/contract'
import { ApiFailure } from './api.js'
import type { Db } from './db/index.js'
import type { User } from './session.js'

export const tables = {
  member: 'users', objective: 'objectives', keyResult: 'key_results', checkin: 'checkins',
  project: 'projects', review: 'reviews', goal: 'goals', task: 'tasks', block: 'blocks',
} as const
export type Kind = keyof typeof tables
export type Linked = Exclude<Kind, 'member' | 'checkin' | 'review' | 'block'>

// Uncorrelated subqueries let Postgres parse the session settings once per scan.
const viewer = "(SELECT current_setting('app.viewer')::uuid)"
const manager = "(SELECT current_setting('app.role') = 'manager')"
function projectMember(project: string) {
  const m = project + '_member'
  return `${project}.id IN (SELECT ${m}.project_id FROM project_members ${m} WHERE ${m}.user_id = ${viewer})`
}

export function readable(type: Kind, a: string): string {
  if (type === 'member') return 'TRUE'
  const parent = a + '_parent'
  if (type === 'checkin') return `EXISTS (SELECT FROM key_results ${parent}
    WHERE ${parent}.id = ${a}.key_result_id AND ${readable('keyResult', parent)})`
  if (type === 'review') return `EXISTS (SELECT FROM projects ${parent}
    WHERE ${parent}.id = ${a}.project_id AND ${readable('project', parent)})`
  const live = `${a}.deleted_at IS NULL`
  if (type === 'keyResult') return `(${live} AND EXISTS (SELECT FROM objectives ${parent}
    WHERE ${parent}.id = ${a}.objective_id AND ${readable('objective', parent)}))`

  const allowed = [
    `${a}.visibility = 'org'`,
    `(${a}.visibility <> 'private' AND ${manager})`,
    type === 'task' ? `${viewer} IN (${a}.creator_id, ${a}.assignee_id)` : `${a}.owner_id = ${viewer}`,
  ]
  if (type === 'objective') {
    const kr = a + '_owned'
    allowed.push(`EXISTS (SELECT FROM key_results ${kr}
      WHERE ${kr}.objective_id = ${a}.id AND ${kr}.deleted_at IS NULL AND ${kr}.owner_id = ${viewer})`)
  } else if (type === 'project') {
    allowed.push(projectMember(a))
  } else {
    const project = type === 'block' ? `COALESCE(
      (SELECT ${a}_t.project_id FROM tasks ${a}_t WHERE ${a}_t.id = ${a}.task_id AND ${a}_t.deleted_at IS NULL),
      (SELECT ${a}_g.project_id FROM goals ${a}_g WHERE ${a}_g.id = ${a}.goal_id AND ${a}_g.deleted_at IS NULL))`
      : a + '.project_id'
    // The viewer's project ids can be hashed once, even when a block's project comes from a link.
    allowed.push(`(${a}.visibility = 'project' AND ${project} IN (SELECT ${parent}.id FROM projects ${parent}
      WHERE ${parent}.deleted_at IS NULL
      AND (${parent}.owner_id = ${viewer} OR ${projectMember(parent)})))`)
  }
  return `(${live} AND (${allowed.join(' OR ')}))`
}

interface Rights {
  owner_id?: string
  creator_id?: string
  assignee_id?: string
  objective_owner_id?: string
  visibility?: Visibility
}

export function canWrite(type: Kind, user: User, row: Rights, restricted = false) {
  if (user.app === 'read') return false
  if (type === 'member') return user.role === 'manager'
  if (type === 'block') return user.id === row.owner_id
  if (user.role === 'manager' && row.visibility && row.visibility !== 'private') return true
  if (type === 'task') return user.id === row.creator_id || (!restricted && user.id === row.assignee_id)
  return user.id === row.owner_id || (type === 'keyResult' && user.id === row.objective_owner_id)
}

export function requireWrite(type: Kind, user: User, row: Rights, restricted = false) {
  if (!canWrite(type, user, row, restricted)) throw new ApiFailure('forbidden')
}

export function person(id: string) {
  return `(SELECT jsonb_build_object('id', _who.id, 'name', _who.name, 'avatarUrl', _who.avatar_url)
    FROM users _who WHERE _who.id = ${id} AND ${readable('member', '_who')})`
}

export function link(type: Linked, id: string) {
  return `(SELECT jsonb_build_object('id', _target.id, 'ref', _target.ref, 'title', _target.title)
    FROM ${tables[type]} _target WHERE _target.id = ${id} AND ${readable(type, '_target')})`
}

export type VisibleBlock = Extract<Block, { busyOnly: false }>
export function redactBlock(block: VisibleBlock, visible: boolean): Block {
  const { id, owner, start, end, allDay } = block
  if (!visible) return { id, owner, start, end, allDay, busyOnly: true }
  // Never persist a linked title as a default. The link may have become private.
  return { ...block, title: block.title ?? block.task?.title ?? block.goal?.title ?? null }
}

export function matches(type: Kind, alias: string, id: string, param = '$1') {
  if (Uuid.safeParse(id).success) return `${alias}.id = ${param}::uuid`
  if (['block', 'member', 'checkin', 'review'].includes(type)) return `${alias}.id::text = ${param}`
  return `${alias}.ref = upper(${param})`
}

export async function lookup(tx: Db, type: Kind, id: string, lock: 'update' | 'share' | '' = '') {
  // Lock an objective before its result, in the same order as cascading soft deletion.
  const source = type === 'keyResult' ? 'objectives o JOIN key_results r ON r.objective_id = o.id' : tables[type] + ' r'
  const { rows: [row] } = await tx.query<{ data: Record<string, unknown> & Rights & { id: string } }>(`
    SELECT to_jsonb(r) ${type === 'keyResult'
      ? "|| jsonb_build_object('visibility', o.visibility, 'objective_owner_id', o.owner_id)" : ''} AS data
    FROM ${source}
    WHERE ${matches(type, 'r', id)} AND ${readable(type, 'r')}
    ${lock ? 'FOR ' + lock : ''}`, [id])
  if (!row) throw new ApiFailure('not_found')
  return row.data
}

export async function memberId(tx: Db, id: string, active = false) {
  const member = await lookup(tx, 'member', id)
  if (member.app_access) throw new ApiFailure('not_found')
  if (active && !member.active) throw new ApiFailure('invalid', '该成员已停用。')
  return member.id
}

export const byPrefix: Record<string, Linked> = { O: 'objective', K: 'keyResult', G: 'goal', T: 'task', P: 'project' }

// A retry can follow an app demotion or a change to a linked record's visibility.
export async function checkAppReplay(tx: Db, body: unknown) {
  const record = body as { id: string, ref?: string, keyResultId?: string } &
    Partial<Record<'parent' | 'goal' | 'project' | 'keyResult', Link | null>>
  const type = record.ref ? byPrefix[record.ref[0]!]! : record.keyResultId ? 'checkin' : 'review'
  await lookup(tx, type, record.id)
  for (const field of ['parent', 'goal', 'project', 'keyResult'] as const) {
    const target = record[field]
    if (!target) continue
    const kind = byPrefix[target.ref[0]!]!
    const visible = await tx.query(`SELECT FROM ${tables[kind]} r WHERE r.id = $1 AND ${readable(kind, 'r')}`, [target.id])
    if (!visible.rows.length) record[field] = null
  }
}
