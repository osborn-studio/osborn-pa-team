import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Uuid, type Block, type FreeSlot } from '@ospa/contract'
import { message, request, RequestError, useLoad } from './api'
import { Create } from './Create'
import { addDays, hours, monday, monthDay, planDay, range, shanghai, today, weekday } from './dates'
import { useLinked } from './done'
import { firstSlot, midnight, noSlotToday, type Source, type Target, type Work } from './drag'
import { Icon } from './icons'
import { dayLayout, hour } from './lanes'
import type { Day, Plan } from './plan-entry'
import { DayStrip, Grid } from './plan-grid'
import { Month, ordered } from './plan-month'
import { usePointer } from './plan-pointer'
import { Pool, usePool, type Choice } from './plan-pool'
import { Quick } from './plan-quick'
import { usePlacement } from './plan-save'
import { ScheduleDialog, titleOf } from './Schedule'
import { Empty, Load, Notify, Segments, Status, useMe, useMobile, useNow } from './ui'

type View = '日' | '周' | '月' | '3 天'
type Edit = { block: Block } | { item: Work, slot: FreeSlot }
type New = { type: 'task' | 'block', title: string, slot: FreeSlot }

function monthStart(date: string, offset: number) {
  const start = new Date(date.slice(0, 7) + '-01')
  start.setUTCMonth(start.getUTCMonth() + offset)
  return start.toISOString().slice(0, 10)
}

function shift(date: string, view: View, by: number) {
  if (view !== '月') return addDays(date, by * (view === '周' ? 7 : view === '3 天' ? 3 : 1))
  const end = addDays(monthStart(date, by + 1), -1)
  return addDays(monthStart(date, by), Math.min(Number(date.slice(8)), Number(end.slice(8))) - 1)
}

function subtitle(view: View, days: Day[]) {
  const first = days[0]!.date
  const last = days.at(-1)!.date
  if (view === '月') return first.slice(0, 4) + ' 年 ' + Number(first.slice(5, 7)) + ' 月'
  if (view === '日') return weekday(first) + '，' + monthDay(first)
  return monthDay(first) + '至 ' + (first.slice(0, 7) === last.slice(0, 7) ? Number(last.slice(8)) + ' 日' : monthDay(last))
}

function Header({ plan, view, change, jump, days, heading }: {
  plan: Plan, view: View, change: (view: View) => void, jump: (date: string) => void, days: Day[], heading?: string,
}) {
  const { date, today, mobile, readOnly } = plan
  const unit = view === '日' ? '天' : view
  return <header className="plan-head">
    <div>
      {readOnly ? <h2>安排</h2> : <h1>{heading}</h1>}
      <p>{subtitle(view, days)}</p>
    </div>
    <div className="plan-tools">
      <div className="seg" role="group" aria-label="换日期">
        <button type="button" aria-label={view === '3 天' ? '前 3 天' : '上一' + unit}
          onClick={() => jump(shift(date, view, -1))}><Icon name="left" /></button>
        <button type="button" aria-pressed={days.some(d => d.date === today)} onClick={() => jump(today)}>今天</button>
        <button type="button" aria-label={view === '3 天' ? '后 3 天' : '下一' + unit}
          onClick={() => jump(shift(date, view, 1))}><Icon name="right" /></button>
      </div>
      <Segments<View> options={mobile ? ['日', '月'] : ['日', readOnly ? '3 天' : '周', '月']} value={view} onChange={change} />
    </div>
  </header>
}

function Footer({ blocks, full, toggle }: { blocks: Block[], full: boolean, toggle?: () => void }) {
  const status = useMe()?.calendar.status
  return <div className="plan-foot meta">
    {status === 'off' ? <>
      <p>还没有连接飞书日历，这里只有你自己排的时间。</p>
      <a href="#settings/sync">去连接</a>
    </> : <>
      <p>带锁的是飞书日程，只能在飞书里改。{status === 'write' && '你排的时间会写进飞书日历。'}</p>
      <a href="#settings/sync">查看同步状态</a>
    </>}
    {blocks.some(b => b.source === 'feishu') && <span className="sr">飞书日程，只读</span>}
    {blocks.some(b => b.source === 'google') && <span>谷歌日历，只读</span>}
    {toggle && <button type="button" className="btn text" onClick={toggle}>{full ? '只看工作时间' : '显示全天 24 小时'}</button>}
  </div>
}

function useBlockLink(enabled: boolean, select: (day: string) => void) {
  const notify = useContext(Notify)
  const [link, setLink] = useState<string | Block | null>(() =>
    enabled && location.hash === '#cal' ? new URLSearchParams(location.search).get('block') : null)
  const id = typeof link === 'string' ? link : null
  useEffect(() => {
    if (id === null) return
    const url = new URL(location.href)
    url.searchParams.delete('block')
    history.replaceState(history.state, '', url)
    if (!Uuid.safeParse(id).success) return setLink(null)
    const controller = new AbortController()
    const { signal } = controller
    const missing = '没有找到这段安排，可能已经删除，或者你没有权限查看。'
    async function find(id: string) {
      await Promise.resolve()
      if (signal.aborted) return
      try {
        const block = await request('GET /api/blocks/:id', { params: { id } }, signal)
        if (signal.aborted) return
        if (block.busyOnly || block.status === 'cancelled') {
          notify(missing)
          return setLink(null)
        }
        select(shanghai(block.start).slice(0, 10))
        setLink(block)
      } catch (error) {
        if (signal.aborted) return
        const hidden = error instanceof RequestError && ['not_found', 'forbidden'].includes(error.detail.code)
        notify(hidden ? missing : '没有读到这段安排。' + message(error))
        setLink(null)
      }
    }
    void find(id)
    return () => controller.abort()
  }, [id])
  return { pending: typeof link === 'string' ? null : link, clearLink: link ? () => setLink(null) : undefined }
}

function Personal() {
  const now = useNow()
  const pool = usePool(now)
  return <Page now={now} pool={pool} />
}

function Colleague({ user }: { user: string }) {
  const now = useNow()
  return <Page user={user} now={now} />
}

export function Calendar({ user }: { user?: string }) {
  return user ? <Colleague key={user} user={user} /> : <Personal />
}

function Page({ now, pool, user }: { now: number, pool?: ReturnType<typeof usePool>, user?: string }) {
  const root = useRef<HTMLDivElement>(null)
  const notify = useContext(Notify)
  const me = useMe()
  const mobile = useMobile()
  const readOnly = !!user
  const [date, setDate] = useState(today)
  const [view, setView] = useState<View>(mobile ? '日' : user ? '3 天' : '周')
  const [full, setFull] = useState(false)
  const [edit, setEdit] = useState<Edit>()
  const [create, setCreate] = useState<New>()
  const [quick, setQuick] = useState<FreeSlot>()
  const [quickBusy, setQuickBusy] = useState(false)
  const [expanded, expand] = useState(false)
  const [selected, setChoice] = useState<Choice>()
  const available = selected && ('bucket' in selected.item ? pool?.open : pool?.waiting)
  const item = available?.find(value => value.id === selected?.item.id)
  const choice = selected && item ? { ...selected, item } : undefined
  useEffect(() => {
    if (selected && available && !item) setChoice(undefined)
  }, [selected, available, item])
  const [announcement, announce] = useState('')
  const [focus, setFocus] = useState<string>()
  const current = shanghai(now).slice(0, 10)
  const month = view === '月'
  const from = month ? monthStart(date, 0) : view === '3 天' ? addDays(date, -1) : monday(date)
  const to = month ? addDays(monthStart(date, 1), -1) : addDays(from, view === '3 天' ? 2 : 6)
  const state = useLoad('GET /api/blocks', { query: { from, to, user } }, { poll: true })
  const ready = !!state.data && !state.error
  const loaded = state.data?.items ?? []
  const quickDate = quick && shanghai(quick.start).slice(0, 10)
  const inRange = (slot: FreeSlot) => Date.parse(slot.end) > midnight(from) && Date.parse(slot.start) < midnight(to) + 24 * hour
  const save = usePlacement(loaded, block => {
    setChoice(undefined)
    expand(false)
    setFocus(block.id)
    const day = shanghai(block.start).slice(0, 10)
    if (mobile && month && day.startsWith(date.slice(0, 7))) setDate(day)
    announce('已排好「' + titleOf(block) + '」，' + planDay(day, now) + ' ' + range(block.start, block.end))
  }, !ready || quickBusy, from + to, inRange)
  const busy = save.busy || quickBusy
  const overlay = save.pending
  const blocks = !ready ? [] : (overlay ? [...loaded.filter(b => b.id !== overlay.id), overlay] : loaded)
    .filter(b => b.status !== 'cancelled').sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
  const pixels = mobile ? 92 : 60
  const count = (Date.parse(to) - Date.parse(from)) / (24 * hour) + 1
  const days = Array.from({ length: view === '日' ? 1 : count }, (_, i) =>
    dayLayout(view === '日' ? date : addDays(from, i), blocks, pixels, mobile ? 44 : 24))
    .filter((d, i) => view !== '周' || i < 5 || d.active.length || d.date === date || d.date === current)
  const events = days.flatMap(d => d.events)
  const first = full ? 0 : Math.floor(Math.min(9, ...events.map(e => e.top / pixels)))
  const last = full ? 24 : Math.min(24, Math.ceil(Math.max(19, ...events.map(e => (e.top + e.height) / pixels))))
  const shown = days.flatMap(day => {
    if (!month) return day.active
    if (mobile) return day.date === date ? day.active : []
    return ordered(day).slice(0, 4)
  })
  const lookup = useLinked(!me || user ? [] : shown, pool?.known)

  useLayoutEffect(() => {
    if (mobile && (view === '周' || view === '3 天')) setView('日')
  }, [mobile, view])
  useLayoutEffect(() => {
    if (!focus || !ready || busy) return
    const button = root.current?.querySelector<HTMLButtonElement>('[data-block="' + focus + '"]')
    if (button) button.focus()
    else if (month) {
      const saved = blocks.find(b => b.id === focus)
      if (saved) {
        setDate(shanghai(saved.start).slice(0, 10))
        setView('日')
        return
      }
    }
    setFocus(undefined)
  }, [focus, ready, busy, month, blocks])
  function choose(value?: Choice) {
    setChoice(value)
    announce(value ? '已选「' + value.item.title + '」，' + hours(value.length) + '，请点日历里的空档。' : '已取消选择')
  }
  function drop(source: Source, target: Target) {
    if (!ready || busy || user) return
    if (source.kind === 'draw') {
      if (target !== 'pool') showQuick(target)
    } else {
      expand(false)
      void save.place(source, target)
    }
  }
  const pointer = usePointer({
    root, disabled: readOnly || busy || !!edit || !!create, ready, rangeKey: from + to, date,
    dayView: view === '日', mobile, first, last, blocks, lookup, now, changeDay: setDate, onDrop: drop, announce,
  })
  const { pending, clearLink } = useBlockLink(!user, day => {
    setDate(day)
    setView('日')
  })
  const settled = pool?.settled && !!(state.data || state.error)
  useEffect(() => {
    if (pointer.source) return clearLink?.()
    if (!pending || !settled) return
    clearLink?.()
    if (!document.querySelector('dialog[open]')) setEdit({ block: pending })
  }, [pending, settled, pointer.source, clearLink])
  function showQuick(slot: FreeSlot) {
    // iOS needs the input to be focused synchronously within the tap.
    flushSync(() => { expand(false); setQuick(slot) })
  }
  const plan: Plan = {
    now, date, today: current, mobile, readOnly, ready, lookup, saving: save.busy ? overlay?.id : undefined,
    press: pointer.press, source: pointer.source, chosen: choice?.length,
    preview: pointer.source ? pointer.target === 'pool' ? undefined : pointer.target : quick,
    open(block) {
      setEdit({ block: user && !block.busyOnly ? { ...block, canEdit: false, sync: 'none' } : block })
    },
    place: !ready || readOnly || busy ? undefined : slot => choice ? drop(choice, slot) : showQuick(slot),
    select(day) {
      setDate(day)
      if (!month || !mobile) setView('日')
    },
  }
  return <section className="plan-page" aria-label="日历" onClickCapture={clearLink}>
    <Header plan={plan} view={view} days={days} heading={pool?.heading} jump={setDate} change={setView} />
    {!user && me?.calendar.status === 'expired' && <div className="plan-expired">
      <Status kind="warn">飞书日历授权已过期，飞书日程可能不是最新的。</Status>
      <a href="#settings/sync">重新授权</a>
    </div>}
    <span className="sr" aria-live="polite">{announcement}</span>
    <div ref={root} className={pool ? 'plan-layout' : 'plan-peer'} data-dragging={!!pointer.source}>
      {pool && <Pool pool={pool} blocks={[...blocks, ...pool.todayBlocks]} mobile={mobile} expanded={expanded}
        expand={expand} choice={choice} choose={choose} press={pointer.press} source={pointer.source}
        over={pointer.target === 'pool'} busy={busy || !ready}
        other={({ item, length }) => {
          const slot = firstSlot(date, blocks, length, now)
          if (slot) setEdit({ item, slot })
          else notify(noSlotToday)
        }} />}
      <div className="plan-frame">
        {view === '日' && <DayStrip plan={plan} />}
        <Load state={state} what="日历安排" />
        {user && ready && !days.some(day => day.active.length) &&
          <Empty>这段时间没有可见安排，可以切换日期查看。</Empty>}
        {month ? <div hidden={!ready}><Month plan={plan} days={days} /></div>
          : <Grid plan={plan} days={days} scale={{ first, last, pixels }} />}
      </div>
    </div>
    {save.feedback}
    {pool && <Footer blocks={blocks} full={full} toggle={!month && ready ? () => setFull(!full) : undefined} />}
    {pointer.label}
    {quick && <Quick slot={quick} blocks={blocks} mobile={mobile} onBusy={setQuickBusy}
      disabled={!ready || !inRange(quick) || save.busy} dated={!days.some(day => day.date === quickDate)}
      close={() => setQuick(undefined)}
      more={(type, title, slot) => { setQuick(undefined); setCreate({ type, title, slot }) }} />}
    {create && <Create {...create} initialDueDate="" close={() => setCreate(undefined)} />}
    {edit && <ScheduleDialog {...edit} close={() => setEdit(undefined)} />}
  </section>
}
