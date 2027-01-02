import { randomUUID } from 'node:crypto'
import {
  ActivityList, AppKey, BlockList, type BlockStatus, BlockWrite, Goal, GoalDetail, GoalList, SearchList, Task, TaskList, Visibility,
} from '@ospa/contract'
import { expect, it } from 'vitest'
import { app, db } from './harness.js'
import { request, seed as viewers } from './viewers.js'

const times = { start: '2026-12-24T09:00:00+08:00', end: '2026-12-24T10:00:00+08:00' }
const range = 'blocks?from=2026-12-24&to=2026-12-24'
const calendar = range + '&user=all'

async function seed() {
  const users = await viewers()
  await db.tx(async tx => {
    await tx.query("SELECT set_config('app.org', 'dm', true)")
    const project = randomUUID()
    await tx.query(`INSERT INTO projects (org, id, owner_id, ref, title, visibility)
      VALUES ('dm', $1, $2, 'P-1', '项目', 'project')`, [project, users.lead])
    await tx.query(`INSERT INTO project_members (org, project_id, user_id)
      VALUES ('dm', $1, $2), ('dm', $1, $3)`, [project, users.member, users.owner])
  })
  return users
}

it.each(Visibility.options)('checks reads, links, activity and edits for %s records', async visibility => {
  const { manager, owner, member, lead, colleague, outsider } = await seed()
  const fields = { visibility, projectId: 'p-1', note: '内部笔记' }
  const goal = Goal.parse(await request(owner, 'POST', 'goals', 201, { ...fields, title: '目标甲' }))
  const task = Task.parse(await request(owner, 'POST', 'tasks', 201, {
    ...fields, title: '任务甲', goalId: goal.ref.toLowerCase(),
  }))
  const linked = { ...times, goalId: goal.id, taskId: task.ref.toLowerCase() }
  const block = BlockWrite.parse(await request(owner, 'POST', 'blocks', 201, { ...linked, title: '日程甲' }))
  expect(block.visibility).toBe(visibility)
  const shared = BlockWrite.parse(await request(owner, 'POST', 'blocks', 201, {
    ...linked, title: '公开安排', visibility: 'org',
  }))
  const project = visibility === 'project' || visibility === 'org'
  const viewers = [
    [outsider, false, false], [colleague, visibility === 'org', false], [member, project, false],
    [lead, project, false], [manager, visibility !== 'private', visibility !== 'private'], [owner, true, true],
  ] as const
  let version = 1
  for (const [viewer, read, edit] of viewers) {
    async function get(path: string, status = 200) {
      const body = await request(viewer, 'GET', path, status)
      if (!read) expect(JSON.stringify(body)).not.toMatch(/目标甲|任务甲|日程甲|内部笔记/)
      return body
    }
    for (const filter of ['', '&q=' + encodeURIComponent('甲')]) {
      const goals = GoalList.parse(await get('goals?owner=all' + filter))
      const tasks = TaskList.parse(await get('tasks?assignee=all' + filter))
      expect(goals.items.map(g => g.id)).toEqual(read ? [goal.id] : [])
      expect(tasks.items.map(t => t.id)).toEqual(read ? [task.id] : [])
    }
    const matches = SearchList.parse(await get('search?q=' + encodeURIComponent('甲')))
    expect(matches.items.map(item => item.ref).sort()).toEqual(read ? [goal.ref, task.ref] : [])
    const detail = await get('goals/' + goal.ref.toLowerCase(), read ? 200 : 404)
    const item = await get('tasks/' + task.id, read ? 200 : 404)
    if (read) {
      expect(GoalDetail.parse(detail)).toMatchObject({ canEdit: edit, tasks: [{ id: task.id }] })
      expect(Task.parse(item)).toMatchObject({ canEdit: edit, goal: { title: goal.title } })
    }

    const { items } = BlockList.parse(await get(calendar))
    if (viewer === outsider) expect(items).toEqual([])
    else {
      const own = items.find(b => b.id === block.id)
      expect(own).toMatchObject({ busyOnly: !read, owner: { id: owner } })
      expect(Date.parse(own!.start)).toBe(Date.parse(times.start))
      expect(Date.parse(own!.end)).toBe(Date.parse(times.end))
      if (read) expect(own).toMatchObject({ title: block.title, canEdit: viewer === owner })
      expect(items.find(b => b.id === shared.id)).toMatchObject({
        busyOnly: false, goal: read ? { title: goal.title } : null, task: read ? { title: task.title } : null,
      })
    }
    const activity = ActivityList.parse(await get('activity'))
    for (const record of [goal, task, block]) {
      expect(activity.items.some(a => a.record === record.id ||
        ('ref' in record && a.record === record.ref))).toBe(read)
    }
    for (const [path, id] of [['goals', goal.id], ['tasks', task.id]] as const) {
      await request(viewer, 'PATCH', path + '/' + id, edit ? 200 : read ? 403 : 404, { version, note: viewer })
    }
    if (edit) version++
    await request(viewer, 'PATCH', 'blocks/' + block.id, viewer === owner ? 200 : read ? 403 : 404,
      { version: 1, status: 'done' })
  }
}, 20000)

async function createBlocks(user: string, visibility: Visibility, statuses: BlockStatus[]) {
  const blocks = []
  const hour = (h: number) => `2026-12-24T${h}:00:00+08:00`
  for (const [i, status] of statuses.entries()) {
    const title = '日程' + i
    const fields = { title, visibility, start: hour(10 + i), end: hour(11 + i) }
    const { id, version, owner, start, end, allDay } = BlockWrite.parse(await request(user, 'POST', 'blocks', 201, fields))
    if (status !== 'planned') {
      BlockWrite.parse(await request(user, 'PATCH', 'blocks/' + id, 200, { version, status }))
    }
    blocks.push({
      full: { id, title, status, busyOnly: false },
      busy: { id, owner, start, end, allDay, busyOnly: true },
    })
  }
  return blocks
}

it.each(['private', 'managers', 'org'] as const)('shows cancelled %s blocks only to content readers', async visibility => {
  const { owner, colleague, manager } = await seed()
  const blocks = await createBlocks(owner, visibility, ['planned', 'done', 'cancelled'])
  const full = blocks.map(b => b.full)
  const busy = blocks.slice(0, 2).map(b => b.busy)
  const org = visibility === 'org'
  const managers = visibility !== 'private'
  async function check(get: (path: string, status: number) => Promise<unknown>, read: boolean) {
    const list = BlockList.parse(await get(calendar, 200))
    expect(await get(range + '&user=' + owner, 200)).toEqual(list)
    if (read) expect(list.items).toMatchObject(full)
    else {
      expect(JSON.stringify(list)).not.toContain('日程')
      expect(list.items).toEqual(busy)
    }
    for (const { id } of full) {
      const listed = list.items.find(b => b.id === id)
      const detail = await get('blocks/' + id, listed ? 200 : 404)
      if (listed) expect(detail).toEqual(listed)
      else expect(detail).toMatchObject({ error: { code: 'not_found' } })
    }
  }
  for (const [viewer, read] of [[owner, true], [colleague, org], [manager, managers]] as const) {
    await check((path, status) => request(viewer, 'GET', path, status), read)
  }
  for (const [role, read] of [['member', org], ['manager', managers]] as const) {
    const { token } = AppKey.parse(await request(manager, 'POST', 'apps', 201, { name: '助手' + role, role, access: 'read' }))
    await check(async (path, status) => {
      const response = await app.inject({ url: '/api/' + path, headers: { authorization: 'Bearer ' + token } })
      expect(response.statusCode, role + ' app ' + path).toBe(status)
      return response.json()
    }, read)
  }
})

it('hides other companies’ blocks, deleted blocks and unknown ids', async () => {
  const { owner, outsider } = await seed()
  const { id } = BlockWrite.parse(await request(owner, 'POST', 'blocks', 201, { ...times, visibility: 'org' }))
  const path = 'blocks/' + id
  await request(outsider, 'GET', path, 404)
  await request(owner, 'DELETE', path + '?version=1', 204)
  await request(owner, 'GET', path, 404)
  await request(owner, 'GET', 'blocks/' + randomUUID(), 404)
  await request(owner, 'GET', 'blocks/T-1', 404)
})

it('skips private cancellations before paging a manager’s busy times', async () => {
  const { owner, manager } = await seed()
  const blocks = await createBlocks(owner, 'private', ['planned', 'cancelled', 'cancelled', 'done', 'cancelled'])
  for (const [viewer, expected] of [
    [owner, blocks.map(b => b.full)], [manager, [blocks[0]!.busy, blocks[3]!.busy]],
  ] as const) {
    let cursor: string | null = null
    for (const [i, item] of expected.entries()) {
      const path = calendar + '&limit=1' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '')
      const page = BlockList.parse(await request(viewer, 'GET', path))
      expect(page).toMatchObject({ items: [item], nextCursor: i + 1 === expected.length ? null : expect.any(String) })
      cursor = page.nextCursor
    }
  }
})

it('keeps private titles out of a manager’s busy times, default titles, links and activity', async () => {
  const { owner, manager } = await seed()
  const goal = Goal.parse(await request(owner, 'POST', 'goals', 201, { title: '私密目标', visibility: 'private' }))
  const task = Task.parse(await request(owner, 'POST', 'tasks', 201, { title: '私密任务', visibility: 'private' }))
  const linked = { goalId: goal.ref, parentId: task.id, visibility: 'org' }
  const child = Task.parse(await request(owner, 'POST', 'tasks', 201, { ...linked, title: '公开子任务' }))
  for (const link of [{ goalId: goal.id }, { taskId: task.id }]) {
    const busy = BlockWrite.parse(await request(owner, 'POST', 'blocks', 201, { ...times, ...link }))
    expect(busy.visibility).toBe('private')
    expect(busy.title).toBe('goalId' in link ? goal.title : task.title)
    await request(owner, 'POST', 'blocks', 201, { ...times, ...link, visibility: 'org' })
  }
  const blocks = BlockList.parse(await request(manager, 'GET', calendar))
  expect(blocks.items.filter(b => b.busyOnly)).toHaveLength(2)
  expect(blocks.items.filter(b => !b.busyOnly)).toHaveLength(2)
  const visible = Task.parse(await request(manager, 'GET', 'tasks/' + child.id))
  expect(visible).toMatchObject({ goal: null, parent: null })
  const activity = ActivityList.parse(await request(manager, 'GET', 'activity'))
  expect(JSON.stringify({ blocks, visible, activity })).not.toContain('私密')
  for (const record of [goal.ref, task.ref]) {
    const log = ActivityList.parse(await request(owner, 'GET', 'activity?record=' + record))
    expect(log.items).toHaveLength(1)
    expect(log.items[0]!.changes).toContainEqual({ field: 'title' })
    for (const change of log.items[0]!.changes) expect(Object.keys(change)).toEqual(['field'])
  }
})

it('lets the assignee edit work but reserves reassignment, visibility and deletion for the creator or manager', async () => {
  const { owner, colleague, member, manager } = await seed()
  const task = Task.parse(await request(owner, 'POST', 'tasks', 201,
    { title: '对账', assigneeId: colleague, visibility: 'managers' }))
  const path = 'tasks/' + task.ref
  await request(colleague, 'PATCH', path, 200, { version: 1, status: 'doing' })
  await request(colleague, 'PATCH', path, 403, { version: 2, visibility: 'org' })
  await request(colleague, 'PATCH', path, 403, { version: 2, assigneeId: member })
  await request(colleague, 'DELETE', path + '?version=2', 403)
  await request(owner, 'PATCH', path, 200, { version: 2, assigneeId: member })
  await request(colleague, 'GET', path, 404)
  await request(manager, 'DELETE', path + '?version=3', 204)
})

it('hides project and key result links independently and counts only visible work', async () => {
  const { owner, manager, colleague, member } = await seed()
  await db.tx(async tx => {
    await tx.query("SELECT set_config('app.org', 'dm', true)")
    await tx.query(`WITH objective AS (
        INSERT INTO objectives (org, ref, owner_id, title, period, visibility)
        VALUES ('dm', 'O-1', $1, '经营', '2027', 'managers') RETURNING id
      )
      INSERT INTO key_results (org, objective_id, ref, owner_id, title, metric)
      SELECT 'dm', id, 'K-1', $2, '达成率', 'number' FROM objective`, [owner, colleague])
  })
  const goal = Goal.parse(await request(owner, 'POST', 'goals', 201, {
    title: '年度目标', visibility: 'org', projectId: 'p-1', keyResultId: 'k-1',
  }))
  const task = Task.parse(await request(owner, 'POST', 'tasks', 201, {
    title: '共享任务', visibility: 'org', goalId: goal.ref,
  }))
  await request(owner, 'POST', 'tasks', 201, {
    title: '私人任务', goalId: goal.ref, parentId: task.ref, visibility: 'private',
  })
  await request(owner, 'POST', 'blocks', 201, { ...times, taskId: task.ref, goalId: goal.ref, visibility: 'private' })
  for (const viewer of [member, colleague, manager]) {
    const item = GoalList.parse(await request(viewer, 'GET', 'goals?owner=all')).items[0]!
    expect(item.tasks).toEqual({ done: 0, total: 1 })
    expect(item.nextBlockAt).toBeNull()
    expect(item.project?.ref).toBe(viewer === colleague ? undefined : 'P-1')
    expect(item.keyResult?.ref).toBe(viewer === member ? undefined : 'K-1')
    const detail = GoalDetail.parse(await request(viewer, 'GET', 'goals/' + goal.ref))
    expect(detail.blocks).toEqual([])
    expect(detail.tasks).toMatchObject([{ id: task.id, subtasks: { done: 0, total: 0 }, nextBlockAt: null }])
  }
  await request(member, 'POST', 'tasks', 404, { title: '引用', keyResultId: 'K-1' })
  expect(await request(colleague, 'GET', 'goals?owner=all&keyResult=k-1')).toMatchObject({ items: [{ id: goal.id }] })
})
