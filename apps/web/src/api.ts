export interface User {
  org: string
  orgName: string
  name: string
  avatarUrl: string | null
  calendarConnected: boolean
}

interface ProbeEvent {
  changeType?: string | null
  receivedAt?: string
  feishuCreatedAt?: string | null
  delaySeconds?: number | null
  change_type?: string | null
  received_at?: string
  feishu_created_at?: string | null
}

interface ProbeResponse {
  connection: 'connected' | 'connecting' | 'down'
  lastEvents: ProbeEvent[]
}

async function request(path: string, init: RequestInit) {
  const response = await fetch(path, init)
  if (response.status === 401) return null
  if (!response.ok) throw new Error('请求失败')
  return response
}

export async function me(signal: AbortSignal): Promise<User | null> {
  const response = await request('/api/me', { signal })
  return response && response.json()
}

export async function probe(signal: AbortSignal) {
  const response = await request('/api/probe', { signal })
  if (!response) return null
  const data: ProbeResponse = await response.json()
  return {
    connection: data.connection,
    lastEvents: data.lastEvents.map(event => {
      const received = new Date(event.receivedAt ?? event.received_at ?? '')
      const created = event.feishuCreatedAt ?? event.feishu_created_at
      const delay = event.delaySeconds ??
        (created ? (received.getTime() - Date.parse(created)) / 1000 : NaN)
      return {
        received,
        delay,
        kind: event.changeType ?? event.change_type ?? '',
      }
    }),
  }
}

export type Probe = NonNullable<Awaited<ReturnType<typeof probe>>>
export const subscribe = () => request('/api/probe/subscribe', { method: 'POST' })
export const logout = () => request('/auth/logout', { method: 'POST' })
export const calendarUrl = '/auth/feishu/calendar'

export function loginUrl(params: URLSearchParams) {
  const org = params.get('org')
  return '/auth/feishu/start' + (org ? '?' + new URLSearchParams({ org }) : '')
}
