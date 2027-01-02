import type { Goal, Task } from '@ospa/contract'
import { calendarDate, today } from './dates'
import { Status } from './ui'

type Item = Pick<Task | Goal, 'status' | 'dueDate'>

function due({ status, dueDate }: Item) {
  if (!dueDate) return null
  const now = today()
  const active = status !== 'done' && status !== 'cancelled'
  const date = dueDate === now ? '今天' : calendarDate(dueDate, now)
  if (active && dueDate < now) return { kind: 'bad', text: date + '到期，已逾期' } as const
  return { kind: active && dueDate === now ? 'warn' : null, text: date + '到期' } as const
}

export function dueText(item: Item) {
  return due(item)?.text ?? ''
}

export function DueStatus({ item }: { item: Item }) {
  const value = due(item)
  if (!value) return null
  return value.kind ? <Status kind={value.kind}>{value.text}</Status> : value.text
}
