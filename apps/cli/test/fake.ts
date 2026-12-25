import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type IncomingHttpHeaders, type RequestListener } from 'node:http'
import type { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ApiError, endpoints, IdempotencyKey, PersonalEvent, PersonalGoal, QueryBoolean } from '@ospa/contract'
import { expect, onTestFinished } from 'vitest'

export const token = 'ospa_' + 'a'.repeat(43)
export const personal = 'personal_secret_to_protect'
export const person = { id: '54d1762b-bf53-46cd-9ed4-37807b5c4b55', name: '张三', avatarUrl: null }
export const member = { ...person, role: 'member', active: true, lastActiveAt: null }
export const me = { ...person, role: 'member', app: null, org: 'a', orgName: '公司', canSeeMe: [],
  calendar: { status: 'off', lastSyncAt: null, failing: false } }
export const start = '2026-12-24T06:00:00Z'
export const metadata = {
  id: '063f2666-5da8-4680-8e54-7ec955d96a32', version: 1, createdAt: start, updatedAt: start, canEdit: true,
}

interface Call {
  route: string
  headers: IncomingHttpHeaders
  query: Record<string, string>
  body: Record<string, unknown>
}
interface Reply {
  status?: number
  data?: unknown
  raw?: string
}

function response(route: string, status: number, data: unknown) {
  if (status >= 400) return ApiError.parse(data)
  if (route.startsWith('POST /api/agent/v1/')) {
    // The external gateway has a different envelope. Its row types are in the contract.
    const key = route.endsWith('pa.goals.list') ? 'goals' : 'events'
    const page = data as Record<string, unknown>
    const schema = key === 'goals' ? PersonalGoal : PersonalEvent
    return { [key]: schema.array().parse(page[key]), has_more: QueryBoolean.parse(page.has_more),
      truncated: QueryBoolean.parse(page.truncated ?? false) }
  }
  const key = route.replace(/\/(?:[OGTKP]-\d+|[a-f\d-]{36})(?=\/|$)/i, '/:id') as keyof typeof endpoints
  const endpoint = endpoints[key]
  return ('pending' in endpoint && status === 202 ? endpoint.pending : endpoint.response).parse(data)
}

export function testHome() {
  const root = process.env.OSSTACK_SCRATCH_ROOT || join(tmpdir(), 'osstack')
  mkdirSync(root, { recursive: true })
  const home = mkdtempSync(join(root, 'ospa-cli-'))
  const config = join(home, '.config/ospa/config.json')
  mkdirSync(join(home, 'dist'))
  copyFileSync('dist/ospa.mjs', join(home, 'dist/ospa.mjs'))
  onTestFinished(() => rmSync(home, { recursive: true, force: true }))
  return { home, config }
}

export async function testServer(handler: RequestListener) {
  const failures: unknown[] = []
  const server = createServer(async (req, res) => {
    try {
      await handler(req, res)
    } catch (err) {
      failures.push(err)
      res.destroy()
    }
  })
  server.listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error
  }
  const sockets = new Set<Socket>()
  server.on('connection', socket => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  function stop() {
    server.close()
    for (const socket of sockets) socket.destroy()
  }
  onTestFinished(() => {
    stop()
    if (failures.length) throw failures[0]
  })
  const addr = server.address()
  const origin = addr && typeof addr !== 'string' ? 'http://127.0.0.1:' + addr.port : 'http://ospa.test'
  const preload = addr ? [] : ['--import', new URL('./pipe.ts', import.meta.url).href]
  if (!addr && !process.features.typescript) preload.unshift('--experimental-strip-types', '--disable-warning=ExperimentalWarning')
  function connect(child: ChildProcess) {
    for (const socket of child.stdio.slice(3)) server.emit('connection', socket)
  }
  return { stop, origin, preload, pipes: addr ? 0 : 3, connect, failures }
}

export async function fake(reply: (call: Call) => Reply = () => { throw new Error('收到意外请求') }) {
  const { home, config } = testHome()
  const calls: Call[] = []
  const { origin, preload, pipes, connect, failures } = await testServer(async (req, res) => {
    const url = new URL(req.url!, 'http://localhost')
    const route = req.method + ' ' + url.pathname
    let text = ''
    req.setEncoding('utf8')
    for await (const chunk of req) text += chunk
    const call = { route, headers: req.headers, query: Object.fromEntries(url.searchParams), body: text ? JSON.parse(text) : {} }
    calls.push(call)
    if (req.method !== 'GET' && !route.startsWith('POST /api/agent/') && !/^POST \/api\/cli\/(login|token)$/.test(route)) {
      IdempotencyKey.parse(req.headers['idempotency-key'])
    }
    const { data, status = 200, raw } = reply(call)
    if (status === 0) return res.destroy()
    const payload = raw ?? JSON.stringify(response(route, status, data))
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(payload)
  })
  async function run(args: string[], overrides: NodeJS.ProcessEnv = {}) {
    const env = { HOME: home, USERPROFILE: home, TZ: 'America/Los_Angeles', OSPA_SERVER: origin, OSPA_TOKEN: token,
      OSPA_PERSONAL_TOKEN: personal, ...overrides }
    const child = spawn(process.execPath, [...preload, 'dist/ospa.mjs', ...args], {
      cwd: home, env, timeout: 10_000, stdio: ['ignore', 'pipe', 'pipe', ...Array(pipes).fill('pipe')],
    })
    connect(child)
    let stdout = '', stderr = ''
    child.stdout!.setEncoding('utf8').on('data', chunk => { stdout += chunk })
    child.stderr!.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    const [code] = await once(child, 'close')
    const result = { code, stdout, stderr }
    if (failures.length) throw failures[0]
    expect(result.stdout + result.stderr).not.toContain(personal)
    if (existsSync(config)) expect(readFileSync(config, 'utf8')).not.toContain(personal)
    return result
  }
  return { run, origin, calls, home, config }
}
