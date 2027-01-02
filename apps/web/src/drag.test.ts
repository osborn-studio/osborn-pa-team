import type { Block } from '@ospa/contract'
import { expect, it } from 'vitest'
import { addDays } from './dates'
import {
  dayAt, dragSlot, edgeSpeed, firstSlot, freeSlots, gridTime, makeSlot, monthSlot, overlap, slotAt,
} from './drag'
import { now, self } from './fake'

const date = '2027-01-31'
const next = addDays(date, 1)
const slot = (start: string, end: string, day = date) => ({
  start: day + 'T' + start + ':00+08:00',
  end: (end <= start ? addDays(day, 1) : day) + 'T' + end + ':00+08:00',
})
const instant = (time: string, day = date) => Date.parse(day + 'T' + time + ':00+08:00')
const block = {
  id: crypto.randomUUID(), ...slot('10:02', '11:12'), owner: self, busyOnly: false, allDay: false,
  version: 1, createdAt: now, updatedAt: now, canEdit: true, visibility: 'managers', url: null,
  title: '客户评审会', goal: null, task: null, source: 'app', status: 'planned', sync: 'synced',
} as const satisfies Block

it('列有边界，手机和电脑按各自的高度计算上海时间', () => {
  const rect = { left: 120, right: 250, top: 30, bottom: 630, height: 600 }
  const columns = [{ date, rect }, { date: next, rect: { ...rect, left: 250, right: 400 } }]
  expect(dayAt(columns, 200, 50)?.date).toBe(date)
  expect(dayAt(columns, 250, 50)?.date).toBe(next)
  expect(dayAt(columns, 400, 50)).toBeUndefined()
  expect(dayAt(columns, 200, 631)).toBeUndefined()
  expect(gridTime(next, 122, { top: 30, height: 920 }, 9, 19)).toBe(instant('10:00', next))
  expect(slotAt(date, 148, rect, 9, 19)).toEqual(slot('10:30', '11:00'))
  expect(slotAt(date, 148, rect, 9, 19, 60)).toEqual(slot('10:45', '11:45'))
  expect(slotAt(date, 629, rect, 9, 19, 90)).toEqual(slot('17:30', '19:00'))
  expect(makeSlot(instant('23:30'), 30)).toEqual(slot('23:30', '00:00'))
})

it('保留抓取点，跨午夜时能从次日移动，不强行收进一列', () => {
  const source = { kind: 'move', block: { ...block, ...slot('23:30', '00:30') } } as const
  const grab = instant('00:10', next)
  const move = (day: string, time: string) => dragSlot(source, grab, day, instant(time, day), 0, 24, false)
  expect(move(next, '10:27')).toEqual(slot('09:45', '10:45', next))
  expect(move(date, '23:55')).toEqual(slot('23:15', '00:15'))
  expect(move(next, '00:11')).toEqual(slot('23:30', '00:30'))
  expect(monthSlot(source, next, [], grab)).toEqual(slot('23:30', '00:30', next))
})

it.each([[date, '22:30', '22:45'], [next, '01:00', '01:15']])('跨夜安排从 %s 移动一刻钟仍是四小时', (day, grab, at) => {
  const source = { kind: 'move', block: { ...block, ...slot('22:00', '02:00') } } as const
  expect(dragSlot(source, instant(grab, day), day, instant(at, day), 0, 24, false)).toEqual(slot('22:15', '02:15'))
})

it('恰好在午夜结束仍算当天安排，不能拖过午夜', () => {
  const source = { kind: 'move', block: { ...block, ...slot('22:00', '00:00') } } as const
  expect(dragSlot(source, instant('22:10'), date, instant('22:25'), 0, 24, false)).toEqual(slot('22:00', '00:00'))
})

it('日视图换天后工作时间比原安排短，单日安排仍留在目标日内', () => {
  const source = { kind: 'move', block: { ...block, ...slot('01:00', '23:00') } } as const
  expect(dragSlot(source, instant('12:00'), next, instant('16:00', next), 9, 19, false))
    .toEqual(slot('02:00', '00:00', next))
})

it('不足半格保留非整刻时间，移动后对齐且保留原时长', () => {
  const source = { kind: 'move', block } as const
  const move = (time: string) => dragSlot(source, instant('10:15'), date, instant(time), 9, 19, false)
  expect(move('10:22')).toEqual(slot('10:02', '11:12'))
  expect(move('10:07')).toEqual(slot('10:00', '11:10'))
  expect(move('10:26')).toEqual(slot('10:15', '11:25'))
  expect(move('18:58')).toEqual(slot('17:50', '19:00'))
})

it('拖动边缘时保留起点和抓取偏移，最短 15 分钟，手指最短半小时，最长一天', () => {
  const source = { kind: 'resize', block: { ...block, ...slot('23:30', '00:30') } } as const
  const resize = (time: string, touch = false) =>
    dragSlot(source, instant('00:24', next), next, instant(time, next), 0, 24, touch)
  expect(resize('00:28')).toEqual(slot('23:30', '00:30'))
  expect(resize('01:08')).toEqual(slot('23:30', '01:15'))
  expect(resize('23:55')).toEqual(slot('23:30', '23:30'))
  const short = { kind: 'resize', block: { ...block, ...slot('10:00', '11:00') } } as const
  for (const touch of [false, true]) {
    expect(dragSlot(short, instant('10:55'), date, instant('09:30'), 9, 19, touch))
      .toEqual(slot('10:00', touch ? '10:30' : '10:15'))
  }
})

it('空白处可以向上画，贴底画不跨日', () => {
  const draw = { kind: 'draw', date } as const
  expect(dragSlot(draw, instant('12:03'), date, instant('10:13'), 9, 19, false))
    .toEqual(slot('10:15', '12:00'))
  expect(dragSlot(draw, instant('23:58'), date, instant('23:59'), 0, 24, false))
    .toEqual(slot('23:45', '00:00'))
})

it('空档合并乱序、嵌套和跨日安排，计入忙碌、已完成和全天，忽略已取消', () => {
  const busy: Block = { id: 'b', owner: self, busyOnly: true, allDay: false, ...slot('10:45', '13:10') }
  const events: Block[] = [
    busy, { ...block, ...slot('11:00', '11:15') }, { ...block, ...slot('09:45', '11:15'), status: 'done' },
    { ...block, ...slot('16:00', '17:00'), status: 'cancelled' }, { ...block, ...slot('18:45', '00:15') },
  ]
  expect(freeSlots(date, events, 30)).toEqual([slot('09:00', '09:30'), slot('13:10', '13:40')])
  expect(firstSlot(date, events, 60, instant('08:00'))).toEqual(slot('13:10', '14:10'))
  expect(freeSlots(date, events, 30, instant('09:16'))).toEqual([slot('13:10', '13:40')])
  expect(freeSlots(date, events, 90, instant('13:32'))).toEqual([slot('13:45', '15:15')])
  expect(freeSlots(date, events, 30, instant('00:00', next))).toEqual([])
  const all = [{ ...block, ...slot('00:00', '00:00'), allDay: true }]
  expect(freeSlots(date, all, 30)).toEqual([])
  expect(firstSlot(date, all, 60, instant('00:00', next))).toEqual(slot('09:00', '10:00'))
})

it('今天只选现在之后的空档，其他日期沿用原来的起点', () => {
  const afternoon = instant('15:07')
  const events = [{ ...block, ...slot('15:30', '16:00') }]
  expect(firstSlot(date, events, 30, afternoon)).toEqual(slot('16:00', '16:30'))
  expect(firstSlot(date, events, 30, instant('15:07', next))).toEqual(slot('09:00', '09:30'))
  expect(firstSlot(next, [], 30, afternoon)).toEqual(slot('09:00', '09:30', next))
})

it('今天排满时退到下一刻钟，整段放不下就不再提供时间', () => {
  const full = [{ ...block, ...slot('09:00', '19:00') }]
  expect(firstSlot(date, full, 60, instant('15:07'))).toEqual(slot('15:15', '16:15'))
  expect(firstSlot(date, full, 30, instant('15:15'))).toEqual(slot('15:30', '16:00'))
  expect(firstSlot(date, [], 30, instant('23:20'))).toEqual(slot('23:30', '00:00'))
  expect(firstSlot(date, [], 30, instant('23:31'))).toBeUndefined()
})

it('重叠不计自己、全天、已取消或首尾相接的安排', () => {
  const events: Block[] = [
    block, { ...block, id: 'b', allDay: true }, { ...block, id: 'c', status: 'cancelled' },
    { ...block, id: 'd', ...slot('11:12', '12:00') },
  ]
  expect(overlap(block, events, block.id)).toBe('')
  expect(overlap(block, events)).toBe('和「客户评审会」时间重叠')
  expect(overlap(slot('11:00', '11:15'), events)).toBe('和「客户评审会」等 2 件时间重叠')
})

it('进入可滚动区域后才启动，越靠近边界滚得越快', () => {
  expect(edgeSpeed(590, 56, 600, false)).toBe(0)
  expect(edgeSpeed(240, 56, 600, true)).toBe(0)
  expect(edgeSpeed(60, 56, 600, true)).toBeLessThan(edgeSpeed(84, 56, 600, true))
  expect(edgeSpeed(84, 56, 600, true)).toBeLessThan(0)
  expect(edgeSpeed(595, 56, 600, true)).toBeGreaterThan(edgeSpeed(570, 56, 600, true))
  expect(edgeSpeed(570, 56, 600, true)).toBeGreaterThan(0)
})

it('保留原时间的秒与毫秒，任意月份都能生成上海时间', () => {
  expect(makeSlot(Date.parse('2026-12-31T15:01:06.123Z'), 60)).toEqual({
    start: '2026-12-31T23:01:06.123+08:00', end: '2027-01-01T00:01:06.123+08:00',
  })
  expect(freeSlots('1969-12-31', [], 60)).toEqual([slot('09:00', '10:00', '1969-12-31')])
})
