import { useState } from 'react'
import type { Block, FreeSlot, Goal } from '@ospa/contract'
import { useLoad } from './api'
import { BlockButton, calendarNames, ScheduleButton } from './Calendar'
import { dateLabel, duration, monthDay, shanghai, time, today, weekday } from './dates'
import { OkrButton } from './Okr'
import { ProjectButton, ReviewButton } from './Projects'
import { Icon } from './icons'
import { Empty, Load, SaveButton, Status, useMe, useWrite } from './ui'
import { Due, GoalButton, TaskButton, TaskCheck } from './Work'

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

function Focus({ goal, slot }: { goal: Goal, slot?: FreeSlot }) {
  return <div className="panel focus">
    <span className="meta">今天最重要的一件</span>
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

export function Today() {
  const me = useMe()
  const [creating, setCreating] = useState(false)
  const [closing, setClosing] = useState(false)
  const state = useLoad('GET /api/today', undefined, { poll: true })
  const data = state.data
  const date = data?.date ?? today()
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
      <h2>{monthDay(date)}，{weekday(date)}</h2>
      {data && <p>安排了 {duration(minutes)}，还有 {slots.length} 段空档</p>}
      <div className="end">
        <button className="btn" onClick={() => setClosing(!closing)}>{closing ? '返回今日' : '结束今天'}</button>
        <button className="btn primary" aria-expanded={creating} onClick={() => setCreating(!creating)}>{creating ? '收起' : '新建'}</button>
      </div>
    </header>
    {creating && <div className="actions panel create">
      <GoalButton /><TaskButton /><ScheduleButton label="新建安排" className="btn" /><OkrButton /><ProjectButton />
    </div>}
    <Load state={state} what="今日安排" />
    {data && <div className="two">
      <div className="stack">
        {closing ? <div className="panel focus">
          <h3>结束今天</h3>
          <p>逐项确认安排和任务。点标题可以修改状态或改期，最后写下项目复盘。</p>
          {data.goals.map(g => <div key={g.id} className="row"><div className="grow"><GoalButton goal={g} /></div>
            {g.canEdit && <ScheduleButton item={g} />}</div>)}
          <button className="btn" onClick={() => setClosing(false)}>检查完毕</button>
        </div> : data.focus ? <Focus goal={data.focus} slot={slot} /> : <div className="panel focus">
          <h3>今天最重要的一件</h3><Empty>先新建一个目标，把计划时间选为「今天」。</Empty>
          {!creating && <GoalButton />}
        </div>}
        <div className="panel"><h3>今天的安排</h3>
          {blocks.map(block => <AgendaRow key={block.id} block={block} />)}
          {!blocks.length && <><Empty>还没有安排，先留一段专注时间。</Empty>
            {!creating && <ScheduleButton label="新建安排" className="btn" />}</>}
        </div>
      </div>
      <div className="stack">
        <div className="panel"><h3>到期的任务</h3>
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
        <div className="panel"><h3>该复盘的项目</h3>
          {!data.reviews.length && <Empty>暂无待复盘项目。可以在<a href="#projects">项目</a>设置下次复盘时间。</Empty>}
          {data.reviews.map(p => <div key={p.id} className="row"><div className="grow"><b>{p.title}</b>
            <div className="meta">{dateLabel(p.nextReview)}复盘</div></div>
            {p.canEdit && <ReviewButton project={p} />}</div>)}
        </div>
      </div>
    </div>}
  </>
}
