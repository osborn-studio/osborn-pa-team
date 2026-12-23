import type { ApiError } from '@ospa/contract'
import { buckets, quadrants, shanghai } from './dates'

export type Comparison = {
  current: NonNullable<ApiError['error']['current']>
  mine: Record<string, unknown>
  labels: Map<string, string>
  deleting: boolean
  cancel: () => void
  reload: () => void
  overwrite: () => void
}

const names: Record<string, string> = {
  title: '标题', note: '备注', status: '状态', ownerId: '负责人', assigneeId: '任务负责人',
  period: '周期', parentId: '上级', keyResultId: '关键结果', projectId: '项目', goalId: '目标', taskId: '任务',
  start: '开始时间', end: '结束时间', visibility: '可见范围', bucket: '计划时间', dueDate: '截止日期',
  metric: '衡量方式', startValue: '起始值', targetValue: '目标值', currentValue: '当前值', unit: '单位',
  confidence: '信心', outcome: '预期成果', lifecycle: '项目状态', attention: '关注程度', importance: '重要性',
  urgency: '紧急性', importanceReason: '重要原因', urgencyReason: '紧急原因', pinReason: '置顶理由',
  nextReview: '下次复盘', reviewCadenceDays: '复盘间隔（天）', pinnedQuadrant: '指定象限',
  pinnedTier: '指定优先级', memberIds: '参与人', stakeholders: '相关人',
}
const values: Record<string, string> = {
  ...buckets, ...quadrants, private: '仅自己可见', managers: '上级可见', org: '全公司可见', project: '项目可见',
  active: '进行中', done: '已完成', doing: '进行中', planned: '已安排', todo: '待办', cancelled: '已取消',
  open: '未完成', dropped: '已放弃', number: '数值', tasks: '按任务', at_risk: '有风险', on_track: '进展正常',
  off_track: '进度落后', not_started: '未开始', watch: '关注', parked: '搁置', archived: '已归档',
  supportive: '支持', neutral: '中立', blocked: '阻碍',
}

function display(key: string, value: unknown): string {
  if (value == null || value === '') return '无'
  if (Array.isArray(value)) return value.map(v => display(key, v)).join('、') || '无'
  if (typeof value === 'object') {
    const v = value as Record<string, unknown>
    if ('label' in v) return [v.label, v.influence, v.sentiment, v.nextTouchpoint].map(x => display('', x)).join(' · ')
    return String(v.name ?? v.title)
  }
  if (key === 'start' || key === 'end') return shanghai(String(value)).replace('T', ' ')
  if (['note', 'title', 'outcome', 'unit'].includes(key)) return String(value)
  return Object.hasOwn(values, String(value)) ? values[String(value)]! : String(value)
}

export function Conflict({ current, mine, labels, deleting, reload, overwrite }: Comparison) {
  const fields = deleting ? ['title', 'note', 'status', 'start', 'end'].filter(k => k in current)
    : Object.keys(mine).filter(k => k !== 'version' && mine[k] !== undefined)
  const latest = current as Record<string, unknown>
  return <>
    <p>「{current.title}」已有更新。请核对后再选择要保留的内容。</p>
    <div className="compare">
      <b>最新内容</b><b>你的修改</b>
      {fields.map(key => <div key={key}>
        <strong>{names[key] ?? key}</strong>
        <span>{display(key, latest[key.replace(/Id(s?)$/, '$1')])}</span>
        <span>{deleting ? '删除' : key.endsWith('Id') && labels.has(String(mine[key]))
          ? labels.get(String(mine[key])) : display(key, mine[key])}</span>
      </div>)}
    </div>
    <div className="actions">
      <button type="button" className="btn" onClick={reload}>采用最新内容</button>
      <button type="button" className="btn primary" onClick={overwrite}>{deleting ? '仍然删除' : '保留我的修改'}</button>
    </div>
  </>
}
