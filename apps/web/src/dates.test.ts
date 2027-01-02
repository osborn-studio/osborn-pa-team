import { afterEach, expect, it, vi } from 'vitest'
import { dayName, duration, hours, planDay, range, time } from './dates'
import { dayLimit, weekLimit } from './limits'

afterEach(() => { vi.useRealTimers() })

it('整刻钟可以用小数小时，其他时长保留分钟', () => {
  expect([30, 60, 75, 150, 70].map(hours)).toEqual([
    '30 分钟', '1 小时', '1.25 小时', '2.5 小时', '1 小时 10 分钟',
  ])
  expect(duration(150)).toBe('2 小时 30 分钟')
})

it('按上海时间显示起止时刻', () => {
  expect(range('2027-01-05T03:30:00Z', '2027-01-05T12:00:00+08:00')).toBe('11:30–12:00')
  expect(range('2027-01-05T01:00:00Z', '2027-01-05T09:30:00+08:00')).toBe('9:00–9:30')
  expect(time('2027-01-04T16:00:00Z')).toBe('0:00')
  expect(time('2027-01-05T00:05:00+08:00')).toBe('0:05')
})

it('按上海日期区分昨天、今天和明天，其余日期带星期', () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2027-01-04T16:00:00Z'))
  expect(['2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07'].map(dayName))
    .toEqual(['昨天', '今天', '明天', '1 月 7 日，周四'])
  expect(dayName('2026-12-20')).toBe('2026-12-20，周日')
})

it('排期提示以上海周一为界，本周只说星期，其他周带日期', () => {
  const now = Date.parse('2027-01-03T16:00:00Z')
  expect(planDay('2027-01-03', now)).toBe('1 月 3 日，周日')
  expect(planDay('2027-01-10', now)).toBe('周日')
  expect(planDay('2027-01-13', now)).toBe('1 月 13 日，周三')
})

it('每天和每周的上限以分钟计算', () => {
  expect(dayLimit).toBe(480)
  expect(weekLimit).toBe(2400)
})
