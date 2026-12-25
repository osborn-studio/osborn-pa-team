import { expect, it } from 'vitest'
import {
  Activity, ApiError, Block, BlockList, BlockWrite, CalendarState, CliLoginResponse, CliTokenList, CliTokenResponse,
  type Endpoints, GoalDetail, GoalList, ImportResult, Me, NoContent, SearchList, Team, Today, WriteHeaders,
  endpoints, parseResponse,
} from '@ospa/contract'

const id = '97c55e05-a750-4ad5-b0ac-d3c3eef51a8b'
const start = '2027-01-04T01:00:00Z'
const end = '2027-01-04T09:30:00+08:00'
const owner = { id, name: '李', avatarUrl: null }
const metadata = { id, version: 1, createdAt: start, updatedAt: start, canEdit: true }
const goal = {
  ...metadata, owner, ref: 'G-1', title: '目标', note: '', bucket: 'today', importance: 50, urgency: 35,
  score: 44, quadrant: 'important_not_urgent', tier: 'P2', status: 'open', doneAt: null, dueDate: null,
  project: null, keyResult: null, parent: null, visibility: 'managers', tasks: { done: 0, total: 1 }, nextBlockAt: null,
}
const busy = { id, owner, start, end, allDay: false, busyOnly: true }
const visible = {
  ...metadata, owner, start, end, title: '会面', status: 'planned', goal: null, task: null,
  visibility: 'org', source: 'app', sync: 'none', busyOnly: false, allDay: false, url: null,
}
const calendar: CalendarState = { status: 'write', lastSyncAt: start, failing: false }
const user: Me = { ...owner, org: 'dm', orgName: '公司', calendar, role: 'member', app: null, canSeeMe: [{ ...owner, app: false }] }

it('requires complete, typed list rows and separates detail arrays from task counts', () => {
  expect(GoalList.safeParse({ items: [goal], nextCursor: null }).success).toBe(true)
  expect(GoalList.safeParse({ items: [goal] }).success).toBe(false)
  for (const bad of [{ ref: 'T-1' }, { version: 0 }, { score: '44' }, { tasks: { done: 3, total: 2 } }]) {
    expect(GoalList.safeParse({ items: [{ ...goal, ...bad }], nextCursor: null }).success).toBe(false)
  }
  expect(GoalDetail.safeParse({ ...goal, children: [], tasks: [], blocks: [busy] }).success).toBe(true)
  const link = { id, ref: 'G-1', title: '目标' }
  expect(SearchList.safeParse({ items: Array(21).fill(link), nextCursor: null }).success).toBe(false)
})

it('keeps inaccessible blocks redacted in lists, detail views and overlap results', () => {
  expect(Block.safeParse(busy).success).toBe(true)
  expect(Block.safeParse({ ...busy, title: null, task: null, canEdit: false }).success).toBe(true)
  for (const leak of [{ title: '私事' }, { task: { id, ref: 'T-1', title: '私事' } }, { canEdit: true }, { note: '私事' }]) {
    expect(Block.safeParse({ ...busy, ...leak }).success).toBe(false)
  }
  expect(Block.safeParse({ ...busy, url: 'https://example.com/' }).success).toBe(false)
  expect(Block.safeParse({ ...busy, allDay: undefined }).success).toBe(false)
  expect(BlockWrite.safeParse({ ...visible, overlaps: [busy] }).success).toBe(true)
  expect(BlockWrite.safeParse(visible).success).toBe(false)
})

it('accepts multi-day blocks and overlaps only when the end follows the start', () => {
  const days = { allDay: true, end: '2027-01-06T01:00:00Z' }
  const overlap = { ...busy, ...days }
  const block = { ...visible, ...days }
  expect(Block.safeParse(block).success).toBe(true)
  expect(BlockWrite.safeParse({ ...block, overlaps: [overlap] }).success).toBe(true)
  for (const end of [start, '2027-01-04T08:59:00+08:00']) {
    expect(Block.safeParse({ ...block, end }).success).toBe(false)
    expect(Block.safeParse({ ...overlap, end }).success).toBe(false)
    expect(BlockWrite.safeParse({ ...block, end, overlaps: [] }).success).toBe(false)
  }
})

it('requires allDay and a nullable HTTPS link, and keeps imported blocks read-only', () => {
  const imported = { ...visible, source: 'feishu', canEdit: false, url: 'https://example.com/event' }
  expect(Block.safeParse(imported).success).toBe(true)
  expect(Block.safeParse({ ...imported, source: 'google', url: null }).success).toBe(true)
  for (const bad of [{ source: 'other' }, { canEdit: true }, { allDay: undefined }, { url: undefined },
    { url: 'http://example.com/' }, { url: 'https://' }]) {
    expect(Block.safeParse({ ...imported, ...bad }).success).toBe(false)
  }
})

it('requires strict calendar state on the current user', () => {
  expect(Me.safeParse(user).success).toBe(true)
  expect(Me.safeParse({ ...user, calendarConnected: true }).success).toBe(false)
  for (const status of ['off', 'read', 'write', 'expired']) {
    expect(CalendarState.safeParse({ status, lastSyncAt: null, failing: true }).success).toBe(true)
  }
  for (const bad of [{ status: 'ok' }, { lastSyncAt: 'today' }, { failing: 0 }, { extra: true }]) {
    expect(Me.safeParse({ ...user, calendar: { ...calendar, ...bad } }).success).toBe(false)
  }
})

it('defines bodyless calendar sync and disconnect routes', () => {
  expect(endpoints['POST /api/calendar/sync']).toEqual({ headers: WriteHeaders, response: NoContent })
  expect(endpoints['DELETE /api/calendar']).toEqual({ response: NoContent })
})

it('drops only unknown response keys through lists and both block forms on the client', () => {
  const extra = { future: true, owner: { ...owner, extra: 1 } }
  const value = { items: [{ ...busy, ...extra }, { ...visible, ...extra }], nextCursor: null, future: 2 }
  expect(parseResponse(BlockList, value)).toEqual({ success: true, data: { items: [busy, visible], nextCursor: null } })
  expect(value.items[0]?.owner.extra).toBe(1)
  expect(BlockList.safeParse(value).success).toBe(false)
})

it('rejects unknown keys alongside invalid fields, discriminators or durations', () => {
  for (const bad of [{ allDay: 1 }, { busyOnly: 'yes' }, { end: start }]) {
    expect(parseResponse(Block, { ...busy, future: true, ...bad }).success).toBe(false)
  }
})

it('checks Shanghai free time, active members and team counts', () => {
  const day = { date: '2027-01-04', focus: null, blocks: [], dueTasks: [], goals: [], reviews: [] }
  expect(Today.safeParse({ ...day, freeSlots: [{ start, end }] }).success).toBe(true)
  for (const bad of ['2027-01-04T09:29:59+08:00', '2027-01-04T19:01:00+08:00']) {
    expect(Today.safeParse({ ...day, freeSlots: [{ start, end: bad }] }).success).toBe(false)
  }
  const row = {
    member: { ...owner, active: true, role: 'member', lastActiveAt: null },
    okr: { progress: 0.3, keyResults: 1, stale: 1, atRisk: 0 }, goals: { open: 1, done: 0 },
    tasks: { open: 0, done: 0, due: 0, overdue: 0 }, plannedMinutes: 45, busyMinutes: 30,
  }
  const team = { from: day.date, to: day.date, period: '2027Q1', members: [row] }
  expect(Team.safeParse(team).success).toBe(true)
  for (const bad of [{ busyMinutes: -1 }, { member: { ...row.member, active: false } }, { okr: { ...row.okr, progress: 2 } }]) {
    expect(Team.safeParse({ ...team, members: [{ ...row, ...bad }] }).success).toBe(false)
  }
})

it('ties CLI verification to the code, validates the user, and keeps tokens out of lists', () => {
  const login: Endpoints['POST /api/cli/login']['response'] = {
    userCode: 'ABCD-EFGH', deviceCode: 'device', verifyUrl: 'http://127.0.0.1:3012/?cli=ABCD-EFGH',
    expiresAt: end, interval: 5,
  }
  expect(CliLoginResponse.safeParse(login).success).toBe(true)
  for (const verifyUrl of ['invalid', 'https://example.com/?cli=ZZZZ-ZZZZ']) {
    expect(CliLoginResponse.safeParse({ ...login, verifyUrl }).success).toBe(false)
  }
  const token = 'ospa_' + 'a'.repeat(43)
  expect(CliTokenResponse.safeParse({ token, expiresAt: end, user }).success).toBe(true)
  const item = { id, name: 'mac', createdAt: start, expiresAt: end, lastUsedAt: null }
  expect(CliTokenList.safeParse({ items: [{ ...item, token }], nextCursor: null }).success).toBe(false)
  expect(endpoints['POST /api/cli/login'].body.parse({ name: ' mac ' })).toEqual({ name: 'mac' })
})

it('checks import counts, conflict payloads and redacted activity changes', () => {
  const counts = { created: 1, updated: 0, unchanged: 0, skipped: 0 }
  expect(ImportResult.safeParse({ goals: counts, events: counts, skipped: [] }).success).toBe(true)
  const error = { code: 'conflict', message: '已被修改' }
  expect(ApiError.safeParse({ error }).success).toBe(false)
  expect(ApiError.safeParse({ error: { ...error, current: goal } }).success).toBe(true)
  const activity = { id, actor: owner, record: 'G-1', action: 'update', createdAt: start }
  expect(Activity.safeParse({ ...activity, changes: [{ field: 'note' }] }).success).toBe(true)
  expect(Activity.safeParse({ ...activity, changes: [{ field: 'note', old: '私事' }] }).success).toBe(false)
})
