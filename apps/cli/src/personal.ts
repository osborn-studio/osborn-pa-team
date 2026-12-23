import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'
import { Bucket, DateOnly, ImportPersonal, PersonalEvent, PersonalGoal, type ImportResult } from '@ospa/contract'
import { addDays, CliError, serverUrl, today } from './common.js'

const statuses = ['todo', 'in_progress', 'done', 'blocked', 'deferred', 'cancelled']

async function readToken() {
  const token = process.env.OSPA_PERSONAL_TOKEN?.trim()
  if (token) return token
  if (!process.stdin.isTTY) throw new CliError('请设置 OSPA_PERSONAL_TOKEN 或在终端输入个人版令牌', 4)
  const silent = new Writable({ write(_chunk, _encoding, done) { done() } })
  const input = createInterface({ input: process.stdin, output: silent, terminal: true, historySize: 0 })
  process.stderr.write('请输入个人版令牌（输入时不显示） ')
  try {
    for await (const line of input) {
      if (line.trim()) return line.trim()
      break
    }
    throw new CliError('未输入个人版令牌', 4)
  } finally {
    input.close()
    process.stderr.write('\n')
  }
}

function shiftYear(day: string, offset: number) {
  const year = Number(day.slice(0, 4)) + offset
  return day.endsWith('-02-29') ? `${year}-02-28` : year + day.slice(4)
}

export async function importPersonal(
  options: { from?: string, to?: string, fromServer?: string, dryRun?: boolean, visibility?: string },
  send: (body: ImportPersonal) => Promise<ImportResult>,
  protect: (secret: string) => void,
  log: (message: string) => void,
) {
  const origin = serverUrl(options.fromServer ?? 'https://www.osbornpa.com')
  const day = today()
  const from = options.from ?? shiftYear(day, -1)
  const to = options.to ?? shiftYear(day, 1)
  if (!DateOnly.safeParse(from).success || !DateOnly.safeParse(to).success || from > to) {
    throw new CliError('请检查 --from 和 --to，日期格式为 YYYY-MM-DD，结束日期不能早于开始日期', 2)
  }
  const visibility = ImportPersonal.shape.visibility.safeParse(options.visibility ?? 'private')
  if (!visibility.success) throw new CliError('--visibility 只能是 private 或 managers', 2)
  const token = await readToken()
  protect(token)
  let truncated = false

  async function read(kind: 'goals' | 'events', args: object) {
    const tool = kind === 'goals' ? 'pa.goals.list' : 'pa.schedule.list'
    const response = await fetch(`${origin}/api/agent/v1/${tool}`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    }).catch(() => { throw new CliError('无法连接个人版服务器') })
    if (!response.ok) throw new CliError(`个人版读取失败（HTTP ${response.status}）`, response.status === 401 ? 4 : 1)
    const data = await response.json().catch(() => null) as Record<string, unknown> | null
    const rows = data?.[kind]
    if (!Array.isArray(rows)) throw new CliError('个人版返回的数据格式有误')
    if (JSON.stringify(rows).includes(JSON.stringify(token).slice(1, -1))) {
      throw new CliError('个人版返回的数据中含有令牌，已停止导入')
    }
    if (data?.truncated === true) truncated = true
    return { rows, more: data?.has_more === true }
  }

  const goals: ImportPersonal['goals'] = []
  const events: ImportPersonal['events'] = []
  function collect(kind: 'goals' | 'events', rows: unknown[]) {
    const schema = kind === 'goals' ? PersonalGoal : PersonalEvent
    const target = kind === 'goals' ? goals : events
    for (const row of rows) {
      // Send malformed rows with an ID too, so the importer can report each skipped record.
      const parsed = ImportPersonal.shape[kind].element.safeParse(schema.safeParse(row).data ?? row)
      if (!parsed.success) throw new CliError('个人版返回的记录缺少有效编号')
      target.push(parsed.data)
    }
  }
  for (const horizon of Bucket.options) {
    for (const status of statuses) {
      const page = await read('goals', { horizon, status, include_done: true, include_archived: true, limit: 200 })
      if (page.more || page.rows.length > 200) {
        throw new CliError(`目标 ${horizon} / ${status} 超过 200 条，个人版无法完整返回，已停止导入`)
      }
      collect('goals', page.rows)
    }
  }

  async function readEvents(start: string, end: string): Promise<void> {
    const page = await read('events', { from: start, to: end })
    if (!page.more) return collect('events', page.rows)
    if (start === end) throw new CliError(`${start} 的日程超过个人版单日上限，已停止导入`)
    const middle = addDays(start, Math.floor((Date.parse(end) - Date.parse(start)) / (2 * 86_400_000)))
    await readEvents(start, middle)
    await readEvents(addDays(middle, 1), end)
  }
  for (let start = from; ; start = addDays(start, 92)) {
    const end = Date.parse(to) - Date.parse(start) <= 91 * 86_400_000 ? to : addDays(start, 91)
    await readEvents(start, end)
    if (end === to) break
  }
  if (options.dryRun) return { goals: goals.length, events: events.length }
  if (truncated) log('个人版服务器已截短部分文字，导入的内容可能不完整。')

  const empty = { created: 0, updated: 0, unchanged: 0, skipped: 0 }
  const result: ImportResult = { goals: { ...empty }, events: { ...empty }, skipped: [] }
  while (goals.length || events.length) {
    // Events may reference a goal from the last batch.
    const batch = goals.splice(0, 500)
    const part = await send({ goals: batch, events: goals.length ? [] : events.splice(0, 500), visibility: visibility.data })
    for (const kind of ['goals', 'events'] as const) {
      for (const key of ['created', 'updated', 'unchanged', 'skipped'] as const) {
        result[kind][key] += part[kind][key]
      }
    }
    result.skipped.push(...part.skipped)
  }
  return result
}
