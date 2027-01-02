import type { ApiError } from '@ospa/contract'
import { buckets, monthDay, quadrants, shanghai, time, today, weekday } from './dates'

export type Comparison = {
  current: NonNullable<ApiError['error']['current']>
  mine: Record<string, unknown>
  mineLabel?: string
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
  active: '进行中', done: '已完成', doing: '进行中', planned: '已安排', todo: '未开始', cancelled: '已取消',
  open: '未完成', dropped: '已放弃', number: '数字', tasks: '按任务自动计算', at_risk: '有风险', on_track: '进展正常',
  off_track: '已偏离', not_started: '未开始', watch: '持续关注', parked: '暂缓', archived: '已归档',
  supportive: '支持', neutral: '中立', blocked: '有阻力',
}

// 写入用编号，读取用对象。比较原值，避免同名的人或同名的任务被当成同一项。
function same(key: string, latest: unknown, mine: unknown) {
  if (key.endsWith('Id') && latest && typeof latest === 'object' && 'id' in latest) {
    return mine === latest.id || ('ref' in latest && mine === latest.ref)
  }
  if (key === 'memberIds' && Array.isArray(latest) && Array.isArray(mine)) {
    const ids = new Set(mine)
    return latest.length === ids.size && latest.every(person => ids.has(person.id))
  }
  if (key === 'stakeholders') {
    const fields = ['id', 'label', 'influence', 'sentiment', 'nextTouchpoint']
    return JSON.stringify(latest, fields) === JSON.stringify(mine, fields)
  }
  if (key === 'start' || key === 'end') return Date.parse(String(latest)) === Date.parse(String(mine))
  return latest === (key === 'title' ? String(mine).trim() : mine)
}

function latest(current: Comparison['current'], key: string) {
  return (current as Record<string, unknown>)[key.replace(/Id(s?)$/, '$1')]
}

export function changedFields(current: Comparison['current'], mine: Comparison['mine']) {
  return Object.keys(mine).filter(key =>
    key !== 'version' && mine[key] !== undefined && !same(key, latest(current, key), mine[key]))
}

function fullDate(date: string) {
  const year = date.slice(0, 4)
  return (year === today().slice(0, 4) ? '' : year + ' 年 ') + monthDay(date) + '，' + weekday(date)
}

function display(key: string, value: unknown, labels: Map<string, string>): string {
  if (value == null || value === '') return '未填写'
  if (Array.isArray(value)) return value.map(v => display(key, v, labels)).join('、') || '没有记录'
  if (typeof value === 'object') {
    const v = value as Record<string, unknown>
    if ('label' in v) {
      const sentiment = display('sentiment', v.sentiment, labels)
      return [v.label, v.influence, sentiment, display('nextTouchpoint', v.nextTouchpoint, labels)].join(' · ')
    }
    return String(v.name ?? v.title)
  }
  if (/Ids?$/.test(key)) return labels.get(String(value)) ?? '没有读到名称'
  if (key === 'start' || key === 'end') {
    const local = shanghai(String(value))
    return fullDate(local.slice(0, 10)) + ' ' + time(local.slice(11))
  }
  if (key === 'dueDate' || key === 'nextReview' || key === 'nextTouchpoint') return fullDate(String(value))
  if (key === 'metric' && value === 'done') return '是否完成'
  if (key === 'attention' && value === 'active') return '重点推进'
  if (['note', 'title', 'outcome', 'unit', 'importanceReason', 'urgencyReason', 'pinReason'].includes(key)) return String(value)
  return Object.hasOwn(values, String(value)) ? values[String(value)]! : String(value)
}

export function Conflict({ current, mine, mineLabel = '之后', labels, deleting, reload, overwrite, cancel }: Comparison) {
  if (!current.canEdit) return <>
    <p>你已没有权限修改这条记录。</p>
    <button type="button" className="btn" onClick={reload}>保留最新的</button>
  </>
  const fields = deleting
    ? ['title', 'note', 'status', 'start', 'end'].filter(key => latest(current, key))
    : changedFields(current, mine)
  const changed = fields.length > 0
  return <>
    {changed ? <>
      <p>这条记录已有更新。{deleting ? '删除后不会保留最新版本，也不能撤回。' : '未选中的版本不会保留。'}</p>
      <table className="chg" aria-label="版本差异">
        <thead><tr><th scope="col">字段</th><th scope="col">现在</th><th scope="col">{mineLabel}</th></tr></thead>
        <tbody>{fields.map(key => <tr key={key}>
          <th scope="row">{names[key]}</th>
          <td>{display(key, latest(current, key), labels)}</td>
          <td>{deleting ? '删除' : display(key, mine[key], labels)}</td>
        </tr>)}</tbody>
      </table>
    </> : <p>你的修改和最新版本没有差异。</p>}
    <div className="actions">
      {changed && <button type="button" className="btn" onClick={reload}>保留最新的</button>}
      <button type="button" className={deleting ? 'btn danger' : 'btn primary'} onClick={overwrite}>
        {deleting ? '仍然删除' : changed ? '保留我的' : '保存'}
      </button>
      <button type="button" className="btn" onClick={cancel}>{deleting ? '先不删除' : '先不保存'}</button>
    </div>
  </>
}
