import {
  createContext, useCallback, useContext, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState,
  type ReactNode,
} from 'react'
import { createPortal, flushSync } from 'react-dom'
import type { Endpoints, Me, Person, Visibility } from '@ospa/contract'
import { LoadDialog, useLoad, message, refresh, request, RequestError, type Write, type WriteOptions } from './api'
import { changedFields, Conflict, type Comparison } from './Conflict'
import { Icon } from './icons'

export const Account = createContext<Me | null>(null)
export const useMe = () => useContext(Account)!

// 弹窗可以叠加，页内和弹窗内也可能同时有提示。最后一个卸载时再撤销样式。
export function usePageFlag(name: string, active = true) {
  useLayoutEffect(() => {
    if (!active) return
    const root = document.documentElement
    const attr = 'data-' + name
    root.setAttribute(attr, String(Number(root.getAttribute(attr)) + 1))
    return () => {
      const left = Number(root.getAttribute(attr)) - 1
      if (left > 0) root.setAttribute(attr, String(left))
      else root.removeAttribute(attr)
    }
  }, [name, active])
}

export function rowError(alert: HTMLDivElement | null) {
  const row = alert?.closest('.li, .plan-entry, .today-entry')
  if (!row) return
  const attr = row === alert?.parentElement ? 'data-error' : 'data-detail-error'
  row.setAttribute(attr, '')
  return () => row.removeAttribute(attr)
}

export function useMobile() {
  const [query] = useState(() => globalThis.matchMedia?.('(max-width:760px)'))
  const [mobile, setMobile] = useState(query?.matches ?? false)
  useEffect(() => {
    function resize(event: MediaQueryListEvent) {
      setMobile(event.matches)
    }
    query?.addEventListener?.('change', resize)
    return () => query?.removeEventListener?.('change', resize)
  }, [query])
  return mobile
}

export function useNow() {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    function update() {
      clearTimeout(timer)
      const time = Date.now()
      setNow(time)
      timer = setTimeout(update, 60_000 - time % 60_000)
    }
    function visible() {
      if (document.visibilityState === 'visible') update()
    }
    update()
    document.addEventListener('visibilitychange', visible)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [])
  return now
}

type Undo = () => void | Promise<void>
type Notice = { text: string, undo?: Undo, busy?: boolean, retry?: boolean }
export const Notify = createContext<(text: string, undo?: Undo) => void>(() => {})

export function useNotice() {
  const [notice, setNotice] = useState<Notice>()
  const notify = useCallback((text: string, undo?: Undo) => setNotice({ text, undo }), [])
  return { notify, toast: notice && <Toast notice={notice} setNotice={setNotice} /> }
}

function Toast({ notice, setNotice }: {
  notice: Notice, setNotice: React.Dispatch<React.SetStateAction<Notice | undefined>>
}) {
  usePageFlag('toast')
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const toast = useRef<HTMLDivElement>(null)
  const previous = useRef<HTMLElement | null>(null)
  const paused = hovered || focused || notice.busy
  const remaining = useRef(0)
  useLayoutEffect(() => {
    if (!focused || notice.busy || toast.current?.contains(document.activeElement)) return
    setFocused(false)
    if (notice.undo || document.activeElement !== document.body) return
    const control = previous.current
    if (control?.isConnected && !control.closest('[hidden], [inert], :disabled')) control.focus()
    if (document.activeElement !== document.body) return
    const heading = document.querySelector('h1')
    if (heading) {
      heading.tabIndex = -1
      heading.focus()
    }
  }, [notice, focused])
  useEffect(() => {
    remaining.current = 10_000
  }, [notice])
  useEffect(() => {
    if (paused) return
    const start = Date.now()
    const timer = setTimeout(() => setNotice(old => old === notice ? undefined : old), remaining.current)
    return () => {
      clearTimeout(timer)
      remaining.current -= Date.now() - start
    }
  }, [notice, paused, setNotice])

  async function undo() {
    if (!notice.undo || notice.busy) return
    const pending = { ...notice, busy: true }
    setNotice(pending)
    let result: Notice
    try {
      await notice.undo()
      result = { text: '已撤回' }
    } catch (error) {
      result = { text: '没有撤回，' + message(error), undo: notice.undo, retry: true }
    }
    setNotice(old => old === pending ? result : old)
  }

  return <div role="status" className="toast" ref={toast}
    onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}
    onFocus={event => {
      previous.current = event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null
      setFocused(true)
    }}
    onBlur={event => {
      // 禁用正在撤回的按钮时，浏览器可能先把焦点移到 body。
      if (event.target.matches(':disabled') && (!event.relatedTarget || event.relatedTarget === document.body)) return
      setFocused(false)
    }}>
    <span>{notice.text}</span>
    {notice.undo && <SaveButton className="btn small" busy={!!notice.busy} busyText="正在撤回"
      onClick={undo}>{notice.retry ? '重试' : '撤回'}</SaveButton>}
  </div>
}

export function Reading() {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 5000)
    return () => clearTimeout(timer)
  }, [])
  return <div role="status">
    <span className={slow ? 'meta' : 'sr'}>{slow ? '比平时慢，还在读取' : '正在读取'}</span>
    <div className="skeleton" aria-hidden="true"><i /><i /><i /></div>
  </div>
}

export function Load({ state, what = '内容' }: {
  state: { data?: unknown, error: string, retry: () => void }, what?: string
}) {
  if (state.error) return <div className="actions" role="alert" ref={rowError}>
    <Status kind="bad">没有读到{what}</Status>
    <span>{state.error}</span>
    <button type="button" className="btn" onClick={state.retry}>重新读取</button>
  </div>
  return state.data === undefined ? <Reading /> : null
}

export function Status({ kind, children }: { kind: 'bad' | 'warn' | 'good' | 'note', children: ReactNode }) {
  return <span className={'st ' + kind}><Icon name={kind} />{children}</span>
}

export function SaveButton({ busy, busyText = '正在保存', disabled, children, ...props }:
  React.ButtonHTMLAttributes<HTMLButtonElement> & { busy: boolean, busyText?: string }) {
  return <button type="button" {...props} aria-busy={busy} disabled={busy || disabled}>
    {busy ? <><span className="spin" aria-hidden="true" />{busyText}</> : children}
  </button>
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="meta empty">{children}</p>
}

export function Chips<T extends string | number>({ label, options, value, onChange, hideLabel }: {
  label: string, options: readonly { value: T, label: string }[], value: T | null | undefined,
  onChange: (next: T) => void, hideLabel?: boolean,
}) {
  const id = useId()
  const tabStop = options.find(option => option.value === value) ?? options[0]
  return <div role="group" aria-labelledby={id}>
    <div id={id} className={hideLabel ? 'sr' : 'chip-label'}>{label}</div>
    <div className="chips">{options.map(option =>
      <label key={option.value} className="chip" data-checked={option.value === value}>
        <input type="radio" className="sr" name={id} value={option.value} checked={option.value === value}
          tabIndex={option === tabStop ? 0 : -1} onChange={() => onChange(option.value)} />
        {option.value === value && <Icon name="good" />}
        <span>{option.label}</span>
      </label>
    )}</div>
  </div>
}

export function Segments<T extends string>({ options, value, onChange }: {
  options: readonly T[], value: T, onChange: (next: T) => void
}) {
  return <span className="seg">{options.map(item =>
    <button key={item} type="button" aria-pressed={item === value} onClick={() => onChange(item)}>{item}</button>
  )}</span>
}

export function useQuestion() {
  const [question, setQuestion] = useState<ReactNode>()
  function ask(action: string, cancel: string, text: ReactNode, proceed: () => void) {
    const dismiss = () => setQuestion(undefined)
    setQuestion(<Dialog title={action + '？'} onClose={dismiss}>
      <p>{text}</p>
      <footer className="actions">
        <button type="button" className="btn" onClick={dismiss}>{cancel}</button>
        <button type="button" className="btn primary" onClick={() => {
          // Restore focus in the underlying dialog before the action can close it too.
          flushSync(dismiss)
          proceed()
        }}>{action}</button>
      </footer>
    </Dialog>)
  }
  function askDiscard(proceed: () => void) {
    ask('放弃修改', '继续编辑', '还没有保存，放弃后会丢失这次修改。', proceed)
  }
  return { ask, askDiscard, question }
}

function dialogControls(dialog: HTMLDialogElement) {
  const controls = dialog.querySelectorAll<HTMLElement>(
    'button, input:not([type=hidden]), select, textarea, a[href], summary, [tabindex]',
  )
  return Array.from(controls).filter(control =>
    !control.matches(':disabled, [tabindex="-1"]') && !control.closest('[hidden], [inert]') &&
    (control.tagName === 'SUMMARY' || !control.closest('details:not([open])')))
}

function topDialog() {
  return Array.from(document.querySelectorAll('dialog[open]')).at(-1)
}

// history.back() completes asynchronously. A second panel may open before its popstate.
let returningPanel: string | undefined
const activePanels = new Set<string>()

function panelHistory(path: string, onBack: (stay: () => void) => void, dialog?: HTMLDialogElement) {
  const opener = document.activeElement
  const previous = history.state?.ospaPanel
  const id = crypto.randomUUID()
  const state = { ...history.state, ospaPanel: { path, id } }
  const push = () => history.pushState(state, '', path)
  const ownsEntry = () => history.state?.ospaPanel?.id === id
  let waiting = previous?.path === path && previous.id === returningPanel
  // A side panel can open above a calendar draft that is still mounted.
  if (previous?.path !== path || activePanels.has(previous.id)) push()
  else if (!waiting) history.replaceState(state, '', path)
  activePanels.add(id)

  function removeEntry(entry: string) {
    returningPanel = entry
    window.addEventListener('popstate', () => {
      returningPanel = undefined
      returned()
    }, { once: true })
    history.back()
  }
  function returned() {
    // Chrome can clear focus while restoring the fragment after popstate.
    setTimeout(() => {
      if (location.href !== path) return
      const panel = history.state?.ospaPanel
      // A quick save may have finished while another panel covered it.
      if (panel?.path === path && panel.id !== returningPanel && !activePanels.has(panel.id)) removeEntry(panel.id)
      if (!panel && document.activeElement === document.body && opener instanceof HTMLElement && opener.isConnected) opener.focus()
    }, 0)
  }
  function popped() {
    if (location.href !== path || ownsEntry()) return
    if (waiting) {
      waiting = false
      push()
      return
    }
    const top = topDialog()
    if (top && top !== dialog) {
      push()
      top.dispatchEvent(new Event('cancel', { cancelable: true }))
      return
    }
    onBack(push)
    if (!ownsEntry()) returned()
  }
  window.addEventListener('popstate', popped)
  function release() {
    activePanels.delete(id)
    window.removeEventListener('popstate', popped)
    // StrictMode or a replacement panel can claim the same entry in this commit.
    queueMicrotask(() => {
      if (location.href !== path || !ownsEntry()) return
      removeEntry(id)
    })
  }
  return { push, release, ownsEntry }
}

function pageLink(event: MouseEvent | React.MouseEvent<HTMLDialogElement>) {
  const link = event.target instanceof Element && event.target.closest('a[href]')
  if (link instanceof HTMLAnchorElement && (!link.target || link.target === '_self') && !link.hasAttribute('download') &&
    !event.defaultPrevented && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey &&
    link.href !== location.href) return link
}

function replaceDestination(link: HTMLAnchorElement) {
  location.replace(link.href)
  // A search result with its own URL already has a Back stop. Don't add another for its editor.
  if (link.hasAttribute('data-direct-record')) history.replaceState({ ospaRecord: link.href }, '')
}

// A hash link uses the panel's entry for its destination, even if it also closes the panel.
export function replacePanelLink(event: MouseEvent | React.MouseEvent<HTMLDialogElement>) {
  const link = pageLink(event)
  if (link && link.href.split('#')[0] === location.href.split('#')[0]) {
    event.preventDefault()
    replaceDestination(link)
  }
}

type ModalProps = { title: string, onClose: () => void, children: ReactNode, busy?: boolean, side?: boolean }
type Question = { action: string, cancel: string, text: ReactNode }

export function usePanelNavigation({ ref, side, edited, clear, question, busy, onClose }: {
  ref?: React.RefObject<HTMLDialogElement | null>, side?: boolean, edited: boolean, clear: () => void,
  question?: Question, busy?: boolean, onClose: () => void,
}) {
  const changed = edited || !!question
  // A replacement dialog may mount before the previous panel's entry is released.
  const [page] = useState(() => {
    const { ospaPanel, ...rest } = history.state ?? {}
    return ospaPanel ? rest : history.state
  })
  const { ask, askDiscard, question: confirmation } = useQuestion()
  function discard(proceed: () => void) {
    if (question) ask(question.action, question.cancel, question.text, proceed)
    else askDiscard(proceed)
  }
  function close() {
    if (busy) return
    if (changed) discard(onClose)
    else onClose()
  }
  const hasChanges = useEffectEvent(() => changed)
  const confirmNavigation = useEffectEvent((proceed: () => void) => {
    if (!changed) return proceed()
    discard(() => {
      if (question) {
        // The navigation consumes this entry. Don't also go back on unmount.
        history.replaceState(page, '')
        flushSync(onClose)
      } else {
        flushSync(clear)
      }
      proceed()
    })
  })
  const browserBack = useEffectEvent((stay: () => void) => {
    if (busy || changed) stay()
    close()
  })
  // A one-time key also needs a same-page Back stop, even on a direct visit.
  const guardBack = !!(side || question)
  useLayoutEffect(() => {
    const dialog = ref?.current ?? undefined
    const path = location.href
    const panel = guardBack && page?.ospaRecord !== path && panelHistory(path, browserBack, dialog)
    function warn(event: Event) {
      if (hasChanges()) event.preventDefault()
    }
    function follow(event: MouseEvent) {
      const link = pageLink(event)
      if (!link) return
      const top = topDialog()
      const covered = !dialog && panel && !panel.ownsEntry() && top?.contains(link) && !top.hasAttribute('data-unsaved')
      if (!covered && (!hasChanges() || dialog !== top)) return
      // Ask before the link adds a history entry or its handler closes this dialog.
      event.preventDefault()
      event.stopPropagation()
      confirmNavigation(() => {
        if (covered) {
          // Mine and Find have their own entry above the draft. Pop it before replacing the draft.
          window.addEventListener('popstate', () => {
            if (panel.ownsEntry()) replaceDestination(link)
          }, { once: true })
          history.back()
          return
        }
        if (panel && !side) return location.replace(link.href)
        if (!side || dialog?.contains(link)) return link.click()
        // Outside links don't bubble through the panel. Honor their handlers before replacing its entry.
        window.addEventListener('click', replacePanelLink)
        try {
          link.click()
        } finally {
          window.removeEventListener('click', replacePanelLink)
        }
      })
    }
    function leaving(event: HashChangeEvent) {
      if (!hasChanges()) return
      event.stopImmediatePropagation()
      // Back can skip the page under a panel. Leave the reached entry intact.
      history.pushState(page, '', path)
      if (panel) panel.push()
      const top = topDialog()
      if (!dialog && top?.matches('.side:not([data-unsaved])')) {
        flushSync(() => top.dispatchEvent(new Event('cancel', { cancelable: true })))
      }
      if (dialog !== topDialog()) return
      confirmNavigation(() => history.go(panel ? -2 : -1))
    }
    window.addEventListener('beforeunload', warn)
    window.addEventListener('click', follow, true)
    window.addEventListener('hashchange', leaving, true)
    return () => {
      if (panel) panel.release()
      window.removeEventListener('beforeunload', warn)
      window.removeEventListener('click', follow, true)
      window.removeEventListener('hashchange', leaving, true)
    }
  }, [guardBack, side, ref])
  return { close, changed, confirmation }
}

export function Dialog({
  title, onClose, children, busy, closeOnBackdrop, side, existing, initiallyEdited = false, question,
}: ModalProps & {
  closeOnBackdrop?: boolean
  existing?: boolean
  initiallyEdited?: boolean
  question?: Question
}) {
  usePageFlag('dialog')
  const id = useId()
  const ref = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const composing = useRef(false)
  const [edited, setEdited] = useState(initiallyEdited)
  const mobile = useMobile()
  const back = side && mobile
  const [focusHeading] = useState(() => existing && (mobile || globalThis.matchMedia?.('(pointer: coarse)').matches))
  const { close, changed, confirmation } = usePanelNavigation({
    ref, side, edited, clear: () => setEdited(false), question, busy, onClose,
  })
  useLayoutEffect(() => {
    const dialog = ref.current!
    const previous = document.activeElement
    // 内容可能在读取完成后才从占位文字换成表单。
    function layout() {
      dialog.toggleAttribute('data-footer', !!dialog.querySelector('footer'))
      dialog.toggleAttribute('data-wide', !!dialog.querySelector('.pair, .chg'))
      dialog.toggleAttribute('data-fields', !!dialog.querySelector(':scope > form > .fields'))
    }
    layout()
    const observer = new MutationObserver(layout)
    observer.observe(dialog, { childList: true, subtree: true })
    // 正在保存的按钮被禁用时，焦点可能已退回 body，弹窗自身收不到 Tab。
    function guardTab(event: KeyboardEvent) {
      if (event.key !== 'Tab' || dialog.contains(event.target as Node) || dialog !== topDialog()) return
      event.preventDefault()
      event.stopPropagation()
      dialogControls(dialog).at(event.shiftKey ? -1 : 0)?.focus()
    }
    if (!('inert' in HTMLElement.prototype)) document.addEventListener('keydown', guardTab, true)
    if (dialog.showModal) dialog.showModal()
    else {
      dialog.setAttribute('data-fallback', '')
      dialog.setAttribute('role', 'dialog')
      dialog.setAttribute('open', '')
    }
    const controls = dialogControls(dialog)
    const body = controls.filter(control => !control.closest('dialog > header'))
    const field = side && body.find(control => control.matches(
      'textarea, input:not([type]), input[type=text], input[type=search], input[type=email], input[type=url], input[type=tel], input[type=password]',
    ))
    const initial = (focusHeading && heading.current) || field || body[0] || controls[0]
    initial?.focus()
    return () => {
      observer.disconnect()
      document.removeEventListener('keydown', guardTab, true)
      if (dialog.hasAttribute('data-fallback')) {
        dialog.removeAttribute('open')
        dialog.dispatchEvent(new Event('close'))
      } else dialog.close()
      if (previous instanceof HTMLElement && previous.isConnected &&
          (!side || document.activeElement === document.body || dialog.contains(document.activeElement))) previous.focus()
    }
  }, [side, focusHeading])
  return createPortal(<dialog ref={ref} className={side ? 'side' : undefined} aria-labelledby={id} aria-modal="true"
    data-unsaved={changed ? '' : undefined}
    onChange={() => setEdited(true)}
    onCompositionStart={() => { composing.current = true }}
    onCompositionEnd={() => { composing.current = false }}
    onCancel={event => {
      event.preventDefault()
      event.stopPropagation()
      if (!composing.current) close()
    }}
    onKeyDown={event => {
      event.stopPropagation()
      if (event.key === 'Escape') {
        if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return
        event.preventDefault()
        close()
      }
      if (event.key !== 'Tab') return
      const controls = dialogControls(event.currentTarget)
      const start = controls[0]
      const end = controls.at(-1)
      if (!start || document.activeElement === event.currentTarget || document.activeElement === heading.current ||
          document.activeElement === (event.shiftKey ? start : end)) {
        event.preventDefault()
        const next = event.shiftKey ? end : start
        next?.focus()
      }
    }}
    onClick={event => {
      if ((event.target as HTMLElement).closest('[data-dirty]')) setEdited(true)
      event.stopPropagation()
      if (side) replacePanelLink(event)
      if (closeOnBackdrop && event.target === event.currentTarget) {
        const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect()
        if (event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom) close()
      }
    }}>
    <header>
      {back && <button type="button" className="btn icon" aria-label="返回" disabled={busy} onClick={close}><Icon name="left" /></button>}
      <h2 id={id} ref={heading} tabIndex={focusHeading ? -1 : undefined}>{title}</h2>
      {!back && <button type="button" className="btn icon" aria-label="关闭" disabled={busy} onClick={close}><Icon name="close" /></button>}
    </header>
    <LoadDialog value={ref}>{children}</LoadDialog>
    {confirmation}
  </dialog>, document.body)
}

type UndoRoute = 'PATCH /api/tasks/:id' | 'PATCH /api/goals/:id' | 'PATCH /api/blocks/:id'

export function writeWithRetry<R extends UndoRoute>(route: R, options: WriteOptions<R>, key: string, mode: 'undo'):
  Promise<Omit<Endpoints[R]['response'], 'overlaps'>>
export function writeWithRetry<R extends Write>(route: R, options: WriteOptions<R>, key?: string): Promise<Endpoints[R]['response']>
export async function writeWithRetry<R extends Write>(route: R, options: WriteOptions<R>, key?: string, mode?: 'undo') {
  try {
    return await request(route, options, undefined, key)
  } catch (error) {
    const current = error instanceof RequestError && error.detail.code === 'conflict' && error.detail.current
    if (!current || !current.canEdit || !route.startsWith('PATCH ') || !('body' in options)) throw error
    const mine = options.body as Comparison['mine']
    if (typeof mine.version !== 'number' || current.version !== mine.version + 1 || changedFields(current, mine).length) {
      throw error
    }
    // 撤回已经生效，沿用恢复后的版本，避免再写一次。冲突记录不含安排的重叠列表。
    if (mode === 'undo') {
      if (!('params' in options) || current.id !== (options.params as { id: string }).id) throw error
      return current
    }
    // 上一次已写入但响应丢失。只补写一次，让撤回仍使用最初的记录。
    return request(route, { ...options, body: { ...mine, version: current.version } }, undefined, crypto.randomUUID())
  }
}

type Save = <R extends Write>(
  route: R, options: WriteOptions<R>, result: string | undefined,
  after?: (response: Endpoints[R]['response'], replaced?: Comparison['current']) => void,
) => Promise<void>

export function useWrite(onClose?: () => void, form?: React.RefObject<HTMLFormElement | null>) {
  const notify = useContext(Notify)
  const [pending, setPending] = useState<Write>()
  const [error, setError] = useState<{ text: string, fields: string[] }>()
  const errorId = useId()
  const [conflict, setConflict] = useState<Comparison>()
  const previous = useRef({ input: '', key: '' })

  useLayoutEffect(() => {
    if (!error || !form?.current) return
    const controls = Array.from(form.current.elements).filter(field =>
      error.fields.includes(field.getAttribute('name') ?? ''))
    for (const control of controls) {
      control.setAttribute('aria-invalid', 'true')
      control.setAttribute('aria-errormessage', errorId)
    }
    return () => {
      for (const control of controls) {
        control.removeAttribute('aria-invalid')
        control.removeAttribute('aria-errormessage')
      }
    }
  }, [error, errorId, form])

  const save: Save = async (route, options, result, after) => {
    const input = JSON.stringify([route, options])
    if (input !== previous.current.input) previous.current = { input, key: crypto.randomUUID() }
    setPending(route)
    setError(undefined)
    setConflict(undefined)
    try {
      const response = await writeWithRetry(route, options, previous.current.key)
      previous.current.input = ''
      if (result && response && 'overlaps' in response && response.overlaps.length) {
        result += '，与另外 ' + response.overlaps.length + ' 段安排重叠'
      }
      after?.(response)
      onClose?.()
      if (result !== undefined) notify(result)
      refresh()
    } catch (e) {
      const current = e instanceof RequestError && e.detail.code === 'conflict' && e.detail.current
      if (current) {
        const part = 'body' in options ? 'body' : 'query'
        const mine = 'body' in options ? options.body as Record<string, unknown> : {}
        const labels = new Map<string, string>()
        form?.current?.querySelectorAll('option').forEach(option => {
          if (option instanceof HTMLOptionElement && option.value) labels.set(option.value, option.text)
        })
        setConflict({
          current, mine, labels, deleting: part === 'query',
          overwrite: () => save(route, { ...options, [part]: { ...mine, version: current.version } }, result,
            (answer, newer) => after?.(answer, newer ?? current)),
          reload: () => {
            flushSync(() => setConflict(undefined))
            onClose?.()
            refresh()
            notify('已采用最新内容')
          },
          cancel: () => setConflict(undefined),
        })
      } else {
        const text = message(e)
        const fields = e instanceof RequestError ? Object.keys(e.detail.fields ?? {}) : []
        setError({ text: text.includes('请') ? text : text + ' 请检查后重试。', fields })
      }
    } finally {
      setPending(undefined)
    }
  }

  const feedback = <>
    {error && <div id={errorId} role="alert" ref={rowError}><Status kind="bad">{error.text}</Status></div>}
    {conflict && <Dialog title="保存冲突" onClose={conflict.cancel}><Conflict {...conflict} /></Dialog>}
  </>
  return { save, busy: !!pending, removing: !!pending?.startsWith('DELETE '), feedback }
}

export function Editor({ title, onClose, side, children, submit = '保存', onSave, onDelete, deleteLabel = '删除记录', deletePrompt }: ModalProps & {
  submit?: string, onSave: (form: FormData, save: Save) => Promise<void> | void,
  onDelete?: (save: Save) => Promise<void> | void, deleteLabel?: string, deletePrompt?: string,
}) {
  const form = useRef<HTMLFormElement>(null)
  const { save, busy, removing, feedback } = useWrite(onClose, form)
  const [error, setError] = useState('')
  const { ask, question } = useQuestion()
  function remove() {
    if (!onDelete) return
    const text = <>{deletePrompt && <span>{deletePrompt}</span>}删除后不能撤回。</>
    ask(deleteLabel, '先不删除', text, () => onDelete(save))
  }
  return <Dialog title={title} onClose={onClose} busy={busy} side={side}>
    <form ref={form} onSubmit={async e => {
      e.preventDefault()
      e.stopPropagation()
      if (busy) return
      setError('')
      try {
        await onSave(new FormData(e.currentTarget), save)
      } catch (err) {
        setError(message(err))
      }
    }}>
      <fieldset disabled={busy} className="fields">{children}</fieldset>
      <footer>
        {error && <div role="alert"><Status kind="bad">{error}</Status></div>}
        {feedback}
        <div className="actions">
          {onDelete && <SaveButton className="btn danger" busy={removing} busyText="正在删除" disabled={busy}
            onClick={remove}>删除</SaveButton>}
          <SaveButton className="btn primary" type="submit" busy={busy && !removing} disabled={removing}>{submit}</SaveButton>
        </div>
      </footer>
    </form>
    {question}
  </Dialog>
}

export function PersonPicker({ name, label, value, onChange }: {
  name: string, label: string, value: string, onChange: (id: string, person: Person) => void
}) {
  const me = useMe()
  const members = useLoad('GET /api/members')
  const people: Person[] = members.data?.items.filter(m => m.active || m.id === value) ?? []
  if (!people.some(p => p.id === me.id)) people.unshift(me)
  return <div>
    <label>{label}<select name={name} value={value} onChange={e => {
      const person = people.find(p => p.id === e.target.value)
      if (person) onChange(person.id, person)
    }}>
      {!people.some(p => p.id === value) && <option value={value}>当前负责人</option>}
      {people.map(p => <option key={p.id} value={p.id}>{p.name}{p.id === me.id && '（我）'}</option>)}
    </select></label>
    <Load state={members} what="成员名单" />
  </div>
}

export function managerNames(me: Me) {
  return me.canSeeMe.filter(p => p.id !== me.id).map(p => p.app ? '应用 ' + p.name : p.name).join('、')
}

export function VisibilityPicker({ value, onChange, project, privateAllowed = true, person }: {
  value: Visibility, onChange: (v: Visibility) => void, project?: boolean, privateAllowed?: boolean, person?: Person
}) {
  const me = useMe()
  const managers = managerNames(me)
  const someoneElse = person && person.id !== me.id
  const people = someoneElse ? '你、' + person.name : '你'
  const privateText = someoneElse ? '仅' + person.name + '可见' : '仅自己可见'
  const company = '公司负责人' + (managers ? '（' + managers + '）' : '')
  const description = {
    private: privateText + '。其他人只能看到忙碌时间，看不到内容。',
    managers: people + '和' + company + '可以看到这条内容。',
    project: people + '、' + company + '、项目负责人和项目成员可以看到这条内容。',
    org: me.orgName + '的所有成员都可以看到这条内容。',
  }
  return <div>
    <label>可见范围<select name="visibility" value={value} onChange={e => onChange(e.target.value as Visibility)}>
      {privateAllowed && <option value="private">{privateText}</option>}
      <option value="managers">上级可见</option>
      {project && <option value="project">项目可见</option>}
      <option value="org">全公司可见</option>
    </select></label>
    <div className="meta" aria-live="polite">{description[value]}</div>
  </div>
}
