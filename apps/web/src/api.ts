import { useEffect, useState } from 'react'
import { ApiError, endpoints, type Endpoints } from '@ospa/contract'

type Route = keyof Endpoints
type Read = Extract<Route, `GET ${string}`>
export type Write = Exclude<Route, Read>
type Options<R extends Route> = Pick<Endpoints[R], Extract<keyof Endpoints[R], 'params' | 'query' | 'body'>>
export type WriteOptions<R extends Write> = Options<R>
type Result<R extends Route> = Endpoints[R]['response']

export class RequestError extends Error {
  constructor(readonly detail: ApiError['error']) {
    super([detail.message, ...Object.values(detail.fields ?? {}).flat()].join(' '))
  }
}
export function message(error: unknown) {
  return error instanceof Error && /[\u4e00-\u9fff]/.test(error.message)
    ? error.message : '网络连接失败，请检查网络后重试。'
}

async function send(path: string, init: RequestInit) {
  const response = await fetch(path, init)
  if (response.status === 401) {
    if (!init.signal?.aborted && path !== '/api/me') window.dispatchEvent(new Event('signed-out'))
    throw new RequestError({ code: 'unauthorized', message: '登录已过期，请重新登录。' })
  }
  if (!response.ok) {
    const problem = ApiError.safeParse(await response.json().catch(() => null))
    if (problem.success) throw new RequestError(problem.data.error)
    throw new Error('请求失败，请稍后重试。')
  }
  return response.status === 204 ? undefined : response.json()
}

export function loginUrl(params: URLSearchParams) {
  const org = params.get('org')
  return '/auth/feishu/start' + (org ? '?' + new URLSearchParams({ org }) : '')
}
export function sessionAction(path: '/auth/logout' | '/api/probe/subscribe') {
  return send(path, { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() } })
}

function validate(schema: { parse(input: unknown): unknown }, value: unknown) {
  try {
    return schema.parse(value)
  } catch (error) {
    const issues = (error as { issues?: { message: string }[] }).issues
    throw new Error(issues?.find(i => /[\u4e00-\u9fff]/.test(i.message))?.message ?? '请检查必填内容、编号和日期后重试。')
  }
}

export async function request<R extends Route>(route: R, options: Options<R>, signal?: AbortSignal, key?: string): Promise<Result<R>> {
  const api = endpoints[route]
  const method = route.split(' ')[0]!
  let path = route.slice(method.length + 1)
  if ('params' in api) {
    const params = validate(api.params, 'params' in options ? options.params : undefined) as Record<string, string>
    for (const [name, id] of Object.entries(params)) path = path.replace(':' + name, encodeURIComponent(id))
  }
  const query = new URLSearchParams()
  if ('query' in api) {
    const values = validate(api.query, 'query' in options ? options.query : {}) as Record<string, unknown>
    for (const [name, value] of Object.entries(values)) if (value !== undefined) query.set(name, String(value))
  }
  const headers: Record<string, string> = {}
  if ('headers' in api) headers['Idempotency-Key'] = key ?? crypto.randomUUID()
  let body: string | undefined
  if ('body' in api) {
    body = JSON.stringify(validate(api.body, 'body' in options ? options.body : undefined))
    headers['Content-Type'] = 'application/json'
  }
  async function page() {
    const data = await send(path + (query.size ? '?' + query : ''), { method, signal, headers, body })
    const parsed = api.response.safeParse(data)
    if (!parsed.success) throw new Error('服务器返回的数据不完整，请刷新重试。')
    return parsed.data
  }
  const result = await page()
  if (result && 'items' in result) {
    const seen = new Set<string>()
    while (result.nextCursor) {
      if (seen.has(result.nextCursor)) throw new Error('列表未能加载完整，请刷新重试。')
      seen.add(result.nextCursor)
      query.set('cursor', result.nextCursor)
      const more = await page()
      if (!more || !('items' in more)) break
      result.items = [...result.items, ...more.items] as typeof result.items
      result.nextCursor = more.nextCursor
    }
  }
  return result as Result<R>
}

export function refresh() {
  window.dispatchEvent(new Event('data-changed'))
}

export function useLoad<R extends Read>(route: R, options?: Options<R>) {
  const key = JSON.stringify([route, options ?? {}])
  const [state, setState] = useState<{ key: string, data?: Result<R>, error?: string }>({ key })
  const [tick, setTick] = useState(0)
  const retry = () => setTick(n => n + 1)

  useEffect(() => {
    const controller = new AbortController()
    const [, args] = JSON.parse(key)
    request(route, args, controller.signal).then(data => {
      if (!controller.signal.aborted) setState({ key, data })
    }).catch(error => {
      if (!controller.signal.aborted) {
        const restricted = error instanceof RequestError && ['forbidden', 'not_found'].includes(error.detail.code)
        setState(old => ({ key, data: old.key === key && !restricted ? old.data : undefined, error: message(error) }))
      }
    })
    function visible() {
      if (document.visibilityState === 'visible') retry()
    }
    window.addEventListener('data-changed', retry)
    document.addEventListener('visibilitychange', visible)
    return () => {
      controller.abort()
      window.removeEventListener('data-changed', retry)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [route, key, tick])

  return { data: key === state.key ? state.data : undefined, error: key === state.key ? state.error ?? '' : '', retry }
}
