import { z } from 'zod'
import {
  DateOnly, Id, Instant, Note, PageQuery, Quadrant, Tier, Title, Uuid, Version, Visibility,
  count, listOf, mainFields, personFilter, priority, rating, taskCounts,
} from './common.js'
import { Person } from './members.js'

export const Lifecycle = z.enum(['not_started', 'active', 'done', 'cancelled'])
export const Attention = z.enum(['active', 'watch', 'parked', 'archived'])
export const Sentiment = z.enum(['supportive', 'neutral', 'blocked'])

export const Stakeholder = z.strictObject({
  id: Uuid, label: Title, influence: rating, sentiment: Sentiment.nullable(), nextTouchpoint: DateOnly.nullable(),
})
export const StakeholderInput = Stakeholder.partial().extend({ id: Id.optional(), label: Title })

const fields = {
  outcome: Note, lifecycle: Lifecycle, attention: Attention, dueDate: DateOnly.nullable(),
  importance: rating, urgency: rating, importanceReason: Note.nullable(), urgencyReason: Note.nullable(),
  nextReview: DateOnly.nullable(), reviewCadenceDays: z.int().min(1).max(365).nullable(),
  pinnedQuadrant: Quadrant.nullable(), pinnedTier: Tier.nullable(), pinReason: Note.nullable(), visibility: Visibility,
}
export const Project = z.strictObject({
  ...mainFields('P'), ...priority, ...fields, owner: Person, members: z.array(Person),
  stakeholders: z.array(Stakeholder), tasks: taskCounts,
  reasons: z.strictObject({
    deadline: count.max(34), staleReview: count.max(18), stakeholders: count.max(28), cooldown: z.literal([0, 10, 25]),
  }),
})
const projectFields = z.strictObject(fields).partial().extend({
  title: Title, ownerId: Id.optional(), memberIds: z.array(Id).optional(),
  stakeholders: z.array(StakeholderInput).optional(),
})
function validMembers(p: { visibility?: Visibility, memberIds?: string[] }) {
  return p.visibility !== 'private' || !p.memberIds?.length
}
export const CreateProject = projectFields.refine(validMembers, { path: ['memberIds'] })
export const UpdateProject = projectFields.partial().extend({ version: Version }).refine(validMembers, { path: ['memberIds'] })
export const ProjectQuery = PageQuery.extend({ owner: personFilter.optional(), lifecycle: Lifecycle.optional() })
export const ProjectList = listOf(Project)

const conclusion = Note.trim().min(1)
export const Review = z.strictObject({
  id: Uuid, projectId: Uuid, person: Person, conclusion, nextReview: DateOnly.nullable(), createdAt: Instant,
})
export const CreateReview = z.strictObject({ conclusion, nextReview: DateOnly.nullish() })
export const ReviewQuery = PageQuery
export const ReviewList = listOf(Review)

export type Lifecycle = z.infer<typeof Lifecycle>
export type Attention = z.infer<typeof Attention>
export type Sentiment = z.infer<typeof Sentiment>
export type Stakeholder = z.infer<typeof Stakeholder>
export type StakeholderInput = z.infer<typeof StakeholderInput>
export type Project = z.infer<typeof Project>
export type CreateProject = z.infer<typeof CreateProject>
export type UpdateProject = z.infer<typeof UpdateProject>
export type ProjectQuery = z.infer<typeof ProjectQuery>
export type ProjectList = z.infer<typeof ProjectList>
export type Review = z.infer<typeof Review>
export type CreateReview = z.infer<typeof CreateReview>
export type ReviewQuery = z.infer<typeof ReviewQuery>
export type ReviewList = z.infer<typeof ReviewList>
