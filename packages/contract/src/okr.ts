import { z } from 'zod'
import {
  DateOnly, Id, Instant, Link, Note, PageQuery, Period, Title, Uuid, Version, Visibility,
  listOf, mainFields, personFilter, progress, taskCounts,
} from './common.js'
import { Person } from './members.js'

export const Metric = z.enum(['number', 'done', 'tasks'])
export const Confidence = z.enum(['on_track', 'at_risk', 'off_track'])
export const ObjectiveStatus = z.enum(['active', 'done', 'dropped'])

const values = {
  startValue: z.number(), targetValue: z.number(), currentValue: z.number(),
  unit: z.string(), confidence: Confidence, dueDate: DateOnly.nullable(),
}
const distinctTarget = {
  message: '数字型关键结果的目标值必须与起始值不同', path: ['targetValue'],
}
export const KeyResult = z.strictObject({
  ...mainFields('K'), objectiveId: Uuid, owner: Person, metric: Metric, ...values,
  progress, tasks: taskCounts, lastCheckinAt: Instant.nullable(),
}).refine(k => k.metric !== 'number' || k.startValue !== k.targetValue, distinctTarget)
  .refine(k => k.metric !== 'done' || k.progress === 0 || k.progress === 1, { path: ['progress'] })

const keyResultFields = z.strictObject(values).partial().extend({
  title: Title, ownerId: Id.optional(), metric: Metric,
})
export const CreateKeyResult = keyResultFields.refine(k => k.metric !== 'number' ||
  (k.startValue !== undefined && k.targetValue !== undefined && k.startValue !== k.targetValue), distinctTarget)
export const UpdateKeyResult = keyResultFields.partial().extend({ version: Version })
  .refine(k => k.metric === 'done' || k.metric === 'tasks' ||
    k.startValue === undefined || k.startValue !== k.targetValue, distinctTarget)

export const Objective = z.strictObject({
  ...mainFields('O'), note: Note, owner: Person, period: Period, parent: Link.nullable(),
  visibility: Visibility, status: ObjectiveStatus, progress: progress.nullable(), keyResults: z.array(KeyResult),
}).refine(o => (o.keyResults.length === 0) === (o.progress === null), { path: ['progress'] })
export const ObjectiveQuery = PageQuery.extend({
  period: Period.optional(), owner: personFilter.optional(), status: ObjectiveStatus.optional(),
})
export const CreateObjective = z.strictObject({
  title: Title, note: Note.optional(), period: Period, ownerId: Id.optional(), parentId: Id.nullish(),
  visibility: Visibility.optional(), keyResults: z.array(CreateKeyResult).optional(),
})
export const UpdateObjective = CreateObjective.omit({ keyResults: true }).partial()
  .extend({ version: Version, status: ObjectiveStatus.optional() })
export const ObjectiveList = listOf(Objective)

export const Checkin = z.strictObject({
  id: Uuid, keyResultId: Uuid, person: Person, value: z.number().nullable(),
  confidence: Confidence, note: Note, createdAt: Instant,
})
export const CreateCheckin = z.strictObject({
  value: z.number().optional(), confidence: Confidence.optional(), note: Note.optional(),
})
export const CheckinQuery = PageQuery
export const CheckinList = listOf(Checkin)

export type Metric = z.infer<typeof Metric>
export type Confidence = z.infer<typeof Confidence>
export type ObjectiveStatus = z.infer<typeof ObjectiveStatus>
export type KeyResult = z.infer<typeof KeyResult>
export type CreateKeyResult = z.infer<typeof CreateKeyResult>
export type UpdateKeyResult = z.infer<typeof UpdateKeyResult>
export type Objective = z.infer<typeof Objective>
export type ObjectiveQuery = z.infer<typeof ObjectiveQuery>
export type CreateObjective = z.infer<typeof CreateObjective>
export type UpdateObjective = z.infer<typeof UpdateObjective>
export type ObjectiveList = z.infer<typeof ObjectiveList>
export type Checkin = z.infer<typeof Checkin>
export type CreateCheckin = z.infer<typeof CreateCheckin>
export type CheckinQuery = z.infer<typeof CheckinQuery>
export type CheckinList = z.infer<typeof CheckinList>
