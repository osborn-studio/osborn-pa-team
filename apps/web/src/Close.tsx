import { useLoad } from './api'
import { DayView } from './DayView'
import { ScheduleButton } from './Schedule'
import { GoalButton } from './WorkForm'

export function Close() {
  const state = useLoad('GET /api/today', undefined, { poll: true })
  return <DayView state={state} title="结束今天" action={<a className="btn" href="#today">返回今日</a>}>
    {() => <div className="panel">
      <p>逐项确认安排和任务。点标题可以修改状态或改期，最后写下项目复盘。</p>
      {state.data?.goals.map(g => <div key={g.id} className="row"><div className="grow"><GoalButton goal={g} /></div>
        {g.canEdit && <ScheduleButton item={g} />}</div>)}
      <a className="btn" href="#today">检查完毕</a>
    </div>}
  </DayView>
}
