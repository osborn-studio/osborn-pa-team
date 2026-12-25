import { expect, it } from 'vitest'
import {
  ActivityQuery, AppKey, AppList, CreateApp, MemberQuery, UpdateApp, appRoutes, endpoints,
} from '@ospa/contract'

it('keeps keys out of app lists and idempotent writes', () => {
  const settings = { name: '看板', access: 'read', role: 'member' }
  const app = { ...settings, id: crypto.randomUUID(), active: true, lastUsedAt: null,
    createdAt: '2026-12-25T00:00:00Z', expiresAt: '2027-12-25T00:00:00Z' }
  const token = 'ospa_' + 'a'.repeat(43)
  expect(CreateApp.parse({ ...settings, name: ' 看板 ' })).toEqual(settings)
  expect(CreateApp.safeParse({ ...settings, active: true }).success).toBe(false)
  expect(UpdateApp.parse({ active: false })).toEqual({ active: false })
  expect(UpdateApp.safeParse({ access: 'admin' }).success).toBe(false)
  expect(AppList.parse([app])).toEqual([app])
  expect(AppList.safeParse([{ ...app, token }]).success).toBe(false)
  expect(AppKey.parse({ app, token })).toEqual({ app, token })
  for (const route of ['POST /api/apps', 'POST /api/apps/:id/key'] as const) {
    expect(endpoints[route]).not.toHaveProperty('headers')
    expect(endpoints[route].response).toBe(AppKey)
  }
})

it('allows explicit app routes and validates product filters', () => {
  expect(appRoutes.read).toContain('GET /api/me')
  expect(appRoutes.write).toEqual(expect.arrayContaining([...appRoutes.read, 'POST /api/tasks']))
  expect(appRoutes.write).not.toContain('POST /api/apps')
  expect(MemberQuery.parse({ unionId: 'on_123' })).toEqual({ unionId: 'on_123' })
  expect(ActivityQuery.parse({ since: '2027-01-01T00:00:00Z' })).toHaveProperty('since')
  expect(ActivityQuery.safeParse({ since: '2027-01-01' }).success).toBe(false)
})
