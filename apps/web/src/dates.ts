import type { Bucket, Quadrant } from '@ospa/contract'

export const buckets: Record<Bucket, string> = {
  inbox: '收件箱', today: '今天', tomorrow: '明天', this_week: '本周', next_week: '下周',
  this_month: '本月', next_month: '下月', this_year: '今年', lifetime: '长期',
}
export const quadrants: Record<Quadrant, string> = {
  important_urgent: '重要且紧急', important_not_urgent: '重要不紧急',
  not_important_urgent: '紧急不重要', not_important_not_urgent: '不重要不紧急',
}

// Shanghai has no daylight saving transitions in the planning period.
export function shanghai(instant: string | number) {
  return new Date(new Date(instant).getTime() + 8 * 3_600_000).toISOString().slice(0, 16)
}
export const today = () => shanghai(Date.now()).slice(0, 10)
export const timeValue = (instant: string | number) => shanghai(instant).slice(11)

// 表单值保留 HH:mm，显示时只去掉小时的首个零。
export function time(value: string | number) {
  const clock = typeof value === 'string' && /^\d\d:\d\d$/.test(value) ? value : timeValue(value)
  return clock.replace(/^0/, '')
}
export const range = (start: string | number, end: string | number) => time(start) + '–' + time(end)
export const addDays = (date: string, n: number) => new Date(Date.parse(date) + n * 86_400_000).toISOString().slice(0, 10)
export const monday = (date: string) => addDays(date, -((new Date(date).getUTCDay() + 6) % 7))
export const period = (date: string) => date.slice(0, 4) + 'Q' + Math.ceil(Number(date.slice(5, 7)) / 3)
export const weekday = (date: string) => '周' + '日一二三四五六'[new Date(date).getUTCDay()]

export function monthDay(date: string) {
  return Number(date.slice(5, 7)) + ' 月 ' + Number(date.slice(8, 10)) + ' 日'
}

export function planDay(date: string, now = Date.now()) {
  return (monday(date) === monday(shanghai(now).slice(0, 10)) ? '' : monthDay(date) + '，') + weekday(date)
}

function relativeDay(date: string, now: string) {
  if (date === now) return '今天'
  if (date === addDays(now, -1)) return '昨天'
  if (date === addDays(now, 1)) return '明天'
}

export function calendarDate(date: string, now: string) {
  return date.slice(0, 4) === now.slice(0, 4) ? monthDay(date) : date
}

export function dayName(date: string) {
  const now = today()
  return relativeDay(date, now) ?? calendarDate(date, now) + '，' + weekday(date)
}

export function dateLabel(date: string | null) {
  if (!date) return '未定'
  const now = today()
  const relative = relativeDay(date, now)
  if (relative) return relative
  if (monday(date) === monday(now)) return weekday(date)
  return (date.slice(0, 4) === now.slice(0, 4) ? '' : date.slice(0, 4) + ' 年 ') + monthDay(date)
}

export function hours(minutes: number) {
  return minutes >= 60 && minutes % 15 === 0 ? minutes / 60 + ' 小时' : duration(minutes)
}

export function duration(minutes: number) {
  const rest = Math.round(minutes % 60)
  return [minutes >= 60 && Math.floor(minutes / 60) + ' 小时', (rest || minutes < 60) && rest + ' 分钟'].filter(Boolean).join(' ')
}
