import { useState } from 'react'
import type { TeamRow } from '@ospa/contract'
import { useLoad } from './api'
import { Calendar } from './Calendar'
import { addDays, duration, monday, period, today } from './dates'
import { Okr } from './Okr'
import { Empty, Load, Segments, Status, useMe } from './ui'
import { Goals, Tasks } from './Work'
import { TaskButton } from './WorkForm'

function attention(row: TeamRow) {
  return Number(row.tasks.overdue + row.okr.atRisk + row.okr.stale > 0)
}

function Colleague({ row }: { row: TeamRow }) {
  const me = useMe()
  const { member, tasks, okr } = row
  return <>
    <header>
      <button className="btn" onClick={() => { location.hash = 'team' }}>返回团队</button>
      <h1>{member.name}</h1>
      <p>{tasks.overdue} 项逾期，{okr.atRisk} 项关键结果有风险，{okr.stale} 项两周没更新</p>
      {me.role === 'manager' && member.id !== me.id && <div className="end">
        <TaskButton assignee={member} label="指派任务" />
      </div>}
    </header>
    <div className="two detail">
      <Calendar user={member.id} />
      <div className="stack">
        <Tasks assignee={member.id} />
        <Goals owner={member.id} />
        <Okr owner={member.id} />
      </div>
    </div>
  </>
}

function Summary({ rows, range }: { rows: TeamRow[], range: string }) {
  const progress = rows.map(r => r.okr.progress).filter(n => n !== null)
  const overdue = rows.reduce((n, r) => n + r.tasks.overdue, 0)
  return <div className="sum">
    <span><b>{progress.length ? Math.round(progress.reduce((a, b) => a + b, 0) / progress.length * 100) + '%' : '没有记录'}</b>成员平均 OKR 进度</span>
    <span><b>{rows.reduce((n, r) => n + r.tasks.done, 0)}</b>{range}完成的任务</span>
    <Status kind={overdue ? 'bad' : 'good'}><b>{overdue}</b>逾期任务</Status>
    <span><b>{rows.reduce((n, r) => n + r.okr.stale, 0)}</b>项关键结果两周没更新</span>
  </div>
}

export function Team({ id }: { id?: string }) {
  const [range, setRange] = useState('本周')
  const date = today()
  const from = range === '本月' ? date.slice(0, 8) + '01' : range === '本周' ? monday(date) : date
  const to = range === '本月' ? addDays(addDays(from, 32).slice(0, 8) + '01', -1)
    : range === '本周' ? addDays(from, 6) : date
  const team = useLoad('GET /api/team', { query: { from, to, period: period(date) } })
  const rows = team.data?.members.slice().sort((a, b) =>
    attention(b) - attention(a) || a.member.name.localeCompare(b.member.name, 'zh-CN'))
  const row = rows?.find(r => r.member.id === id)
  if (id) return <>
    <Load state={team} what="团队数据" />
    {row ? <Colleague key={id} row={row} /> : rows && <p>找不到这位同事，请<a href="#team">返回团队</a>重新选择。</p>}
  </>
  return <section id="team">
    <header><h1>团队</h1><p>需要关注的排在前面</p>
      <div className="end"><Segments options={['今天', '本周', '本月']} value={range} onChange={setRange} /></div>
    </header>
    <Load state={team} what="团队数据" />
    {rows && (rows.length === 0 ? <Empty>还没有在用的成员。请联系公司负责人确认成员状态。</Empty> : <>
      <Summary rows={rows} range={range} />
      <div className="panel scroll"><table>
        <thead><tr><th>成员</th><th>OKR</th><th>有风险</th><th>任务</th><th>{range}完成</th><th>{range}安排</th></tr></thead>
        <tbody>{rows.map(({ member, okr, tasks, busyMinutes, plannedMinutes }) => {
          const pct = okr.progress === null ? null : Math.round(okr.progress * 100) + '%'
          return <tr key={member.id} data-m={member.id} onClick={() => { location.hash = 'team/' + member.id }}>
            <td><button className="who">{member.name}</button></td>
            <td data-l="OKR"><span className="progress">
              {pct && <span className={okr.atRisk ? 'bar risk' : 'bar'}><i style={{ width: pct }} /></span>}
              {pct ?? '暂无'}</span>
              {okr.stale > 0 && <div><Status kind="note">{okr.stale} 项两周没更新</Status></div>}</td>
            <td data-l="风险">{okr.atRisk ? <Status kind="bad">{okr.atRisk} 项有风险</Status> : '无'}</td>
            <td data-l="任务" className="task-summary">
              <span>{tasks.open} 项进行中，</span><wbr />
              {tasks.overdue ? <Status kind="bad">{tasks.overdue} 逾期</Status> : <span>无逾期</span>}
            </td>
            <td data-l={range + '完成'}>{tasks.done} 项</td>
            <td data-l={range + '安排'}>{duration(plannedMinutes)} <span className="meta">/ 忙 {duration(busyMinutes)}</span></td>
          </tr>
        })}</tbody>
      </table></div>
      <p className="meta">私人安排只计入忙碌时长，不显示内容，也不计入任务和目标数量。</p>
    </>)}
  </section>
}
