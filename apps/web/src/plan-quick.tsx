import { useContext, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react'
import type { Block, BlockWrite, FreeSlot, Task } from '@ospa/contract'
import { listen } from './events'
import { message, refresh, removeBlock, request, RequestError } from './api'
import { monthDay, planDay, range, shanghai, weekday } from './dates'
import { overlap } from './drag'
import { Icon } from './icons'
import { Notify, panelHistory, replacePanelLink, SaveButton, Status, useQuestion } from './ui'

type Draft = { type: 'task' | 'block', title: string, slot: FreeSlot }
type PartialSave = { reason: string, task: Task }

function undoCreation(block: BlockWrite, task?: Task) {
  const blockKey = crypto.randomUUID()
  const taskKey = task && crypto.randomUUID()
  let removed = false
  return async () => {
    try {
      if (!removed) {
        await removeBlock(block.id, block.version, blockKey)
        removed = true
      }
      if (task) await request('DELETE /api/tasks/:id', { params: { id: task.id }, query: { version: task.version } }, undefined, taskKey)
    } catch (error) {
      if (removed && error instanceof RequestError && error.detail.code === 'not_found') return
      const reason = error instanceof RequestError && error.detail.code === 'conflict'
        ? '记录已有新的修改，请刷新后查看。' : message(error)
      throw new Error((removed ? '时间已取消，任务还在。' : '') + reason)
    } finally {
      refresh()
    }
  }
}

// 两个接口分别保留防重复编号。建好任务后，重试只接着写安排。
function useCreateWithTime() {
  const notify = useContext(Notify)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [failed, setFailed] = useState<PartialSave>()
  const keys = useRef(new Map<string, string>())
  function key(body: object) {
    const input = JSON.stringify(body)
    if (!keys.current.has(input)) keys.current.set(input, crypto.randomUUID())
    return keys.current.get(input)!
  }

  async function save(draft: Draft): Promise<boolean> {
    const { type, title, slot } = draft
    const date = shanghai(slot.start).slice(0, 10)
    let task = failed?.task
    setBusy(true)
    setError('')
    try {
      if (type === 'task' && !task) {
        const body = { title }
        task = await request('POST /api/tasks', { body }, undefined, key(body))
      }
      const body = task ? { ...slot, taskId: task.id } : { ...slot, title }
      const block = await request('POST /api/blocks', { body }, undefined, key(body))
      const when = planDay(date) + ' ' + range(slot.start, slot.end)
      const warning = overlap(slot, block.overlaps)
      notify((task ? '任务' : '安排') + '已建好，排在' + when + (warning ? '，' + warning : ''), undoCreation(block, task))
      refresh()
      return true
    } catch (e) {
      if (task) setFailed({ reason: message(e), task })
      else setError(message(e))
      return false
    } finally {
      setBusy(false)
    }
  }

  const feedback = error && <div role="alert"><Status kind="bad">{error}</Status></div>
  return { save, busy, feedback, failed }
}

function place(form: HTMLFormElement, mobile: boolean) {
  const viewport = window.visualViewport
  const style = getComputedStyle(form)
  const gap = parseFloat(style.getPropertyValue('--os-s2')) || 0
  const bar = parseFloat(style.getPropertyValue('--os-bar')) || 0
  const left = viewport?.offsetLeft ?? 0
  const top = Math.max(bar, viewport?.offsetTop ?? 0) + gap
  const bottom = (viewport?.offsetTop ?? 0) + (viewport?.height ?? innerHeight)
  const drawer = mobile && document.querySelector('[data-pool]')?.getBoundingClientRect()
  const limit = Math.min(bottom, drawer && drawer.height ? drawer.top : bottom) - gap
  const width = viewport?.width ?? innerWidth
  form.style.maxHeight = Math.max(0, limit - top) + 'px'
  form.style.maxWidth = Math.max(0, width - gap * 2) + 'px'
  const w = form.offsetWidth
  const h = form.offsetHeight
  let x = left + (width - w) / 2
  let y = (top + limit - h) / 2
  const anchor = document.querySelector('.plan-preview')?.getBoundingClientRect()
  if (anchor) {
    if (mobile) y = anchor.bottom + gap + h <= limit ? anchor.bottom + gap : anchor.top - h - gap
    else {
      x = anchor.right + gap + w <= left + width - gap ? anchor.right + gap : anchor.left - w - gap
      y = anchor.top
    }
  }
  form.style.left = Math.max(left + gap, Math.min(x, left + width - w - gap)) + 'px'
  form.style.top = Math.max(top, Math.min(y, limit - h)) + 'px'
}

export function Quick({ slot, blocks, close, more, mobile, onBusy, disabled = false, dated = false }: {
  slot: FreeSlot, blocks: Block[], close: () => void, mobile: boolean, disabled?: boolean, dated?: boolean,
  more: (type: Draft['type'], title: string, slot: FreeSlot) => void, onBusy: (busy: boolean) => void,
}) {
  const [type, setType] = useState<Draft['type']>('task')
  const [title, setTitle] = useState('')
  const [invalid, setInvalid] = useState(false)
  const { save, failed, feedback, busy } = useCreateWithTime()
  const { askDiscard, question } = useQuestion()
  const form = useRef<HTMLFormElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const composing = useRef(false)
  const errorId = useId()
  const date = shanghai(slot.start).slice(0, 10)
  const day = planDay(date)
  const warning = overlap(slot, blocks)
  const label = (type === 'task' ? '任务' : '安排') + '名称'

  const browserBack = useEffectEvent((stay: () => void) => {
    if (busy) return stay()
    if (failed || !title.trim()) return dismiss()
    stay()
    askDiscard(dismiss)
  })
  useLayoutEffect(() => {
    const origin = document.activeElement
    const panel = panelHistory(location.href, browserBack)
    return () => {
      panel.release()
      if (origin instanceof HTMLElement && origin.isConnected) origin.focus({ preventScroll: true })
    }
  }, [])
  useLayoutEffect(() => { input.current?.focus({ preventScroll: true }) }, [slot, type])
  useLayoutEffect(() => { onBusy(busy) }, [busy, onBusy])
  useLayoutEffect(() => () => onBusy(false), [onBusy])

  useLayoutEffect(() => {
    const element = form.current!
    const move = () => place(element, mobile)
    move()
    const size = typeof ResizeObserver !== 'undefined' && new ResizeObserver(move)
    if (size) {
      size.observe(element)
      const drawer = document.querySelector('[data-pool]')
      if (mobile && drawer) size.observe(drawer)
    }
    const listener = new AbortController()
    const options = { signal: listener.signal }
    listen(window, 'scroll', move, options)
    listen(window, 'resize', move, options)
    if (window.visualViewport) listen(window.visualViewport, 'resize', move, options)
    if (window.visualViewport) listen(window.visualViewport, 'scroll', move, options)
    return () => {
      listener.abort()
      if (size) size.disconnect()
    }
  }, [mobile, slot])

  function dismiss() {
    if (busy) return
    if (failed) refresh()
    close()
  }

  useLayoutEffect(() => {
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing || composing.current || document.querySelector('dialog[open]')) return
      event.preventDefault()
      dismiss()
    }
    function outside(event: MouseEvent) {
      const target = event.target
      if (!(target instanceof Element) || form.current?.contains(target)) return
      replacePanelLink(event)
      if (!title.trim() && !target.matches('[data-day], [data-mday]')) dismiss()
    }
    document.addEventListener('keydown', escape)
    document.addEventListener('click', outside)
    return () => {
      document.removeEventListener('keydown', escape)
      document.removeEventListener('click', outside)
    }
  })

  async function submit() {
    if (disabled || busy || composing.current) return
    if (!title.trim()) {
      setInvalid(true)
      input.current?.focus()
      return
    }
    if (await save({ type, title: title.trim(), slot })) close()
  }

  return <form ref={form} role="dialog" aria-label="新建" className="plan-quick"
    onSubmit={event => { event.preventDefault(); void submit() }}>
    <div className="actions">
      <b>{day}{day === weekday(date) && <span className={dated ? undefined : 'sr'}>，{monthDay(date)}</span>} {range(slot.start, slot.end)}</b>
      <button type="button" className="btn icon small" aria-label="关闭" disabled={busy} onClick={dismiss}>
        <Icon name="close" />
      </button>
    </div>
    {disabled && <Status kind="note">{dated ? '请切回原日期，或另选一个空档。' : '请等日历读好或保存完成。'}</Status>}
    {failed ? <>
      <div role="alert"><Status kind="bad">任务已建好，时间没排上。{failed.reason}</Status></div>
      {warning && <Status kind="warn">{warning}</Status>}
      <div className="actions">
        <button type="button" className="btn text" disabled={busy} onClick={dismiss}>先不排</button>
        <SaveButton type="submit" className="btn primary" busy={busy} disabled={disabled}>再排一次</SaveButton>
      </div>
    </> : <>
      <div className="seg" role="group" aria-label="要新建什么">
        {(['task', 'block'] as const).map(kind => <button key={kind} type="button" disabled={busy}
          aria-pressed={type === kind} onClick={() => setType(kind)}>{kind === 'task' ? '任务' : '安排'}</button>)}
      </div>
      <label>{label}
        <input ref={input} name="title" autoComplete="off" maxLength={200} value={title} readOnly={busy}
          aria-invalid={invalid} aria-describedby={invalid ? errorId : undefined}
          onChange={event => { setTitle(event.target.value); setInvalid(false) }}
          onCompositionStart={() => { composing.current = true }}
          onCompositionEnd={() => { composing.current = false }}
          onKeyDown={event => {
            if (event.key !== 'Enter') return
            event.preventDefault()
            if (!event.nativeEvent.isComposing && event.keyCode !== 229) void submit()
          }} />
      </label>
      {invalid && <div role="alert" id={errorId}><Status kind="bad">请写一个名称</Status></div>}
      {warning && <Status kind="warn">{warning}</Status>}
      {feedback}
      <div className="actions">
        <button type="button" className="btn text" disabled={busy || disabled} onClick={() => more(type, title, slot)}>更多设置</button>
        <SaveButton type="submit" className="btn primary" busy={busy} disabled={disabled}>保存</SaveButton>
      </div>
    </>}
    {question}
  </form>
}
