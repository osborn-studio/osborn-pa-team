import { parseArgs, type ParseArgsOptionsConfig } from 'node:util'
import { Id, Uuid } from '@ospa/contract'
import { usage } from './common.js'

const page = 'limit cursor'
const work = 'title note due project parent kr key-result visibility'
const goal = work + ' owner bucket importance urgency'
const task = work + ' goal assignee'
const project = 'title outcome owner members lifecycle attention visibility due importance urgency importance-reason urgency-reason next next-review review-cadence-days pinned-quadrant pinned-tier pin-reason stakeholders'
const filters = page + ' status user project kr key-result q'
const flags: Record<string, string> = {
  install: '', login: 'server', logout: '', me: '', whoami: '', members: page, search: page,
  mcp: '', 'mcp config': '',
  today: 'date user', cal: page + ' week date user', sync: '', team: 'week from to period',
  'goal list': filters + ' owner bucket',
  'goal add': goal, 'goal show': '', 'goal edit': goal + ' status force',
  'goal done': 'force', 'goal reopen': 'force', 'goal rm': 'force',
  'task list': filters + ' assignee creator goal parent due',
  'task add': task, 'task show': '', 'task edit': task + ' status force',
  'task start': 'force', 'task done': 'force', 'task reopen': 'force', 'task rm': 'force',
  'project list': page + ' user owner lifecycle',
  'project add': project, 'project show': '', 'project edit': project + ' force',
  'review add': 'conclusion next next-review',
  okr: page + ' period user owner status',
  'okr add': 'title note period owner parent visibility',
  'kr add': 'title owner metric start target current unit confidence due',
  'kr update': 'value confidence note',
  schedule: 'title start minutes visibility',
  'block list': page + ' date week from to user',
  'block edit': 'date title start end minutes status visibility task goal force',
  'block rm': 'date force',
  'import personal': 'from-server from to dry-run visibility',
}
const options: ParseArgsOptionsConfig = { 'request-id': { type: 'string' } }
for (const key of Object.values(flags).join(' ').split(/ +/)) {
  if (key) options[key] = { type: 'string' }
}
for (const key of ['force', 'json', 'dry-run', 'week', 'help']) options[key] = { type: 'boolean' }
options.help!.short = 'h'

const help = `用法  ospa <命令> [选项] [--json]
  install  安装或更新 ospa，并给本机的 AI 工具装上使用说明
  mcp  通过标准输入输出连接 MCP 服务
  mcp config  显示 AI 工具的 MCP 配置和接入命令
  login [--server URL] | logout | members | search 关键词
  me（或 whoami）  查看账号和飞书日历状态
  today [--user 姓名] | cal [--week | --date 日期] [--user 姓名]
  sync  立即同步飞书日历
  goal list | add 标题 | show 编号 | edit 编号 | done 编号 | reopen 编号 | rm 编号
  task list | add 标题 | show 编号 | edit 编号 | start 编号 | done 编号 | reopen 编号 | rm 编号
  project list | add 标题 | show 编号 | edit 编号
  review add P-1 --conclusion 结论 [--next 日期]
  okr [--period 2027Q1] [--user 姓名] | okr add 标题 --period 2027Q1
  kr add O-1 标题 --metric number --start 0 --target 100
  kr update K-1 [--value 35] [--confidence on_track] [--note 说明]
  schedule G-1 --start "2026-12-24 14:00" --minutes 60
  block list [--from 日期 --to 日期] | edit UUID [--date 原日期] | rm UUID [--date 原日期]
  team [姓名] [--week | --from 日期 --to 日期] [--period 2027Q1]
  import personal [--from-server URL] [--from 日期] [--to 日期] [--dry-run]
日期使用上海时间 YYYY-MM-DD。重名时可用 UUID，项目的 --members 用英文逗号分隔姓名。
新增类命令可加 --request-id UUID，超时后用同一个 UUID 重跑，不会重复创建。
修改或删除遇到冲突时，--force 可按最新版本重试一次。日程默认查找今天前 30 天至后 31 天。
OSPA_SERVER 和 OSPA_TOKEN 可覆盖登录配置。个人版令牌用 OSPA_PERSONAL_TOKEN 或在终端隐藏输入。
运行 ospa <命令> --help 查看可用选项。示例
  ospa goal add "完成预算" --bucket this_month
  ospa task add "整理报价" --goal G-1 --due 2026-12-30 --assignee 张三`

export function parse(args: string[]) {
  let parsed
  try {
    parsed = parseArgs({ args, options, allowPositionals: true, strict: true, tokens: true })
  } catch {
    usage('选项无效或缺少参数，请运行 ospa --help')
  }
  const { values, positionals, tokens } = parsed
  const group = positionals.shift() ?? ''
  const subcommand = ['goal', 'task', 'project', 'review', 'kr', 'block', 'import'].includes(group) ||
    (group === 'okr' && positionals[0] === 'add') || (group === 'mcp' && positionals[0] === 'config')
  const command = subcommand ? group + ' ' + (positionals.shift() ?? '') : group
  const allowed = Object.hasOwn(flags, command) ? flags[command]!.split(' ').filter(Boolean) : undefined
  if (values.help) {
    const extra = allowed?.length ? '\n\n' + command + ' 可用选项  --' + allowed.join('  --') : ''
    return { help: help + extra, json: !!values.json }
  }
  if (!allowed) usage('请指定有效的命令。\n' + help)
  const adding = command.endsWith(' add')
  if (adding || command === 'kr update' || command === 'schedule') allowed.push('request-id')
  let requestId: string | undefined
  const fields: Record<string, string | undefined> = {}
  const seen = new Set<string>()
  for (const t of tokens) {
    if (t.kind !== 'option') continue
    if (t.name !== 'json' && !allowed.includes(t.name)) usage(`${command} 不支持 --${t.name}`)
    if (seen.has(t.name)) usage(`请勿重复指定 --${t.name}`)
    seen.add(t.name)
    if (t.name === 'request-id') {
      if (!Uuid.safeParse(t.value).success) usage('--request-id 需要有效的 UUID')
      requestId = t.value
    } else if (t.value !== undefined) fields[t.name] = t.value
  }

  let id: string | undefined
  if (command === 'schedule' || ['kr', 'review'].includes(group) || / (edit|show|rm|done|start|reopen)$/.test(command)) {
    id = positionals.shift()
    const prefix = group === 'kr' && command === 'kr add' ? 'O' : group === 'review' ? 'P' :
      command === 'schedule' ? 'GT' : group[0]!.toUpperCase()
    if (!id || !Id.safeParse(id).success || (!Uuid.safeParse(id).success && !prefix.includes(id[0]!.toUpperCase()))) {
      usage('请提供正确的记录编号或 UUID')
    }
  }
  if (adding) {
    const key = command === 'review add' ? 'conclusion' : 'title'
    fields[key] ??= positionals.shift()
    if (!fields[key]?.trim()) usage(key === 'title' ? '请提供标题' : '请提供复盘结论')
  }
  if (command === 'team' && positionals.length) fields.user = positionals.shift()
  if (command === 'search') {
    fields.q = positionals.shift()
    if (!fields.q?.trim()) usage('请提供搜索关键词')
  }
  if (positionals.length) usage('多余的参数，请运行 ospa --help 查看用法')
  if (command !== 'import personal' && ((fields.from === undefined) !== (fields.to === undefined) ||
      [values.week, fields.date !== undefined, fields.from !== undefined].filter(Boolean).length > 1)) {
    usage('请单独使用 --week、--date 或成对的 --from 和 --to')
  }
  return { json: !!values.json, command, group, id, fields, requestId,
    force: !!values.force, dryRun: !!values['dry-run'], week: !!values.week }
}

export type Args = Extract<ReturnType<typeof parse>, { command: string }>
