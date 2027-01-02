import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Block, Project } from '@ospa/contract'
import { Conflict, type Comparison } from './Conflict'
import { now, other, self } from './fake'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const base = {
  id: crypto.randomUUID(), version: 2, title: '确认报价', createdAt: now, updatedAt: now,
  owner: self, visibility: 'managers', canEdit: true,
} as const
const block: Block = {
  ...base, start: now, end: '2026-12-23T10:00:00+08:00', status: 'planned', source: 'app',
  busyOnly: false, allDay: false, url: null, sync: 'none', goal: null,
  task: { id: crypto.randomUUID(), ref: 'T-1', title: '核对报价' },
}

function show(mine: Comparison['mine'], current: Comparison['current'] = block, deleting = false) {
  const actions = { cancel: vi.fn(), reload: vi.fn(), overwrite: vi.fn() }
  const labels = new Map([[other.id, other.name]])
  render(<Conflict {...{ current, mine, labels, deleting }} {...actions} />)
  return actions
}
function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }))
}

it('只比较会写入且不同的字段，忽略相同的关联项、空值和不同时区的同一时刻', () => {
  const actions = show({
    version: 1, title: '复核报价', taskId: block.task!.id, goalId: null, status: block.status,
    start: '2026-12-23T01:00:00Z', visibility: undefined,
  })
  const table = within(screen.getByRole('table'))
  expect(table.getByRole('columnheader', { name: '现在' })).toBeTruthy()
  expect(table.getByRole('columnheader', { name: '之后' })).toBeTruthy()
  expect(table.getAllByRole('rowheader').map(h => h.textContent)).toEqual(['标题'])
  expect(table.getAllByRole('cell').map(c => c.textContent)).toEqual([block.title, '复核报价'])
  expect(screen.getByText(/未选中的版本不会保留/)).toBeTruthy()
  click('先不保存')
  expect(actions.cancel).toHaveBeenCalledOnce()
  expect(actions.overwrite).not.toHaveBeenCalled()
  expect(actions.reload).not.toHaveBeenCalled()
})

const first = { ...other, name: '小李', id: crypto.randomUUID() }
const second = { ...other, name: '小张', id: crypto.randomUUID() }
const person = { id: crypto.randomUUID(), label: '采购', influence: 50, sentiment: null, nextTouchpoint: null }
const project: Project = {
  ...base, ref: 'P-1', outcome: '', lifecycle: 'active', attention: 'active', dueDate: null,
  importance: 50, urgency: 30, importanceReason: null, urgencyReason: null, nextReview: null,
  reviewCadenceDays: null, pinnedQuadrant: null, pinnedTier: null, pinReason: null,
  quadrant: 'important_not_urgent', tier: 'P1', score: 60, members: [first, second],
  stakeholders: [person], tasks: { done: 0, total: 1 },
  reasons: { deadline: 0, staleReview: 0, stakeholders: 0, cooldown: 0 },
}

it('项目按人比较，忽略参与人的顺序和相关人字段顺序', () => {
  const { id, ...details } = person
  show({ ownerId: other.id, memberIds: [second.id, first.id], stakeholders: [{ ...details, id }] }, project)
  expect(screen.getAllByRole('rowheader').map(h => h.textContent)).toEqual(['负责人'])
  expect(screen.getAllByRole('cell').map(c => c.textContent)).toEqual([self.name, other.name])
})

it('日期写明月份和星期，跨年写年份，时刻按上海时间显示，标题原样保留', () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-31T16:00:00Z'))
  show({
    title: '2027-01-07', start: '2027-01-06T16:30:00Z', end: '2027-01-06T17:00:00Z',
  })
  expect(screen.getAllByRole('cell').map(c => c.textContent)).toEqual([
    block.title, '2027-01-07',
    '2026 年 12 月 23 日，周三 09:00', '1 月 7 日，周四 00:30',
    '2026 年 12 月 23 日，周三 10:00', '1 月 7 日，周四 01:00',
  ])
})

it('截止日期、下次复盘和相关人的联系日期统一格式，空日期仍标为未填写', () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2027-01-07T12:00:00+08:00'))
  show({
    dueDate: '2027-01-07', nextReview: '2028-01-07',
    stakeholders: [{ ...person, sentiment: 'supportive', nextTouchpoint: '2027-01-08' }],
  }, project)
  expect(screen.getAllByRole('cell').map(c => c.textContent)).toEqual([
    '未填写', '1 月 7 日，周四', '未填写', '2028 年 1 月 7 日，周五',
    '采购 · 50 · 未填写 · 未填写', '采购 · 50 · 支持 · 1 月 8 日，周五',
  ])
})

it('没有差异时只提供保存和先不保存', () => {
  const actions = show({ version: 1, title: block.title, status: block.status })
  expect(screen.getByText(/没有差异/)).toBeTruthy()
  expect(screen.queryByRole('table')).toBeNull()
  expect(screen.getAllByRole('button').map(b => b.textContent)).toEqual(['保存', '先不保存'])
  click('保存')
  expect(actions.overwrite).toHaveBeenCalledOnce()
})

it('安排变为仅显示忙碌后不显示草稿和覆盖按钮', () => {
  show({ title: '原来的标题' }, {
    id: block.id, owner: other, start: block.start, end: block.end, allDay: false, busyOnly: true,
  })
  expect(screen.queryByText('原来的标题')).toBeNull()
  expect(screen.queryByRole('button', { name: '保留我的' })).toBeNull()
  expect(screen.getByText(/没有权限/)).toBeTruthy()
})

it('删除冲突列出将删除的内容，允许保留、删除或返回', () => {
  const actions = show({}, block, true)
  expect(screen.getByRole('row', { name: /标题 确认报价 删除/ })).toBeTruthy()
  expect(screen.getByText(/不能撤回/)).toBeTruthy()
  click('先不删除')
  expect(actions.cancel).toHaveBeenCalledOnce()
  expect(actions.overwrite).not.toHaveBeenCalled()
  click('保留最新的')
  expect(actions.reload).toHaveBeenCalledOnce()
  click('仍然删除')
  expect(actions.overwrite).toHaveBeenCalledOnce()
})
