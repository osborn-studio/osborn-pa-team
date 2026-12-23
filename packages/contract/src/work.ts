import { z } from 'zod'
import {
  Bucket, DateOnly, Id, Instant, Link, Note, PageQuery, Title, Version, Visibility,
  listOf, mainFields, personFilter, priority, rating, taskCounts,
} from './common.js'
import { Person } from './members.js'

export const GoalStatus = z.enum(['open', 'done', 'cancelled'])
export const TaskStatus = z.enum(['todo', 'doing', 'done', 'cancelled'])

const shared = {
  note: Note, doneAt: Instant.nullable(), dueDate: DateOnly.nullable(), project: Link.nullable(),
  keyResult: Link.nullable(), parent: Link.nullable(), visibility: Visibility, nextBlockAt: Instant.nullable(),
}
const inputs = {
  title: Title, note: Note.optional(), dueDate: DateOnly.nullish(), projectId: Id.nullish(),
  keyResultId: Id.nullish(), parentId: Id.nullish(), visibility: Visibility.optional(),
}
const filters = { project: Id.optional(), keyResult: Id.optional(), q: Title.optional() }
function hasProject(input: { visibility?: Visibility, projectId?: string | null, version?: number }) {
  if (input.visibility !== 'project') return true
  return input.projectId === undefined ? input.version !== undefined : input.projectId !== null
}
const projectRequired = { message: '项目可见需要指定项目', path: ['projectId'] }

export const Goal = z.strictObject({
  ...mainFields('G'), ...shared, ...priority, owner: Person, bucket: Bucket, status: GoalStatus, tasks: taskCounts,
  // Imports can prepend the complete personal goal text to its original note.
  note: z.string().max(200_002),
})
export const GoalQuery = PageQuery.extend({
  ...filters, owner: personFilter.optional(), bucket: Bucket.optional(), status: GoalStatus.or(z.literal('all')).optional(),
})
const goalFields = z.strictObject({
  ...inputs, ownerId: Id.optional(), bucket: Bucket.optional(), importance: rating.optional(), urgency: rating.optional(),
})
export const CreateGoal = goalFields.refine(hasProject, projectRequired)
export const UpdateGoal = goalFields.partial().extend({ version: Version, status: GoalStatus.optional() })
  .refine(hasProject, projectRequired)
export const GoalList = listOf(Goal)

export const Task = z.strictObject({
  ...mainFields('T'), ...shared, creator: Person, assignee: Person, status: TaskStatus,
  goal: Link.nullable(), subtasks: taskCounts,
})
export const TaskQuery = PageQuery.extend({
  ...filters, assignee: personFilter.optional(), creator: personFilter.optional(), goal: Id.optional(),
  parent: Id.optional(), status: TaskStatus.or(z.enum(['open', 'all'])).optional(),
  due: z.enum(['overdue', 'today', 'week']).optional(),
})
const taskFields = z.strictObject({ ...inputs, assigneeId: Id.optional(), goalId: Id.nullish() })
export const CreateTask = taskFields.refine(hasProject, projectRequired)
export const UpdateTask = taskFields.partial().extend({ version: Version, status: TaskStatus.optional() })
  .refine(hasProject, projectRequired)
export const TaskList = listOf(Task)

export type GoalStatus = z.infer<typeof GoalStatus>
export type TaskStatus = z.infer<typeof TaskStatus>
export type Goal = z.infer<typeof Goal>
export type GoalQuery = z.infer<typeof GoalQuery>
export type CreateGoal = z.infer<typeof CreateGoal>
export type UpdateGoal = z.infer<typeof UpdateGoal>
export type GoalList = z.infer<typeof GoalList>
export type Task = z.infer<typeof Task>
export type TaskQuery = z.infer<typeof TaskQuery>
export type CreateTask = z.infer<typeof CreateTask>
export type UpdateTask = z.infer<typeof UpdateTask>
export type TaskList = z.infer<typeof TaskList>
