import { z } from 'zod'
import { Instant, PageQuery, Title, Uuid, listOf } from './common.js'

export const Role = z.enum(['manager', 'member'])
export const AppAccess = z.enum(['read', 'write'])
export const CreateApp = z.strictObject({ name: Title, access: AppAccess, role: Role })
export const UpdateApp = CreateApp.extend({ active: z.boolean() }).partial()
export const App = CreateApp.extend({
  id: Uuid, active: z.boolean(), createdAt: Instant, lastUsedAt: Instant.nullable(), expiresAt: Instant,
})
export const AppList = z.array(App)
export const AppKey = z.strictObject({ app: App, token: z.string().regex(/^ospa_[A-Za-z0-9_-]{43}$/) })
export const Person = z.strictObject({
  id: Uuid, name: z.string().min(1), avatarUrl: z.string().nullable(),
})
export const CalendarState = z.strictObject({
  status: z.enum(['off', 'read', 'write', 'expired']), lastSyncAt: Instant.nullable(), failing: z.boolean(),
})
export const Me = Person.extend({
  org: z.string().min(1), orgName: z.string().min(1), calendar: CalendarState,
  role: Role, app: AppAccess.nullable(), canSeeMe: z.array(Person.extend({ app: z.boolean() })),
})
export const Member = Person.extend({ role: Role, active: z.boolean(), lastActiveAt: Instant.nullable() })
export const UpdateMember = Member.pick({ role: true, active: true }).partial()
export const MemberQuery = PageQuery.extend({ unionId: z.string().min(1).optional() })
export const MemberList = listOf(Member)

export type AppAccess = z.infer<typeof AppAccess>
export type CreateApp = z.infer<typeof CreateApp>
export type UpdateApp = z.infer<typeof UpdateApp>
export type App = z.infer<typeof App>
export type AppList = z.infer<typeof AppList>
export type AppKey = z.infer<typeof AppKey>
export type Role = z.infer<typeof Role>
export type Person = z.infer<typeof Person>
export type CalendarState = z.infer<typeof CalendarState>
export type Me = z.infer<typeof Me>
export type Member = z.infer<typeof Member>
export type UpdateMember = z.infer<typeof UpdateMember>
export type MemberQuery = z.infer<typeof MemberQuery>
export type MemberList = z.infer<typeof MemberList>
