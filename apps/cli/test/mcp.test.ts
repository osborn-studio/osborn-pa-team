import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, writeFileSync } from 'node:fs'
import type { RequestListener } from 'node:http'
import { dirname } from 'node:path'
import { createInterface } from 'node:readline'
import { text } from 'node:stream/consumers'
import { setTimeout as sleep } from 'node:timers/promises'
import { expect, it, onTestFinished } from 'vitest'
import { testHome, testServer, token } from './fake.js'

const rpc = { jsonrpc: '2.0' }
const ping = (id: string | number) => ({ ...rpc, id, method: 'ping' })
const notice = { ...rpc, method: 'notifications/initialized' }

async function start(handler: RequestListener, preload = '') {
  const { home, config } = testHome()
  const http = await testServer(handler)
  const args = [...http.preload]
  if (preload) args.push('--import', 'data:text/javascript,' + encodeURIComponent(preload))
  const child = spawn(process.execPath, [...args, 'dist/ospa.mjs', 'mcp', '--json'], {
    cwd: home, env: { HOME: home, USERPROFILE: home }, timeout: 4500,
    stdio: ['pipe', 'pipe', 'pipe', ...Array(http.pipes).fill('pipe')],
  })
  http.connect(child)
  onTestFinished(() => { child.kill() })
  const closed = once(child, 'close')
  const stderr = text(child.stderr!)
  const lines = createInterface({ input: child.stdout! })[Symbol.asyncIterator]()
  function login(value = token) {
    mkdirSync(dirname(config), { recursive: true })
    writeFileSync(config, JSON.stringify({ server: http.origin, token: value }))
  }
  function send(message: object) {
    child.stdin!.write(JSON.stringify(message) + '\n')
  }
  async function read() {
    const { value, done } = await lines.next()
    expect(done).toBe(false)
    expect(value).not.toContain(token)
    return JSON.parse(value!)
  }
  async function finish() {
    child.stdin!.end()
    expect(await closed).toEqual([0, null])
    expect(await stderr).toBe('')
    if (child.stdout!.readableEnded) expect((await lines.next()).done).toBe(true)
  }
  return { child, login, send, read, finish, stop: http.stop }
}

it('reloads login after missing and rejected credentials and never echoes a stored token', async () => {
  const old = 'ospa_' + 'b'.repeat(43)
  const { login, send, read, finish } = await start(async (req, res) => {
    const { id } = JSON.parse(await text(req))
    if (req.headers.authorization !== 'Bearer ' + token) {
      res.writeHead(401).end(old)
      return
    }
    res.end(JSON.stringify({ ...rpc, id, result: { [token]: old, text: token + ' ' + old } }))
  })
  send(notice)
  send(ping(0))
  expect(await read()).toMatchObject({ ...rpc, id: 0, error: { message: expect.stringContaining('ospa login') } })
  login(old)
  send(ping('retry'))
  const denied = await read()
  expect(denied).toMatchObject({ id: 'retry', error: { message: expect.stringContaining('ospa login') } })
  expect(JSON.stringify(denied)).not.toContain(old)
  login()
  send(ping(2))
  const result = await read()
  expect(result).toMatchObject({ id: 2, result: { text: expect.any(String) } })
  expect(JSON.stringify(result)).not.toContain(old)
  await finish()
})

it('keeps reading after a stopped HTTP server, with no replies to notifications', async () => {
  const { stop, login, send, read, finish } = await start((_req, res) => { res.end() })
  login()
  stop()
  send(notice)
  for (const id of [1, 2]) {
    send(ping(id))
    expect(await read()).toMatchObject({ ...rpc, id, error: { message: expect.stringMatching(/连接|网络/) } })
  }
  await finish()
})

it('does not carry a stored MCP device login to a different server', async () => {
  const { login, send, read, finish } = await start((_req, res) => { res.end() }, `
    process.env.OSPA_SERVER = 'https://new.example.org'
    globalThis.fetch = () => { throw new Error('Unexpected request') }
  `)
  login()
  send(ping(1))
  expect(await read()).toMatchObject({ id: 1, error: { message: expect.stringContaining('服务地址已变更') } })
  await finish()
})

it('reports a blocked MCP gateway without printing its response body', async () => {
  const { login, send, read, finish } = await start((_req, res) => { res.writeHead(403).end(token) })
  login()
  send(ping(1))
  expect(await read()).toMatchObject({ id: 1, error: { message: expect.stringContaining('MCP 访问授权') } })
  await finish()
})

it('uses the agreed version unless overridden and relays multiline SSE split inside UTF-8', async () => {
  const versionKey = 'io.modelcontextprotocol/protocolVersion'
  const progress = { ...rpc, method: 'notifications/progress', params: { progress: 1, progressToken: 1 } }
  const versions: Record<string, string | undefined> = {}
  const { login, send, read, finish } = await start(async (req, res) => {
    const { id, method } = JSON.parse(await text(req))
    versions[method] = req.headers['mcp-protocol-version'] as string | undefined
    if (method === 'initialize') {
      res.end(JSON.stringify({ ...rpc, id, result: { protocolVersion: '2025-06-18' } }))
    } else if (method === 'tools/list') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
      res.write(': hello\r\n\r\ndata: ' + JSON.stringify(progress) + '\r\n\r\n')
      const event = Buffer.from('event: message\r\ndata: {"jsonrpc":"2.0",\r\ndata:"id":1,"result":{"text":"你好"}}\r\n\r\n')
      const cut = event.indexOf('你') + 1
      res.write(event.subarray(0, cut))
      await sleep(10)
      res.end(event.subarray(cut))
    } else {
      res.writeHead(202).end()
    }
  })
  login()
  send({ ...rpc, id: 'init', method: 'initialize', params: { protocolVersion: '2025-11-25' } })
  expect(await read()).toMatchObject({ id: 'init', result: { protocolVersion: '2025-06-18' } })
  send(notice)
  send({ ...rpc, id: 1, method: 'tools/list', params: { _meta: { [versionKey]: '2026-07-28' } } })
  expect(await read()).toEqual(progress)
  expect(await read()).toEqual({ ...rpc, id: 1, result: { text: '你好' } })
  await finish()
  expect(versions[notice.method]).toBe('2025-06-18')
  expect(versions['tools/list']).toBe('2026-07-28')
})

it('finishes a large pending response after stdin closes', async () => {
  const data = '答复'.repeat(100_000)
  const { child, login, send, read, finish } = await start(async (_req, res) => {
    res.write('{"jsonrpc":"2.0","id":1,"result":{"text":"')
    await sleep(20)
    res.end(data + '"}}')
  })
  login()
  send(ping(1))
  child.stdin!.end()
  expect(await read()).toEqual({ ...rpc, id: 1, result: { text: data } })
  await finish()
})

it('closes a still-open SSE stream after the final answer', async () => {
  const { login, send, read, finish } = await start((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write('data: {"jsonrpc":"2.0","id":1,"result":{}}\n\n')
  })
  login()
  send(ping(1))
  expect(await read()).toEqual({ ...rpc, id: 1, result: {} })
  await finish()
})

it('reports invalid input and malformed HTTP replies without corrupting stdout', async () => {
  const { child, login, send, read, finish } = await start(async (req, res) => {
    const { id } = JSON.parse(await text(req))
    if (id === 1) res.end(token)
    else if (id === 3) res.end(JSON.stringify({ ...rpc, id, error: 'bad' }))
    else res.writeHead(400).end(JSON.stringify({ ...rpc, id, error: { code: -32602, message: '参数无效' } }))
  })
  login()
  child.stdin!.write('{\n')
  expect(await read()).toMatchObject({ ...rpc, id: null, error: { code: -32700 } })
  send({})
  expect(await read()).toMatchObject({ ...rpc, id: null, error: { code: -32600 } })
  send(ping(1))
  expect(await read()).toMatchObject({ ...rpc, id: 1, error: { message: expect.any(String) } })
  send(ping(2))
  expect(await read()).toEqual({ ...rpc, id: 2, error: { code: -32602, message: '参数无效' } })
  send(ping(3))
  expect(await read()).toMatchObject({ ...rpc, id: 3, error: { code: -32000 } })
  await finish()
})

it.each(['application/json', 'text/event-stream'])('times out a stalled %s body at 60 seconds', async type => {
  const { login, send, read, finish } = await start((_req, res) => {
    res.writeHead(200, { 'Content-Type': type })
    res.write('{')
  }, `
    const timeout = AbortSignal.timeout
    AbortSignal.timeout = ms => timeout(ms === 60000 ? 150 : ms)
  `)
  login()
  send(ping(1))
  expect(await read()).toMatchObject({ ...rpc, id: 1, error: { message: expect.stringContaining('超时') } })
  await finish()
})

it('exits cleanly on a broken stdout pipe', async () => {
  const { child, send, finish } = await start((_req, res) => { res.end() })
  child.stdout!.destroy()
  send(ping(1))
  await finish()
})
