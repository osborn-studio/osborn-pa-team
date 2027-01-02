import { createContext, useContext, useEffect, useRef, useState, type RefObject } from 'react'
import { ApiError, endpoints, type Endpoints } from '@ospa/contract'
import { listen } from './events'

type Route = keyof Endpoints
type Read = Extract<Route, `GET ${string}`>
export type Write = Exclude<Route, Read>
type Options<R extends Route> = Pick<Endpoints[R], Extract<keyof Endpoints[R], 'params' | 'query' | 'body'>>
export type WriteOptions<R extends Write> = Options<R>
type Result<R extends Route> = Endpoints[R]['response']

export class RequestError extends Error {
  constructor(readonly detail: ApiError['error']) {
    super([...new Set([detail.message, ...Object.values(detail.fields ?? {}).flat()])].join(' '))
  }
}
export function message(error: unknown) {
  return error instanceof Error && /[\u4e00-\u9fff]/.test(error.message)
    ? error.message : '网络连接失败，请检查网络后重试。'
}

async function send(path: string, init: RequestInit) {
  const response = await fetch(path, init)
  if (response.status === 401) {
    if (!init.signal?.aborted && path !== '/api/me') {
      window.dispatchEvent(new CustomEvent('signed-out', { detail: 'expired' }))
    }
    throw new RequestError({ code: 'unauthorized', message: '登录已过期，请重新登录。' })
  }
  if (!response.ok) {
    const problem = ApiError.safeParse(await response.json().catch(() => null))
    if (problem.success) throw new RequestError(problem.data.error)
    throw new Error('请求失败，请稍后重试。')
  }
  return response.status === 204 ? undefined : response.json()
}

// Only carry the current container's metadata on navigation, never in saved or shared links.
export function withLarkMeta(path: string, params = new URLSearchParams(location.search)) {
  const meta = params.get('lk_meta')
  if (meta === null) return path
  const url = new URL(path, document.baseURI)
  url.searchParams.set('lk_meta', meta)
  return url.pathname + url.search + url.hash
}

export function loginUrl(params: URLSearchParams) {
  const org = params.get('org')
  return withLarkMeta('/auth/feishu/start' + (org ? '?' + new URLSearchParams({ org }) : ''), params)
}
export function endSession() {
  return send('/auth/logout', { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() } })
}

function validate(schema: { parse(input: unknown): unknown }, value: unknown) {
  try {
    return schema.parse(value)
  } catch (error) {
    const issues = (error as { issues?: { message: string }[] }).issues
    throw new Error(issues?.find(i => /[\u4e00-\u9fff]/.test(i.message))?.message ?? '请检查必填内容、编号和日期后重试。')
  }
}

let writes = 0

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
  // The server keeps the answer under this key. A POST without it in the contract returns a secret and must not send one.
  if ('headers' in api || (key && (method === 'PATCH' || method === 'DELETE'))) {
    headers['Idempotency-Key'] = key ?? crypto.randomUUID()
  }
  let body: string | undefined
  if ('body' in api) {
    body = JSON.stringify(validate(api.body, 'body' in options ? options.body : undefined))
    headers['Content-Type'] = 'application/json'
  }
  async function page() {
    const search = query.toString()
    const data = await send(path + (search ? '?' + search : ''), { method, signal, headers, body })
    const parsed = api.response.safeParse(data)
    if (!parsed.success) throw new Error('服务器返回的数据不完整，请刷新重试。')
    return parsed.data
  }
  if (method !== 'GET') {
    writes++
    try {
      return await page() as Result<R>
    } finally {
      writes--
    }
  }
  const result = await page()
  if (result && 'items' in result) {
    const seen = new Set<string>()
    while (route !== 'GET /api/search' && result.nextCursor) {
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

export async function removeBlock(id: string, version: number, key: string) {
  try {
    await request('DELETE /api/blocks/:id', { params: { id }, query: { version } }, undefined, key)
  } catch (e) {
    if (!(e instanceof RequestError && e.detail.code === 'not_found')) throw e
  }
}

export function refresh() {
  window.dispatchEvent(new Event('data-changed'))
}

export const LoadDialog = createContext<RefObject<HTMLDialogElement | null> | null>(null)

export function useLoad<R extends Read>(route: R, options?: Options<R>, { poll = false } = {}) {
  const owner = useContext(LoadDialog)
  const key = JSON.stringify([route, options ?? {}])
  const [state, setState] = useState<{ key: string, data?: Result<R>, error?: string }>({ key })
  const [tick, setTick] = useState(0)
  const dragging = useRef(false)
  const retry = () => setTick(n => n + 1)

  // A drag can cross into a new week. Let that range load before pausing its updates.
  useEffect(() => { dragging.current = false }, [key])
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const [, args] = JSON.parse(key)
    // A refresh replaces this effect and its deferred answer, but keeps the drag.
    let pending: (() => void) | undefined
    let loading = true
    let stale = false
    request(route, args, signal).then(data => {
      function apply(closed?: Event) {
        if (signal.aborted || stale) return
        if (dragging.current) {
          pending = apply
          return
        }
        // Protect the row that owns the editor, but let the editor refresh its own options.
        const selector = poll ? 'dialog[open]' : 'dialog[open][data-unsaved]'
        const dialog = state.key === key && state.data !== undefined &&
          Array.from(document.querySelectorAll(selector)).find(element => element !== closed?.target && element !== owner?.current)
        if (dialog) listen(dialog, 'close', apply, { once: true, signal })
        else setState({ key, data })
      }
      apply()
    }).catch(error => {
      if (!signal.aborted && !stale) {
        const restricted = error instanceof RequestError && ['forbidden', 'not_found'].includes(error.detail.code)
        setState(old => ({ key, data: old.key === key && !restricted ? old.data : undefined, error: message(error) }))
      }
    }).finally(() => { loading = false })
    function visible() {
      if (document.visibilityState !== 'visible' || (poll && (loading || dragging.current || writes))) return
      retry()
    }
    function finishDrag() {
      dragging.current = false
      pending?.()
      pending = undefined
    }
    if (poll) {
      listen(window, 'dragstart', () => { dragging.current = true }, { signal })
      listen(window, 'dragend', finishDrag, { signal })
      listen(window, 'drop', finishDrag, { signal })
    }
    const timer = poll ? setInterval(visible, 60_000) : undefined
    listen(window, 'data-changed', () => {
      stale = true
      retry()
    }, { signal })
    listen(document, 'visibilitychange', visible, { signal })
    return () => {
      controller.abort()
      clearInterval(timer)
    }
  }, [route, key, tick, poll, owner])

  return {
    data: key === state.key ? state.data : undefined,
    error: key === state.key ? state.error ?? '' : '',
    retry: () => {
      // A failed refresh may have left stale data. Keep actions gated until it succeeds.
      setState(old => old.data === undefined ? { key } : old)
      retry()
    },
  }
}
