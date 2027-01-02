import { useId, useState } from 'react'
import type { FreeSlot } from '@ospa/contract'
import { period, today } from './dates'
import { ObjectiveForm } from './OkrForm'
import { ProjectForm } from './ProjectForm'
import { ScheduleDialog } from './Schedule'
import { Dialog } from './ui'
import { WorkForm } from './WorkForm'

const choices = [
  ['task', '新建任务', '记下要做的事，选好负责人和截止日期。'],
  ['block', '新建安排', '在日历上留出一段时间。'],
  ['goal', '新建目标', '写下想做成的事，选好计划时间。'],
  ['project', '新建项目', '确定预期成果、参与人和复盘时间。'],
  ['okr', '新建 OKR', '为一个季度或全年设定目标。'],
] as const
type CreateType = typeof choices[number][0]

export function Create({ type, slot, close }: {
  type?: CreateType, title?: string, slot?: FreeSlot, close: () => void
}) {
  const id = useId()
  const [selected, setSelected] = useState<CreateType>()
  switch (type ?? selected) {
    case 'task': return <WorkForm kind="任务" close={close} />
    case 'block': return <ScheduleDialog slot={slot} close={close} />
    case 'goal': return <WorkForm kind="目标" close={close} />
    case 'project': return <ProjectForm close={close} />
    case 'okr': return <ObjectiveForm cycle={period(today())} close={close} />
  }
  return <Dialog side title="新建" onClose={close}>
    <ul className="form-choices">
      {choices.map(([kind, label, description]) => <li key={kind}>
        <button type="button" aria-label={label} aria-describedby={id + kind} onClick={() => setSelected(kind)}>
          <strong>{label}</strong>
          <span className="meta" id={id + kind}>{description}</span>
        </button>
      </li>)}
    </ul>
  </Dialog>
}
