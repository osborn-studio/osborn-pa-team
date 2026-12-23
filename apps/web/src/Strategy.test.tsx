import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  CreateCheckin, CreateKeyResult, CreateObjective, CreateProject, CreateReview,
  Project, type Objective, type Review,
} from '@ospa/contract'
import { App } from './App'
import { fake, list, now, other, self } from './fake'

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

it('项目保存参与人和相关人，复盘留空日期时沿用项目周期', async () => {
  const id = crypto.randomUUID()
  let project: Project | undefined
  let review: Review | undefined
  let draft: CreateProject | undefined
  let submission: CreateReview | undefined
  fake({
    'GET /api/projects': () => project ? list(project) : list(),
    'POST /api/projects': body => {
      draft = CreateProject.parse(body)
      const { ownerId, memberIds, stakeholders, ...fields } = draft
      project = Project.parse({
        ...metadata, id, ref: 'P-1', ...fields, members: [other], score: 85, tier: 'P0', quadrant: 'important_urgent',
        tasks: { done: 0, total: 2 }, reasons: { deadline: 24, staleReview: 6, stakeholders: 28, cooldown: 0 },
        stakeholders: stakeholders!.map(s => ({ ...s, id: crypto.randomUUID() })),
      })
      return project
    },
    ['GET /api/projects/' + id + '/reviews']: () => review ? list(review) : list(),
    ['POST /api/projects/' + id + '/reviews']: body => {
      submission = CreateReview.parse(body)
      review = {
        id: crypto.randomUUID(), projectId: id, person: self, createdAt: now,
        conclusion: submission.conclusion, nextReview: '2026-12-30',
      }
      return review
    },
  }, '#projects')
  render(<App />)
  await click('新建项目')
  fill('项目名称', '新品试点')
  await within(screen.getByLabelText('添加参与人')).findByRole('option', { name: other.name })
  fill('添加参与人', other.id)
  fireEvent.click(screen.getByText('状态和复盘周期'))
  fill('复盘周期（天）', '7')
  fireEvent.click(screen.getByText('相关人（0）'))
  await click('添加相关人')
  fill('姓名或组织', '客户')
  fill('态度', 'supportive')
  await click('保存')
  await click('打开')
  expect(draft?.memberIds).toEqual([other.id])
  expect(draft?.stakeholders).toMatchObject([{ label: '客户', sentiment: 'supportive' }])
  await click('写复盘')
  expect(screen.getByText(/按 7 天的周期安排/)).toBeTruthy()
  fill('复盘结论', '确认试点范围')
  await click('保存复盘')
  expect(await screen.findByText('确认试点范围')).toBeTruthy()
  expect(submission).toEqual({ conclusion: '确认试点范围' })
})
