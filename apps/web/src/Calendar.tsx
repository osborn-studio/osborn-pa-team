import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type MouseEvent, type PointerEvent } from 'react'
import type { Block } from '@ospa/contract'
import { useLoad } from './api'
import { addDays, buckets, dateLabel, monday, monthDay, shanghai, time, today, weekday } from './dates'
import { Icon } from './icons'
import { dayLayout, hour } from './lanes'
import {
  calendarNames, defaultSlot, editable, link, ScheduleDialog, span, titleOf,
  type Appointment, type VisibleBlock, type Work,
} from './Schedule'
import { Empty, Load, Segments, Status, useWrite } from './ui'

const pixels = 54
const weekdays = ['一', '二', '三', '四', '五', '六', '日']

function Backlog({ onDrag, onSelect, mobile }: {
  onDrag: (event: DragEvent, item: Work) => void, onSelect: (item: Work) => void, mobile: boolean,
}) {
  const goals = useLoad('GET /api/goals')
  const tasks = useLoad('GET /api/tasks')
  const [expanded, setExpanded] = useState(false)
  const items = [...goals.data?.items ?? [], ...tasks.data?.items ?? []].filter(item => !item.nextBlockAt)
  return <aside className="panel">
    <h2>{mobile ? '选择要排期的事项' : '拖进日历来排期'}</h2>
    <Load state={goals} what="目标" /><Load state={tasks} what="任务" />
    {!items.length && goals.data && tasks.data && <Empty>没有待排期的事项。新建目标或任务后就能在这里排期。</Empty>}
    {(expanded ? items : items.slice(0, 3)).map(item =>
      <button className="drag" key={item.id} draggable onDragStart={e => onDrag(e, item)} onClick={() => onSelect(item)}
        aria-label={'排期 ' + item.title}>
        <b>{item.title}</b>
        <span className="meta">{'bucket' in item ? '目标 · ' + buckets[item.bucket]
          : '任务 · ' + (item.dueDate ? dateLabel(item.dueDate) + '到期' : '未定截止日期')}</span>
      </button>)}
    {items.length > 3 && <button className="btn text" onClick={() => setExpanded(!expanded)}>
      {expanded ? '收起' : '显示全部 ' + items.length + ' 项'}
    </button>}
  </aside>
}

function monthStart(date: string, offset: number) {
  const d = new Date(date.slice(0, 7) + '-01')
  d.setUTCMonth(d.getUTCMonth() + offset)
  return d.toISOString().slice(0, 10)
}

function calendarDays(date: string, view: string) {
  if (view === '日') return [date]
  const from = view === '月' ? monthStart(date, 0) : view === '3 天' ? addDays(date, -1) : monday(date)
  const count = view === '月' ? Number(addDays(monthStart(date, 1), -1).slice(8)) : view === '3 天' ? 3 : 7
  return Array.from({ length: count }, (_, i) => addDays(from, i))
}

function Month({ days, select, create }: {
  days: ReturnType<typeof dayLayout>[], select: (date: string) => void, create?: (date: string) => void,
}) {
  const Cell = create ? 'div' : 'button'
  return <div className="panel month">
    {weekdays.map(day => <div className="meta" key={day}>{day}</div>)}
    {days.map(({ date, active }, i) => {
      const label = <>{Number(date.slice(8))}{' '}{!!active.length && <span className="meta">{active.length} 项</span>}</>
      return <Cell key={date} className="month-day" aria-current={date === today() ? 'date' : undefined}
        style={i === 0 ? { gridColumnStart: (new Date(date).getUTCDay() + 6) % 7 + 1 } : undefined}
        onClick={(e: MouseEvent) => {
          if (e.button !== 0) return
          if (create && e.target === e.currentTarget) create(date)
          else select(date)
        }}>
        {create ? <button>{label}</button> : label}
      </Cell>
    })}
  </div>
}

function eventStyle(block: Block) {
  if (block.busyOnly) return 'ev busy'
  const source = block.source !== 'app' ? 'ev meet' : block.sync === 'pending' ? 'ev wait' : 'ev'
  return block.status === 'done' ? source + ' done' : source
}

function EventTitle({ block }: { block: Block }) {
  return <>
    {!block.busyOnly && block.source !== 'app' && <Icon name="lock" />}
    {block.status === 'done' && <Icon name="good" />}
    {titleOf(block)}
    {block.allDay && block.sync === 'failed' && <Status kind="bad">没有写进飞书</Status>}
  </>
}

function eventTime(block: Block) {
  const range = block.allDay ? '全天' : time(block.start) + '–' + time(block.end)
  if (block.busyOnly) return range
  if (block.source !== 'app') return range + ' · ' + calendarNames[block.source]
  if (block.sync === 'failed') return range + ' · 没有写进飞书'
  if (block.sync === 'pending') return range + ' · 待同步到飞书'
  if (block.status === 'done') return range + ' · 已完成'
  return range
}

function selection(midnight: number, at: number, anchor = at) {
  const start = Math.min(anchor, at)
  const length = anchor === at ? 1 : Math.abs(anchor - at) + 0.5
  return { midnight, start, length, slot: span(midnight + start * hour, length * hour) }
}

function Timeline({ date, view, days, select, compact, mobile, fullDay, toggleHours, editing }: {
  date: string, view: string, fullDay: boolean, toggleHours: () => void, editing: boolean,
  days: ReturnType<typeof dayLayout>[], select: (draft: Appointment) => void, compact: boolean, mobile: boolean,
}) {
  const { save, busy, feedback } = useWrite()
  const drag = useRef<Work | VisibleBlock | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const [preview, setPreview] = useState<number>()
  const [hover, setHover] = useState<{ midnight: number, at: number, anchor?: number }>()
  const [showItems, setShowItems] = useState(false)
  const canCreate = !compact && !busy && !editing
  const ghost = canCreate && hover ? selection(hover.midnight, hover.at, hover.anchor) : undefined
  const events = days.flatMap(day => day.events)
  const hasAllDay = days.some(day => day.allDay.length)
  const hasGoogle = days.some(day => day.active.some(b => b.source === 'google'))
  const first = fullDay ? 0 : Math.floor(Math.min(8, ...events.map(event => event.top / pixels)))
  const last = fullDay ? 24 : Math.ceil(Math.max(18, ...events.map(event => (event.top + event.height) / pixels)))
  const now = Date.now()
  const columns = days.map(day => {
    const lanes = Math.max(2, ...day.events.map(e => e.width))
    return `minmax(calc(${lanes} * (var(--os-ctl) + var(--os-s2))), 1fr)`
  })

  useLayoutEffect(() => {
    const panel = scroller.current
    if (!panel || drag.current || view === '日' || panel.scrollWidth <= panel.clientWidth) return
    const column = panel.querySelector('.dh.now')?.getBoundingClientRect()
    if (!column) return
    const left = panel.getBoundingClientRect().left + panel.clientLeft
    const right = left + panel.clientWidth
    const visibleLeft = Math.max(left, panel.querySelector('.hours')!.getBoundingClientRect().right)
    if (column.left < visibleLeft) panel.scrollLeft += column.left - visibleLeft
    else if (column.right > right) panel.scrollLeft += column.right - right
  }, [date, view])

  function cell(e: MouseEvent) {
    const y = e.clientY - e.currentTarget.getBoundingClientRect().top
    return Math.max(first, Math.min(23.5, last - 0.5, first + Math.floor(y / pixels * 2) / 2))
  }

  function point(e: PointerEvent, midnight: number) {
    if (!canCreate || drag.current) return
    const down = e.type === 'pointerdown'
    const anchor = !down && hover?.midnight === midnight ? hover.anchor : undefined
    const empty = e.target === e.currentTarget && (down ? e.button === 0 : !e.buttons)
    if (e.pointerType !== 'mouse' || (anchor === undefined && !empty)) {
      setHover(undefined)
      return
    }
    const at = cell(e)
    if (down || hover?.midnight !== midnight || hover.at !== at) setHover({ midnight, at, anchor: down ? at : anchor })
  }

  function create(midnight: number, at: number, anchor?: number) {
    setHover(undefined)
    select({ slot: selection(midnight, at, anchor).slot })
  }

  function startDrag(e: DragEvent, item: Work | VisibleBlock) {
    setHover(undefined)
    drag.current = item
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData('text/plain', item.id)
    }
  }

  function dropTime(e: DragEvent, midnight: number) {
    const y = (e.clientY ?? 0) - e.currentTarget.getBoundingClientRect().top
    return midnight + Math.max(0, Math.min(23.75, first + Math.round(y / pixels * 4) / 4)) * hour
  }

  function drop(e: DragEvent, midnight: number) {
    const item = drag.current
    if (!item || busy) return
    e.preventDefault()
    const start = dropTime(e, midnight)
    drag.current = null
    setPreview(undefined)
    if ('busyOnly' in item) {
      void save('PATCH /api/blocks/:id', {
        params: { id: item.id }, body: { ...span(start, Date.parse(item.end) - Date.parse(item.start)), version: item.version },
      }, '已调整时间')
    } else {
      void save('POST /api/blocks', { body: { ...span(start), ...link(item) } }, '已排期')
    }
  }

  return <div className={compact ? '' : 'calwrap'} onDragEnd={() => { drag.current = null; setPreview(undefined) }}>
    <div>
      {feedback}
      {busy && <p role="status">正在保存安排…</p>}
      {!events.length && !hasAllDay && <Empty>{compact ? '这段时间没有可见安排，可以切换日期查看。' : '这段时间还没有安排。点日历的空白处就能新建。'}</Empty>}
      <div className="panel cal" ref={scroller}><div className="calgrid" style={{ gridTemplateColumns: 'var(--os-s7) ' + columns.join(' ') }}>
        <div className="dh axis" />
        {days.map(({ date }) => <div key={date} className={date === today() ? 'dh now' : 'dh'}>
          {weekday(date)} {Number(date.slice(8))}</div>)}
        {hasAllDay && <>
          <div className="dh axis">全天</div>
          {days.map(({ date, allDay }) => <div className="allday" key={date}>
            {allDay.map(block => {
              const label = titleOf(block) + ' · ' + eventTime(block) + ' · ' + monthDay(date)
              return <button key={block.id} className={eventStyle(block)} disabled={busy}
                title={label} aria-label={label} onClick={() => select({ block })}><EventTitle block={block} /></button>
            })}
          </div>)}
        </>}
        <div className="hours" style={{ height: (last - first) * pixels }}>
          {Array.from({ length: last - first - 1 }, (_, i) =>
            <span key={i} style={{ top: (i + 1) * pixels }}>{String(first + i + 1).padStart(2, '0')}:00</span>)}
        </div>
        {days.map(({ date, midnight, events }) => <div key={date} className={canCreate ? 'day selectable' : 'day'}
          style={{ backgroundSize: '100% ' + (100 / (last - first)) + '%' }}
          onPointerOver={e => point(e, midnight)}
          onPointerDown={e => point(e, midnight)}
          onPointerMove={e => point(e, midnight)}
          onPointerLeave={() => setHover(undefined)}
          onPointerCancel={() => setHover(undefined)}
          onPointerUp={e => {
            if (!canCreate || drag.current || e.pointerType !== 'mouse' || e.button !== 0 ||
              hover?.midnight !== midnight || hover.anchor === undefined) return
            create(midnight, cell(e), hover.anchor)
          }}
          onClick={e => {
            if (!canCreate || drag.current || e.button !== 0 || e.target !== e.currentTarget) return
            create(midnight, cell(e))
          }}
          onDragOver={e => {
            if (!drag.current || busy) return
            e.preventDefault()
            setPreview(dropTime(e, midnight))
          }}
          onDrop={e => drop(e, midnight)}>
          {events.map(({ block, top, height, lane, width }) =>
            <button key={block.id} className={eventStyle(block)} disabled={busy}
              aria-current={!block.busyOnly && block.status === 'planned' && date === today() &&
                Date.parse(block.start) <= now && now < Date.parse(block.end) ? 'time' : undefined}
              draggable={!busy && editable(block)} onDragStart={e => editable(block) && startDrag(e, block)}
              title={titleOf(block) + ' · ' + eventTime(block)}
              style={{ top: top - first * pixels, height, left: `calc(${lane / width * 100}% + var(--os-s1))`, width: `calc(${100 / width}% - var(--os-s2))` }}
              onClick={() => select({ block })}>
              <EventTitle block={block} />
              <i>{block.sync === 'failed' ? <Status kind="bad">{eventTime(block)}</Status> : eventTime(block)}</i>
            </button>)}
          {ghost?.midnight === midnight && <div className="ghost" aria-hidden="true" style={{
            top: (ghost.start - first) * pixels, height: Math.min(ghost.length, last - ghost.start) * pixels,
          }}><span>{time(ghost.slot.start)}–{time(ghost.slot.end)}</span></div>}
          {preview !== undefined && preview >= midnight && preview < midnight + 24 * hour &&
          <div className="drop-at" style={{ top: ((preview - midnight) / hour - first) * pixels }}>
            {shanghai(preview).slice(11)}
          </div>}
        </div>)}
      </div></div>
      <div className="legend">
        <span className="app-key">{compact ? '已安排的时间' : '我排的时间'}</span>
        <span className="meet-key">飞书日程，只读</span>
        {hasGoogle && <span className="meet-key">谷歌日历，只读</span>}
        <span className="pending-key">还没同步到飞书</span>
        <span className="busy-key">忙碌，内容不可见</span>
        {!compact && <button className="btn text" disabled={busy} onClick={() => { setHover(undefined); toggleHours() }}>
          {fullDay ? '收起早晚时段' : '显示 24 小时'}
        </button>}
      </div>
    </div>
    {!compact && (mobile && !showItems
      ? <button className="btn" onClick={() => setShowItems(true)}>为目标或任务排期</button>
      : <Backlog mobile={mobile} onDrag={startDrag} onSelect={item => select({
        item, slot: defaultSlot(days.find(day => day.date === today())?.date ?? days[0]?.date),
      })} />)}
  </div>
}

export function Calendar({ user }: { user?: string }) {
  const [date, setDate] = useState(today)
  const [screen] = useState(() => window.matchMedia?.('(max-width:760px)'))
  const [mobile, setMobile] = useState(screen?.matches ?? false)
  const [view, setView] = useState(mobile ? '日' : user ? '3 天' : '周')
  const [draft, setDraft] = useState<Appointment>()
  const [fullDay, setFullDay] = useState(false)
  useEffect(() => {
    function resize(event: MediaQueryListEvent) {
      setMobile(event.matches)
      if (event.matches) setView('日')
    }
    screen?.addEventListener?.('change', resize)
    return () => screen?.removeEventListener?.('change', resize)
  }, [screen])
  const dates = calendarDays(date, view)
  const blocks = useLoad('GET /api/blocks', { query: { from: dates[0]!, to: dates.at(-1)!, user } }, { poll: true })
  const items = blocks.data?.items.filter(block => block.status !== 'cancelled') ?? []
  let days = dates.map(d => dayLayout(d, items, pixels, 44))
  if (view === '周' && !user && days.slice(5).every(d => d.date !== date && !d.active.length)) days = days.slice(0, 5)
  const from = days[0]!.date
  const to = days.at(-1)!.date
  const heading = view === '月' ? date.slice(0, 4) + ' 年 ' + Number(date.slice(5, 7)) + ' 月'
    : monthDay(from) + (view === '日' ? '，' + weekday(date) : ' – ' +
      (from.slice(0, 7) === to.slice(0, 7) ? Number(to.slice(8)) + ' 日' : monthDay(to)))
  const step = view === '周' ? 7 : view === '3 天' ? 3 : 1
  function move(direction: number) {
    setDate(view === '月' ? monthStart(date, direction) : addDays(date, step * direction))
  }
  function create(day: string) {
    setDraft({ slot: defaultSlot(day) })
  }
  return <section className="calendar" aria-label="日历">
    <header>
      {user ? <h2>{heading}</h2> : <h1>{heading}</h1>}
      <div className="end">
        <Segments options={['日', user ? '3 天' : '周', '月']} value={view} onChange={setView} />
        <div className="seg">
          <button aria-label={view === '3 天' ? '前 3 天' : '上一' + view} onClick={() => move(-1)}><Icon name="left" /></button>
          <button onClick={() => setDate(today())}>今天</button>
          <button aria-label={view === '3 天' ? '后 3 天' : '下一' + view} onClick={() => move(1)}><Icon name="right" /></button>
        </div>
        {!user && <button type="button" className="btn primary" onClick={() => create(date)}>新建安排</button>}
      </div>
    </header>
    <Load state={blocks} what="日历安排" />
    {blocks.data && (view === '月'
      ? <Month days={days} select={day => { setDate(day); setView('日') }} create={user || mobile ? undefined : create} />
      : <Timeline date={date} view={view} days={days} compact={!!user} mobile={mobile} select={setDraft}
          editing={!!draft} fullDay={!user && fullDay} toggleHours={() => setFullDay(!fullDay)} />)}
    {draft && <ScheduleDialog {...draft} close={() => setDraft(undefined)} />}
  </section>
}
