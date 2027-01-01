import { randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, hostname } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { ApiError, Id, endpoints, parseResponse, type Endpoints } from '@ospa/contract'
import { CliError, serverUrl, usage } from './common.js'

const dir = join(homedir(), '.config', 'ospa')
const file = join(dir, 'config.json')
const defaultServer = 'https://team.osbornstudio.ai'
const outdated = 'ospa 版本过旧，请重新运行安装命令更新'

function config(): { server?: string, token?: string } {
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof data === 'object' && data && !Array.isArray(data) &&
        (data.server === undefined || typeof data.server === 'string') &&
        (data.token === undefined || typeof data.token === 'string')) {
      if (data.server === 'https://osborn-pa.tailb3422a.ts.net') data.server = defaultServer
      return data
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
  }
  throw new CliError('无法读取配置，请检查 ~/.config/ospa/config.json')
}

export function hasLogin() {
  try {
    new Client().requireLogin()
    return true
  } catch {
    return false
  }
}

function save(server: string, token: string) {
  const temp = join(dir, randomUUID())
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    chmodSync(dir, 0o700)
    writeFileSync(temp, JSON.stringify({ server, token }) + '\n', { mode: 0o600, flag: 'wx' })
    renameSync(temp, file)
  } catch {
    rmSync(temp, { force: true })
    throw new CliError('无法保存登录信息，请检查 ~/.config/ospa 的权限')
  }
}

async function request(url: URL, init: RequestInit, attempts: number) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(30_000) })
      const text = await res.text()
      if (res.status < 500 || i === attempts) return { res, text }
    } catch {
      if (i === attempts) throw new CliError('无法连接服务器，请检查网络和服务器地址')
    }
    await sleep(i * 100)
  }
}

// Report paths only so validation errors cannot echo credentials.
export function invalid(issues: { path: PropertyKey[] }[]): never {
  const paths = issues.map(i => i.path.join('.')).filter(Boolean)
  usage('参数无效' + (paths.length ? '，请检查 ' + paths.join('、') : '，请查看 --help'))
}

type Route = keyof Endpoints
type Result<R extends Route> = Endpoints[R]['response'] | (R extends 'POST /api/cli/token' ? undefined : never)

export class Client {
  private stored = config()
  private storedServer = this.stored.server || defaultServer
  private envToken = process.env.OSPA_TOKEN
  private server: string

  constructor(server?: string, protect?: (secret: string) => void) {
    if (this.stored.token) protect?.(this.stored.token)
    this.server = serverUrl(server ?? (process.env.OSPA_SERVER || this.storedServer))
  }

  requireLogin() {
    const token = this.envToken || this.stored.token
    if (!token) throw new CliError('尚未登录，请先运行 ospa login', 4)
    if (!this.envToken && this.server !== serverUrl(this.storedServer)) {
      throw new CliError('登录信息属于另一台服务器。请运行 ospa login 重新登录，或同时设置 OSPA_TOKEN。', 4)
    }
    return { server: this.server, token }
  }

  async call<R extends Route>(route: R, data: unknown = {}, id?: string, requestId?: string): Promise<Result<R>> {
    const schema = endpoints[route]
    const [method, path] = route.split(' ')
    if (path!.includes(':id') && !Id.safeParse(id).success) usage('请提供正确的编号或 UUID')
    const url = new URL(path!.replace(':id', id ?? ''), this.server)
    const headers: Record<string, string> = {}
    let body: string | undefined
    if ('query' in schema) {
      const query = schema.query.safeParse(data)
      if (!query.success) invalid(query.error.issues)
      for (const [key, value] of Object.entries(query.data)) {
        if (value !== undefined) url.searchParams.set(key, String(value))
      }
    }
    if ('body' in schema) {
      const input = schema.body.safeParse(data)
      if (!input.success) invalid(input.error.issues)
      body = JSON.stringify(input.data)
      headers['Content-Type'] = 'application/json'
    }
    const anonymous = route === 'POST /api/cli/login' || route === 'POST /api/cli/token'
    if (!anonymous) {
      headers.Authorization = 'Bearer ' + this.requireLogin().token
      if (method !== 'GET') headers['Idempotency-Key'] = requestId ?? randomUUID()
    }

    // Device codes are single-use and login requests cannot be deduplicated.
    const { res, text } = await request(url, { method, body, headers }, anonymous ? 1 : 3)
    const code = res.status === 401 ? 4 : res.status === 409 ? 3 : 1
    let payload: unknown
    try {
      if (text) payload = JSON.parse(text)
    } catch {
      throw new CliError(outdated, code)
    }
    if (!res.ok) {
      const error = parseResponse(ApiError, payload)
      if (!error.success) throw new CliError(outdated, code)
      const { message, fields } = error.data.error
      throw new CliError([message, ...Object.values(fields ?? {}).flat()].join('\n'), code, error.data)
    }
    const output = 'pending' in schema && res.status === 202 ? schema.pending : schema.response
    const result = parseResponse<Result<Route>>(output, payload)
    if (!result.success) throw new CliError(outdated)
    return result.data as Result<R>
  }

  async login(log: (message: string) => void) {
    const auth = await this.call('POST /api/cli/login', { name: hostname() })
    log('请在浏览器打开下面的网址：')
    log(auth.verifyUrl)
    log(`核对验证码 ${auth.userCode}，确认是你本人发起后允许登录。`)
    const expires = Date.parse(auth.expiresAt)
    while (Date.now() < expires) {
      const result = await this.call('POST /api/cli/token', { deviceCode: auth.deviceCode })
      if (result) {
        save(this.server, result.token)
        return result.user
      }
      await sleep(Math.min(auth.interval * 1000, expires - Date.now()))
    }
    throw new CliError('验证码已过期，请重新登录')
  }

  async logout() {
    await this.call('POST /api/cli/logout')
    if (!this.envToken) rmSync(file, { force: true })
  }
}
