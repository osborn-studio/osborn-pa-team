import type {
  Block, BlockList, BlockWrite, Checkin, Goal, GoalDetail, GoalList, ImportCounts, ImportResult,
  KeyResult, Link, Me, MemberList, Objective, ObjectiveList, Project, ProjectList, Review,
  Role, SearchList, Task, TaskList, Team, Today,
} from '@ospa/contract'
import type { InstallResult } from './install.js'
import { formatMcpConfig, type McpConfig } from './mcp-config.js'

const label = {
  inbox: '收件箱', today: '今天', tomorrow: '明天', this_week: '本周', next_week: '下周',
  this_month: '本月', next_month: '下月', this_year: '今年', lifetime: '一生',
  open: '未完成', done: '已完成', cancelled: '已取消', todo: '待办', doing: '进行中',
  planned: '已安排', not_started: '未开始', active: '进行中', dropped: '已放弃',
  on_track: '正常', at_risk: '有风险', off_track: '偏离目标',
  private: '私人', managers: '上级可见', project: '项目可见', org: '全公司',
  app: '', feishu: '飞书', google: '谷歌', pending: '待同步', failed: '同步失败',
  off: '未连接', read: '只读', write: '双向同步', expired: '授权已失效',
}
const role = (value: Role) => value === 'manager' ? '负责人' : '成员'
const percent = (n: number | null) => n === null ? '—' : Math.round(n * 100) + '%'
const link = (item: Link) => item.ref + ' ' + item.title
const clock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short',
})
const time = (iso: string) => clock.format(new Date(iso))
const lines = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join('\n')

const graphemes = new Intl.Segmenter('zh')
function width(text: string) {
  let size = 0
  for (const { segment } of graphemes.segment(text)) {
    size += /[\p{Script=Han}\p{Emoji_Presentation}\u3000-\u30ff\uac00-\ud7a3\uff01-\uff60]/u.test(segment) ? 2 : 1
  }
  return size
}

function table(headers: string[], rows: (string | number | null)[][]) {
  if (!rows.length) return '暂无记录'
  const cells = [headers, ...rows].map(row => row.map(c => String(c ?? '—').replace(/\p{Cc}/gu, ' ')))
  const widths = headers.map((_, i) => Math.max(...cells.map(row => width(row[i]!))))
  return cells.map(row => row.map((c, i) => c + ' '.repeat(widths[i]! - width(c))).join('  ').trimEnd()).join('\n')
}

function goals(items: (Goal | GoalDetail)[]) {
  return table(['编号', '目标', '负责人', '周期', '状态', '优先级', '截止日期'],
    items.map(g => [g.ref, g.title, g.owner.name, label[g.bucket], label[g.status], g.tier, g.dueDate]))
}

function tasks(items: Task[]) {
  return table(['编号', '任务', '负责人', '状态', '截止日期', '子任务'],
    items.map(t => [t.ref, t.title, t.assignee.name, label[t.status], t.dueDate, `${t.subtasks.done}/${t.subtasks.total}`]))
}

function projects(items: Project[]) {
  return table(['编号', '项目', '负责人', '状态', '优先级', '评分', '截止日期', '下次复盘'],
    items.map(p => [p.ref, p.title, p.owner.name, label[p.lifecycle], p.tier, p.score, p.dueDate, p.nextReview]))
}

function blocks(items: Block[]) {
  return table(['开始', '结束', '姓名', '日程', '来源', '状态', '编号'], items.map(b => {
    let start = time(b.start), end = time(b.end)
    if (b.allDay) {
      const date = start.slice(0, 10)
      // All-day end times are exclusive.
      const last = clock.format(Date.parse(b.end) - 1).slice(0, 10)
      start = date + ' 全天'
      end = last === date ? '' : last
    }
    if (b.busyOnly) return [start, end, b.owner.name, '忙碌', '', null, b.id]
    const status = b.sync === 'pending' || b.sync === 'failed' ? b.sync : b.status
    const title = b.title ?? (b.source === 'google' ? '谷歌日历' : '未命名')
    return [start, end, b.owner.name, title, label[b.source], label[status], b.id]
  }))
}

function objectives(items: (Objective | KeyResult)[]) {
  return table(['编号', '目标及关键结果', '负责人', '进度', '周期或数值', '状态'],
    items.flatMap(item => 'keyResults' in item ? [item, ...item.keyResults] : [item])
      .map(o => [o.ref, ('metric' in o ? '  ' : '') + o.title, o.owner.name, percent(o.progress),
        'period' in o ? o.period : o.metric === 'tasks' ? `${o.tasks.done}/${o.tasks.total}` : `${o.currentValue}/${o.targetValue}${o.unit}`,
        'status' in o ? label[o.status] : label[o.confidence]]))
}

function details(item: GoalDetail | Task) {
  const links = [item.parent, item.project, item.keyResult, 'goal' in item && item.goal]
  return lines('children' in item ? goals([item]) : tasks([item]), label[item.visibility],
    links.flatMap(l => l ? [link(l)] : []).join('  '), item.note,
    'children' in item && !!item.children.length && goals(item.children),
    'children' in item && !!item.tasks.length && tasks(item.tasks),
    'children' in item && !!item.blocks.length && blocks(item.blocks))
}

function counts(c: ImportCounts) {
  return `新增 ${c.created}，更新 ${c.updated}，未变 ${c.unchanged}，跳过 ${c.skipped}`
}

function render(command: string, data: unknown): string {
  switch (command) {
    case 'mcp config': return formatMcpConfig(data as McpConfig)
    case 'install': {
      const r = data as InstallResult
      return lines('ospa 已安装到 ' + r.binDir, r.skills.length > 0 && '已安装使用说明  ' + r.skills.join('、'),
        ...r.warnings, r.path, r.nextStep ?? '')
    }
    case 'login':
    case 'me':
    case 'whoami': {
      const me = data as Me
      const { status, lastSyncAt, failing } = me.calendar
      const active = status === 'read' || status === 'write'
      return lines(`${me.name}  ${me.orgName}  ${role(me.role)}`,
        me.app !== null && '当前使用对接应用身份，不能代表个人操作',
        me.canSeeMe.length > 0 && '可查看非私人内容的负责人  ' + me.canSeeMe.map(m => m.name).join('、'),
        '飞书日历  ' + label[status],
        active && (lastSyncAt ? '上次同步 ' + time(lastSyncAt) : '正在进行第一次同步'),
        active && failing && '上次同步没有成功，系统会自动重试。')
    }
    case 'sync': return '已开始同步'
    case 'logout': return '已退出登录'
    case 'members':
      return table(['姓名', '角色', '状态', '编号'],
        (data as MemberList).items.map(m => [m.name, role(m.role), m.active ? '启用' : '停用', m.id]))
    case 'today': {
      const d = data as Today
      return lines(d.date, d.focus ? '重点  ' + link(d.focus) : '暂无重点',
        '日程', blocks(d.blocks), '到期任务', tasks(d.dueTasks), '目标', goals(d.goals),
        '待复盘', projects(d.reviews), '空闲时间',
        d.freeSlots.map(s => time(s.start).slice(-5) + '–' + time(s.end).slice(-5)).join('  ') || '暂无空闲时间')
    }
    case 'team': {
      const t = data as Team
      return lines(`${t.from} 至 ${t.to}  ${t.period}`,
        table(['姓名', 'OKR', '有风险', '未更新', '目标待办/完成', '任务待办/完成', '逾期', '到期', '计划分钟', '忙碌分钟'],
          t.members.map(r => [r.member.name, percent(r.okr.progress), r.okr.atRisk, r.okr.stale,
            `${r.goals.open}/${r.goals.done}`, `${r.tasks.open}/${r.tasks.done}`, r.tasks.overdue, r.tasks.due,
            r.plannedMinutes, r.busyMinutes])))
    }
    case 'search': return table(['编号', '标题'], (data as SearchList).items.map(i => [i.ref, i.title]))
    case 'goal list': return goals((data as GoalList).items)
    case 'task list': return tasks((data as TaskList).items)
    case 'project list': return projects((data as ProjectList).items)
    case 'goal show':
    case 'task show': return details(data as GoalDetail | Task)
    case 'project show': {
      const p = data as Project
      return lines(projects([p]), label[p.visibility], p.outcome, p.members.length > 0 &&
        '参与人  ' + p.members.map(m => m.name).join('、'), p.importanceReason ?? '', p.urgencyReason ?? '')
    }
    case 'review add': {
      const r = data as Review
      return lines(r.conclusion, r.nextReview ? '下次复盘  ' + r.nextReview : '')
    }
    case 'okr': return objectives((data as ObjectiveList).items)
    case 'okr add':
    case 'kr add': return objectives([data as Objective | KeyResult])
    case 'kr update': {
      const c = data as Checkin
      return lines(`${c.person.name}  ${c.value ?? '—'}  ${label[c.confidence]}`, c.note)
    }
    case 'cal':
    case 'block list': return blocks((data as BlockList).items)
    case 'schedule':
    case 'block edit': {
      const b = data as BlockWrite
      return lines(blocks([b]), b.overlaps.length > 0 && '与以下日程重叠\n' + blocks(b.overlaps))
    }
    case 'import personal': {
      const r = data as ImportResult | { goals: number, events: number }
      if (!('skipped' in r)) return `目标 ${r.goals} 条，日程 ${r.events} 条`
      return lines('目标  ' + counts(r.goals), '日程  ' + counts(r.events),
        r.skipped.map(s => `${s.sourceId}  ${s.reason}`).join('\n'))
    }
    default:
      if (command.endsWith(' rm')) return '已删除'
      if (command.startsWith('goal ')) return goals([data as Goal])
      if (command.startsWith('task ')) return tasks([data as Task])
      return projects([data as Project])
  }
}

export function format(command: string, data: unknown): string {
  const cursor = (data as { nextCursor?: string } | undefined)?.nextCursor
  return lines(render(command, data), cursor && '下一页请加 --cursor ' + cursor)
    .replace(/\p{Cc}/gu, c => c === '\n' ? c : ' ')
}
