import childProcess from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { text } from 'node:stream/consumers'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server'
import { expect, it, onTestFinished, vi } from 'vitest'
import { testHome, testServer, token } from './fake.js'

it.each(['2026-07-28', '2025-11-25'])('bridges the official stdio client (%s) to HTTP', async version => {
  const modern = version === '2026-07-28'
  const { home, config } = testHome()
  const names = ['ospa_me', 'ospa_today']
  // Neither tool can finish until both requests reach the server.
  let calls = 0
  let release!: () => void
  const both = new Promise<void>(resolve => { release = resolve })
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: 'osborn-pa', version: '1' })
    for (const name of names) server.registerTool(name, {}, async () => {
      if (++calls === names.length) release()
      await both
      return { content: [{ type: 'text', text: name }] }
    })
    return server
  })
  onTestFinished(() => handler.close())
  const methods: string[] = []
  const http = await testServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + token) {
      res.writeHead(401).end()
      return
    }
    const body = await text(req)
    const { method, params } = JSON.parse(body)
    methods.push(method)
    expect(req.method + ' ' + req.url).toBe('POST /mcp')
    expect(req.headers['content-type']).toBe('application/json')
    expect(req.headers.accept).toBe('application/json, text/event-stream')
    expect(req.headers['mcp-method']).toBe(method)
    expect(req.headers['mcp-name']).toBe(method === 'tools/call' ? params.name : undefined)
    if (method !== 'initialize') expect(req.headers['mcp-protocol-version']).toBe(version)
    const response = await handler.fetch(new Request(http.origin + req.url, {
      method: req.method, headers: req.headers as Record<string, string>, body,
    }))
    if (method === 'tools/call') {
      expect(response.headers.get('content-type')).toContain(modern ? 'application/json' : 'text/event-stream')
    }
    res.writeHead(response.status, Object.fromEntries(response.headers))
    res.end(await response.text())
  })
  const login = () => writeFileSync(config, JSON.stringify({ server: http.origin, token }))
  mkdirSync(dirname(config), { recursive: true })
  login()
  const transport = new StdioClientTransport({
    command: process.execPath, args: [...http.preload, 'dist/ospa.mjs', 'mcp'], cwd: home, stderr: 'pipe',
    env: { HOME: home, USERPROFILE: home },
  })
  const client = new Client({ name: 'test', version: '1' }, modern
    ? { versionNegotiation: { mode: { pin: version } } }
    : { supportedProtocolVersions: [version] })
  onTestFinished(() => client.close())

  // Only add HTTP pipes to the SDK's child processes when binding a port is denied.
  const { spawn } = childProcess
  const spy = http.pipes && vi.spyOn(childProcess, 'spawn').mockImplementation((command, args, options) => {
    const child = spawn(command, args, { ...options, stdio: Array(3 + http.pipes).fill('pipe') })
    http.connect(child)
    return child
  })
  try {
    await client.connect(transport)
  } finally {
    if (spy) spy.mockRestore()
  }
  expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(names)
  rmSync(config)
  await expect(client.callTool({ name: 'ospa_me' })).rejects.toThrow('ospa login')
  login()
  const replies = await Promise.all(names.map(name => client.callTool({ name })))
  expect(replies.map(reply => reply.content)).toEqual(names.map(text => [{ type: 'text', text }]))
  expect(methods[0]).toBe(modern ? 'server/discover' : 'initialize')
  if (!modern) expect(methods).toContain('notifications/initialized')
  http.stop()
  await expect(client.callTool({ name: 'ospa_me' })).rejects.toThrow(/连接|网络/)
})
