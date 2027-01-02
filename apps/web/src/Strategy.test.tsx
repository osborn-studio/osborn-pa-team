import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CreateCheckin, CreateKeyResult, CreateObjective, type Objective } from '@ospa/contract'
import { App } from './App'
import { fake, list, now, self } from './fake'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const metadata = { version: 1, createdAt: now, updatedAt: now, canEdit: true, owner: self }
async function click(name: string) {
  fireEvent.click(await screen.findByRole('button', { name }))
}
function fill(label: string, value: string) {
  fireEvent.change(within(screen.getByRole('dialog')).getByLabelText(label), { target: { value } })
}

it('新建个人 OKR 并按任务计算进度，更新时只提交信心和说明', async () => {
  const id = crypto.randomUUID()
  const kr = crypto.randomUUID()
  let objective: Objective | undefined
  let checkin: CreateCheckin | undefined
  fake({
    'GET /api/objectives': () => objective ? list(objective) : list(),
    'POST /api/objectives': body => {
      const { title, period, visibility } = CreateObjective.parse(body)
      objective = {
        ...metadata, id, ref: 'O-1', title, period, visibility: visibility!, status: 'active',
        note: '', parent: null, progress: null, keyResults: [],
      }
      return objective
    },
    ['POST /api/objectives/' + id + '/key-results']: body => {
      const { title, metric } = CreateKeyResult.parse(body)
      objective!.progress = 0
      objective!.keyResults = [{
        ...metadata, id: kr, ref: 'K-1', title, metric, objectiveId: id, progress: 0,
        startValue: 0, targetValue: 1, currentValue: 0, unit: '', dueDate: null,
        confidence: 'on_track', tasks: { done: 0, total: 2 }, lastCheckinAt: null,
      }]
      return objective!.keyResults[0]
    },
    ['POST /api/key-results/' + kr + '/checkins']: body => {
      checkin = CreateCheckin.parse(body)
      objective!.keyResults[0]!.confidence = checkin.confidence!
      return { ...checkin, id: crypto.randomUUID(), keyResultId: kr, person: self, value: null, createdAt: now }
    },
  }, '#okr')
  render(<App />)
  await click('新建 OKR')
  fill('目标名称', '完成一季度试点')
  fill('可见范围', 'private')
  await click('保存')
  await click('添加关键结果')
  expect(objective?.visibility).toBe('private')
  fill('关键结果名称', '完成上线清单')
  fill('衡量方式', 'tasks')
  await click('保存')
  await click('更新')
  expect(screen.queryByLabelText(/当前值/)).toBeNull()
  fill('信心', 'at_risk')
  fill('进展说明', '还缺一次验收')
  await click('保存进展')
  expect(await screen.findByText('有风险')).toBeTruthy()
  expect(checkin).toEqual({ confidence: 'at_risk', note: '还缺一次验收' })
})
