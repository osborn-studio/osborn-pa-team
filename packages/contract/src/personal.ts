import { z } from 'zod'
import { DateOnly, Instant, count } from './common.js'

const sourceId = z.union([z.string().min(1), z.int()])
// Old data: long texts are accepted here and shortened by the importer.
const text = z.string().trim().min(1).max(100_000)
export const PersonalGoal = z.object({
  id: sourceId, text, effective_horizon: z.string().nullish(), status: z.string().nullish(),
  done: z.boolean().nullish(), archived: z.boolean().nullish(), done_at: Instant.nullish(),
  target_date: DateOnly.nullish(), due_at: Instant.nullish(), priority_score: z.number().nullish(),
  parent_goal_id: sourceId.nullish(), note: z.string().max(100_000).nullish(), updated_at: Instant.nullish(),
})
const eventTime = z.iso.time().or(z.literal('')).nullish()
export const PersonalEvent = z.object({
  id: sourceId, title: text, date: DateOnly, time_start: eventTime, time_end: eventTime,
  timezone: z.string().nullish(), done: z.boolean().nullish(), status: z.string().nullish(), goal_id: sourceId.nullish(),
}).refine(e => {
  if (!e.time_start || !e.time_end) return true
  return Date.parse(`${e.date}T${e.time_start}Z`) < Date.parse(`${e.date}T${e.time_end}Z`)
}, { path: ['time_end'] })
// Rows are checked one by one with PersonalGoal and PersonalEvent, so that a bad row is skipped and reported
// instead of rejecting the whole batch.
const row = z.looseObject({ id: sourceId })
export const ImportPersonal = z.strictObject({
  goals: z.array(row).max(500), events: z.array(row).max(500),
  visibility: z.enum(['private', 'managers']).optional(),
})
export const ImportCounts = z.strictObject({ created: count, updated: count, unchanged: count, skipped: count })
export const ImportResult = z.strictObject({
  goals: ImportCounts, events: ImportCounts,
  skipped: z.array(z.strictObject({ sourceId, reason: z.string().min(1) })),
})

export type PersonalGoal = z.infer<typeof PersonalGoal>
export type PersonalEvent = z.infer<typeof PersonalEvent>
export type ImportPersonal = z.infer<typeof ImportPersonal>
export type ImportCounts = z.infer<typeof ImportCounts>
export type ImportResult = z.infer<typeof ImportResult>
