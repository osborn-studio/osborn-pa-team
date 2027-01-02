import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DueStatus, dueText } from './status'

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2027-01-04T16:00:00Z'))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it.each([
  ['doing', '2027-01-04', '1 月 4 日到期，已逾期', 'bad'],
  ['open', '2027-01-05', '今天到期', 'warn'],
  ['todo', '2027-01-07', '1 月 7 日到期', null],
  ['done', '2027-01-04', '1 月 4 日到期', null],
  ['cancelled', '2027-01-04', '1 月 4 日到期', null],
  ['done', '2027-01-05', '今天到期', null],
  ['open', '2026-12-01', '2026-12-01到期，已逾期', 'bad'],
  ['todo', null, '', null],
] as const)('截止提示和纯文本一致，状态 %s，日期 %s', (status, dueDate, text, kind) => {
  const item = { status, dueDate }
  const { container } = render(<DueStatus item={item} />)
  expect(dueText(item)).toBe(text)
  expect(container.textContent).toBe(text)
  if (kind) expect(container.querySelector('.st.' + kind + ' svg')).toBeTruthy()
  else expect(container.querySelector('.st')).toBeNull()
  if (!dueDate) expect(container.firstChild).toBeNull()
})
