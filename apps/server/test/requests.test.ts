import { ActivityList, ApiError, Goal, GoalList, Me } from '@ospa/contract'
import { expect, it } from 'vitest'
import { createSession, randomToken } from '../src/session.js'
import { advance, app, db, now, origin, session, sha, signIn } from './harness.js'
import { request } from './viewers.js'

const headers = { origin, 'idempotency-key': 'request-1' }
const day = 86400000

it('commits one creation and one edit under concurrent retries and rejects key reuse for seven days', async () => {
  const cookies = await signIn()
  const post = (title = '计划') => app.inject({ method: 'POST', url: '/api/goals', cookies, headers, payload: { title } })
  const [first, retry] = await Promise.all([post(), post()])
  expect([first.statusCode, retry.statusCode]).toEqual([201, 201])
  const goal = Goal.parse(first.json())
  expect(retry.json()).toEqual(goal)
  const list = await app.inject({ url: '/api/goals', cookies })
  expect(GoalList.parse(list.json()).items).toEqual([goal])

  const edits = await Promise.all(['第一版', '第二版'].map(title => app.inject({
    url: '/api/goals/' + goal.ref, method: 'PATCH', cookies, headers: { origin }, payload: { title, version: 1 },
  })))
  expect(edits.map(r => r.statusCode).sort()).toEqual([200, 409])
  const current = Goal.parse(edits.find(r => r.statusCode === 200)!.json())
  expect(current.version).toBe(2)
  const conflict = ApiError.parse(edits.find(r => r.statusCode === 409)!.json())
  expect(conflict.error).toMatchObject({ code: 'conflict', current })
  const activity = await app.inject({ url: '/api/activity?record=' + goal.ref, cookies })
  const log = ActivityList.parse(activity.json())
  expect(log.items).toHaveLength(2)
  expect(log.items.flatMap(a => a.changes)).toContainEqual({ field: 'title', old: goal.title, new: current.title })

  advance(7 * day - 1)
  expect((await post()).json()).toEqual(goal)
  const reused = await post('另一个计划')
  expect(reused.statusCode).toBe(422)
  expect(ApiError.parse(reused.json()).error)
    .toEqual({ code: 'key_reused', message: '请求标识已用于其他操作，请换一个新的 UUID。' })
  advance(2)
  const fresh = await post()
  expect(fresh.statusCode).toBe(201)
  expect(Goal.parse(fresh.json()).id).not.toBe(goal.id)
})

it('replays a keyed PATCH once, rejects changed input and rolls back a stale version', async () => {
  const owner = (await signIn())[session]
  const goal = Goal.parse(await request(owner, 'POST', 'goals', 201, { title: '计划' }))
  const path = 'goals/' + goal.ref
  const edit = { title: '修订', version: 1 }
  const changed = Goal.parse(await request(owner, 'PATCH', path, 200, edit, 'edit-goal'))
  expect(changed).toMatchObject({ title: edit.title, version: 2 })
  expect(await request(owner, 'PATCH', path, 200, edit, 'edit-goal')).toEqual(changed)
  expect(await request(owner, 'PATCH', path, 422, { ...edit, title: '另一次' }, 'edit-goal'))
    .toMatchObject({ error: { code: 'key_reused' } })
  expect(GoalList.parse(await request(owner, 'GET', 'goals')).items).toEqual([changed])
  expect(ActivityList.parse(await request(owner, 'GET', 'activity?record=' + goal.ref)).items).toHaveLength(2)

  for (const key of ['stale-key', 'next-key']) {
    expect(await request(owner, 'PATCH', path, 409, edit, key))
      .toMatchObject({ error: { code: 'conflict', current: changed } })
  }
  expect(await request(owner, 'PATCH', path, 200, { version: 2, title: '更正' }, 'next-key'))
    .toMatchObject({ version: 3, title: '更正' })
})

it('replays a keyed DELETE with an empty 204 response', async () => {
  const owner = (await signIn())[session]
  const goal = Goal.parse(await request(owner, 'POST', 'goals', 201, { title: '计划' }))
  const remove = () => request(owner, 'DELETE', 'goals/' + goal.ref + '?version=1', 204, undefined, 'delete-goal')
  expect(await remove()).toBeUndefined()
  expect(await remove()).toBeUndefined()
  await request(owner, 'GET', 'goals/' + goal.ref, 404)
})

it('requires a valid key for POST and enforces Origin on cookie writes', async () => {
  const cookies = await signIn()
  const post = (headers: Record<string, string>) => app.inject({
    method: 'POST', url: '/api/goals', cookies, headers, payload: { title: '周计划' },
  })
  for (const key of ['', '1234567', 'key with spaces', 'x'.repeat(129)]) {
    const response = await post(key ? { origin, 'idempotency-key': key } : { origin })
    expect(response.statusCode).toBe(400)
    expect(ApiError.parse(response.json()).error.code).toBe('invalid')
  }
  expect((await post({ 'idempotency-key': 'request-1' })).statusCode).toBe(403)
  expect((await post({ ...headers, origin: origin + '.evil' })).statusCode).toBe(403)
})

it('ignores cookies with Bearer and immediately rejects revoked tokens and inactive users', async () => {
  const manager = await signIn()
  const cookies = { [session]: await createSession(db, 'dm', { open_id: 'ou2', name: '小李' }, now()) }
  const member = Me.parse((await app.inject({ url: '/api/me', cookies })).json())
  expect(member.role).toBe('member')
  const token = 'ospa_' + randomToken()
  await db.query(`INSERT INTO cli_tokens (org, user_id, name, token_hash, expires_at)
    VALUES ('dm', $1, '电脑', $2, $3)`, [member.id, sha(token), new Date(now().getTime() + day)])
  const bearer = { authorization: 'Bearer ' + token }
  const read = () => app.inject({ url: '/api/me', cookies: manager, headers: bearer })
  expect(Me.parse((await read()).json()).id).toBe(member.id)
  const written = await app.inject({ method: 'POST', url: '/api/goals', cookies: manager,
    headers: { ...bearer, 'idempotency-key': 'request-1' }, payload: { title: '新目标' } })
  expect(Goal.parse(written.json()).owner.id).toBe(member.id)
  await db.query('UPDATE cli_tokens SET revoked_at = $1', [now()])
  expect((await read()).statusCode).toBe(401)
  await db.query('UPDATE cli_tokens SET revoked_at = NULL')
  expect((await read()).statusCode).toBe(200)
  const disable = await app.inject({ method: 'PATCH', url: '/api/members/' + member.id,
    cookies: manager, headers: { origin }, payload: { active: false } })
  expect(disable.statusCode).toBe(200)
  expect((await read()).statusCode).toBe(401)
  expect((await app.inject({ url: '/api/goals', cookies })).statusCode).toBe(401)
})

it('keeps one active manager, including during concurrent demotions', async () => {
  const first = await signIn()
  const second = { [session]: await createSession(db, 'dm', { open_id: 'ou2', name: '小李' }, now()) }
  const id = async (cookies: typeof first) => Me.parse((await app.inject({ url: '/api/me', cookies })).json()).id
  const a = await id(first)
  const b = await id(second)
  const patch = (cookies: typeof first, user: string, payload: Record<string, unknown>) => app.inject({
    method: 'PATCH', url: '/api/members/' + user, cookies, headers: { origin }, payload,
  })
  expect((await patch(second, b, { role: 'manager' })).statusCode).toBe(403)
  expect((await patch(first, a, { active: false })).statusCode).toBe(400)
  expect((await patch(first, a, { role: 'member' })).statusCode).toBe(400)
  expect((await patch(first, b, { role: 'manager' })).statusCode).toBe(200)
  const results = await Promise.all([patch(first, a, { role: 'member' }), patch(second, b, { role: 'member' })])
  expect(results.map(r => r.statusCode).sort()).toEqual([200, 400])
  expect((await db.query("SELECT id FROM users WHERE active AND role = 'manager'")).rows).toHaveLength(1)
})

it('rolls back the operation claim on a rejected write and never echoes invalid input', async () => {
  const cookies = await signIn()
  const create = (payload: object) => app.inject({ method: 'POST', url: '/api/tasks', cookies, headers, payload })
  const hidden = await create({ title: '无法访问', parentId: 'T-88' })
  expect(hidden.statusCode).toBe(404)
  const invalid = await create({ title: '非法输入', version: 2 })
  expect(ApiError.parse(invalid.json()).error.code).toBe('invalid')
  expect(invalid.body).not.toContain('非法输入')
  const valid = await create({ title: '修订' })
  expect(valid.statusCode).toBe(201)
  expect(valid.json().ref).toBe('T-1')
  const other = await app.inject({ method: 'POST', url: '/api/goals', cookies, headers, payload: { title: '修订' } })
  expect(other.statusCode).toBe(422)
})

it('disconnects after an app block with activity has become a Feishu occurrence', async () => {
  const cookies = await signIn()
  await db.tx(async tx => {
    await tx.query("SELECT set_config('app.org', 'dm', true)")
    await tx.query(`INSERT INTO calendar_connections (org, user_id, can_write) SELECT org, id, true FROM users`)
    await tx.query(`INSERT INTO blocks (org, owner_id, source, title, remote_id, url, start_at, end_at)
      SELECT org, id, 'feishu', '日程', 'a', 'https://example.org/', $1, $2 FROM users`,
    [now(), new Date(+now() + 3600_000)])
    await tx.query(`INSERT INTO activity (org, actor_id, record_type, record_id, action, changes)
      SELECT org, owner_id, 'block', id, 'create', '[]' FROM blocks`)
  })
  const result = await app.inject({ method: 'DELETE', url: '/api/calendar', cookies, headers: { origin } })
  expect(result.statusCode).toBe(204)
  await db.tx(async tx => {
    await tx.query("SELECT set_config('app.org', 'dm', true)")
    expect((await tx.query('SELECT title, remote_id, url, deleted_at FROM blocks')).rows)
      .toEqual([{ title: null, remote_id: null, url: null, deleted_at: now() }])
    expect((await tx.query('SELECT * FROM activity')).rows).toHaveLength(1)
  })
})
