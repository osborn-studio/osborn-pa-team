import { DateOnly, Instant, type ApiError } from '@ospa/contract'

export class CliError extends Error {
  constructor(message: string, readonly code = 1, readonly api?: ApiError) {
    super(message)
  }
}

export function usage(message: string): never {
  throw new CliError(message, 2)
}

export function serverUrl(value: string) {
  const url = URL.parse(value)
  if (!url || !/^https?:\/\/[^/?#@\\\s]+\/?$/i.test(value) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash ||
      (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
    usage('请提供团队确认的 HTTPS 服务地址，不要包含路径、参数或登录信息。仅本机回环地址允许 HTTP。')
  }
  return url.origin
}

export function today() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date())
}

export function addDays(date: string, days: number) {
  if (!DateOnly.safeParse(date).success) usage('日期格式应为 YYYY-MM-DD')
  return new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10)
}

export function week() {
  const date = today()
  const from = addDays(date, 1 - (new Date(date).getUTCDay() || 7))
  return { from, to: addDays(from, 6) }
}

export function instant(value: string) {
  const iso = /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d$/.test(value) ? value.replace(' ', 'T') + ':00+08:00' : value
  if (!Instant.safeParse(iso).success) usage('时间格式应为 YYYY-MM-DD HH:mm（上海时间）或带时区的 ISO 时间')
  return iso
}
