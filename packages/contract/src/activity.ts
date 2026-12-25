import { z } from 'zod'
import { Id, Instant, Link, PageQuery, Title, Uuid, listOf } from './common.js'
import { Person } from './members.js'

export const ActivityQuery = PageQuery.extend({ record: Id.optional(), since: Instant.optional() })
export const Change = z.strictObject({
  field: z.string().min(1), old: z.json().optional(), new: z.json().optional(),
}).refine(c => c.field !== 'note' || (c.old === undefined && c.new === undefined))
export const Activity = z.strictObject({
  id: Uuid, actor: Person, record: Id, action: z.string().min(1), changes: z.array(Change), createdAt: Instant,
})
export const ActivityList = listOf(Activity)

export const SearchQuery = PageQuery.extend({ q: Title })
export const SearchList = listOf(Link.refine(link => !link.ref.startsWith('K-')), 20)

export type ActivityQuery = z.infer<typeof ActivityQuery>
export type Change = z.infer<typeof Change>
export type Activity = z.infer<typeof Activity>
export type ActivityList = z.infer<typeof ActivityList>
export type SearchQuery = z.infer<typeof SearchQuery>
export type SearchList = z.infer<typeof SearchList>
