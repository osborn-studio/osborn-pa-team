import { z } from 'zod'
import {
  DateOnly, Id, Instant, Link, PageQuery, Title, Uuid, Version, Visibility, listOf, metadata, personFilter,
} from './common.js'
import { Person } from './members.js'

export const BlockStatus = z.enum(['planned', 'done', 'cancelled'])
const times = { start: Instant, end: Instant }
const dayMs = 86_400_000
function endsAfterStart({ start, end }: { start: string, end: string }) {
  return Date.parse(end) > Date.parse(start)
}
const endError = { path: ['end'], message: '结束时间必须晚于开始时间' }
function validDuration({ start, end }: { start?: string, end?: string }) {
  if (!start || !end) return true
  const ms = Date.parse(end) - Date.parse(start)
  return ms > 0 && ms <= dayMs
}
const durationError = { path: ['end'], message: '结束时间必须晚于开始时间，时长不能超过 24 小时' }

const visible = z.strictObject({
  ...metadata, ...times, owner: Person, title: Title.nullable(), status: BlockStatus,
  goal: Link.nullable(), task: Link.nullable(), visibility: Visibility,
  source: z.enum(['app', 'feishu', 'google']), sync: z.enum(['none', 'pending', 'synced', 'failed']),
  busyOnly: z.literal(false), allDay: z.boolean(), url: z.url({ protocol: /^https$/ }).nullable(),
}).refine(b => b.source === 'app' || !b.canEdit, { path: ['canEdit'], message: '导入的日程只读' })
const hidden = z.null().optional()
const busy = z.strictObject({
  id: Uuid, owner: Person, ...times, busyOnly: z.literal(true), allDay: z.boolean(),
  title: hidden, goal: hidden, task: hidden, createdAt: hidden, updatedAt: hidden,
  version: z.literal(0).nullish(), canEdit: z.literal(false).nullish(), status: z.literal('planned').nullish(),
  visibility: z.literal('managers').nullish(), source: z.literal('app').nullish(), sync: z.literal('none').nullish(),
})
export const Block = z.discriminatedUnion('busyOnly', [visible, busy]).refine(endsAfterStart, endError)
export const BlockWrite = visible.safeExtend({ overlaps: z.array(Block) }).refine(endsAfterStart, endError)
export const BlockList = listOf(Block)

const blockFields = z.strictObject({
  ...times, title: Title.optional(), goalId: Id.nullish(), taskId: Id.nullish(), visibility: Visibility.optional(),
})
export const CreateBlock = blockFields.refine(validDuration, durationError)
export const UpdateBlock = blockFields.partial().extend({ version: Version, status: BlockStatus.optional() })
  .refine(validDuration, durationError)
export const BlockQuery = PageQuery.extend({ from: DateOnly, to: DateOnly, user: personFilter.optional() })
  .refine(q => q.to >= q.from && Date.parse(q.to) - Date.parse(q.from) < 62 * dayMs,
    { path: ['to'], message: '日期范围必须在 1 到 62 天内' })

export type BlockStatus = z.infer<typeof BlockStatus>
export type Block = z.infer<typeof Block>
export type BlockWrite = z.infer<typeof BlockWrite>
export type BlockList = z.infer<typeof BlockList>
export type CreateBlock = z.infer<typeof CreateBlock>
export type UpdateBlock = z.infer<typeof UpdateBlock>
export type BlockQuery = z.infer<typeof BlockQuery>
