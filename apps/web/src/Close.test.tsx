import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CreateProject, CreateReview, Project, type Review } from '@ospa/contract'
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
