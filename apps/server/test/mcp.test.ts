import { randomUUID } from 'node:crypto'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { AppKey, Task } from '@ospa/contract'
import { beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import { randomToken } from '../src/session.js'
import { advance, app, db, lines, now, origin, session, sha } from './harness.js'
import { request, seed } from './viewers.js'

let endpoint: URL
let localFetch: typeof inject | undefined

// Unlike IncomingMessage, inject doesn't emit close after the body has been read.
app.addHook('onRequest', async req => {
  if (localFetch && req.url === '/mcp') req.raw.once('end', () => process.nextTick(() => req.raw.emit('close')))
})

async function inject(url: string | URL, init?: RequestInit) {
  const req = new Request(url, init)
  const res = await app.inject({
    url: new URL(url).pathname, method: req.method as 'POST' | 'GET' | 'DELETE',
    headers: Object.fromEntries(req.headers), payload: req.body ? await req.text() : undefined,
  })
  return new Response(res.body || null, {
    status: res.statusCode, headers: { 'content-type': String(res.headers['content-type']) },
  })
}

beforeAll(async () => {
  try {
    endpoint = new URL('/mcp', await app.listen({ host: '127.0.0.1', port: 0 }))
  } catch (error) {
    // Some sandboxes prohibit even a loopback listener. Keep the SDK's HTTP transport in that case.
    if (!(error instanceof Error && 'code' in error && error.code === 'EPERM')) throw error
    endpoint = new URL('/mcp', origin)
    localFetch = inject
  }
})

async function tokenFor(id: string) {
  const token = 'ospa_' + randomToken()
  await db.query(`INSERT INTO cli_tokens (org, user_id, name, token_hash, expires_at)
    VALUES ('dm', $1, '电脑', $2, $3)`, [id, sha(token), new Date(now().getTime() + 86400000)])
  return token
}

async function connect(token: string, era: 'modern' | 'legacy' = 'modern') {
  const client = new Client({ name: 'test', version: '1' }, {
    versionNegotiation: { mode: era === 'modern' ? { pin: '2026-07-28' } : 'legacy' },
  })
  onTestFinished(() => client.close())
  await client.connect(new StreamableHTTPClientTransport(endpoint, {
    authProvider: { token: async () => token }, fetch: localFetch,
  }))
  expect(client.getProtocolEra()).toBe(era)
  expect(client.getServerVersion()?.name).toBe('osborn-pa')
  expect(client.getInstructions()).toContain('version')
  return client
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}, error = false) {
  const result = await client.callTool({ name, arguments: args })
  expect(result.isError ?? false, name).toBe(error)
  expect(result.structuredContent).toBeUndefined()
  expect(result.content).toHaveLength(1)
  const [item] = result.content
  if (item?.type !== 'text') throw new Error('Expected text')
  const value = JSON.parse(item.text) as Record<string, unknown>
  expect(item.text).toBe(JSON.stringify(value))
  expect(item.text).not.toMatch(/"avatarUrl":|:null\b/)
  return value
}

const reads = ['me', 'members', 'today', 'calendar', 'search', 'list_tasks', 'list_goals', 'list_projects',
  'get', 'okr', 'team', 'activity']
const writes = ['create_task', 'update_task', 'create_goal', 'update_goal', 'create_project', 'update_project',
  'add_review', 'create_objective', 'update_objective', 'create_key_result', 'checkin']
const people = ['schedule', 'update_block', 'delete']

async function checkTools(client: Client, allowed: string[]) {
  const { tools } = await client.listTools()
  expect(tools.map(t => t.name).sort()).toEqual(allowed.map(name => 'ospa_' + name).sort())
  for (const { name, inputSchema, annotations, description } of tools) {
    expect(description).toMatch(/[\u4e00-\u9fff]/)
    expect(inputSchema.type).toBe('object')
    expect(inputSchema).not.toHaveProperty('anyOf')
    expect(JSON.stringify(inputSchema)).not.toContain('"$ref"')
    expect(annotations?.openWorldHint).toBe(false)
    if (reads.includes(name.slice(5))) expect(annotations?.readOnlyHint).toBe(true)
    if (name === 'ospa_delete') {
      expect(annotations?.destructiveHint).toBe(true)
      expect({ instructions: client.getInstructions(), description }).toEqual({
        instructions: expect.stringContaining('用户点名的、由其负责且没有下级内容的一条记录可以直接删除；删除或修改多条、或涉及他人的记录前先征得同意。'),
        description: expect.stringContaining('删除目标、任务、项目或日程，须传当前版本。用户没有点名，或记录下面还有其他内容时，先征得同意。'),
      })
    }
    if (name.startsWith('ospa_create_') || ['ospa_add_review', 'ospa_checkin', 'ospa_schedule'].includes(name)) {
      expect(inputSchema.properties?.requestId).toMatchObject({
        format: 'uuid', description: '新建时生成一个 UUID；超时后重试时沿用同一个，避免重复创建。',
      })
      expect(inputSchema.required).not.toContain('requestId')
    } else {
      expect(inputSchema.properties?.requestId).toBeUndefined()
    }
    if (name === 'ospa_get' || name === 'ospa_delete') {
      const kinds = ['goal', 'task', 'project']
      if (name === 'ospa_delete') kinds.push('block')
      expect(inputSchema.properties?.kind).toMatchObject({ enum: kinds })
      expect(inputSchema.required).not.toContain('kind')
      expect(description).toMatch(/编号.*kind.*UUID/)
    }
  }
  expect(client.getInstructions()).toContain('新建超时后，用同一个 requestId 重试。')
}

it.each(['modern', 'legacy'] as const)('uses the official %s client and the same task operations as HTTP', async era => {
  const { manager, owner } = await seed()
  const client = await connect(await tokenFor(manager), era)
  await checkTools(client, [...reads, ...writes, ...people])
  advance(9 * 3600000)
  expect(await call(client, 'ospa_me')).toMatchObject({ id: manager, date: '2026-12-24', weekday: expect.anything() })

  const fields = { title: '  跟进  ', note: '进度', dueDate: '2026-12-26' }
  const http = Task.parse(await request(manager, 'POST', 'tasks', 201, { ...fields, assigneeId: owner }))
  const created = await call(client, 'ospa_create_task', { ...fields, assigneeId: 'owner' })
  expect(created).toMatchObject({ id: expect.any(String), ref: expect.any(String), assignee: { id: owner } })
  const stored = Task.parse(await request(manager, 'GET', 'tasks/' + created.id))
  expect(stored.id).not.toBe(http.id)
  expect(stored.ref).not.toBe(http.ref)
  expect(stored).toEqual({ ...http, id: stored.id, ref: stored.ref, createdAt: stored.createdAt, updatedAt: stored.updatedAt })
  expect(await call(client, 'ospa_get', { kind: 'task', id: stored.ref })).toEqual(created)
  expect(await call(client, 'ospa_list_tasks', { assignee: 'owner', limit: 1 }))
    .toMatchObject({ items: [{ assignee: { id: owner } }], nextCursor: expect.any(String) })

  const patch = { id: stored.id, version: 1, status: 'doing' }
  const current = await call(client, 'ospa_update_task', patch)
  expect(current).toMatchObject({ version: 2, status: 'doing' })
  expect(await call(client, 'ospa_update_task', patch, true)).toMatchObject({ code: 'conflict', current })
  expect(await call(client, 'ospa_create_task', { title: '  ' }, true))
    .toMatchObject({ code: 'invalid', fields: { title: expect.any(String) } })
  const hidden = Task.parse(await request(owner, 'POST', 'tasks', 201, { title: '个人安排', visibility: 'private' }))
  const missing = await call(client, 'ospa_get', { kind: 'task', id: 'T-999' }, true)
  expect(missing).toEqual({ code: 'not_found', message: '找不到该记录。' })
  expect(await call(client, 'ospa_get', { kind: 'task', id: hidden.id }, true)).toEqual(missing)
  await expect(client.callTool({ name: 'ospa_unknown', arguments: {} })).rejects.toMatchObject({ code: -32602 })
  if (era === 'modern') await expect(client.listen({ toolsListChanged: true })).rejects.toThrow()
})

it('replays a create by requestId across MCP and HTTP and rejects different content', async () => {
  const { manager } = await seed()
  const client = await connect(await tokenFor(manager))
  const args = { title: '跟进', requestId: randomUUID() }
  const first = await call(client, 'ospa_create_task', args)
  expect(first.id).toEqual(expect.any(String))
  expect(await call(client, 'ospa_create_task', args)).toEqual(first)
  expect(await request(manager, 'POST', 'tasks', 201, { title: args.title }, args.requestId))
    .toMatchObject({ id: first.id })
  expect(await call(client, 'ospa_create_task', { ...args, title: '另一份计划' }, true))
    .toEqual({ code: 'key_reused', message: '请求标识已用于其他操作，请换一个新的 UUID。' })
  expect(await call(client, 'ospa_list_tasks')).toMatchObject({ items: [{ id: first.id }] })
})

it('creates twice without requestId and rejects malformed or misplaced requestId', async () => {
  const { manager } = await seed()
  const client = await connect(await tokenFor(manager))
  const args = { title: '跟进' }
  const first = await call(client, 'ospa_create_task', args)
  const second = await call(client, 'ospa_create_task', args)
  expect(second.id).not.toBe(first.id)
  expect(await call(client, 'ospa_update_task', {
    id: first.id, version: 1, status: 'doing', requestId: randomUUID(),
  }, true)).toMatchObject({ code: 'invalid' })
  expect(await call(client, 'ospa_create_task', { ...args, requestId: 'not-a-uuid' }, true))
    .toMatchObject({ code: 'invalid', fields: { requestId: expect.any(String) } })
  expect((await call(client, 'ospa_list_tasks')).items).toHaveLength(2)
})

it('gets and deletes records by number alone, ignoring prefix case', async () => {
  const { manager } = await seed()
  const client = await connect(await tokenFor(manager))
  for (const kind of ['goal', 'task', 'project']) {
    const record = await call(client, 'ospa_create_' + kind, { title: '跟进' })
    const id = String(record.ref).toLowerCase()
    expect(await call(client, 'ospa_get', { id })).toMatchObject({ id: record.id })
    await call(client, 'ospa_delete', { id: record.ref, version: record.version })
    await request(manager, 'GET', kind + 's/' + record.id, 404)
  }
})

it.each(['ospa_get', 'ospa_delete'])('%s lists valid kinds for a mismatched number or a UUID without kind', async name => {
  const { manager } = await seed()
  const client = await connect(await tokenFor(manager))
  const version = name === 'ospa_delete' ? { version: 1 } : {}
  const choices = name === 'ospa_delete' ? /goal.*task.*project.*block/ : /goal.*task.*project/
  for (const args of [{ id: 'G-12', kind: 'task' }, { id: manager }, { id: 'O-1' }, { id: 'T-1', kind: 'block' }]) {
    const error = await call(client, name, { ...args, ...version }, true)
    expect(error).toMatchObject({
      code: 'invalid', message: expect.stringMatching(choices), fields: { kind: expect.stringMatching(choices) },
    })
    if (name === 'ospa_get') expect(error.message).not.toContain('block')
  }
})

it.each(['read', 'write'] as const)('only exposes callable tools to a %s app', async access => {
  const { manager, owner } = await seed()
  const res = await app.inject({ url: '/api/apps', method: 'POST', cookies: { [session]: manager },
    headers: { origin }, payload: { name: '报表', role: 'member', access } })
  expect(res.statusCode).toBe(201)
  const key = AppKey.parse(res.json())
  const client = await connect(key.token)
  await checkTools(client, access === 'read' ? reads : [...reads, ...writes])
  expect(await call(client, 'ospa_me')).toMatchObject({ id: key.app.id, app: access })
  const create = { name: 'ospa_create_task', arguments: { title: '计划', assigneeId: 'owner' } }
  if (access === 'read') {
    await expect(client.callTool(create)).rejects.toMatchObject({ code: -32602 })
  } else {
    const first = await call(client, create.name, create.arguments)
    expect(first).toMatchObject({ creator: { id: key.app.id }, assignee: { id: owner } })
    expect((await call(client, create.name, create.arguments)).id).not.toBe(first.id)
    expect(await call(client, create.name, { title: '计划', assigneeId: key.app.name }, true))
      .toMatchObject({ code: 'invalid' })
  }
  await expect(client.callTool({ name: 'ospa_delete', arguments: {} })).rejects.toMatchObject({ code: -32602 })
})

it('paginates by fifty and resolves names only within the company, including nested inputs', async () => {
  const { manager, owner, member, outsider, lead } = await seed()
  await db.query("UPDATE users SET name = '同名' WHERE id IN ($1, $2, $3)", [owner, member, outsider])
  await db.query(`INSERT INTO users (org, open_id, name, last_login_at)
    SELECT 'dm', 'test-' || n, '成员' || n, now() FROM generate_series(1, 48) n`)
  const client = await connect(await tokenFor(manager))
  const page = await call(client, 'ospa_members')
  expect(page.items).toHaveLength(50)
  expect((await call(client, 'ospa_members', { cursor: page.nextCursor })).items).toHaveLength(3)
  const ambiguous = await call(client, 'ospa_create_task', { title: '计划', assigneeId: '同名' }, true)
  expect(ambiguous.code).toBe('invalid')
  const message = JSON.stringify(ambiguous)
  expect(message).toContain(owner)
  expect(message).toContain(member)
  expect(message).not.toContain(outsider)
  expect(await call(client, 'ospa_today', { user: '不存在' }, true)).toMatchObject({ code: 'invalid' })
  expect(await call(client, 'ospa_create_project', { title: '项目', ownerId: owner, memberIds: ['lead'] }))
    .toMatchObject({ owner: { id: owner }, members: [{ id: lead }] })
  expect(await call(client, 'ospa_create_objective', {
    title: '目标', period: '2026', keyResults: [{ title: '交付', metric: 'done', ownerId: 'lead' }],
  })).toMatchObject({ keyResults: [{ owner: { id: lead } }] })
})

it('checks bearer and origin before parsing, bounds JSON, and reserves discovery paths', async () => {
  const { manager } = await seed()
  const authorization = 'Bearer ' + await tokenFor(manager)
  const post = (headers: Record<string, string | undefined>, payload = '{') => app.inject({
    url: '/mcp', method: 'POST', headers: {
      accept: 'application/json, text/event-stream', 'content-type': 'application/json', ...headers,
    }, payload,
  })
  for (const headers of [{}, { authorization: 'Bearer ospa_bad' }, { cookie: session + '=' + manager, origin }]) {
    const res = await post(headers)
    expect(res.statusCode).toBe(401)
    expect(res.headers['www-authenticate']).toBe('Bearer')
  }
  expect((await post({ authorization, origin: origin + '.evil' })).statusCode).toBe(403)
  const oversized = JSON.stringify({ jsonrpc: '2.0', method: 'ping', id: 1, params: { padding: 'x'.repeat(1024 * 1024) } })
  expect([400, 413]).toContain((await post({ authorization }, oversized)).statusCode)
  for (const method of ['GET', 'DELETE'] as const) {
    expect((await app.inject({ url: '/mcp', method })).statusCode).toBe(405)
  }
  for (const url of ['/.well-known/oauth-protected-resource', '/mcp/unknown']) {
    for (const method of ['GET', 'POST', 'DELETE'] as const) {
      const res = await app.inject({ url, method })
      expect(res.statusCode).toBe(404)
      expect(res.json()).toMatchObject({ error: { code: 'not_found' } })
    }
  }
})

it('returns both replies in a 2025-03-26 batch', async () => {
  const { manager } = await seed()
  const headers = { authorization: 'Bearer ' + await tokenFor(manager),
    accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-03-26' }
  const res = await app.inject({ url: '/mcp', method: 'POST', headers, payload: [
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ospa_me', arguments: {} } },
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
  ] })
  expect(res.statusCode).toBe(200)
  expect(res.headers['content-type']).toContain('text/event-stream')
  const replies = res.body.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => JSON.parse(line.slice(5)))
  expect(replies).toHaveLength(2)
  expect(replies).toContainEqual(expect.objectContaining({ id: 1, result: expect.objectContaining({ content: expect.any(Array) }) }))
  expect(replies).toContainEqual(expect.objectContaining({ id: 2, result: expect.objectContaining({ tools: expect.any(Array) }) }))
})

it('accepts 20 entries but rejects 21 before running the first write', async () => {
  const { manager } = await seed()
  const headers = { authorization: 'Bearer ' + await tokenFor(manager),
    accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-03-26' }
  const batch = [
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ospa_create_task', arguments: { title: '跟进' } } },
    ...Array.from({ length: 20 }, (_, i) => ({ jsonrpc: '2.0', id: i + 2, method: 'ping' })),
  ]
  const post = (size: number) => app.inject({ url: '/mcp', method: 'POST', headers, payload: batch.slice(0, size) })
  const rejected = await post(21)
  expect(rejected.statusCode).toBe(400)
  expect(rejected.json()).toMatchObject({ error: { code: 'invalid' } })
  expect(await request(manager, 'GET', 'tasks')).toMatchObject({ items: [] })
  expect((await post(20)).statusCode).toBe(200)
  expect(await request(manager, 'GET', 'tasks')).toMatchObject({ items: [{ version: 1 }] })
})

it('resolves project members and nested owners, and gives each tool write its own key', async () => {
  const { manager, member, owner } = await seed()
  const client = await connect(await tokenFor(manager))
  const project = await call(client, 'ospa_create_project', { title: '跟进', ownerId: 'owner', memberIds: ['member'] })
  expect(project).toMatchObject({ owner: { id: owner }, members: [{ id: member }] })
  const objective = await call(client, 'ospa_create_objective', {
    title: '跟进', period: '2027Q1', keyResults: [{ title: '验收', metric: 'done', ownerId: 'member' }],
  })
  expect(objective).toMatchObject({ keyResults: [{ owner: { id: member } }] })
  const task = await call(client, 'ospa_create_task', { title: '跟进' })
  await call(client, 'ospa_update_task', { id: task.id, version: 1, status: 'doing' })
  await call(client, 'ospa_delete', { kind: 'task', id: task.id, version: 2 })
  await db.tx(async tx => {
    await tx.query("SELECT set_config('app.org', 'dm', true)")
    expect((await tx.query('SELECT DISTINCT key FROM operations WHERE user_id = $1', [manager])).rows).toHaveLength(5)
  })
})

it('sanitizes unexpected tool errors in the result and the log', async () => {
  const { manager } = await seed()
  const client = await connect(await tokenFor(manager))
  const tx = db.tx.bind(db)
  const spy = vi.spyOn(db, 'tx').mockImplementationOnce(tx).mockRejectedValueOnce(new Error('sensitive'))
  try {
    expect(await call(client, 'ospa_me', {}, true)).toEqual({ code: 'internal', message: '服务暂时不可用，请稍后再试。' })
    expect(lines.join('')).toContain('request.failed')
    expect(lines.join('')).not.toContain('sensitive')
  } finally {
    spy.mockRestore()
  }
})
