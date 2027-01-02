import { readFileSync } from 'node:fs'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Calendar } from './Calendar'
import { fake, list, now, self } from './fake'

const styles = ['tokens', 'style', 'plan'].map(name => readFileSync(`${import.meta.dirname}/${name}.css`, 'utf8')).join('\n')

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function calendar(phone = false, routes: Parameters<typeof fake>[0] = {}) {
  vi.useFakeTimers()
  vi.setSystemTime('2027-01-04T10:21:00+08:00')
  vi.stubGlobal('matchMedia', () => ({ matches: phone }))
  fake(routes, '#cal')
  // jsdom doesn't evaluate device features or track :hover.
  const css = phone ? styles.replaceAll(':hover', '[data-hover]') : styles
  await act(async () => { render(<><style>{css}</style><Calendar /></>) })
  if (phone) {
    for (const rule of document.querySelector('style')!.sheet!.cssRules) {
      if (rule instanceof CSSMediaRule && ['(max-width: 760px)', '(hover: none)'].includes(rule.conditionText)) {
        rule.media.mediaText = 'screen'
      }
    }
  }
}

const css = (selector: string) => getComputedStyle(document.querySelector(selector)!)

// jsdom has no layout engine. Activate a size query to check its computed styles.
function applyContainer(condition: string) {
  const sheet = document.querySelector('style')!.sheet!
  for (const rule of Array.from(sheet.cssRules)) {
    if (rule instanceof CSSContainerRule && rule.conditionText === condition) {
      for (const inner of rule.cssRules) sheet.insertRule(inner.cssText, sheet.cssRules.length)
    }
  }
}

it('手机当前时间和整点字号相同，时分不折行', async () => {
  await calendar(true)
  const now = getComputedStyle(screen.getByText('10:21'))
  expect(now.fontSize).toBe(css('.plan-hours span').fontSize)
  expect(now.whiteSpace).toBe('nowrap')
})

it('末行横线从日期列开始，不穿过时间轴', async () => {
  await calendar()
  expect(css('.plan-day').borderBottomStyle).toBe('solid')
  expect(css('.plan-hours').borderBottomStyle).toBe('none')
})

it('触屏悬停不改变抽屉头和待排行的底色，已选行保留选中色', async () => {
  await calendar(true)
  render(<div className="plan-list">
    <button className="plan-pick" aria-pressed={false}>未选</button>
    <button className="plan-pick" aria-pressed>已选</button>
  </div>)
  for (const button of document.querySelectorAll('.plan-drawer button, .plan-pick')) {
    const background = getComputedStyle(button).backgroundColor
    button.setAttribute('data-hover', '')
    expect(getComputedStyle(button).backgroundColor).toBe(background)
  }
})

it('手机长按清单行时保留滚动容器，取消后原位展开', async () => {
  const task = {
    id: crypto.randomUUID(), ref: 'T-1', title: '准备合同', status: 'todo', assignee: self, creator: self,
    version: 1, createdAt: now, updatedAt: now, canEdit: true, visibility: 'managers', note: '', doneAt: null,
    dueDate: null, nextBlockAt: null, project: null, keyResult: null, parent: null, goal: null, subtasks: { done: 0, total: 0 },
  }
  await calendar(true, { 'GET /api/tasks': () => list(task) })
  const head = document.querySelector('.plan-drawer button')!
  const body = document.querySelector('.plan-list')!
  expect(getComputedStyle(body).display).toBe('none')
  fireEvent.click(head)
  const row = screen.getByRole('button', { name: '排期 准备合同' })
  body.scrollTop = 80
  const finger = { pointerType: 'touch', pointerId: 1, button: 0, clientY: 600 }
  fireEvent.pointerDown(row, finger)
  act(() => { vi.advanceTimersByTime(300) })
  expect(body.getAttribute('aria-hidden')).toBe('true')
  const lifted = getComputedStyle(body)
  expect(lifted.display).not.toBe('none')
  expect(lifted.position).toBe('absolute')
  expect(lifted.opacity).toBe('0')
  expect(lifted.pointerEvents).toBe('none')
  fireEvent.pointerCancel(row, finger)
  expect(head.getAttribute('aria-expanded')).toBe('true')
  expect(body.getAttribute('aria-hidden')).toBe('false')
  expect(screen.getByRole('button', { name: '排期 准备合同' })).toBe(row)
  expect(body.scrollTop).toBe(80)
})

it('手机全天按钮与同步链接左对齐，点击高度仍有 44px', async () => {
  await calendar(true)
  const toggle = getComputedStyle(screen.getByRole('button', { name: '显示全天 24 小时' }))
  expect(toggle.paddingInlineStart).toBe(css('.plan-foot a').paddingInlineStart)
  expect(toggle.minHeight).toBe('44px')
})

it('窄列半小时仍单行，50 和 90 像素的安排分别可用两行和三行', async () => {
  const start = '2027-01-04T10:05:00+08:00'
  const blocks = [30, 50, 90].map(minutes => ({
    id: crypto.randomUUID(), owner: self, version: 1, createdAt: now, updatedAt: now, visibility: 'managers',
    busyOnly: false, goal: null, task: null, url: null, allDay: false, source: 'app', canEdit: true, sync: 'none',
    title: '核对季度计划和客户反馈' + minutes, status: minutes === 90 ? 'done' : 'planned',
    start, end: new Date(Date.parse(start) + minutes * 60_000).toISOString(),
  }))
  await calendar(false, { 'GET /api/blocks': () => list(...blocks) })
  applyContainer('plan-event (width < 131px)')
  const [short, normal, done] = blocks.map(block => getComputedStyle(screen.getByText(block.title)))
  expect(short!.whiteSpace).toBe('nowrap')
  expect(normal!.whiteSpace).toBe('normal')
  expect(normal!.webkitLineClamp).toBe('2')
  expect(done!.webkitLineClamp).toBe('3')
  expect(done!.textDecoration).toContain('line-through')
  const button = screen.getByRole('button', { name: /反馈50/ })
  fireEvent.pointerDown(button, { pointerType: 'mouse', pointerId: 1, button: 0 })
  fireEvent.pointerMove(button, { pointerType: 'mouse', pointerId: 1, clientX: 10 })
  expect(css('.plan-lifted b span').webkitLineClamp).toBe('2')
})

it('标题下方不足一整行时不露出半行详情', async () => {
  await calendar()
  applyContainer('plan-event (width < 131px)')
  expect(css('.plan-entry-timed .plan-details').containerName).toBe('plan-details')
  applyContainer('plan-details (height < 1lh) or (width < 3em)')
  expect(css('.plan-entry-timed .plan-clock').display).toBe('none')
  expect(css('.plan-entry-timed .plan-state').display).toBe('none')
})

it('周标题只允许在逗号后换行', async () => {
  await calendar()
  const head = document.querySelector('.plan-date[aria-current]')!
  expect(Array.from(head.children, part => part.textContent)).toEqual(['周一，', '1 月 4 日，', '今天'])
  for (const part of head.children) expect(getComputedStyle(part).whiteSpace).toBe('nowrap')
})
