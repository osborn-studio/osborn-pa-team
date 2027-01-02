import { useRef, useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Block, Task } from '@ospa/contract'
import { addDays } from './dates'
import type { Source } from './drag'
import { now, self } from './fake'
import { usePointer } from './plan-pointer'
import { Notify } from './ui'

const date = '2027-01-05'
const stamp = (time: string, day = date) => day + 'T' + time + ':00+08:00'
const base = { version: 1, createdAt: now, updatedAt: now, canEdit: true, visibility: 'managers', goal: null } as const
const block = {
  ...base, id: crypto.randomUUID(), owner: self, title: '评审', busyOnly: false, allDay: false,
  status: 'planned', task: null, source: 'app', sync: 'synced', url: null,
  start: stamp('10:00'), end: stamp('11:00'),
} as const satisfies Block
const task: Task = {
  ...base, id: crypto.randomUUID(), title: '提纲', creator: self, assignee: self, ref: 'T-1',
  note: '', doneAt: null, nextBlockAt: null, dueDate: '2027-01-04', project: null, keyResult: null,
  parent: null, status: 'todo', subtasks: { total: 0, done: 0 },
}
const onDrop = vi.fn()
const onTap = vi.fn()
const notify = vi.fn()
const announce = vi.fn()
const start = vi.fn()
const end = vi.fn()
const mouse = { pointerType: 'mouse', pointerId: 1, button: 0, buttons: 1, clientX: 200, clientY: 180 }
const finger = { ...mouse, pointerType: 'touch' }
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })

function Plan({ source, ready = true, rangeKey = date, dayView = true }: {
  source: Source, ready?: boolean, rangeKey?: string, dayView?: boolean,
}) {
  const root = useRef<HTMLDivElement>(null)
  const [day, changeDay] = useState(date)
  const { press, label } = usePointer({
    root, ready, rangeKey, disabled: false, mobile: true, date: day, dayView, first: 9, last: 19,
    blocks: [block], now: Date.parse(stamp('13:00')), changeDay, onDrop, announce,
  })
  return <div ref={root}>
    <div data-pool="" />
    <div data-hday="2027-01-07" />
    <div data-day={day}>
      <button data-plan-drag="" onPointerDown={e => press(e, source)} onClick={onTap}>拖动</button>
    </div>
    <div data-mday="2027-01-06" />
    <output>{day}</output>
    {label}
  </div>
}

const page = (source: Source = { kind: 'move', block }, ready = true, rangeKey = date) =>
  <Notify.Provider value={notify}><Plan source={source} ready={ready} rangeKey={rangeKey} /></Notify.Provider>

let top = 100
beforeEach(() => {
  top = 100
  vi.useFakeTimers()
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute('data-pool')) return new DOMRect(0, 700, 400, 52)
    if (this.hasAttribute('data-day')) return new DOMRect(100, top, 300, 600)
    if (this.hasAttribute('data-hday')) return new DOMRect(200, 60, 60, 40)
    if (this.hasAttribute('data-mday')) return new DOMRect(400, 100, 60, 100)
    return new DOMRect()
  })
  vi.spyOn(window, 'scrollBy').mockImplementation(() => {})
  window.addEventListener('dragstart', start)
  window.addEventListener('dragend', end)
})

afterEach(() => {
  cleanup()
  window.removeEventListener('dragstart', start)
  window.removeEventListener('dragend', end)
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

it.each(['touch', 'pen'])('%s 先移动不拦滚动，轻点仍能打开，按住 300 毫秒后才拦滚动', pointerType => {
  render(page())
  const button = screen.getByRole('button')
  const input = { ...finger, pointerType }
  fireEvent.pointerDown(button, input)
  advance(299)
  expect(fireEvent.touchMove(document, { cancelable: true })).toBe(true)
  fireEvent.pointerMove(button, { ...input, clientX: 209 })
  advance(300)
  expect(start).not.toHaveBeenCalled()
  fireEvent.pointerUp(button, input)
  fireEvent.pointerDown(button, input)
  fireEvent.pointerUp(button, input)
  fireEvent.click(button)
  expect(onTap).toHaveBeenCalledOnce()

  fireEvent.pointerDown(button, input)
  fireEvent.pointerMove(button, { ...input, clientX: 208 })
  advance(300)
  expect(start).toHaveBeenCalledOnce()
  expect(fireEvent.touchMove(document, { cancelable: true })).toBe(false)
  fireEvent.pointerMove(window, { ...input, clientY: 240 })
  fireEvent.pointerUp(window, { ...input, clientY: 240 })
  fireEvent.click(button)
  expect(onDrop).toHaveBeenCalledWith({ kind: 'move', block }, { start: stamp('11:00'), end: stamp('12:00') })
  expect(onTap).toHaveBeenCalledOnce()
  expect(end).toHaveBeenCalledOnce()
  expect(fireEvent.touchMove(document, { cancelable: true })).toBe(true)
})

it('只用鼠标主键，移动 5px 才开始，原地松开不写', () => {
  render(page())
  const button = screen.getByRole('button')
  fireEvent.pointerDown(button, { ...mouse, button: 2 })
  fireEvent.pointerMove(window, { ...mouse, clientX: 230 })
  fireEvent.pointerUp(window, mouse)
  fireEvent.pointerDown(button, mouse)
  fireEvent.pointerMove(window, { ...mouse, clientX: 204 })
  expect(start).not.toHaveBeenCalled()
  fireEvent.pointerMove(window, { ...mouse, clientX: 205 })
  expect(start).toHaveBeenCalledOnce()
  fireEvent.pointerUp(window, { ...mouse, clientX: 206 })
  expect(onDrop).not.toHaveBeenCalled()
  expect(end).toHaveBeenCalledOnce()
})

it.each(['escape', 'cancel', 'blur', 'outside', 'second', 'touchstart', 'unmount'])('%s 会取消拖动并恢复轮询', how => {
  const { unmount } = render(page())
  fireEvent.pointerDown(screen.getByRole('button'), finger)
  advance(300)
  if (how === 'escape') {
    const bubble = vi.fn()
    document.addEventListener('keydown', bubble)
    fireEvent.keyDown(document, { key: 'Escape' })
    document.removeEventListener('keydown', bubble)
    expect(bubble).not.toHaveBeenCalled()
  }
  if (how === 'cancel') fireEvent.pointerCancel(window, finger)
  if (how === 'blur') fireEvent.blur(window)
  if (how === 'outside') fireEvent.pointerUp(window, { ...finger, clientX: 700 })
  if (how === 'second') fireEvent.pointerDown(screen.getByRole('button'), { ...finger, pointerId: 2 })
  if (how === 'touchstart') fireEvent.touchStart(document, { touches: [{}, {}] })
  if (how === 'unmount') unmount()
  advance(500)
  fireEvent.pointerUp(window, { ...finger, clientY: 240 })
  expect(onDrop).not.toHaveBeenCalled()
  expect(end).toHaveBeenCalledOnce()
  if (how !== 'unmount') expect(announce).toHaveBeenCalledWith('已取消，没有改动')
  expect(notify).not.toHaveBeenCalled()
})

it('停留在日期上切日，手指留在边缘能连续换日，刷新后仍用原版本', () => {
  const { rerender } = render(page())
  const button = screen.getByRole('button')
  fireEvent.pointerDown(button, finger)
  advance(300)
  fireEvent.pointerMove(window, { ...finger, clientX: 215, clientY: 85 })
  advance(599)
  expect(screen.getByText(date)).toBeTruthy()
  advance(1)
  expect(screen.getByText('2027-01-07')).toBeTruthy()
  fireEvent.pointerMove(window, { ...finger, clientX: 12 })
  advance(600)
  expect(screen.getByText('2027-01-06')).toBeTruthy()
  advance(600)
  expect(screen.getByText(date)).toBeTruthy()
  fireEvent.pointerMove(window, { ...finger, clientY: 240 })
  const updated = { kind: 'move', block: { ...block, version: 3 } } as const
  rerender(page(updated, false, 'next'))
  expect(screen.queryByText('周二 11:00–12:00')).toBeNull()
  rerender(page(updated, true, 'next'))
  expect(start).toHaveBeenCalledTimes(2)
  expect(button.isConnected).toBe(true)
  expect(screen.getByText('周二 11:00–12:00')).toBeTruthy()
  fireEvent.pointerUp(window, { ...finger, clientY: 240 })
  expect(onDrop).toHaveBeenCalledWith({ kind: 'move', block }, { start: stamp('11:00'), end: stamp('12:00') })
})

it('清单中的任务给出重叠、超过截止日和过去的提醒，仍可放下', () => {
  const source = { kind: 'pool', item: task, length: 30 } as const
  render(page(source))
  fireEvent.pointerDown(screen.getByRole('button'), mouse)
  fireEvent.pointerMove(window, { ...mouse, clientY: 100 })
  expect(screen.getByText('周二 9:00–9:30')).toBeTruthy()
  fireEvent.pointerMove(window, { ...mouse, clientY: 190 })
  expect(screen.getByText('周二 10:30–11:00')).toBeTruthy()
  expect(screen.getByText('和「评审」时间重叠')).toBeTruthy()
  expect(screen.getByText('这个时间在截止日期（1 月 4 日）之后')).toBeTruthy()
  expect(screen.getByText('这个时间已经过去')).toBeTruthy()
  fireEvent.pointerUp(window, { ...mouse, clientY: 190 })
  expect(onDrop).toHaveBeenCalledWith(source, { start: stamp('10:30'), end: stamp('11:00') })
})

it('只有日历读好后才允许放下', () => {
  const { rerender } = render(page())
  fireEvent.pointerDown(screen.getByRole('button'), mouse)
  fireEvent.pointerMove(window, { ...mouse, clientY: 190 })
  rerender(page(undefined, false, 'other'))
  fireEvent.pointerUp(window, { ...mouse, clientY: 250 })
  expect(onDrop).not.toHaveBeenCalled()
  expect(announce).toHaveBeenCalledWith('已取消，没有改动')
  expect(notify).not.toHaveBeenCalled()
})

it('视图滚动时重新计算落点，手不动也能看到新时间', () => {
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(1600)
  render(page())
  fireEvent.pointerDown(screen.getByRole('button'), mouse)
  fireEvent.pointerMove(window, { ...mouse, clientY: 270 })
  top = 40
  fireEvent.scroll(window)
  advance(20)
  expect(screen.getByText('周二 12:30–13:30')).toBeTruthy()
  fireEvent.pointerMove(window, { ...mouse, clientY: 685 })
  advance(20)
  expect(window.scrollBy).toHaveBeenCalled()
})

it('拖到月格保留时间，拖到清单传递目标', () => {
  render(page())
  fireEvent.pointerDown(screen.getByRole('button'), mouse)
  fireEvent.pointerMove(window, { ...mouse, clientX: 410 })
  expect(screen.getByText('周三 10:00–11:00')).toBeTruthy()
  fireEvent.pointerUp(window, { ...mouse, clientX: 410 })
  expect(onDrop).toHaveBeenCalledWith({ kind: 'move', block }, {
    start: stamp('10:00', addDays(date, 1)), end: stamp('11:00', addDays(date, 1)),
  })
  fireEvent.pointerDown(screen.getByRole('button'), mouse)
  fireEvent.pointerMove(window, { ...mouse, clientY: 710 })
  fireEvent.pointerUp(window, { ...mouse, clientY: 710 })
  expect(onDrop).toHaveBeenLastCalledWith({ kind: 'move', block }, 'pool')
})

it('手指不在空白处画时段，笔按住能画并显示时长', () => {
  render(page({ kind: 'draw', date }))
  const button = screen.getByRole('button')
  fireEvent.pointerDown(button, finger)
  advance(300)
  expect(start).not.toHaveBeenCalled()
  fireEvent.pointerUp(window, finger)
  const pen = { ...finger, pointerType: 'pen' }
  fireEvent.pointerDown(button, pen)
  advance(300)
  fireEvent.pointerMove(window, { ...pen, clientY: 265 })
  expect(screen.getByText('周二 10:15–11:45，1.5 小时')).toBeTruthy()
})

const fixed: Block[] = [
  { ...block, source: 'feishu', canEdit: false }, { ...block, source: 'google', canEdit: false },
  { ...block, allDay: true }, { ...block, end: stamp('11:00', addDays(date, 1)) },
  { id: 'hidden', owner: self, start: block.start, end: block.end, busyOnly: true, allDay: false },
  { ...block, canEdit: false },
]
it.each(fixed)('不能拖动 $source 全天=$allDay 隐藏=$busyOnly 结束=$end', item => {
  render(page({ kind: 'move', block: item }))
  const button = screen.getByRole('button')
  fireEvent.pointerDown(button, mouse)
  fireEvent.pointerMove(window, { ...mouse, clientY: 210 })
  fireEvent.pointerMove(window, { ...mouse, clientY: 230 })
  fireEvent.pointerUp(window, { ...mouse, clientY: 230 })
  expect(start).not.toHaveBeenCalled()
  expect(onDrop).not.toHaveBeenCalled()
  if (item.source === 'feishu') {
    expect(notify).toHaveBeenCalledOnce()
    expect(notify).toHaveBeenCalledWith('飞书日程不能在这里拖，请到飞书日历改时间')
  }
})

it('拖完只吞掉对应的点击，对话框和提示里的键盘按钮仍可操作', () => {
  const undo = vi.fn()
  render(<>{page()}<button onClick={undo}>撤回</button></>)
  fireEvent.pointerDown(screen.getByText('拖动'), mouse)
  fireEvent.pointerMove(window, { ...mouse, clientY: 235 })
  fireEvent.pointerUp(window, { ...mouse, clientY: 235 })
  fireEvent.click(screen.getByText('撤回'))
  expect(undo).toHaveBeenCalledOnce()
})

it('触摸移动早于指针移动时也会取消长按，手指不会锁住滚动', () => {
  render(page())
  const button = screen.getByRole('button')
  expect(fireEvent.contextMenu(button)).toBe(false)
  fireEvent.pointerDown(button, finger)
  expect(fireEvent.touchMove(document, { touches: [{ clientX: 202, clientY: 201 }] })).toBe(true)
  advance(500)
  expect(start).not.toHaveBeenCalled()
})

it('从下边缘改时长，放下时仍保持原开始时间', () => {
  const source = { kind: 'resize', block } as const
  render(page(source))
  fireEvent.pointerDown(screen.getByRole('button'), { ...mouse, clientY: 216 })
  fireEvent.pointerMove(window, { ...mouse, clientY: 246 })
  expect(screen.getByText('周二 10:00–11:30，1.5 小时')).toBeTruthy()
  fireEvent.pointerUp(window, { ...mouse, clientY: 246 })
  expect(onDrop).toHaveBeenCalledWith(source, { start: block.start, end: stamp('11:30') })
})

it('已到页面顶部时不继续要求向上滚动', () => {
  render(page())
  fireEvent.pointerDown(screen.getByRole('button'), mouse)
  fireEvent.pointerMove(window, { ...mouse, clientY: 5 })
  advance(100)
  expect(window.scrollBy).not.toHaveBeenCalled()
})
