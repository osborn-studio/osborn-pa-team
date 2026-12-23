import { z } from 'zod'
import { DateOnly, Id, Instant, Period, count, progress } from './common.js'
import { Member } from './members.js'
import { Block } from './blocks.js'
import { Project } from './projects.js'
import { Goal, Task } from './work.js'

export const GoalDetail = Goal.extend({ children: z.array(Goal), tasks: z.array(Task), blocks: z.array(Block) })
export const TodayQuery = z.strictObject({ date: DateOnly.optional(), user: Id.optional() })
export const FreeSlot = z.strictObject({ start: Instant, end: Instant })
  .refine(s => Date.parse(s.end) - Date.parse(s.start) >= 30 * 60_000, { path: ['end'] })
export const Today = z.strictObject({
  date: DateOnly, focus: Goal.nullable(), blocks: z.array(Block), dueTasks: z.array(Task),
  goals: z.array(Goal), reviews: z.array(Project), freeSlots: z.array(FreeSlot),
}).refine(day => day.freeSlots.every(slot =>
  Date.parse(slot.start) >= Date.parse(day.date + 'T09:00:00+08:00') &&
  Date.parse(slot.end) <= Date.parse(day.date + 'T19:00:00+08:00')), { path: ['freeSlots'] })

export const TeamRow = z.strictObject({
  member: Member.refine(m => m.active, { path: ['active'] }),
  okr: z.strictObject({ progress: progress.nullable(), keyResults: count, stale: count, atRisk: count })
    .refine(o => o.stale <= o.keyResults && o.atRisk <= o.keyResults),
  goals: z.strictObject({ open: count, done: count }),
  tasks: z.strictObject({ open: count, overdue: count, due: count, done: count }),
  plannedMinutes: count, busyMinutes: count,
})
const range = { from: DateOnly, to: DateOnly, period: Period }
export const TeamQuery = z.strictObject(range).partial()
  .refine(q => !q.from || !q.to || q.from <= q.to, { path: ['to'] })
export const Team = z.strictObject({ ...range, members: z.array(TeamRow) })
  .refine(t => t.from <= t.to, { path: ['to'] })
  .refine(t => new Set(t.members.map(row => row.member.id)).size === t.members.length, { path: ['members'] })

export type GoalDetail = z.infer<typeof GoalDetail>
export type TodayQuery = z.infer<typeof TodayQuery>
export type FreeSlot = z.infer<typeof FreeSlot>
export type Today = z.infer<typeof Today>
export type TeamRow = z.infer<typeof TeamRow>
export type TeamQuery = z.infer<typeof TeamQuery>
export type Team = z.infer<typeof Team>
