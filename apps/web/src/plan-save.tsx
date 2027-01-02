import { useContext, useEffect, useRef, useState } from 'react'
import type { Block, BlockStatus, BlockWrite, FreeSlot } from '@ospa/contract'
import { message, refresh, removeBlock, request, RequestError } from './api'
import { Conflict } from './Conflict'
import { hours, planDay, range, shanghai, weekday } from './dates'
import { makeSlot, overlap, sameSlot, type Source, type Target, type Work } from './drag'
import { editable, link } from './Schedule'
import { Dialog, Notify, Status, writeWithRetry } from './ui'

type Visible = Extract<Block, { busyOnly: false }>
type Attempt = {
  rangeKey: string, key: string, source: Source, target: Target, preview: Visible, before?: FreeSlot | BlockStatus
}
type Save = { attempt: Attempt } & (
  | { state: 'saving' | 'saved' }
  | { state: 'conflict', current: Block }
  | { state: 'failed', reason: string, missing: boolean }
)

function preview(item: Work, slot: FreeSlot): Visible {
  const { id, ref, title, visibility } = item
  const link = { id, ref, title }
  const now = new Date().toISOString()
  return {
    id: crypto.randomUUID(), ...slot, title, visibility, createdAt: now, updatedAt: now,
    owner: 'bucket' in item ? item.owner : item.assignee,
    goal: 'bucket' in item ? link : null, task: 'bucket' in item ? null : link,
    version: 0, busyOnly: false, allDay: false, canEdit: false, url: null,
    source: 'app', sync: 'none', status: 'planned',
  }
}

const minutes = ({ start, end }: FreeSlot) => (Date.parse(end) - Date.parse(start)) / 60_000
const cancelledElsewhere = '这段安排已在别处取消'

function changes(target: Target) {
  return target === 'pool' ? { status: 'cancelled' as const } : target
}

function notice(source: Source, slot: FreeSlot, overlaps: Block[]) {
  const time = range(slot.start, slot.end)
  const date = shanghai(slot.start).slice(0, 10)
  const day = planDay(date)
  const when = source.kind === 'resize' && day === weekday(date) ? time : day + ' ' + time
  const text = source.kind === 'pool'
    ? 'bucket' in source.item ? '已给「' + source.item.title + '」留出 ' + when + '，截止日期不变' : '已排到 ' + when
    : source.kind === 'resize' ? '已改成 ' + hours(minutes(slot)) + '，' + when : '已改到 ' + when
  return [text, overlap(slot, overlaps)].filter(Boolean).join('，')
}

export function usePlacement(blocks: Block[], onPlaced: (block: Block) => void, disabled = false, rangeKey = '',
  inRange?: (slot: FreeSlot) => boolean) {
  const notify = useContext(Notify)
  const [save, setSave] = useState<Save>()
  const attempt = save?.attempt
  const [undoing, setUndoing] = useState(false)
  const writing = useRef(false)
  const saving = save?.state === 'saving'

  // 保存前发出的读取可能仍然返回旧版，等列表更新后再移除预览。
  const found = attempt && blocks.find(block => block.id === attempt.preview.id)
  const refreshed = save?.state === 'saved' && attempt && (
    attempt.rangeKey !== rangeKey || inRange?.(attempt.preview) === false || found?.busyOnly
    || (attempt.target === 'pool' && !found) || (found && found.version >= attempt.preview.version)
  )
  const pending = !refreshed && !found?.busyOnly && (save?.state === 'saved' || saving) ? attempt?.preview : undefined
  const busy = saving || undoing || !!pending
  useEffect(() => {
    if (refreshed) setSave(undefined)
  }, [refreshed])

  function undo({ id, version }: BlockWrite, before?: FreeSlot | BlockStatus) {
    const params = { id }
    const key = crypto.randomUUID()
    return async () => {
      if (writing.current) throw new Error('正在保存，请稍后重试。')
      setUndoing(true)
      try {
        if (before) {
          const change = typeof before === 'string' ? { status: before } : makeSlot(Date.parse(before.start), minutes(before))
          await writeWithRetry('PATCH /api/blocks/:id', { params, body: { ...change, version } }, key, 'undo')
        } else {
          await removeBlock(id, version, key)
        }
      } catch (error) {
        if (!(error instanceof RequestError) || error.detail.code !== 'conflict') throw error
        refresh()
        throw new Error('这段安排已有更新，请先查看最新时间。')
      } finally {
        setUndoing(false)
      }
      setSave(old => old?.attempt.preview.id === id ? undefined : old)
      refresh()
    }
  }

  function reload(cancelled: boolean) {
    setSave(undefined)
    refresh()
    notify(cancelled ? cancelledElsewhere : '已采用最新内容')
  }

  function place(source: Source, target: Target) {
    if (disabled || busy || writing.current || source.kind === 'draw') return
    const next = { rangeKey, source, target, key: crypto.randomUUID() }
    if (source.kind === 'pool') {
      if (target !== 'pool') return submit({ ...next, preview: preview(source.item, target) })
      return
    }
    const { block } = source
    if (!editable(block)) return
    if (block.status === 'cancelled') return reload(true)
    if (target === 'pool') {
      if (source.kind !== 'move') return
      if (!block.task && !block.goal) return notify('这是安排，没有对应的任务，不能放回清单')
    } else if (sameSlot(target, block)) return
    return submit({ ...next, preview: { ...block, ...changes(target) }, before: target === 'pool' ? block.status : block })
  }

  async function submit(next: Attempt) {
    if (disabled || busy || writing.current) return
    const { source, target, key, preview } = next
    writing.current = true
    setSave({ state: 'saving', attempt: next })
    try {
      const result = source.kind === 'pool' && target !== 'pool'
        ? await request('POST /api/blocks', { body: { ...target, ...link(source.item) } }, undefined, key)
        : await request('PATCH /api/blocks/:id', {
          params: { id: preview.id }, body: { ...changes(target), version: preview.version },
        }, undefined, key)
      const { overlaps, ...block } = result
      if (target !== 'pool' && block.status === 'cancelled') return reload(true)
      setSave({ state: 'saved', attempt: { ...next, preview: block } })
      const revert = undo(result, next.before)
      if (target === 'pool') {
        notify('已取消排期，' + (block.task ? '任务' : '目标') + '还在', revert)
      } else {
        notify(notice(source, block, overlaps), revert)
        onPlaced(block)
      }
      refresh()
    } catch (error) {
      const detail = error instanceof RequestError ? error.detail : undefined
      const current = detail?.code === 'conflict' && detail.current
      if (current && 'busyOnly' in current && source.kind !== 'pool') {
        setSave({ state: 'conflict', attempt: next, current })
      } else {
        const missing = detail?.code === 'not_found'
        setSave({ state: 'failed', attempt: next, missing, reason: missing ? '这条记录已不存在。' : message(error) })
      }
    } finally {
      writing.current = false
    }
  }

  let feedback
  if (save?.state === 'failed') {
    feedback = <div className="plan-save actions">
      <div role="alert"><Status kind="bad">{save.reason}</Status></div>
      {!save.missing && <button type="button" className="btn" disabled={disabled || busy} onClick={() => submit(save.attempt)}>重试</button>}
      <button type="button" className="btn" onClick={() => setSave(undefined)}>关闭</button>
    </div>
  } else if (save?.state === 'conflict') {
    const { current, attempt } = save
    const { target } = attempt
    const cancelled = current.status === 'cancelled'
    const cancel = () => cancelled ? reload(true) : setSave(undefined)
    const overwrite = () => {
      if (cancelled || !editable(current)) return reload(cancelled)
      // 上一次写入成功但答复丢失时，最新时间就是落点，保留移动前的时间供撤回。
      const before = target === 'pool' ? current.status : sameSlot(current, target) ? attempt.before : current
      void submit({ ...attempt, before, key: crypto.randomUUID(), preview: { ...current, ...changes(target) } })
    }
    const mine = target === 'pool' ? changes(target) : { ...target, status: attempt.preview.status }
    feedback = <Dialog title="保存冲突" onClose={cancel}>
      {cancelled ? <p>{cancelledElsewhere}</p> : current.canEdit && target !== 'pool' &&
        current.status !== attempt.preview.status && <p>「保留我的」只改时间，不改状态。</p>}
      <Conflict current={current} mine={mine} mineLabel="我的版本" labels={new Map()} deleting={false}
        reload={() => reload(cancelled)} overwrite={overwrite} cancel={cancel} />
    </Dialog>
  }
  return { place, busy, feedback, pending }
}
