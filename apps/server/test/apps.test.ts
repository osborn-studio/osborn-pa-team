import { randomUUID } from 'node:crypto'
import {
  ActivityList, ApiError, AppKey, AppList, BlockWrite, Goal, Me, Project, Task, endpoints, type Endpoints,
} from '@ospa/contract'
import { expect, it } from 'vitest'
import { setCompany } from '../src/api.js'
import { createSession, randomToken } from '../src/session.js'
import { advance, app, db, lines, now, origin, session, sha } from './harness.js'
import { request, seed } from './viewers.js'

const settings = { name: '日报助手', access: 'write', role: 'manager' } as const
const times = { start: '2026-12-23T09:00:00+08:00', end: '2026-12-23T10:00:00+08:00' }
const range = '?from=2026-12-23&to=2026-12-23'
type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE'
type Body = Record<string, unknown>

function manage(user: string, method: Method, path = '', payload?: Body) {
  return app.inject({ method, url: '/api/apps' + path, cookies: { [session]: user }, headers: { origin }, payload })
}

async function issue(user: string, options: Body = {}) {
  const result = await manage(user, 'POST', '', { ...settings, ...options })
  expect(result.statusCode).toBe(201)
  return AppKey.parse(result.json())
}

function call(token: string, path: string, method: Method = 'GET', payload?: Body, key: string = randomUUID()) {
  return app.inject({ method, url: '/api/' + path, payload,
    headers: { authorization: 'Bearer ' + token, 'idempotency-key': key } })
}

it('issues a one-year app key, tracks usage and keeps secrets out of storage and logs', async () => {
  const { manager } = await seed()
  const { app: info, token } = await issue(manager)
  expect(info).toMatchObject({ ...settings, active: true, lastUsedAt: null })
  expect(Date.parse(info.createdAt)).toBe(now().getTime())
  expect(Date.parse(info.expiresAt)).toBe(now().getTime() + 365 * 86400000)
  const { rows: [row] } = await db.query<{ token_hash: Uint8Array, open_id: string }>(`
    SELECT t.token_hash, u.open_id FROM cli_tokens t JOIN users u ON u.id = t.user_id
    WHERE t.user_id = $1`, [info.id])
  expect(row?.open_id).toBe('app:' + info.id)
  expect(Buffer.from(row!.token_hash)).toEqual(sha(token))
  const used = advance(61000)
  const me = Me.parse((await call(token, 'me')).json())
  expect(me).toMatchObject({ id: info.id, app: 'write' })
  const list = AppList.parse((await manage(manager, 'GET')).json())
  expect(list).toHaveLength(1)
  expect(Date.parse(list[0]!.lastUsedAt!)).toBe(used.getTime())
  const { rows } = await db.query('SELECT FROM users WHERE id = $1 AND last_active_at = $2', [info.id, used])
  expect(rows).toHaveLength(1)

  const path = '/' + info.id
  const rotated = await manage(manager, 'POST', path + '/key')
  expect(rotated.statusCode).toBe(201)
  const next = AppKey.parse(rotated.json())
  expect((await call(token, 'me')).statusCode).toBe(401)
  expect((await call(next.token, 'me')).statusCode).toBe(200)
  for (const active of [false, true]) {
    expect((await manage(manager, 'PATCH', path, { active })).statusCode).toBe(200)
    expect((await call(next.token, 'me')).statusCode).toBe(active ? 200 : 401)
  }
  const saved = await db.tx(async tx => {
    await setCompany(tx, 'dm')
    const events = await tx.query('SELECT * FROM activity WHERE record_id = $1', [info.id])
    expect(events.rows).toHaveLength(4)
    return [events.rows, (await tx.query('SELECT * FROM operations')).rows]
  })
  const tokens = await db.query('SELECT * FROM cli_tokens')
  for (const secret of [token, next.token]) {
    expect(JSON.stringify([saved, tokens.rows, lines]).includes(secret)).toBe(false)
  }
  advance(365 * 86400000)
  expect((await call(next.token, 'me')).statusCode).toBe(401)
})

it('limits app administration to a manager session and checks active names in that company', async () => {
  const { owner, manager, outsider } = await seed()
  const { app: info } = await issue(manager)
  const token = 'ospa_' + randomToken()
  await db.query(`INSERT INTO cli_tokens (org, user_id, token_hash, name, expires_at)
    VALUES ('dm', $1, $2, 'CLI', $3)`, [manager, sha(token), new Date(now().getTime() + 60000)])
  const path = '/' + info.id
  for (const [method, suffix, payload] of [
    ['GET', ''], ['POST', '', { ...settings, name: '助手' }], ['PATCH', path, { active: false }], ['POST', path + '/key'],
  ] as const) {
    expect((await manage(owner, method, suffix, payload)).statusCode).toBe(403)
    const result = await app.inject({ method, url: '/api/apps' + suffix, payload, cookies: { [session]: manager },
      headers: { authorization: 'Bearer ' + token, origin } })
    expect(result.statusCode).toBe(403)
  }
  expect((await manage(outsider, 'GET')).json()).toEqual([])
  expect((await manage(outsider, 'POST', path + '/key')).statusCode).toBe(404)
  expect((await manage(manager, 'PATCH', '/' + owner, { active: false })).statusCode).toBe(404)
  for (const response of [
    await manage(manager, 'POST', '', settings),
    await manage(manager, 'POST', '', { ...settings, name: 'owner' }),
    await manage(manager, 'PATCH', path, { name: 'manager' }),
  ]) {
    expect(response.statusCode).toBe(400)
    expect(ApiError.parse(response.json()).error.fields?.name).toBeTruthy()
  }
  expect((await manage(manager, 'PATCH', path, { active: false })).statusCode).toBe(200)
  await issue(manager)
  expect((await manage(manager, 'PATCH', path, { active: true })).statusCode).toBe(400)
})

it('counts people only when creating the first manager', async () => {
  await db.query(`INSERT INTO users (org, id, open_id, name, role, last_login_at, app_access)
    VALUES ('dm', $1, 'app:' || $1::uuid::text, '助手', 'manager', $2, 'read')`, [randomUUID(), now()])
  const user = await createSession(db, 'dm', { open_id: 'ou_first', name: '首位用户' }, now())
  expect(await request(user, 'GET', 'me')).toMatchObject({ role: 'manager', app: null })
})

it('keeps apps out of person and schedule fields and includes manager apps in canSeeMe', async () => {
  const { owner, manager } = await seed()
  const { app: { id }, token } = await issue(manager)
  const me = Me.parse(await request(owner, 'GET', 'me'))
  expect(me.canSeeMe).toEqual(expect.arrayContaining([
    expect.objectContaining({ id, app: true }), expect.objectContaining({ id: manager, app: false }),
  ]))
  for (const path of ['members', 'team']) expect(JSON.stringify(await request(manager, 'GET', path))).not.toContain(id)
  await request(manager, 'PATCH', 'members/' + id, 404, { role: 'member' })
  await request(manager, 'PATCH', 'members/' + manager, 400, { active: false })
  for (const path of ['today?user=' + id, 'blocks' + range + '&user=' + id]) {
    await request(manager, 'GET', path, 404)
  }
  const title = '验收'
  await request(manager, 'POST', 'projects', 404, { title, memberIds: [id] })
  await request(manager, 'POST', 'objectives', 201, { title, period: '2026' })
  for (const [path, field, body] of [
    ['tasks', 'assigneeId', { title }], ['goals', 'ownerId', { title }], ['projects', 'ownerId', { title }],
    ['objectives', 'ownerId', { title, period: '2026' }], ['objectives/O-1/key-results', 'ownerId', { title, metric: 'done' }],
  ] as const) {
    await request(manager, 'POST', path, 404, { ...body, [field]: id })
    const result = await call(token, path, 'POST', body)
    expect(result.statusCode, path).toBe(400)
    const error = ApiError.parse(result.json()).error
    expect(error.message).toBe('请指定负责人。')
    expect(error.fields?.[field]).toBeTruthy()
  }
})

it('looks up people by union id and polls activity inclusively, keeping app authorship', async () => {
  const { owner, manager, outsider } = await seed()
  await db.query("UPDATE users SET union_id = 'on_same' WHERE id IN ($1,$2)", [owner, outsider])
  const { token, app: info } = await issue(manager, { role: 'member' })
  expect((await call(token, 'members?unionId=on_same')).json()).toMatchObject({ items: [{ id: owner }] })
  expect((await call(token, 'members?unionId=on_missing')).json()).toMatchObject({ items: [] })
  await request(owner, 'POST', 'tasks', 201, { title: '旧任务', visibility: 'org' })
  const since = advance(1000).toISOString()
  const fields = { title: '新任务', assigneeId: owner }
  const key = randomUUID()
  const item = Task.parse((await call(token, 'tasks', 'POST', fields, key)).json())
  expect(item.creator.id).toBe(info.id)
  expect((await call(token, 'tasks', 'POST', fields, key)).json()).toEqual(item)
  expect((await call(token, 'tasks/' + item.ref)).statusCode).toBe(200)
  for (const filter of ['', '&record=' + item.ref]) {
    const result = await call(token, 'activity?since=' + since + filter)
    expect(ActivityList.parse(result.json()).items).toMatchObject([{ record: item.id, actor: { id: info.id } }])
  }
})

it.each(['read', 'write', 'person'])('checks every contract route as %s', async caller => {
  const { owner, manager } = await seed()
  const { token, app: info } = await issue(manager, { access: caller === 'read' ? 'read' : 'write' })
  await db.query("INSERT INTO calendar_connections (org,user_id,can_write) VALUES ('dm',$1,true)", [manager])
  const title = '验收'
  const work = { ownerId: owner, title }
  const objective = { ...work, period: '2026' }
  const result = { ...work, metric: 'done' }
  const task = { title, assigneeId: owner }
  const edit = { version: 1, title: '交付' }
  await request(manager, 'POST', 'objectives', 201, { ...objective, keyResults: [result] })
  await request(manager, 'POST', 'goals', 201, work)
  await request(manager, 'POST', 'tasks', 201, task)
  await request(manager, 'POST', 'projects', 201, work)
  const block = BlockWrite.parse(await request(manager, 'POST', 'blocks', 201, { ...times, title }))

  type Case = ['read' | 'write' | 'person', number, string?, Body?, string?]
  const cases: Record<keyof Endpoints, Case> = {
    'GET /api/me': ['read', 200],
    'GET /api/members': ['read', 200],
    'GET /api/objectives': ['read', 200],
    'GET /api/key-results/:id/checkins': ['read', 200, 'K-1'],
    'GET /api/goals': ['read', 200],
    'GET /api/goals/:id': ['read', 200, 'G-1'],
    'GET /api/tasks': ['read', 200],
    'GET /api/tasks/:id': ['read', 200, 'T-1'],
    'GET /api/projects': ['read', 200],
    'GET /api/projects/:id': ['read', 200, 'P-1'],
    'GET /api/projects/:id/reviews': ['read', 200, 'P-1'],
    'GET /api/blocks': ['read', 200, '', undefined, range],
    'GET /api/today': ['read', 200, '', undefined, '?user=' + owner],
    'GET /api/team': ['read', 200],
    'GET /api/activity': ['read', 200],
    'GET /api/search': ['read', 200, '', undefined, '?q=abc'],
    'POST /api/objectives': ['write', 201, '', objective],
    'PATCH /api/objectives/:id': ['write', 200, 'O-1', edit],
    'POST /api/objectives/:id/key-results': ['write', 201, 'O-1', result],
    'PATCH /api/key-results/:id': ['write', 200, 'K-1', edit],
    'POST /api/key-results/:id/checkins': ['write', 201, 'K-1', { note: '进度' }],
    'POST /api/goals': ['write', 201, '', work],
    'PATCH /api/goals/:id': ['write', 200, 'G-1', edit],
    'POST /api/tasks': ['write', 201, '', task],
    'PATCH /api/tasks/:id': ['write', 200, 'T-1', edit],
    'POST /api/projects': ['write', 201, '', work],
    'PATCH /api/projects/:id': ['write', 200, 'P-1', edit],
    'POST /api/projects/:id/reviews': ['write', 201, 'P-1', { conclusion: '通过' }],
    'DELETE /api/key-results/:id': ['person', 204, 'K-1', undefined, '?version=3'],
    'DELETE /api/objectives/:id': ['person', 204, 'O-1', undefined, '?version=2'],
    'DELETE /api/goals/:id': ['person', 204, 'G-1', undefined, '?version=2'],
    'DELETE /api/tasks/:id': ['person', 204, 'T-1', undefined, '?version=2'],
    'DELETE /api/projects/:id': ['person', 204, 'P-1', undefined, '?version=3'],
    'POST /api/blocks': ['person', 201, '', { ...times, title }],
    'PATCH /api/blocks/:id': ['person', 200, block.id, edit],
    'DELETE /api/blocks/:id': ['person', 204, block.id, undefined, '?version=2'],
    'POST /api/calendar/sync': ['person', 204],
    'DELETE /api/calendar': ['person', 204],
    'PATCH /api/members/:id': ['person', 200, owner, { role: 'member' }],
    'POST /api/cli/login': ['person', 200, '', { name: 'CLI' }],
    'GET /api/cli/login/:userCode': ['person', 404],
    'POST /api/cli/login/:userCode/approve': ['person', 404],
    'POST /api/cli/login/:userCode/deny': ['person', 404],
    'POST /api/cli/token': ['person', 410, '', { deviceCode: 'expired' }],
    'GET /api/cli/tokens': ['person', 200],
    'DELETE /api/cli/tokens/:id': ['person', 404, randomUUID()],
    'POST /api/cli/logout': ['person', 401],
    'POST /api/import/personal': ['person', 201, '', { goals: [], events: [] }],
    'GET /api/apps': ['person', 200],
    'POST /api/apps': ['person', 201, '', { ...settings, name: '机器人' }],
    'PATCH /api/apps/:id': ['person', 200, info.id, { role: 'member' }],
    'POST /api/apps/:id/key': ['person', 201, info.id],
  }
  expect(Object.keys(cases).sort()).toEqual(Object.keys(endpoints).sort())
  for (const route of Object.keys(cases) as (keyof Endpoints)[]) {
    const [access, status, id = '', payload, query = ''] = cases[route]
    const [method, path] = route.split(' ') as [Method, string]
    const url = path.replace(':id', id).replace(':userCode', 'ABCD-EFGH') + query
    const auth = caller === 'person' ? { cookies: { [session]: manager }, headers: { origin } }
      : { headers: { authorization: 'Bearer ' + token } }
    const headers = 'headers' in endpoints[route] ? { ...auth.headers, 'idempotency-key': randomUUID() } : auth.headers
    const response = await app.inject({ ...auth, headers, method, url, payload })
    const allowed = caller === 'person' || access === 'read' || caller === access
    expect(response.statusCode, route).toBe(allowed ? status : 403)
    if (!allowed && method === 'DELETE') {
      expect(ApiError.parse(response.json()).error.message).toBe('对接应用不能删除内容，可以改为取消。')
    }
  }
}, 20000)

it.each(['managers', 'project', 'private'] as const)('protects %s records across app reads and errors', async visibility => {
  const { manager, owner } = await seed()
  const project = Project.parse(await request(owner, 'POST', 'projects', 201, { title: '项目' }))
  const fields = { visibility, projectId: project.id }
  const goal = Goal.parse(await request(owner, 'POST', 'goals', 201, { ...fields, title: '隐藏目标' }))
  const task = Task.parse(await request(owner, 'POST', 'tasks', 201, { ...fields, title: '隐藏任务' }))
  const linked = { goalId: goal.id, parentId: task.ref, title: '公开任务', visibility: 'org' }
  const child = Task.parse(await request(owner, 'POST', 'tasks', 201, linked))
  await request(owner, 'POST', 'blocks', 201, { ...times, goalId: goal.id, title: '隐藏日程', visibility })
  for (const role of ['member', 'manager']) {
    const { token } = await issue(manager, { name: '助手' + role, role })
    const visible = role === 'manager' && visibility !== 'private'
    for (const path of ['goals?owner=all', 'tasks?assignee=all', 'search?q=' + encodeURIComponent('隐藏'),
      'tasks/' + child.id, 'blocks' + range + '&user=all']) {
      const response = await call(token, path)
      expect(response.statusCode, path).toBe(200)
      expect(response.body.includes('隐藏'), path).toBe(visible)
    }
    const log = ActivityList.parse((await call(token, 'activity')).json())
    for (const item of [goal, task]) expect(log.items.some(event => event.record === item.id)).toBe(visible)
    if (visible) continue
    for (const [method, body] of [['GET', undefined], ['PATCH', { version: 9, title: '修改' }]] as const) {
      const hidden = await call(token, 'tasks/' + task.id, method, body)
      const missing = await call(token, 'tasks/' + randomUUID(), method, body)
      expect(hidden.statusCode).toBe(404)
      expect(hidden.json()).toEqual(missing.json())
      expect(hidden.json()).toEqual({ error: { code: 'not_found', message: '找不到该记录。' } })
    }
    const invalidLink = await call(token, 'tasks', 'POST', { ...linked, assigneeId: owner })
    expect(invalidLink.statusCode).toBe(404)
    expect(invalidLink.body).not.toContain('隐藏')
  }
})

it('allows 600 requests per minute per app and does not limit people', async () => {
  const { manager } = await seed()
  const first = await issue(manager)
  const second = await issue(manager, { name: '另一应用' })
  for (let i = 0; i < 600; i++) {
    expect((await call(first.token, 'me')).statusCode).toBe(200)
    expect((await app.inject({ url: '/api/me', cookies: { [session]: manager } })).statusCode).toBe(200)
  }
  const limited = await call(first.token, 'members')
  expect(limited.statusCode).toBe(429)
  expect(Number(limited.headers['retry-after'])).toBe(60)
  expect(ApiError.parse(limited.json()).error.code).toBe('rate_limited')
  const rpc = await app.inject({ method: 'POST', url: '/mcp',
    headers: { authorization: 'Bearer ' + first.token }, payload: { jsonrpc: '2.0', method: 'tools/list', id: 1 } })
  expect(rpc.statusCode).toBe(429)
  expect(Number(rpc.headers['retry-after'])).toBe(60)
  expect((await call(second.token, 'members')).statusCode).toBe(200)
  expect((await app.inject({ url: '/api/me', cookies: { [session]: manager } })).statusCode).toBe(200)
  advance(60000)
  expect((await call(first.token, 'me')).statusCode).toBe(200)
}, 30000)

it('never defaults a schedule to an app or advertises write access to a read app', async () => {
  const { manager } = await seed()
  const { token } = await issue(manager, { access: 'read' })
  await request(manager, 'POST', 'blocks', 201, { ...times, title: '讨论' })
  await request(manager, 'POST', 'goals', 201, { title: '目标' })
  expect((await call(token, 'goals')).json().items[0].canEdit).toBe(false)
  expect((await call(token, 'blocks' + range)).json().items[0].title).toBe('讨论')
  expect((await call(token, 'today')).statusCode).toBe(400)
  expect((await call(token, 'today?user=' + manager)).statusCode).toBe(200)
})

it('requires an explicit person on nested results and rolls back the objective', async () => {
  const { manager } = await seed()
  const { token } = await issue(manager)
  const body = { title: '目标', ownerId: manager, period: '2026', keyResults: [{ title: '结果', metric: 'done' }] }
  const response = await call(token, 'objectives', 'POST', body)
  expect(response.statusCode).toBe(400)
  expect(response.json().error.fields).toEqual({ 'keyResults.0.ownerId': '请指定负责人。' })
  expect((await call(token, 'objectives')).json().items).toEqual([])
})

it('checks the current visibility of records and links on app retries without repeating writes', async () => {
  const { manager, owner } = await seed()
  const { token, app: info } = await issue(manager)
  const goalBody = { title: '目标', ownerId: owner }
  const goalKey = randomUUID()
  const goal = Goal.parse((await call(token, 'goals', 'POST', goalBody, goalKey)).json())
  const taskBody = { title: '任务', assigneeId: owner, goalId: goal.ref }
  const taskKey = randomUUID()
  const task = Task.parse((await call(token, 'tasks', 'POST', taskBody, taskKey)).json())
  expect(task.goal?.title).toBe(goal.title)
  await request(owner, 'PATCH', 'goals/' + goal.ref, 200, { version: 1, visibility: 'private' })

  expect((await call(token, 'goals', 'POST', goalBody, goalKey)).statusCode).toBe(404)
  const retry = await call(token, 'tasks', 'POST', taskBody, taskKey)
  expect(retry.statusCode).toBe(201)
  expect(retry.json()).toEqual({ ...task, goal: null })
  const created = await call(token, 'tasks?creator=' + info.id)
  expect(created.json().items).toHaveLength(1)
  expect(created.json().items[0].id).toBe(task.id)
})

it('prevents reactivating a person under an active app name', async () => {
  const { manager, member } = await seed()
  await request(manager, 'PATCH', 'members/' + member, 200, { active: false })
  await issue(manager, { name: 'member' })
  await request(manager, 'PATCH', 'members/' + member, 400, { active: true })
})

it('never replays a key even if a client supplied an idempotency header', async () => {
  const { manager } = await seed()
  const headers = { origin, 'idempotency-key': randomUUID() }
  const cookies = { [session]: manager }
  const response = await app.inject({ method: 'POST', url: '/api/apps', headers, cookies, payload: settings })
  const issued = AppKey.parse(response.json())
  const rotate = () => app.inject({ method: 'POST', url: '/api/apps/' + issued.app.id + '/key', headers, cookies })
  const first = AppKey.parse((await rotate()).json())
  const second = AppKey.parse((await rotate()).json())
  expect(new Set([issued.token, first.token, second.token]).size).toBe(3)
  await db.tx(async tx => {
    await setCompany(tx, 'dm')
    expect((await tx.query('SELECT FROM operations')).rows).toHaveLength(0)
  })
})

it('restricts CRM to the pinned existing application and separates personal device traffic', async () => {
  const { manager } = await seed()
  const { app: crm, token } = await issue(manager)
  const other = await issue(manager, { name: 'Other' })
  const { config } = await import('./harness.js')
  const previous = config.crmAppUserId
  const get = (key: string, channel: string) => app.inject({ url: '/api/me',
    headers: { authorization: 'Bearer ' + key, 'x-ospa-channel': channel } })
  try {
    config.crmAppUserId = undefined
    expect((await get(token, 'crm')).statusCode).toBe(401)
    config.crmAppUserId = crm.id
    expect((await get(token, 'crm')).statusCode).toBe(200)
    expect((await get(other.token, 'crm')).statusCode).toBe(401)
    expect((await get(token, 'personal')).statusCode).toBe(401)
  } finally { config.crmAppUserId = previous }
})
