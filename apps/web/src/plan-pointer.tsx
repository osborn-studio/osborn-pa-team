import { useContext, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as Press, type RefObject } from 'react'
import type { Block } from '@ospa/contract'
import { addDays, hours, monthDay, planDay, range, shanghai } from './dates'
import type { Lookup } from './done'
import { dayAt, dragSlot, edgeSpeed, gridTime, inside, monthSlot, noSlotToday, overlap, sameSlot, type Source, type Target } from './drag'
import { Icon } from './icons'
import { hour } from './lanes'
import { editable, titleOf } from './Schedule'
import { Notify } from './ui'

type Options = {
  root: RefObject<HTMLDivElement | null>, disabled: boolean, ready: boolean, rangeKey: string,
  date: string, dayView: boolean, mobile: boolean, first: number, last: number,
  blocks: Block[], lookup?: Lookup, now: number,
  changeDay: (date: string) => void, onDrop: (source: Source, target: Target) => void, announce: (message: string) => void,
}

type Landing = Target | 'full'

type Gesture = {
  id: number, source: Source, finger: boolean, mouse: boolean, x: number, y: number,
  grab: number, lifted: boolean, armed: boolean, target?: Landing, hover?: string,
}

function columns(root: HTMLElement, key: 'day' | 'mday' | 'hday') {
  return Array.from(root.querySelectorAll<HTMLElement>('[data-' + key + ']'),
    el => ({ date: el.dataset[key]!, rect: el.getBoundingClientRect() }))
}

function locate(g: Gesture, options: Options, pool: boolean) {
  const { ready, disabled, root, first, last, blocks } = options
  if (disabled || !ready || !root.current) return
  const { source, grab, x, y, finger } = g
  if (pool) return source.kind === 'move' ? 'pool' : undefined
  const day = dayAt(columns(root.current, 'day'), x, y)
  if (day) {
    if (source.kind === 'draw' && day.date !== source.date) return
    const at = gridTime(day.date, y, day.rect, first, last)
    return dragSlot(source, grab, day.date, at, first, last, finger)
  }
  const cell = dayAt(columns(root.current, 'mday'), x, y)
  if (cell) {
    const slot = monthSlot(source, cell.date, blocks, options.now)
    return !slot && source.kind === 'pool' ? 'full' : slot
  }
}

function same(a?: Landing, b?: Landing) {
  return a === b || (typeof a === 'object' && typeof b === 'object' && a.start === b.start && a.end === b.end)
}

function Label({ source, target, options, label }: {
  source: Source, target?: Landing, options: Options, label: RefObject<HTMLDivElement | null>,
}) {
  const block = 'block' in source ? source.block : undefined
  const item = source.kind === 'pool' ? source.item : block?.task && options.lookup?.[block.task.id]
  const title = block ? titleOf(block) : item?.title
  let message = '松手就取消'
  const warnings: string[] = []
  if (target === 'pool') message = block?.task || block?.goal ? '松手取消排期' : '安排不能放回清单，松手就取消'
  else if (target === 'full') message = noSlotToday
  else if (target) {
    const date = shanghai(target.start).slice(0, 10)
    message = planDay(date, options.now) + ' ' + range(target.start, target.end)
    if (source.kind === 'resize' || source.kind === 'draw') {
      message += '，' + hours((Date.parse(target.end) - Date.parse(target.start)) / 60_000)
    }
    const clash = overlap(target, options.blocks, block?.id)
    if (clash) warnings.push(clash)
    if (item && !('bucket' in item) && item.dueDate && date > item.dueDate) {
      warnings.push('这个时间在截止日期（' + monthDay(item.dueDate) + '）之后')
    }
    if (Date.parse(target.start) < options.now) warnings.push('这个时间已经过去')
  }
  return <div ref={label} className="plan-drag-label" role="status">
    {title && <b>{title}</b>}
    <span>{message}</span>
    {warnings.map(warning => <span key={warning}><Icon name="warn" />{warning}</span>)}
  </div>
}

function position(label: HTMLDivElement, g: Gesture, mobile: boolean) {
  const { offsetWidth: w, offsetHeight: h } = label
  const above = mobile || g.finger
  const gap = parseFloat(getComputedStyle(label).getPropertyValue(above ? '--os-ctl-s' : '--os-s3')) || 0
  label.style.left = Math.max(0, Math.min(innerWidth - w, g.x + (above ? -w / 2 : gap))) + 'px'
  label.style.top = Math.max(0, Math.min(innerHeight - h, g.y + (above ? -h - gap : gap))) + 'px'
}

export function usePointer(options: Options) {
  const notify = useContext(Notify)
  const [view, setView] = useState<{ source: Source, target?: Landing }>()
  const latest = useRef(options)
  const gesture = useRef<Gesture | undefined>(undefined)
  const label = useRef<HTMLDivElement>(null)
  const begin = useRef<(event: Press, source: Source) => void>(() => {})
  const update = useRef<() => void>(() => {})

  useLayoutEffect(() => {
    latest.current = options
    if (gesture.current?.lifted && label.current) position(label.current, gesture.current, options.mobile)
  })
  useLayoutEffect(() => { update.current() }, [options.date, options.ready, options.first, options.last, options.disabled])
  // Let a new range arrive before pausing updates to it.
  useEffect(() => {
    if (gesture.current?.lifted && options.ready) window.dispatchEvent(new Event('dragstart'))
  }, [options.rangeKey, options.ready])

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let hold: number, turn: number
    let frame = 0
    let speed = 0
    let ignoreClickUntil = 0
    let origin: Element | undefined
    let second = false
    const bar = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--os-bar')) || 0

    function finish(drop = false, unmount = false) {
      const g = gesture.current
      gesture.current = undefined
      clearTimeout(hold)
      clearTimeout(turn)
      cancelAnimationFrame(frame)
      frame = 0
      if (!g?.lifted) return
      window.dispatchEvent(new Event('dragend'))
      if (unmount) return
      ignoreClickUntil = Date.now() + 400
      setView(undefined)
      if (!drop || !g.target) latest.current.announce('已取消，没有改动')
      else if (g.target === 'full') notify(noSlotToday)
      else if (g.target === 'pool' || !('block' in g.source) || !sameSlot(g.source.block, g.target)) {
        latest.current.onDrop(g.source, g.target)
      }
    }

    function hover(g: Gesture, root: HTMLElement, blocked: boolean) {
      const { date, dayView } = latest.current
      if (!dayView || g.source.kind === 'resize' || g.source.kind === 'draw') return
      const day = blocked ? undefined : dayAt(columns(root, 'hday'), g.x, g.y)?.date
      const edge = blocked || !g.finger ? 0 : g.x < 28 ? -1 : g.x > innerWidth - 28 ? 1 : 0
      const target = day ?? (edge ? addDays(date, edge) : undefined)
      if (g.hover === target) return !!day
      g.hover = target
      clearTimeout(turn)
      if (target && target !== date) turn = window.setTimeout(() => latest.current.changeDay(target), 600)
      return !!day
    }

    function aim() {
      const g = gesture.current
      const { mobile, root } = latest.current
      if (!g?.lifted || !root.current) return
      const pool = root.current.querySelector('[data-pool]')?.getBoundingClientRect()
      const overPool = !!pool && inside(pool, g.x, g.y)
      const bottom = mobile && pool?.top ? pool.top : innerHeight
      if (!overPool && g.y >= bar + 48 && g.y <= bottom - 48) g.armed = true
      const outside = g.y < bar || g.y >= innerHeight || g.x < 0 || g.x >= innerWidth || (!overPool && g.y >= bottom)
      const strip = hover(g, root.current, overPool || outside)
      speed = overPool || strip ? 0 : edgeSpeed(g.y, bar, bottom, g.armed)
      if (speed && !frame) frame = requestAnimationFrame(scroll)
      const next = outside ? undefined : locate(g, latest.current, overPool)
      if (!same(g.target, next)) {
        g.target = next
        setView({ source: g.source, target: next })
      }
      if (label.current) position(label.current, g, mobile)
    }
    update.current = aim

    function scroll() {
      frame = 0
      const height = (document.scrollingElement ?? document.documentElement).scrollHeight
      if (!speed || (speed < 0 ? scrollY <= 0 : scrollY + innerHeight >= height)) return
      window.scrollBy(0, speed)
      aim()
    }

    function lift(g: Gesture) {
      if (g !== gesture.current || latest.current.disabled || !latest.current.ready) return finish()
      if ('block' in g.source && !editable(g.source.block)) {
        const feishu = g.source.block.source === 'feishu'
        notify(feishu ? '飞书日程不能在这里拖，请到飞书日历改时间' : '谷歌日历只读，请到谷歌日历改时间')
        ignoreClickUntil = Date.now() + 400
        return finish()
      }
      g.lifted = true
      latest.current.announce('')
      window.dispatchEvent(new Event('dragstart'))
      if (!g.mouse) navigator.vibrate?.(10)
      setView({ source: g.source })
      aim()
    }

    begin.current = (event, source) => {
      const { disabled, ready, first, last } = latest.current
      const { button, pointerId, pointerType, clientX: x, clientY: y } = event
      if (disabled || !ready || button !== 0 || second || gesture.current) return
      const finger = pointerType === 'touch'
      const mouse = !finger && pointerType !== 'pen'
      if (finger && source.kind === 'draw') return
      if ('block' in source) {
        const { block } = source
        if (block.busyOnly || block.allDay || Date.parse(block.end) - Date.parse(block.start) > 24 * hour
          || (!editable(block) && block.source === 'app')) return
        source = { ...source, block: { ...block } }
      }
      const column = event.currentTarget.closest<HTMLElement>('[data-day]')
      const grab = column?.dataset.day
        ? gridTime(column.dataset.day, y, column.getBoundingClientRect(), first, last, source.kind === 'draw') : 0
      origin = event.currentTarget
      const g = { id: pointerId, source, finger, mouse, x, y, grab, lifted: false, armed: false }
      gesture.current = g
      if (!mouse) hold = window.setTimeout(() => lift(g), 300)
    }

    function move(event: PointerEvent) {
      const g = gesture.current
      if (!g || g.id !== event.pointerId) return
      const { clientX: x, clientY: y } = event
      if (!g.lifted) {
        const distance = Math.hypot(g.x - x, g.y - y)
        if (!g.mouse) {
          if (distance > 8) finish()
          return
        }
        if (distance < 5) return
        lift(g)
        if (!g.lifted) return
      }
      g.x = x
      g.y = y
      aim()
    }

    const capture = { capture: true, signal }
    window.addEventListener('pointerdown', event => {
      ignoreClickUntil = 0
      second = !!gesture.current && gesture.current.id !== event.pointerId
      if (second) finish()
    }, capture)
    window.addEventListener('pointermove', move, capture)
    window.addEventListener('scroll', () => aim(), capture)
    window.addEventListener('pointerup', event => {
      if (event.pointerId !== gesture.current?.id) return
      if (gesture.current.lifted) move(event)
      finish(true)
    }, capture)
    window.addEventListener('pointercancel', () => finish(), capture)
    window.addEventListener('blur', () => finish(), { signal })
    window.addEventListener('keydown', event => {
      ignoreClickUntil = 0
      if (event.key === 'Escape' && gesture.current?.lifted) {
        event.stopImmediatePropagation()
        event.preventDefault()
        finish()
      }
    }, capture)
    window.addEventListener('click', event => {
      if (Date.now() >= ignoreClickUntil) return
      ignoreClickUntil = 0
      if (!event.detail && origin && event.target instanceof Element &&
          !event.target.contains(origin) && !origin.contains(event.target)) return
      event.stopImmediatePropagation()
      event.preventDefault()
    }, capture)
    document.addEventListener('contextmenu', event => {
      if (event.target instanceof Element && latest.current.root.current?.contains(event.target)
        && event.target.closest('[data-plan-drag]')) event.preventDefault()
    }, capture)
    document.addEventListener('touchstart', event => {
      if (event.touches.length > 1) finish()
    }, { ...capture, passive: true })
    // iOS decides at touchstart whether scrolling may be stopped later.
    document.addEventListener('touchmove', event => {
      const g = gesture.current
      if (!g) return
      if (g.lifted && event.cancelable) event.preventDefault()
      const touch = event.touches[0]
      if (touch && !g.lifted && g.finger && Math.hypot(touch.clientX - g.x, touch.clientY - g.y) > 8) finish()
    }, { ...capture, passive: false })
    return () => {
      controller.abort()
      finish(false, true)
    }
  }, [notify])

  return {
    press: (event: Press, source: Source) => begin.current(event, source),
    source: view?.source, target: view?.target === 'full' ? undefined : view?.target,
    label: view && <Label {...view} options={options} label={label} />,
  }
}
