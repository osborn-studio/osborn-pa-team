import { z } from 'zod'
import { Instant, PageQuery, Uuid, listOf } from './common.js'

export const Role = z.enum(['manager', 'member'])
export const Person = z.strictObject({
  id: Uuid, name: z.string().min(1), avatarUrl: z.string().nullable(),
})
export const CalendarState = z.strictObject({
  status: z.enum(['off', 'read', 'write', 'expired']), lastSyncAt: Instant.nullable(), failing: z.boolean(),
})
export const Me = Person.extend({
  org: z.string().min(1), orgName: z.string().min(1), calendar: CalendarState,
  role: Role, canSeeMe: z.array(Person),
})
export const Member = Person.extend({ role: Role, active: z.boolean(), lastActiveAt: Instant.nullable() })
export const UpdateMember = Member.pick({ role: true, active: true }).partial()
export const MemberQuery = PageQuery
export const MemberList = listOf(Member)

export type Role = z.infer<typeof Role>
export type Person = z.infer<typeof Person>
export type CalendarState = z.infer<typeof CalendarState>
export type Me = z.infer<typeof Me>
export type Member = z.infer<typeof Member>
export type UpdateMember = z.infer<typeof UpdateMember>
export type MemberQuery = z.infer<typeof MemberQuery>
export type MemberList = z.infer<typeof MemberList>
