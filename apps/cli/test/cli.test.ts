import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { CreateGoal, UpdateGoal } from '@ospa/contract'
import { it, expect } from 'vitest'
import { serverUrl } from '../src/common.js'
import { fake, me, member, metadata, person, personal, start, token } from './fake.js'

const goal = {
  ...metadata, owner: person, ref: 'G-1', title: '预算', note: '', bucket: 'today', importance: 50, urgency: 35,
  score: 44, quadrant: 'important_not_urgent', tier: 'P2', status: 'open', doneAt: null, dueDate: null,
  project: null, keyResult: null, parent: null, visibility: 'managers', tasks: { done: 0, total: 1 }, nextBlockAt: null,
}
const detail = { ...goal, children: [], tasks: [], blocks: [] }
const failure = { status: 500, data: { error: { code: 'internal', message: '服务器出错' } } }

it('runs the standalone bundle without node_modules and emits just one JSON response', async () => {
  const { run, home } = await fake(() => ({ data: me }))
  expect(existsSync(home + '/node_modules')).toBe(false)
  expect(readFileSync(home + '/dist/ospa.mjs', 'utf8').startsWith('#!/usr/bin/env node\n')).toBe(true)
  const help = spawnSync(process.execPath, ['dist/ospa.mjs', '--help'], { cwd: home, env: { HOME: home } })
  expect(help.status).toBe(0)
  expect(help.stdout.toString()).toContain('用法')
  expect(help.stdout.toString()).toMatch(/\bme\b/)
  expect(help.stdout.toString()).toMatch(/\bsync\b.*飞书日历/)
  const result = await run(['--json', 'whoami'])
  expect(result.code, result.stderr).toBe(0)
  expect(JSON.parse(result.stdout)).toEqual(me)
})

it.each([
  ['off', '未连接'], ['read', '只读'], ['write', '双向同步'], ['expired', '授权已失效'],
])('shows the calendar state for ospa me (%s)', async (status, text) => {
  const calendar = { status, lastSyncAt: start, failing: status === 'write' }
  const { run, calls } = await fake(() => ({ data: { ...me, calendar } }))
  const result = await run(['me'])
  expect(result.code, result.stderr).toBe(0)
  expect(calls[0]?.route).toBe('GET /api/me')
  expect(result.stdout).toContain('飞书日历')
  expect(result.stdout).toContain(text)
  if (calendar.failing) {
    expect(result.stdout).toContain('2026-12-24 14:00')
    expect(result.stdout).toContain('自动重试')
  }
})

it('accepts extra response fields but asks for an update on incompatible data', async () => {
  const payload = (status: string) => JSON.stringify({ ...me, calendar: { ...me.calendar, status, newField: true } })
  let raw = payload('read')
  const { run } = await fake(() => ({ raw }))
  expect(await run(['whoami'])).toMatchObject({ code: 0, stdout: expect.stringContaining('只读') })
  for (raw of [payload('unknown'), '{']) {
    expect(await run(['whoami', '--json'])).toEqual({
      code: 1, stdout: '', stderr: 'ospa 版本过旧，请重新运行安装命令更新\n',
    })
  }
})

it.each([
  [401, '{}', 4], [409, '{}', 3], [403, '{}', 1], [401, '{', 4],
] as const)('keeps the exit code for an incompatible HTTP %i error (%s)', async (status, raw, code) => {
  const { run } = await fake(() => ({ status, raw }))
  expect(await run(['whoami', '--json'])).toEqual({
    code, stdout: '', stderr: 'ospa 版本过旧，请重新运行安装命令更新\n',
  })
})

it('starts a calendar sync without a body and prints JSON null for a 204', async () => {
  const { run, calls } = await fake(() => ({ status: 204 }))
  expect(await run(['sync'])).toEqual({ code: 0, stdout: '已开始同步\n', stderr: '' })
  expect(calls[0]).toMatchObject({ route: 'POST /api/calendar/sync', query: {}, body: {} })
  expect(await run(['sync', '--json'])).toEqual({ code: 0, stdout: 'null\n', stderr: '' })
})

it('returns 2 for invalid commands, arity, options and values without contacting the API', async () => {
  const { run, calls } = await fake()
  for (const args of [
    [], ['wrong'], ['goal', 'add'], ['task', 'start', 'G-2'], ['goal', 'edit', 'G-1'],
    ['goal', 'add', '预算', '--importance', '101'], ['cal', '--week', '--date', '2027-01-01'],
    ['team', '--from', '2027-01-01'], ['kr', 'update', 'K-1', '--value', 'NaN'],
    ['goal', 'list', '--due', 'today'], ['project', 'list', '--limit', '201'],
    ['schedule', 'T-1', '--start', '2027-02-29 14:00', '--minutes', '60'],
    ['sync', 'extra'], ['sync', '--force'], ['me', '--user', '张三'],
    ['import', 'personal', '--token', personal], ['import', 'personal', personal],
  ]) {
    const result = await run(args)
    expect(result.code, result.stderr).toBe(2)
    expect(result.stdout).toBe('')
    expect(result.stderr).not.toBe('')
  }
  expect(calls).toHaveLength(0)
})

it('returns 4 for missing or revoked credentials and 1 for a forbidden request', async () => {
  const { run, calls } = await fake(({ route }) => route === 'GET /api/me'
    ? { status: 401, data: { error: { code: 'unauthorized', message: '登录已过期' } } }
    : { status: 403, data: { error: { code: 'forbidden', message: '无权访问' } } })
  expect((await run(['whoami'], { OSPA_TOKEN: undefined })).code).toBe(4)
  expect(calls).toHaveLength(0)
  expect(await run(['whoami'])).toMatchObject({ code: 4, stderr: '登录已过期\n' })
  expect((await run(['team'])).code).toBe(1)
  expect(calls).toHaveLength(2)
})

it('permits HTTPS origins and local development loopback only', () => {
  expect(serverUrl('https://PA.example.org:443/')).toBe('https://pa.example.org')
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    expect(serverUrl('http://' + host + ':4200')).toBe('http://' + host + ':4200')
  }
  for (const value of ['http://pa.example.org', 'http://localhost.example.org', 'https://pa.example.org/sub',
    'https://pa.example.org/?org=test', 'https://user@pa.example.org', 'https://pa.example.org/#']) {
    expect(() => serverUrl(value)).toThrow('HTTPS')
  }
})

it('requires an explicit first target and binds environment and saved tokens to the intended origin', async () => {
  const { run, calls, config, origin, home } = await fake(() => ({ data: me }))
  const empty = { OSPA_TOKEN: undefined, OSPA_SERVER: undefined }
  expect(readFileSync(home + '/dist/ospa.mjs', 'utf8')).not.toContain('.ts.net')
  for (const command of ['login', 'me']) {
    expect(await run([command], empty)).toMatchObject({ code: 4, stderr: expect.stringContaining('login --server') })
  }
  mkdirSync(dirname(config), { recursive: true })
  const saved = JSON.stringify({ server: 'https://previous.example.org', token })
  writeFileSync(config, saved)
  for (const envToken of [undefined, token]) {
    const result = await run(['me'], { OSPA_TOKEN: envToken })
    expect(result).toMatchObject({ code: 4, stderr: expect.stringContaining('服务地址已变更') })
    expect(result.stderr).not.toContain(token)
  }
  expect((await run(['logout'], { OSPA_TOKEN: undefined })).code).toBe(4)
  expect(readFileSync(config, 'utf8')).toBe(saved)
  writeFileSync(config, JSON.stringify({ server: origin + '/', token }))
  expect((await run(['me'], { OSPA_SERVER: undefined, OSPA_TOKEN: 'override' })).code).toBe(4)
  expect(calls).toHaveLength(0)
  expect((await run(['me'], { OSPA_TOKEN: undefined })).code).toBe(0)
  expect(calls[0]?.headers.authorization).toBe('Bearer ' + token)
})

it('stops before displaying or polling a device prompt on a different origin', async () => {
  const { run, calls, config } = await fake(() => ({ data: {
    deviceCode: 'test-device-code', userCode: 'ABCD-EFGH', interval: 1,
    verifyUrl: 'https://other.example.org/?cli=ABCD-EFGH', expiresAt: new Date(Date.now() + 60_000).toISOString(),
  } }))
  const result = await run(['login', '--json'], { OSPA_TOKEN: undefined })
  expect(result).toMatchObject({ code: 1, stdout: '', stderr: expect.stringContaining('设备确认链接') })
  expect(result.stderr).not.toMatch(/other\.example|ABCD-EFGH|test-device-code/)
  expect(calls.map(c => c.route)).toEqual(['POST /api/cli/login'])
  expect(existsSync(config)).toBe(false)
})

it('distinguishes a browser-only gateway from a CLI version mismatch', async () => {
  const { run, calls, config } = await fake(() => ({ status: 404, raw: '' }))
  const result = await run(['login'], { OSPA_TOKEN: undefined })
  expect(result).toMatchObject({ code: 1, stderr: expect.stringContaining('CLI 访问授权') })
  expect(calls).toHaveLength(1)
  expect(existsSync(config)).toBe(false)
})

it('does not keep an application identity in a personal device session', async () => {
  const expiresAt = new Date(Date.now() + 60_000).toISOString()
  const { run, origin, config } = await fake(({ route }) => route === 'POST /api/cli/login'
    ? { data: { deviceCode: 'test-device-code', userCode: 'ABCD-EFGH', interval: 1,
      verifyUrl: origin + '/?cli=ABCD-EFGH', expiresAt } }
    : { data: { token, expiresAt, user: { ...me, app: 'read' } } })
  const result = await run(['login'], { OSPA_TOKEN: undefined })
  expect(result).toMatchObject({ code: 1, stdout: '', stderr: expect.stringContaining('个人飞书账号') })
  expect(result.stderr).not.toContain(token)
  expect(existsSync(config)).toBe(false)
})

it('polls for login without auth headers, protects config, honors overrides and revokes on logout', async () => {
  let pending = true
  const expiresAt = new Date(Date.now() + 60_000).toISOString()
  const { run, config, origin, calls } = await fake(({ route, body }) => {
    if (route === 'POST /api/cli/login') {
      expect(body.name).toBeTruthy()
      return { data: { deviceCode: 'device-secret', userCode: 'ABCD-EFGH', interval: 1,
        verifyUrl: origin + '/?cli=ABCD-EFGH', expiresAt } }
    }
    if (route === 'POST /api/cli/token') {
      expect(body).toEqual({ deviceCode: 'device-secret' })
      if (pending) { pending = false; return { status: 202 } }
      return { data: { token, expiresAt, user: me } }
    }
    return route === 'GET /api/me' ? { data: me } : { status: 204 }
  })
  const dir = dirname(config)
  mkdirSync(dir, { recursive: true })
  writeFileSync(config, '{}')
  chmodSync(dir, 0o755)
  chmodSync(config, 0o644)
  const stored = { OSPA_SERVER: undefined, OSPA_TOKEN: undefined }
  const login = await run(['login', '--server', origin, '--json'], { OSPA_SERVER: 'http://other.test' })
  expect(login.code, login.stderr).toBe(0)
  expect(login.stderr).toContain(origin + '/?cli=ABCD-EFGH')
  expect(JSON.parse(login.stdout)).toEqual(me)
  expect(login.stdout + login.stderr).not.toContain(token)
  expect(login.stdout + login.stderr).not.toContain('device-secret')
  expect(calls).toHaveLength(3)
  for (const c of calls) {
    expect(c.headers.authorization).toBeUndefined()
    expect(c.headers['idempotency-key']).toBeUndefined()
  }
  expect(statSync(dir).mode & 0o777).toBe(0o700)
  expect(statSync(config).mode & 0o777).toBe(0o600)
  expect(JSON.parse(readFileSync(config, 'utf8'))).toEqual({ server: origin, token })
  expect((await run(['whoami'], stored)).code).toBe(0)
  expect(calls.at(-1)?.headers.authorization).toBe('Bearer ' + token)
  expect((await run(['whoami'], { OSPA_TOKEN: 'override' })).code).toBe(0)
  expect(calls.at(-1)?.headers.authorization).toBe('Bearer override')
  expect(await run(['logout', '--json'], stored)).toMatchObject({ code: 0, stdout: 'null\n' })
  expect(calls.at(-1)?.route).toBe('POST /api/cli/logout')
  expect(existsSync(config)).toBe(false)
})

it('retries a disconnect and a 5xx with the original key and body, stopping at three attempts', async () => {
  let count = 0
  const { run, calls } = await fake(() => {
    count++
    if (count === 1) return { status: 0 }
    return count === 3 ? { data: goal } : failure
  })
  const args = ['goal', 'add', '预算', '--bucket', 'today', '--json']
  const result = await run(args)
  expect(result.code, result.stderr).toBe(0)
  expect(JSON.parse(result.stdout)).toEqual(goal)
  expect(calls).toHaveLength(3)
  expect(new Set(calls.map(c => c.headers['idempotency-key'])).size).toBe(1)
  for (const c of calls) expect(CreateGoal.parse(c.body)).toEqual({ title: '预算', bucket: 'today' })
  expect((await run(args)).code).toBe(1)
  expect(calls).toHaveLength(6)
  expect(calls[3]!.headers['idempotency-key']).not.toBe(calls[0]!.headers['idempotency-key'])
})

it('reports the actor and changed fields, retries --force once using the new version and key', async () => {
  const newer = { ...goal, title: '新版预算', version: 2 }
  let failAgain = false
  const { run, calls } = await fake(({ route, body, query }) => {
    if (route === 'GET /api/goals/G-1') return { data: detail }
    if (route === 'GET /api/activity') {
      expect(query.record).toBe('G-1')
      return { data: { items: [{ id: metadata.id, record: 'G-1', actor: { ...person, name: '李四' },
        action: 'update', changes: [{ field: 'title', old: goal.title, new: newer.title }], createdAt: start }], nextCursor: null } }
    }
    expect(route).toBe('PATCH /api/goals/G-1')
    const patch = UpdateGoal.parse(body)
    expect(patch.title).toBe('我的预算')
    if (patch.version === 2 && !failAgain) return { data: { ...newer, title: patch.title, version: 3 } }
    return { status: 409, data: { error: { code: 'conflict', message: '版本冲突', current: newer } } }
  })
  const args = ['goal', 'edit', 'G-1', '--title', '我的预算']
  const stale = await run(args)
  expect(stale.code).toBe(3)
  expect(stale.stderr).toMatch(/李四.*title/)
  expect(stale.stderr).not.toContain(newer.title)
  const forced = await run([...args, '--force', '--json'])
  expect(forced.code, forced.stderr).toBe(0)
  expect(JSON.parse(forced.stdout)).toMatchObject({ title: '我的预算', version: 3 })
  failAgain = true
  expect((await run([...args, '--force'])).code).toBe(3)
  const patches = calls.filter(c => c.route.startsWith('PATCH'))
  expect(patches.map(c => c.body.version)).toEqual([1, 1, 2, 1, 2])
  expect(patches[1]!.headers['idempotency-key']).not.toBe(patches[2]!.headers['idempotency-key'])
})

it('sends the current version as a DELETE query', async () => {
  const { run, calls } = await fake(c => c.route.startsWith('GET') ? { data: detail } : { status: 204 })
  expect((await run(['goal', 'rm', 'g-1'])).code).toBe(0)
  expect(calls.at(-1)).toMatchObject({ route: 'DELETE /api/goals/g-1', query: { version: '1' }, body: {} })
})

it('rejects an ambiguous name across pages with both IDs and aligns Chinese and ASCII columns', async () => {
  const other = { ...member, id: metadata.id }
  const { run, calls } = await fake(({ query }) => {
    if (query.limit === '200') return { data: { items: [query.cursor ? other : member], nextCursor: query.cursor ? null : 'page2' } }
    return { data: { items: [member, { ...other, name: 'Bob' }], nextCursor: null } }
  })
  const error = await run(['task', 'add', '报价', '--assignee', '张三'])
  expect(error.code).toBe(2)
  expect(error.stderr).toContain(person.id)
  expect(error.stderr).toContain(other.id)
  expect(calls.every(c => c.route === 'GET /api/members')).toBe(true)
  const text = await run(['members'])
  expect(text.stdout).toMatch(/张三 {2}成员/)
  expect(text.stdout).toMatch(/Bob {3}成员/)
})
