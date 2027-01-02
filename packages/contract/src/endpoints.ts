import { z } from 'zod'
import { DeleteQuery, IdempotencyKey, IdParams } from './common.js'
import { ActivityList, ActivityQuery, SearchList, SearchQuery } from './activity.js'
import { Block, BlockList, BlockQuery, BlockWrite, CreateBlock, UpdateBlock } from './blocks.js'
import {
  CliLoginInfo, CliLoginRequest, CliLoginResponse, CliTokenList, CliTokenQuery,
  CliTokenRequest, CliTokenResponse, UserCodeParams,
} from './cli.js'
import { App, AppKey, AppList, CreateApp, Me, Member, MemberList, MemberQuery, UpdateApp, UpdateMember } from './members.js'
import {
  Checkin, CheckinList, CheckinQuery, CreateCheckin, CreateKeyResult, CreateObjective, KeyResult,
  Objective, ObjectiveList, ObjectiveQuery, UpdateKeyResult, UpdateObjective,
} from './okr.js'
import { GoalDetail, Team, TeamQuery, Today, TodayQuery } from './overview.js'
import { ImportPersonal, ImportResult } from './personal.js'
import {
  CreateProject, CreateReview, Project, ProjectList, ProjectQuery, Review, ReviewList, ReviewQuery, UpdateProject,
} from './projects.js'
import {
  CreateGoal, CreateTask, Goal, GoalList, GoalQuery, Task, TaskList, TaskQuery, UpdateGoal, UpdateTask,
} from './work.js'

export const WriteHeaders = z.object({ 'idempotency-key': IdempotencyKey })
export const NoContent = z.undefined()
export type WriteHeaders = z.infer<typeof WriteHeaders>
export type NoContent = z.infer<typeof NoContent>

const byId = { params: IdParams }
const remove = { ...byId, query: DeleteQuery, response: NoContent }
const post = { headers: WriteHeaders }
const decision = { ...post, params: UserCodeParams, response: NoContent }

export const endpoints = {
  'GET /api/me': { response: Me },
  'POST /api/calendar/sync': { ...post, response: NoContent },
  'DELETE /api/calendar': { response: NoContent },
  'GET /api/members': { query: MemberQuery, response: MemberList },
  'PATCH /api/members/:id': { ...byId, body: UpdateMember, response: Member },

  'GET /api/apps': { response: AppList },
  'POST /api/apps': { body: CreateApp, response: AppKey },
  'PATCH /api/apps/:id': { ...byId, body: UpdateApp, response: App },
  'POST /api/apps/:id/key': { ...byId, response: AppKey },

  'GET /api/objectives': { query: ObjectiveQuery, response: ObjectiveList },
  'POST /api/objectives': { ...post, body: CreateObjective, response: Objective },
  'PATCH /api/objectives/:id': { ...byId, body: UpdateObjective, response: Objective },
  'DELETE /api/objectives/:id': remove,
  'POST /api/objectives/:id/key-results': { ...post, ...byId, body: CreateKeyResult, response: KeyResult },
  'PATCH /api/key-results/:id': { ...byId, body: UpdateKeyResult, response: KeyResult },
  'DELETE /api/key-results/:id': remove,
  'GET /api/key-results/:id/checkins': { ...byId, query: CheckinQuery, response: CheckinList },
  'POST /api/key-results/:id/checkins': { ...post, ...byId, body: CreateCheckin, response: Checkin },

  'GET /api/goals': { query: GoalQuery, response: GoalList },
  'POST /api/goals': { ...post, body: CreateGoal, response: Goal },
  'GET /api/goals/:id': { ...byId, response: GoalDetail },
  'PATCH /api/goals/:id': { ...byId, body: UpdateGoal, response: Goal },
  'DELETE /api/goals/:id': remove,
  'GET /api/tasks': { query: TaskQuery, response: TaskList },
  'POST /api/tasks': { ...post, body: CreateTask, response: Task },
  'GET /api/tasks/:id': { ...byId, response: Task },
  'PATCH /api/tasks/:id': { ...byId, body: UpdateTask, response: Task },
  'DELETE /api/tasks/:id': remove,
  'GET /api/projects': { query: ProjectQuery, response: ProjectList },
  'POST /api/projects': { ...post, body: CreateProject, response: Project },
  'GET /api/projects/:id': { ...byId, response: Project },
  'PATCH /api/projects/:id': { ...byId, body: UpdateProject, response: Project },
  'DELETE /api/projects/:id': remove,
  'GET /api/projects/:id/reviews': { ...byId, query: ReviewQuery, response: ReviewList },
  'POST /api/projects/:id/reviews': { ...post, ...byId, body: CreateReview, response: Review },

  'GET /api/blocks': { query: BlockQuery, response: BlockList },
  'GET /api/blocks/:id': { ...byId, response: Block },
  'POST /api/blocks': { ...post, body: CreateBlock, response: BlockWrite },
  'PATCH /api/blocks/:id': { ...byId, body: UpdateBlock, response: BlockWrite },
  'DELETE /api/blocks/:id': remove,
  'GET /api/today': { query: TodayQuery, response: Today },
  'GET /api/team': { query: TeamQuery, response: Team },
  'GET /api/activity': { query: ActivityQuery, response: ActivityList },
  'GET /api/search': { query: SearchQuery, response: SearchList },

  'POST /api/cli/login': { body: CliLoginRequest, response: CliLoginResponse },
  'GET /api/cli/login/:userCode': { params: UserCodeParams, response: CliLoginInfo },
  'POST /api/cli/login/:userCode/approve': decision,
  'POST /api/cli/login/:userCode/deny': decision,
  'POST /api/cli/token': { body: CliTokenRequest, response: CliTokenResponse, pending: NoContent },
  'GET /api/cli/tokens': { query: CliTokenQuery, response: CliTokenList },
  'DELETE /api/cli/tokens/:id': { ...byId, response: NoContent },
  'POST /api/cli/logout': { ...post, response: NoContent },
  'POST /api/import/personal': { ...post, body: ImportPersonal, response: ImportResult },
} as const

export type Endpoints = {
  [Route in keyof typeof endpoints]: {
    [Part in keyof typeof endpoints[Route]]: z.infer<typeof endpoints[Route][Part]>
  }
}

const read: readonly (keyof Endpoints)[] = [
  'GET /api/me', 'GET /api/members', 'GET /api/objectives', 'GET /api/key-results/:id/checkins',
  'GET /api/goals', 'GET /api/goals/:id', 'GET /api/tasks', 'GET /api/tasks/:id',
  'GET /api/projects', 'GET /api/projects/:id', 'GET /api/projects/:id/reviews',
  'GET /api/blocks', 'GET /api/blocks/:id', 'GET /api/today', 'GET /api/team', 'GET /api/activity', 'GET /api/search',
]
const write: readonly (keyof Endpoints)[] = [
  ...read,
  'POST /api/objectives', 'PATCH /api/objectives/:id', 'POST /api/objectives/:id/key-results',
  'PATCH /api/key-results/:id', 'POST /api/key-results/:id/checkins',
  'POST /api/goals', 'PATCH /api/goals/:id', 'POST /api/tasks', 'PATCH /api/tasks/:id',
  'POST /api/projects', 'PATCH /api/projects/:id', 'POST /api/projects/:id/reviews',
]
export const appRoutes = { read, write } as const
