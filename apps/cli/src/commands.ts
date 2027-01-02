import { endpoints, Uuid, type ApiError, type Block, type BlockList, type GoalDetail, type Member, type MemberList } from '@ospa/contract'
import { Client, hasLogin, invalid } from './api.js'
import type { Args } from './args.js'
import { CliError, instant, today, usage, week } from './common.js'
import { install } from './install.js'
import { mcpConfig } from './mcp-config.js'
import { importPersonal } from './personal.js'

function match(members: Member[], name: string) {
  const found = members.filter(m => m.name === name || m.id === name)
  if (!found.length) usage('找不到成员 ' + name)
  if (found.length > 1) {
    const choices = found.map(m => `${m.name}  ${m.id}`).join('\n')
    usage('成员重名，请改用 UUID\n' + choices)
  }
  return found[0]!.id
}

async function loadMembers(api: Client) {
  const members: Member[] = []
  let cursor: string | null = null
  do {
    const page: MemberList = await api.call('GET /api/members', { limit: 200, cursor: cursor ?? undefined })
    members.push(...page.items)
    cursor = page.nextCursor
  } while (cursor)
  return members
}

function number(text: string, key: string) {
  if (!text.trim() || !Number.isFinite(Number(text))) usage(`--${key} 需要数字`)
  return Number(text)
}

const numeric = ['importance', 'urgency', 'reviewCadenceDays', 'startValue', 'targetValue', 'currentValue', 'value']
const aliases: Record<string, string> = { kr: 'keyResult', next: 'nextReview', members: 'memberIds' }

async function parameters(api: Client, args: Args) {
  const { fields, group, command } = args
  const writing = command.endsWith(' add') || command.endsWith(' edit')
  let members: Member[] | undefined
  async function person(name: string) {
    if (Uuid.safeParse(name).success || (name === 'all' && !writing)) return name
    members ??= await loadMembers(api)
    return match(members, name)
  }

  const data: Record<string, unknown> = {}
  for (const [flag, text] of Object.entries(fields)) {
    if (text === undefined) continue
    let key = aliases[flag] ?? flag.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())
    if (key === 'user' && !['today', 'cal', 'block'].includes(group)) key = group === 'task' ? 'assignee' : 'owner'
    if (writing && key === 'due') key = 'dueDate'
    if (group === 'kr' && ['start', 'target', 'current'].includes(key)) key += 'Value'
    const isPerson = ['user', 'owner', 'assignee', 'creator'].includes(key)
    if (writing && (isPerson || ['parent', 'goal', 'task', 'project', 'keyResult'].includes(key))) key += 'Id'
    if (Object.hasOwn(data, key)) usage('请勿重复指定 ' + key)

    if (isPerson) data[key] = await person(text)
    else if (key === 'memberIds') {
      const ids = []
      for (const name of text ? text.split(',') : []) ids.push(await person(name.trim()))
      data[key] = ids
    } else if (key === 'stakeholders') {
      try { data[key] = JSON.parse(text) } catch { usage('--stakeholders 需要 JSON 数组') }
    } else if (!text && writing && !['note', 'outcome', 'title', 'unit'].includes(key)) data[key] = null
    else if (numeric.includes(key)) data[key] = number(text, flag)
    else if (key === 'start' || key === 'end') data[key] = instant(text)
    else data[key] = text
  }
  return data
}

function blockTimes(data: Record<string, unknown>, current?: Block) {
  if (data.end !== undefined && data.minutes !== undefined) usage('--end 和 --minutes 只能选一项')
  if (!current && (!data.start || !data.minutes)) usage('排期需要 --start 和 --minutes')
  if (data.minutes === undefined && (!data.start || data.end)) return
  const start = String(data.start ?? current?.start)
  const ms = data.minutes === undefined ? Date.parse(current!.end) - Date.parse(current!.start)
    : number(String(data.minutes), 'minutes') * 60_000
  if (ms <= 0 || ms > 86_400_000) usage('日程时长需大于 0 且不超过 1440 分钟')
  data.end = new Date(Date.parse(start) + ms).toISOString()
  delete data.minutes
}

async function getBlock(api: Client, id: string, date?: string) {
  if (date === undefined) {
    try {
      const block = await api.call('GET /api/blocks/:id', {}, id)
      if (!block.busyOnly) return block
    } catch (err) {
      if (!(err instanceof CliError && err.api?.error.code === 'not_found')) throw err
    }
  } else {
    let cursor: string | null = null
    do {
      const page: BlockList = await api.call('GET /api/blocks', {
        from: date, to: date, cursor: cursor ?? undefined, limit: 200,
      })
      const block = page.items.find(b => b.id === id.toLowerCase())
      if (block && !block.busyOnly) return block
      cursor = page.nextCursor
    } while (cursor)
  }
  throw new CliError('没有找到该日程，请用 --date 指定原日期')
}

type Current = NonNullable<ApiError['error']['current']>
async function conflict(api: Client, id: string, before: object, current: Current) {
  const page = await api.call('GET /api/activity', { record: id, limit: 1 }).catch(() => undefined)
  const latest = page?.items[0]
  const changed = latest?.changes.map(c => c.field) ?? []
  const skip = ['version', 'updatedAt', 'children', 'blocks', 'tasks', 'overlaps']
  const diff = Object.keys(current).filter(key => !skip.includes(key) &&
    JSON.stringify(Reflect.get(before, key)) !== JSON.stringify(Reflect.get(current, key)))
  const summary = latest ? `${latest.actor.name} 最近修改了 ${changed.join('、') || '这条记录'}` : '这条记录已被修改'
  const values = [...new Set([...changed, ...diff])].map(key => {
    const value = Reflect.get(current, key)
    return value === undefined || typeof value === 'object' || ['title', 'note', 'url'].includes(key)
      ? key : key + ' = ' + JSON.stringify(value)
  })
  return `${summary}。最新版本 ${current.version}  ${values.join('、')}`.trimEnd()
}

async function revise(api: Client, args: Args, data: Record<string, unknown>, log: (line: string) => void) {
  const { group, command, force } = args
  const id = args.id!
  const path = group === 'block' ? 'blocks' : group === 'goal' ? 'goals' : group === 'task' ? 'tasks' : 'projects'
  const patch = `PATCH /api/${path}/:id` as const
  const remove = command.endsWith(' rm')
  const date = args.fields.date
  delete data.date
  if (command.endsWith(' done')) data.status = 'done'
  if (command.endsWith(' start')) data.status = 'doing'
  if (command.endsWith(' reopen')) data.status = group === 'goal' ? 'open' : 'todo'
  if (!remove && !Object.keys(data).length) usage('请指定要修改的字段')
  if (path !== 'blocks' && !remove) {
    const check = endpoints[patch].body.safeParse({ ...data, version: 1 })
    if (!check.success) invalid(check.error.issues)
  }
  const original = path === 'blocks' ? await getBlock(api, id, date) : await api.call(`GET /api/${path}/:id`, {}, id)
  let before: Current | GoalDetail = original
  for (let attempt = 0; ; attempt++) {
    try {
      if (remove) return await api.call(`DELETE /api/${path}/:id`, { version: before.version }, id)
      const body = { ...data, version: before.version }
      if ('start' in before) blockTimes(body, before)
      return await api.call(patch, body, id)
    } catch (err) {
      const current = err instanceof CliError && err.code === 3 && err.api?.error.current
      if (!current) throw err
      log(await conflict(api, id, before, current))
      if (!force || attempt !== 0 || !current.version || current.id !== original.id) throw err
      before = current
    }
  }
}

export async function run(args: Args, log: (line: string) => void, protect: (secret: string) => void) {
  const { command, fields, id, requestId } = args
  if (command === 'install') return install(hasLogin())
  if (command === 'mcp config') return mcpConfig()
  const api = new Client(fields.server)
  switch (command) {
    case 'login': return api.login(log)
    case 'logout': return api.logout()
    case 'me':
    case 'whoami': return api.call('GET /api/me')
    case 'sync': return api.call('POST /api/calendar/sync')
    case 'import personal':
      if (!args.dryRun) api.requireLogin()
      return importPersonal({ ...fields, fromServer: fields['from-server'], dryRun: args.dryRun },
        body => api.call('POST /api/import/personal', body), protect, log)
    case 'team': {
      const range = args.week ? week() : { from: fields.from, to: fields.to }
      const team = await api.call('GET /api/team', { ...range, period: fields.period })
      if (!fields.user) return team
      const uid = match(team.members.map(row => row.member), fields.user)
      return { ...team, members: team.members.filter(row => row.member.id === uid) }
    }
  }
  const data = await parameters(api, args)
  switch (command) {
    case 'members': return api.call('GET /api/members', data)
    case 'search': return api.call('GET /api/search', data)
    case 'today': return api.call('GET /api/today', data)
    case 'cal':
    case 'block list': {
      const day = fields.date ?? today()
      delete data.date
      return api.call('GET /api/blocks', { from: day, to: day, ...data, ...args.week && week() })
    }
    case 'okr': return api.call('GET /api/objectives', data)
    case 'okr add': return api.call('POST /api/objectives', data, undefined, requestId)
    case 'kr add': return api.call('POST /api/objectives/:id/key-results', data, id, requestId)
    case 'kr update':
      if (!Object.keys(data).length) usage('请填写进度、信心或说明')
      return api.call('POST /api/key-results/:id/checkins', data, id, requestId)
    case 'review add': return api.call('POST /api/projects/:id/reviews', data, id, requestId)
    case 'goal list': return api.call('GET /api/goals', data)
    case 'goal show': return api.call('GET /api/goals/:id', {}, id)
    case 'goal add': return api.call('POST /api/goals', data, undefined, requestId)
    case 'task list': return api.call('GET /api/tasks', data)
    case 'task show': return api.call('GET /api/tasks/:id', {}, id)
    case 'task add': return api.call('POST /api/tasks', data, undefined, requestId)
    case 'project list': return api.call('GET /api/projects', data)
    case 'project show': return api.call('GET /api/projects/:id', {}, id)
    case 'project add': return api.call('POST /api/projects', data, undefined, requestId)
    case 'schedule': {
      blockTimes(data)
      let goal = /^G-/i.test(id!)
      if (Uuid.safeParse(id).success) {
        try {
          await api.call('GET /api/goals/:id', {}, id)
          goal = true
        } catch (err) {
          if (!(err instanceof CliError && err.api?.error.code === 'not_found')) throw err
        }
      }
      data[goal ? 'goalId' : 'taskId'] = id
      return api.call('POST /api/blocks', data, undefined, requestId)
    }
    default: return revise(api, args, data, log)
  }
}
