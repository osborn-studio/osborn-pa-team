import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Goal, Me, Member, Task, TeamRow } from '@ospa/contract'
import { App } from './App'
import { today } from './dates'
import { fake, list, me, now, other, self } from './fake'

afterEach(() => {
  cleanup()
  localStorage.clear()
  sessionStorage.clear()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const base = {
  version: 1, createdAt: now, updatedAt: now, canEdit: true,
  note: '', doneAt: null, dueDate: null, project: null, keyResult: null, parent: null,
  visibility: 'managers', nextBlockAt: null,
} as const
const goal: Goal = {
  ...base, id: crypto.randomUUID(), ref: 'G-1', title: '渠道合作签约', bucket: 'today', owner: self,
  importance: 50, urgency: 35, tier: 'P1', quadrant: 'important_not_urgent', score: 62,
  status: 'open', tasks: { done: 0, total: 1 },
}
const task: Task = {
  ...base, id: crypto.randomUUID(), ref: 'T-1', title: '准备合同', status: 'todo',
  assignee: self, creator: self, subtasks: { done: 0, total: 0 }, goal: null,
}
const date = today()
const slot = { start: date + 'T10:00:00+08:00', end: date + 'T11:00:00+08:00' }
const busy = { id: crypto.randomUUID(), owner: other, ...slot, busyOnly: true, allDay: false }
const member: Me = { ...me, role: 'member', canSeeMe: [{ ...other, app: false }] }

const colleague: Member = { ...other, active: true, lastActiveAt: null, role: 'manager' }
function row(name: string, needs: 'stale' | 'overdue' | 'risk' | 'none'): TeamRow {
  return {
    member: { ...colleague, name, id: name === other.name ? other.id : crypto.randomUUID() },
    goals: { open: 1, done: 0 }, tasks: { open: 2, overdue: Number(needs === 'overdue'), done: 0, due: 0 },
    okr: { progress: 0.2, keyResults: 1, stale: Number(needs === 'stale'), atRisk: Number(needs === 'risk') },
    plannedMinutes: 0, busyMinutes: 60,
  }
}
const team = {
  from: date, to: date, period: '2026Q4',
  members: [row('陈一', 'none'), row(other.name, 'risk'), row('李文', 'stale'), row('苏南', 'overdue')],
}

async function click(name: string | RegExp) {
  fireEvent.click(await screen.findByRole('button', { name }))
}

it('团队将风险、逾期、未更新排在前面，点姓名复用四个页面且私人安排只显示忙碌', async () => {
  const fetcher = fake({
    'GET /api/team': () => team, 'GET /api/blocks': () => list(busy),
    'GET /api/goals': () => list({ ...goal, owner: other, canEdit: false }),
    'GET /api/tasks': () => list({ ...task, assignee: other, canEdit: false }),
  }, '#team')
  render(<App />)
  const table = within(await screen.findByRole('table'))
  expect(table.getAllByRole('button').map(b => b.textContent)).toEqual(['李文', '苏南', '周航', '陈一'])
  await click(other.name)
  await click(/^忙碌/)
  const details = within(screen.getByRole('dialog'))
  expect(details.getByText(/私人安排/)).toBeTruthy()
  expect(details.queryByText('保存')).toBeNull()
  await click('关闭')
  const paths = fetcher.mock.calls.map(([path]) => new URL(path, location.href))
  for (const [resource, filter] of [['blocks', 'user'], ['objectives', 'owner'], ['goals', 'owner'], ['tasks', 'assignee']] as const) {
    expect(paths.find(u => u.pathname === '/api/' + resource)?.searchParams.get(filter)).toBe(other.id)
  }
  await click(goal.title)
  expect(screen.queryByRole('button', { name: '保存' })).toBeNull()
  await click('关闭')
  await click('指派任务')
  expect((screen.getByLabelText('负责人') as HTMLSelectElement).value).toBe(other.id)
})

it('成员在同事页面和设置中没有管理入口', async () => {
  const fetcher = fake({ 'GET /api/team': () => team }, '#team/' + other.id, member)
  render(<App />)
  await screen.findByRole('heading', { name: other.name })
  expect(screen.queryByText('指派任务')).toBeNull()
  await click('设置')
  await screen.findByRole('heading', { name: '命令行和 AI 工具' })
  expect(screen.queryByText('成员管理')).toBeNull()
  expect(screen.queryByText('对接其他产品')).toBeNull()
  expect(screen.queryByText('新建对接')).toBeNull()
  expect(fetcher.mock.calls.some(([path]) => path === '/api/members' || path === '/api/apps')).toBe(false)
  expect(screen.getByText('ospa mcp config').parentElement?.textContent).toContain('MCP 设置')
})
