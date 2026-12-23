import { ApiError, endpoints, type Me, type Person } from '@ospa/contract'
import { vi } from 'vitest'

export const now = '2026-12-23T09:00:00+08:00'
export const other: Person = { id: crypto.randomUUID(), name: '周航', avatarUrl: null }
export const self: Person = { id: crypto.randomUUID(), name: '林晓', avatarUrl: null }
export const me: Me = {
  ...self, org: 'test', orgName: '示例公司', role: 'manager', canSeeMe: [self, other], calendarConnected: true,
}
export const list = <T,>(...items: T[]) => ({ items, nextCursor: null })

type Handler = (body: unknown, url: URL, init: RequestInit) => unknown

export function fake(routes: Record<string, Handler>, path = '#today', user = me) {
  history.replaceState(null, '', '/' + path)
  const handlers: Record<string, Handler> = {
    'GET /api/me': () => user,
    'GET /api/members': () => list({ ...self, role: user.role, active: true, lastActiveAt: null },
      { ...other, role: 'manager', active: true, lastActiveAt: null }),
    ...routes,
  }
  const fetcher = vi.fn(async (path: string, init: RequestInit = {}) => {
    const url = new URL(path, location.href)
    const route = (init.method ?? 'GET') + ' ' + url.pathname
    const handler = handlers[route]
    const data = handler ? await handler(init.body && JSON.parse(String(init.body)), url, init) : list()
    if (data instanceof Response) {
      if (!data.ok) ApiError.parse(await data.clone().json())
      return data
    }
    const key = Object.keys(endpoints).find(pattern =>
      new RegExp('^' + pattern.replace(/:\w+/g, '[^/]+') + '$').test(route))
    if (!key) throw new Error('未模拟接口 ' + route)
    const parsed = endpoints[key as keyof typeof endpoints].response.parse(data)
    return parsed === undefined ? new Response(null, { status: 204 }) : Response.json(parsed)
  })
  vi.stubGlobal('fetch', fetcher)
  return fetcher
}
