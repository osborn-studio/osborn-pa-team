// When binding a port is denied, carry HTTP on duplex pipes. Reconnects use the next pipe.
import { Agent, request } from 'node:http'
import { Socket } from 'node:net'
import { Readable } from 'node:stream'

let fd = 3
const agent = new Agent({ keepAlive: true, maxSockets: 3 })
agent.createConnection = () => new Socket({ fd: fd++, readable: true, writable: true })

globalThis.fetch = (url, init = {}) => new Promise((resolve, reject) => {
  if (url instanceof Request) throw new Error('测试管道只接受网址')
  const headers = Object.fromEntries(new Headers(init.headers))
  const req = request(url, { method: init.method, headers, agent, signal: init.signal ?? undefined }, res => {
    const type = res.headers['content-type']
    if (res.statusCode === 204) res.resume()
    resolve(new Response(res.statusCode === 204 ? null : Readable.toWeb(res) as ReadableStream, {
      status: res.statusCode, headers: type ? { 'Content-Type': type } : {},
    }))
  })
  req.on('error', reject)
  req.end(init.body)
})
