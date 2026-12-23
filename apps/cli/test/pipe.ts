// When binding a port is denied, carry HTTP on duplex pipes. Reconnects use the next pipe.
import { Agent, request } from 'node:http'
import { Socket } from 'node:net'

let fd = 3
const agent = new Agent({ keepAlive: true, maxSockets: 1 })
agent.createConnection = () => new Socket({ fd: fd++, readable: true, writable: true })

globalThis.fetch = (url, init = {}) => new Promise((resolve, reject) => {
  if (url instanceof Request) throw new Error('测试管道只接受网址')
  const headers = Object.fromEntries(new Headers(init.headers))
  const req = request(url, { method: init.method, headers, agent, signal: init.signal ?? undefined }, res => {
    const chunks: Buffer[] = []
    res.on('data', chunk => chunks.push(chunk))
    res.on('error', reject)
    res.on('end', () => resolve(new Response(chunks.length ? Buffer.concat(chunks) : null, { status: res.statusCode })))
  })
  req.on('error', reject)
  req.end(init.body)
})
