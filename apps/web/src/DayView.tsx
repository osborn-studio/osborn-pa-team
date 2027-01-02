import { useState, type ReactNode } from 'react'
import type { Block, FreeSlot } from '@ospa/contract'
import type { useLoad } from './api'
import { dateLabel, duration, monthDay, shanghai, time, today, weekday } from './dates'
import { Icon } from './icons'
import { OkrButton } from './OkrForm'
import { ProjectButton, ReviewButton } from './ProjectForm'
import { BlockButton, calendarNames, ScheduleButton } from './Schedule'
import { Empty, Load, SaveButton, Status, useMe, useWrite } from './ui'
import { Due, TaskCheck } from './Work'
import { GoalButton, TaskButton } from './WorkForm'

function AgendaRow({ block }: { block: Block }) {
  const { busy, save, feedback } = useWrite()
  const done = block.status === 'done'
  return <div className={done ? 'row done' : 'row'}>
    <span className="time">{block.allDay ? '全天' : time(block.start) + '–' + time(block.end)}</span>
    <div className="grow">
      <BlockButton block={block} />
      {!block.busyOnly && <div className="meta">{block.task?.title ?? block.goal?.title}
        {block.sync === 'pending' && <Status kind="note">待同步到飞书</Status>}
        {block.sync === 'failed' && <Status kind="bad">没有写进飞书</Status>}
      </div>}
      {feedback}
    </div>
    {!block.busyOnly && (block.source !== 'app' ? <span className="tag"><Icon name="lock" />{calendarNames[block.source]}</span>
      : done ? <Status kind="good">已完成</Status>
      : block.canEdit && <SaveButton className="btn text" busy={busy} onClick={() =>
        save('PATCH /api/blocks/:id', { params: { id: block.id }, body: { status: 'done', version: block.version } },
          '这段安排已完成')}>完成</SaveButton>)}
  </div>
}

function plannedMinutes(date: string, blocks: Block[]) {
  const start = Date.parse(date + 'T00:00:00+08:00')
  let until = start
  let total = 0
  for (const block of blocks) {
    if (block.allDay) continue
    const end = Math.min(Date.parse(block.end), start + 86_400_000)
    total += Math.max(0, end - Math.max(until, Date.parse(block.start)))
    until = Math.max(until, end)
  }
  return Math.round(total / 60_000)
}

export function DayView({ state, title, action, children }: {
  state: ReturnType<typeof useLoad<'GET /api/today'>>, title?: string, action: ReactNode,
  children: (creating: boolean, slot?: FreeSlot) => ReactNode
}) {
  const me = useMe()
  const [creating, setCreating] = useState(false)
  const data = state.data
  const date = data?.date ?? today()
  const dateTitle = monthDay(date) + '，' + weekday(date)
  const blocks = data?.blocks.filter(b => b.status !== 'cancelled')
    .sort((a, b) => Number(b.allDay) - Number(a.allDay) || Date.parse(a.start) - Date.parse(b.start)) ?? []
  const minutes = plannedMinutes(date, blocks)
  const nextMinute = Math.ceil(Date.now() / 60_000) * 60_000
  const slots = data?.freeSlots.filter(s => Date.parse(s.end) - nextMinute >= 30 * 60_000) ?? []
  const first = slots[0]
  const slot = first && Date.parse(first.start) < nextMinute
    ? { start: shanghai(nextMinute) + ':00+08:00', end: first.end } : first
  return <>
    <header>
      <h1>{title ?? dateTitle}</h1>
      {title && <span className="meta">{dateTitle}</span>}
      {data && <p>安排了 {duration(minutes)}，还有 {slots.length} 段空档</p>}
      <div className="end">
        {action}
        <button className="btn primary" aria-expanded={creating} onClick={() => setCreating(!creating)}>{creating ? '收起' : '新建'}</button>
      </div>
    </header>
    {creating && <div className="actions panel create">
      <GoalButton /><TaskButton /><ScheduleButton label="新建安排" className="btn" /><OkrButton /><ProjectButton />
    </div>}
    <Load state={state} what="今日安排" />
    {data && <div className="two">
      <div className="stack">
        {children(creating, slot)}
        <div className="panel"><h2>今天的安排</h2>
          {blocks.map(block => <AgendaRow key={block.id} block={block} />)}
          {!blocks.length && <><Empty>还没有安排，先留一段专注时间。</Empty>
            {!creating && <ScheduleButton label="新建安排" className="btn" />}</>}
        </div>
      </div>
      <div className="stack">
        <div className="panel"><h2>到期的任务</h2>
          {!data.dueTasks.length && <Empty>今天没有到期的任务。可以去<a href="#tasks">任务</a>安排下一步。</Empty>}
          {data.dueTasks.map(t => <div key={t.id} className={t.status === 'done' ? 'row done' : 'row'}>
            <TaskCheck task={t} />
            <div className="grow"><TaskButton task={t} />
              <div className="meta">
                {t.dueDate && <Due item={t} date={date} />}{t.creator.id !== me.id && ' · ' + t.creator.name + '指派给你'}
              </div>
            </div>
          </div>)}
        </div>
        <div className="panel"><h2>该复盘的项目</h2>
          {!data.reviews.length && <Empty>暂无待复盘项目。可以在<a href="#projects">项目</a>设置下次复盘时间。</Empty>}
          {data.reviews.map(p => <div key={p.id} className="row"><div className="grow"><b>{p.title}</b>
            <div className="meta">{dateLabel(p.nextReview)}复盘</div></div>
            {p.canEdit && <ReviewButton project={p} />}</div>)}
        </div>
      </div>
    </div>}
  </>
}
