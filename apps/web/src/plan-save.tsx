import { useContext, useEffect, useRef, useState } from 'react'
import type { Block, BlockWrite, FreeSlot } from '@ospa/contract'
import { refresh, request, RequestError } from './api'
import { hours, range, shanghai, weekday } from './dates'
import { useStatus } from './done'
import { makeSlot, overlap, type Source, type Target, type Work } from './drag'
import { editable } from './Schedule'
import { Notify, useWrite } from './ui'

type Visible = Extract<Block, { busyOnly: false }>
type Attempt = { rangeKey: string, source: Source, target: Target, preview: Visible, saved?: boolean }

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

function notice(source: Source, slot: FreeSlot, overlaps: Block[]) {
  const time = range(slot.start, slot.end)
  const when = weekday(shanghai(slot.start).slice(0, 10)) + ' ' + time
  const text = source.kind === 'pool'
    ? 'bucket' in source.item ? '已给「' + source.item.title + '」留出 ' + when + '，截止日期不变' : '已排到 ' + when
    : source.kind === 'resize' ? '已改成 ' + hours(minutes(slot)) + '，' + time : '已改到 ' + when
  return [text, overlap(slot, overlaps)].filter(Boolean).join('，')
}

export function usePlacement(blocks: Block[], onPlaced: (block: Block) => void, disabled = false, rangeKey = '') {
  const notify = useContext(Notify)
  const [attempt, setAttempt] = useState<Attempt>()
  const [undoing, setUndoing] = useState(false)
  const writing = useRef(false)
  const write = useWrite(() => setAttempt(old => old?.saved ? old : undefined))
  const status = useStatus(() => setAttempt(old => old && { ...old, saved: true }))
  const saving = write.busy || status.busy

  // 保存前发出的读取可能仍然返回旧版，等列表更新后再移除预览。
  const found = attempt && blocks.find(block => block.id === attempt.preview.id)
  const refreshed = attempt?.saved && (attempt.rangeKey !== rangeKey || found?.busyOnly || (attempt.target === 'pool'
    ? !found || found.status === 'cancelled' || found.version > attempt.preview.version
    : found && found.version >= attempt.preview.version))
  const pending = !refreshed && !found?.busyOnly && (attempt?.saved || saving) ? attempt?.preview : undefined
  const busy = saving || undoing || !!pending
  useEffect(() => {
    if (refreshed) setAttempt(undefined)
  }, [refreshed])

  function undo({ id, version }: BlockWrite, before?: FreeSlot) {
    const params = { id }
    const key = crypto.randomUUID()
    return async () => {
      if (writing.current) throw new Error('正在保存，请稍后重试。')
      setUndoing(true)
      try {
        if (before) {
          const slot = makeSlot(Date.parse(before.start), minutes(before))
          await request('PATCH /api/blocks/:id', { params, body: { ...slot, version } }, undefined, key)
        } else {
          await request('DELETE /api/blocks/:id', { params, query: { version } }, undefined, key)
        }
      } catch (error) {
        if (!(error instanceof RequestError) || error.detail.code !== 'conflict') throw error
        refresh()
        throw new Error('这段安排已有更新，请先查看最新时间。')
      } finally {
        setUndoing(false)
      }
      setAttempt(old => old?.preview.id === id ? undefined : old)
      refresh()
    }
  }

  async function place(source: Source, target: Target) {
    if (disabled || busy || writing.current || source.kind === 'draw') return
    const block = source.kind === 'pool' ? undefined : source.block
    if (block && !editable(block)) return
    writing.current = true
    try {
      if (target === 'pool') {
        if (source.kind !== 'move' || !block) return
        if (!block.task && !block.goal) return notify('这是安排，没有对应的任务，不能放回清单')
        setAttempt({ rangeKey, source, target, preview: { ...block, status: 'cancelled' } })
        return await status.abandon(block)
      }

      function after(result: BlockWrite, before?: FreeSlot) {
        const { overlaps, ...block } = result
        setAttempt({ rangeKey, source, target, preview: block, saved: true })
        notify(notice(source, block, overlaps), undo(result, before))
        onPlaced(block)
      }

      if (source.kind === 'pool') {
        const { item } = source
        const link = 'bucket' in item ? { goalId: item.id } : { taskId: item.id }
        setAttempt({ rangeKey, source, target, preview: preview(item, target) })
        await write.save('POST /api/blocks', { body: { ...target, ...link } }, undefined, result => after(result))
      } else if (block) {
        if (Date.parse(target.start) === Date.parse(block.start) && Date.parse(target.end) === Date.parse(block.end)) return
        setAttempt({ rangeKey, source, target, preview: { ...block, ...target } })
        await write.save('PATCH /api/blocks/:id', {
          params: { id: block.id }, body: { ...target, version: block.version },
        }, undefined, (result, replaced) => after(result, replaced && 'start' in replaced ? replaced : block))
      }
    } finally {
      writing.current = false
    }
  }

  const feedback = attempt && !attempt.saved && <div className="plan-save actions">
    {attempt.target === 'pool' ? status.feedback : write.feedback}
    {!busy && <button type="button" className="btn" disabled={disabled} onClick={() => place(attempt.source, attempt.target)}>重试</button>}
  </div>
  return { place, busy, feedback, pending }
}
