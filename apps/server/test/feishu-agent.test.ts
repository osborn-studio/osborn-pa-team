import { randomUUID } from 'node:crypto'
import { CliLoginResponse, CliTokenList, CliTokenResponse, Me, Task } from '@ospa/contract'
import { expect, it, onTestFinished } from 'vitest'
import { app, approve, callback, config, login, origin, profile, session, start } from './harness.js'
import { request, seed } from './viewers.js'

// Exercise the user-facing flow against Fastify and the fake Feishu provider.
// Never use a manager's application key to stand in for an approved device.
const member = { ...profile, open_id: 'member' }
const headers = () => ({ origin, 'idempotency-key': randomUUID() })

async function signInMember() {
  const users = await seed()
  const previous = config.existingMembersOnly
  config.existingMembersOnly = true
  onTestFinished(() => { config.existingMembersOnly = previous })
  const redirect = await app.inject('/auth/feishu/start?org=dm')
  const params = new URL(redirect.headers.location!).searchParams
  expect(params.has('scope')).toBe(false)
  const state = params.get('state')!
  approve(member)
  const signedIn = await callback({ state, cookies: { [login]: state } })
  const cookies = { [session]: signedIn.cookies.find(cookie => cookie.name === session)!.value }
  const me = Me.parse((await app.inject({ url: '/api/me', cookies })).json())
  expect(me).toMatchObject({ id: users.member, org: 'dm', role: 'member', app: null, calendar: { status: 'off' } })

  const loginResponse = await app.inject({ method: 'POST', url: '/api/cli/login', payload: { name: 'test-device' } })
  const { deviceCode, userCode, verifyUrl } = CliLoginResponse.parse(loginResponse.json())
  expect(verifyUrl).toBe(origin + '/?cli=' + userCode)
  const poll = () => app.inject({ method: 'POST', url: '/api/cli/token', payload: { deviceCode } })
  expect((await poll()).statusCode).toBe(202)
  const decision = await app.inject({
    method: 'POST', url: '/api/cli/login/' + userCode + '/approve', cookies, headers: headers(),
  })
  expect(decision.statusCode).toBe(204)
  const issued = CliTokenResponse.parse((await poll()).json())
  expect(issued.user).toEqual(me)
  return { users, cookies, bearer: { authorization: 'Bearer ' + issued.token } }
}

function callTool(auth: Record<string, string>, name: string, args = {}) {
  const version = '2026-07-28'
  return app.inject({
    method: 'POST', url: '/mcp', headers: {
      ...auth, accept: 'application/json, text/event-stream',
      'mcp-protocol-version': version, 'mcp-method': 'tools/call', 'mcp-name': name,
    },
    payload: {
      jsonrpc: '2.0', method: 'tools/call', id: 1,
      params: { name, arguments: args, _meta: {
        'io.modelcontextprotocol/protocolVersion': version,
        'io.modelcontextprotocol/clientInfo': { name: 'test-device', version: '1' },
        'io.modelcontextprotocol/clientCapabilities': {},
      } },
    },
  })
}

it('keeps one Feishu member identity across web, device and MCP until the device is revoked', async () => {
  const { users, cookies, bearer } = await signInMember()
  const me = (channel: string) => app.inject({ url: '/api/me', headers: { ...bearer, 'x-ospa-channel': channel } })
  expect((await me('personal')).statusCode).toBe(200)
  expect((await me('crm')).statusCode).toBe(401)
  const created = await callTool(bearer, 'ospa_create_task', { title: '合成验收任务', visibility: 'private' })
  expect(created.statusCode, created.body).toBe(200)
  const task = JSON.parse(created.json().result.content[0].text)
  expect(task).toMatchObject({ creator: { id: users.member }, assignee: { id: users.member } })
  const url = '/api/tasks/' + task.id
  expect(Task.parse((await app.inject({ url, cookies })).json())).toMatchObject({ id: task.id, visibility: 'private' })
  await request(users.manager, 'GET', 'tasks/' + task.id, 404)
  const foreign = Task.parse(await request(users.outsider, 'POST', 'tasks', 201, { title: '其他组织', visibility: 'org' }))
  expect((await app.inject({ url: '/api/tasks/' + foreign.id, headers: bearer })).statusCode).toBe(404)
  expect((await app.inject({ url: '/api/apps', headers: bearer })).statusCode).toBe(403)

  const tokens = CliTokenList.parse((await app.inject({ url: '/api/cli/tokens', cookies })).json())
  expect(tokens.items).toHaveLength(1)
  const revoked = await app.inject({
    method: 'DELETE', url: '/api/cli/tokens/' + tokens.items[0]!.id, cookies, headers: headers(),
  })
  expect(revoked.statusCode).toBe(204)
  expect((await app.inject({ url, headers: bearer })).statusCode).toBe(401)
  expect((await callTool(bearer, 'ospa_me')).statusCode).toBe(401)
  expect((await app.inject({ url, cookies })).statusCode).toBe(200)
})

it('requires separate calendar consent and reflects the actual scope on the same device', async () => {
  const { cookies, bearer } = await signInMember()
  const me = async () => Me.parse((await app.inject({ url: '/api/me', headers: bearer })).json())
  const sync = await app.inject({
    method: 'POST', url: '/api/calendar/sync', headers: { ...bearer, 'idempotency-key': randomUUID() },
  })
  expect(sync.statusCode).toBe(403)
  expect((await app.inject({ url: '/auth/feishu/calendar', headers: bearer })).statusCode).toBe(401)
  const flow = await start(cookies)
  expect(flow.params.get('scope')).toBe('offline_access calendar:calendar')
  approve(member, 'offline_access calendar:calendar:readonly')
  expect((await callback(flow)).headers.location).toBe('/')
  expect((await me()).calendar.status).toBe('read')
  expect((await app.inject({ method: 'POST', url: '/auth/logout', cookies, headers: { origin } })).statusCode).toBe(204)
  expect((await app.inject({ url: '/api/me', cookies })).statusCode).toBe(401)
  expect((await me()).calendar.status).toBe('read')
})
