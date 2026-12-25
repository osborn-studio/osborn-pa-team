import { z } from 'zod'

export const Uuid = z.uuid()
export const Ref = z.string().regex(/^[OKGTP]-[1-9]\d*$/)
export const Id = z.union([Uuid, z.string().regex(/^[OKGTP]-[1-9]\d*$/i)])
export const IdParams = z.strictObject({ id: Id })
export const Version = z.int().positive()
export const IdempotencyKey = z.string().regex(/^[!-~]{8,128}$/)
export const Title = z.string().trim().min(1).max(200)
export const Note = z.string().max(10_000)
export const DateOnly = z.iso.date()
export const Instant = z.union([
  z.iso.datetime({ offset: true }),
  z.iso.datetime({ offset: true, precision: -1 }),
])
export const Period = z.string().regex(/^[1-9]\d{3}(Q[1-4])?$/)
export const Visibility = z.enum(['private', 'managers', 'project', 'org'])
export const Bucket = z.enum([
  'inbox', 'today', 'tomorrow', 'this_week', 'next_week',
  'this_month', 'next_month', 'this_year', 'lifetime',
])
export const Quadrant = z.enum([
  'important_urgent', 'important_not_urgent', 'not_important_urgent', 'not_important_not_urgent',
])
export const Tier = z.enum(['P0', 'P1', 'P2', 'P3'])
export const Link = z.strictObject({ id: Uuid, ref: Ref, title: Title })

export const QueryBoolean = z.union([
  z.boolean(), z.stringbool({ truthy: ['true', '1'], falsy: ['false', '0'] }),
])
const queryNumber = z.union([z.number(), z.string().regex(/^\d+$/)]).transform(Number)
export const DeleteQuery = z.strictObject({ version: queryNumber.pipe(Version) })
export const PageQuery = z.strictObject({
  limit: queryNumber.pipe(z.int().min(1).max(200)).optional(),
  cursor: z.string().min(1).optional(),
})

export type Uuid = z.infer<typeof Uuid>
export type Ref = z.infer<typeof Ref>
export type Id = z.infer<typeof Id>
export type IdParams = z.infer<typeof IdParams>
export type Version = z.infer<typeof Version>
export type IdempotencyKey = z.infer<typeof IdempotencyKey>
export type Title = z.infer<typeof Title>
export type Note = z.infer<typeof Note>
export type DateOnly = z.infer<typeof DateOnly>
export type Instant = z.infer<typeof Instant>
export type Period = z.infer<typeof Period>
export type Visibility = z.infer<typeof Visibility>
export type Bucket = z.infer<typeof Bucket>
export type Quadrant = z.infer<typeof Quadrant>
export type Tier = z.infer<typeof Tier>
export type Link = z.infer<typeof Link>
export type QueryBoolean = z.infer<typeof QueryBoolean>
export type DeleteQuery = z.infer<typeof DeleteQuery>
export type PageQuery = z.infer<typeof PageQuery>

export function listOf<T extends z.ZodType>(item: T, max = 200) {
  return z.strictObject({ items: z.array(item).max(max), nextCursor: z.string().min(1).nullable() })
}

export function parseResponse<T>(schema: z.ZodType<T>, value: unknown) {
  const result = schema.safeParse(value)
  if (result.success) return result
  const { issues } = result.error
  if (!issues.every(issue => issue.code === 'unrecognized_keys')) return result

  const copy = structuredClone(value) as Record<PropertyKey, unknown>
  for (const { path, keys } of issues) {
    let target = copy
    for (const key of path) target = target[key] as typeof copy
    for (const key of keys) delete target[key]
  }
  return schema.safeParse(copy)
}

export const count = z.int().nonnegative()
export const rating = count.max(100)
export const progress = z.number().min(0).max(1)
export const taskCounts = z.strictObject({ done: count, total: count })
  .refine(t => t.done <= t.total, { path: ['done'] })
export const personFilter = z.union([Id, z.literal('all')])
export const metadata = {
  id: Uuid, version: Version, createdAt: Instant, updatedAt: Instant, canEdit: z.boolean(),
}
export function mainFields(prefix: string) {
  return { ...metadata, ref: Ref.startsWith(prefix + '-'), title: Title }
}
export const priority = { importance: rating, urgency: rating, quadrant: Quadrant, tier: Tier, score: rating }
