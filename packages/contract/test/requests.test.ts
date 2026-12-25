import { expect, it } from 'vitest'
import {
  BlockQuery, CreateBlock, CreateGoal, CreateObjective, CreateProject, CreateTask, DeleteQuery,
  GoalQuery, Id, IdempotencyKey, ImportPersonal, PersonalEvent, PersonalGoal, QueryBoolean, TaskQuery, TeamQuery,
  UpdateBlock, UpdateGoal, UpdateKeyResult, UpdateMember, UpdateTask,
} from '@ospa/contract'

it('trims titles, bounds manual priorities and note lengths, and rejects computed fields', () => {
  const goal = { title: '  目标  ', importance: 100, urgency: 0, note: '文'.repeat(10_000) }
  expect(CreateGoal.parse(goal).title).toBe('目标')
  expect(CreateGoal.safeParse({ title: 'a'.repeat(200) }).success).toBe(true)
  for (const invalid of [
    { title: '  ' }, { title: 'a'.repeat(201) }, { importance: -1 }, { urgency: 101 },
    { note: goal.note + 'a' }, { score: 1 }, { dueDate: '2027-02-29' },
  ]) expect(CreateGoal.safeParse({ ...goal, ...invalid }).success).toBe(false)
})

it('accepts UUIDs and case-insensitive refs, keeping body and query versions distinct', () => {
  expect(CreateTask.parse({
    title: '任务', assigneeId: '46d12613-b546-4e12-b20d-83b6c689f9c7', goalId: 'g-1', keyResultId: 'K-2',
  }).goalId).toBe('g-1')
  for (const id of ['A-1', 'G-0', 'G-1x', '1']) expect(Id.safeParse(id).success).toBe(false)
  expect(DeleteQuery.parse({ version: '2' })).toEqual({ version: 2 })
  for (const version of [undefined, '2', 0, -1, 1.5]) {
    expect(UpdateTask.safeParse({ version, status: 'doing' }).success).toBe(false)
  }
  expect(UpdateMember.parse({ active: false })).toEqual({ active: false })
  expect(IdempotencyKey.safeParse('1234567!').success).toBe(true)
  for (const key of ['1234567', '1234 678', 'x'.repeat(129)]) expect(IdempotencyKey.safeParse(key).success).toBe(false)
})

it('coerces query strings without making false truthy or accepting arbitrary input', () => {
  expect(QueryBoolean.parse('false')).toBe(false)
  expect(QueryBoolean.parse('true')).toBe(true)
  expect(QueryBoolean.safeParse('maybe').success).toBe(false)
  expect(GoalQuery.parse({ limit: '200', owner: 'all', bucket: 'today' }).limit).toBe(200)
  for (const limit of ['0', '201', '1.5', '', '1e2', true, ['1']]) {
    expect(TaskQuery.safeParse({ limit }).success).toBe(false)
  }
  expect(TaskQuery.safeParse({ due: 'month' }).success).toBe(false)
})

it('validates project links, replacement members, stakeholder ratings and cadence', () => {
  expect(CreateGoal.safeParse({ title: 'G', visibility: 'project' }).success).toBe(false)
  expect(UpdateGoal.safeParse({ version: 1, visibility: 'project' }).success).toBe(true)
  expect(UpdateTask.safeParse({ version: 1, visibility: 'project', projectId: null }).success).toBe(false)
  const project = { title: 'P', reviewCadenceDays: 365, memberIds: ['p-5'] }
  expect(CreateProject.safeParse(project).success).toBe(true)
  for (const invalid of [
    { reviewCadenceDays: 0 }, { reviewCadenceDays: 366 }, { visibility: 'private' },
    { stakeholders: [{ label: 'S', influence: 101 }] },
  ]) expect(CreateProject.safeParse({ ...project, ...invalid }).success).toBe(false)
})

it('checks years, quarters and numeric targets inside new objectives and patches', () => {
  const kr = { title: '减少', metric: 'number', startValue: 5, targetValue: 0 }
  const objective = { title: 'O', period: '2027Q1', keyResults: [kr] }
  expect(CreateObjective.safeParse(objective).success).toBe(true)
  for (const period of ['27', '2027Q0', '2027Q5', '2027-Q1']) {
    expect(CreateObjective.safeParse({ ...objective, period }).success).toBe(false)
  }
  expect(CreateObjective.safeParse({ ...objective, keyResults: [{ ...kr, targetValue: 5 }] }).success).toBe(false)
  expect(UpdateKeyResult.safeParse({ version: 1, startValue: 0, targetValue: 0 }).success).toBe(false)
  expect(TeamQuery.safeParse({ period: '2027', from: '2027-01-02', to: '2027-01-01' }).success).toBe(false)
})

it('checks real calendar dates, inclusive ranges and elapsed time across offsets', () => {
  const query = { from: '2027-01-01', to: '2027-03-03', user: 'all' }
  expect(BlockQuery.safeParse(query).success).toBe(true)
  expect(BlockQuery.safeParse({ ...query, to: '2027-03-04' }).success).toBe(false)
  const start = '2028-02-29T09:00:00+08:00'
  expect(CreateBlock.safeParse({ start, end: '2028-03-01T01:00:00Z' }).success).toBe(true)
  for (const end of ['2028-02-29T01:00:00Z', '2028-02-29T08:00+08:00', '2028-03-01T01:00:01Z',
    '2028-02-30T09:00:00Z', '2028-02-29T09:30']) {
    expect(CreateBlock.safeParse({ start, end }).success).toBe(false)
    expect(UpdateBlock.safeParse({ version: 1, start, end }).success).toBe(false)
  }
})

it('allows unknown personal horizons and untimed events, capped independently at 500', () => {
  const goal = { id: 'old', text: 'G', effective_horizon: 'later' }
  const event = { id: 8, title: '会面', date: '2027-02-28', time_start: null, goal_id: 'old' }
  const batch = { goals: Array(500).fill(goal), events: Array(500).fill(event) }
  expect(ImportPersonal.safeParse(batch).success).toBe(true)
  expect(ImportPersonal.safeParse({ ...batch, goals: [...batch.goals, goal] }).success).toBe(false)
  expect(ImportPersonal.safeParse({ ...batch, events: [...batch.events, event] }).success).toBe(false)
  expect(ImportPersonal.safeParse({ goals: [{ text: 'no id' }], events: [] }).success).toBe(false)
  const bad = { ...event, date: '2027-02-29' }
  expect(ImportPersonal.safeParse({ goals: [], events: [bad, event] }).success).toBe(true)
  expect(PersonalEvent.safeParse(bad).success).toBe(false)
  expect(PersonalGoal.safeParse({ ...goal, text: 'a'.repeat(500) }).success).toBe(true)
})

it('validates both supplied event times and leaves absent times for the importer', () => {
  const event = { id: 'ev', title: '会面', date: '2027-01-04', time_start: '10:00' }
  for (const time_end of [undefined, null, '', '10:30:00']) {
    expect(PersonalEvent.safeParse({ ...event, time_end }).success).toBe(true)
  }
  for (const time_end of ['09:59', '10:00:00', '24:10']) {
    expect(PersonalEvent.safeParse({ ...event, time_end }).success).toBe(false)
  }
})
