import { createInterface } from 'node:readline'
import { Readable } from 'node:stream'
import type { ReadableStream } from 'node:stream/web'
import { Client } from './api.js'
import { CliError } from './common.js'

const invalidReply = '服务器返回的内容无效'

async function* messages(response: Response) {
  if (!response.headers.get('content-type')?.toLowerCase().startsWith('text/event-stream')) {
    yield JSON.parse(await response.text())
    return
  }

  const input = Readable.fromWeb(response.body as ReadableStream)
  const data: string[] = []
  try {
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      if (line.startsWith('data:')) data.push(line.slice(5))
      if (!line && data.length) {
        const event = data.join('\n')
        data.length = 0
        if (event.trim()) yield JSON.parse(event)
      }
    }
    if (data.length) yield JSON.parse(data.join('\n'))
  } finally {
    input.destroy()
  }
}

export async function mcp(protect: (secret: string) => void, jsonLine: (data: unknown) => string) {
  let version: string | undefined
  process.stdout.on('error', (error: NodeJS.ErrnoException) => process.exit(error.code === 'EPIPE' ? 0 : 1))
  function write(data: unknown) {
    process.stdout.write(jsonLine(data) + '\n')
  }
  function fail(id: string | number | null, code: number, message: string) {
    write({ jsonrpc: '2.0', id, error: { code, message } })
  }

  async function forward(line: string) {
    let request
    try {
      request = JSON.parse(line)
    } catch {
      return fail(null, -32700, '无法解析 JSON')
    }
    if (request?.jsonrpc !== '2.0' || typeof request.method !== 'string' ||
        (request.id !== undefined && typeof request.id !== 'string' && typeof request.id !== 'number')) {
      return fail(null, -32600, '请求格式无效')
    }
    const { method, id, params } = request
    const signal = AbortSignal.timeout(60_000)
    try {
      const { server, token } = new Client(undefined, protect).requireLogin()
      const headers: Record<string, string> = {
        Authorization: 'Bearer ' + token, Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json', 'Mcp-Method': method,
      }
      const revision = params?._meta?.['io.modelcontextprotocol/protocolVersion'] ?? version
      if (typeof revision === 'string') headers['MCP-Protocol-Version'] = revision
      if (method === 'tools/call' && typeof params?.name === 'string') headers['Mcp-Name'] = params.name

      const response = await fetch(new URL('/mcp', server), {
        method: 'POST', body: line, headers, signal, redirect: 'error',
      })
      if (id === undefined || [401, 403, 404].includes(response.status)) {
        await response.body?.cancel()
        if (id !== undefined) fail(id, -32000, response.status === 401
          ? '登录已失效，请核对团队版地址后运行 ospa login --server URL'
          : '此入口无法使用 MCP，请核对团队版地址及 MCP 访问授权。')
        return
      }
      for await (const reply of messages(response)) {
        if (reply?.jsonrpc !== '2.0') break
        if ('method' in reply) {
          if (reply.id !== undefined || typeof reply.method !== 'string' || 'result' in reply || 'error' in reply) break
          write(reply)
          continue
        }
        if (reply.id !== id || ('result' in reply) === ('error' in reply)) break
        if ('error' in reply && (!Number.isInteger(reply.error?.code) || typeof reply.error?.message !== 'string')) break
        if (method === 'initialize' && typeof reply.result?.protocolVersion === 'string') {
          version = reply.result.protocolVersion
        }
        write(reply)
        return
      }
      fail(id, -32000, invalidReply)
    } catch (error) {
      if (id === undefined) return
      const message = signal.aborted ? '请求超时，请稍后再试' : error instanceof CliError ? error.message :
        error instanceof SyntaxError ? invalidReply : '无法连接服务器，请检查网络和服务器地址'
      fail(id, -32000, message)
    }
  }

  const pending = new Set<Promise<void>>()
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    if (!line.trim()) continue
    const task = forward(line).finally(() => pending.delete(task))
    pending.add(task)
  }
  await Promise.all(pending)
}
