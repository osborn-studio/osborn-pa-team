import type { FreeSlot, Goal } from '@ospa/contract'
import type { useLoad } from './api'
import { dateLabel, shanghai, time } from './dates'
import { DayView } from './DayView'
import { ScheduleButton } from './Schedule'
import { Empty } from './ui'
import { GoalButton } from './WorkForm'

function Focus({ goal, slot }: { goal: Goal, slot?: FreeSlot }) {
  return <div className="panel focus">
    <h2 className="meta">今天最重要的一件</h2>
    <strong><GoalButton goal={goal} /></strong>
    <span className="meta">{[goal.project?.title, goal.dueDate && dateLabel(goal.dueDate) + '截止',
      goal.nextBlockAt && '已排' + dateLabel(shanghai(goal.nextBlockAt).slice(0, 10)) + ' ' + time(goal.nextBlockAt)].filter(Boolean).join(' · ')}</span>
    <div className="actions">
      {slot && <ScheduleButton item={goal} slot={slot} className="btn primary"
        label={'排到 ' + time(slot.start) + '–' + time(slot.end)} />}
      <ScheduleButton item={goal} label={slot ? '选别的时间' : '排期'} className="btn" />
    </div>
  </div>
}

export function Today({ state }: { state: ReturnType<typeof useLoad<'GET /api/today'>> }) {
  const goal = state.data?.focus
  return <DayView state={state} action={<a className="btn" href="#close">结束今天</a>}>
    {(creating, slot) => goal ? <Focus goal={goal} slot={slot} /> : <div className="panel focus">
      <h2>今天最重要的一件</h2><Empty>先新建一个目标，把计划时间选为「今天」。</Empty>
      {!creating && <GoalButton />}
    </div>}
  </DayView>
}
