import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Block, Project } from '@ospa/contract'
import { Conflict, type Comparison } from './Conflict'
import { now, other, self } from './fake'

afterEach(cleanup)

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

it('项目按人比较，忽略参与人的顺序和相关人字段顺序', () => {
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
  const { id, ...details } = person
  show({ ownerId: other.id, memberIds: [second.id, first.id], stakeholders: [{ ...details, id }] }, project)
  expect(screen.getAllByRole('rowheader').map(h => h.textContent)).toEqual(['负责人'])
  expect(screen.getAllByRole('cell').map(c => c.textContent)).toEqual([self.name, other.name])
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
