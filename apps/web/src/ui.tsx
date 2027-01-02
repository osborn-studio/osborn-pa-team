import {
  createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState,
  type ReactNode,
} from 'react'
import { createPortal, flushSync } from 'react-dom'
import type { Endpoints, Me, Person, Visibility } from '@ospa/contract'
import { useLoad, message, refresh, request, RequestError, type Write, type WriteOptions } from './api'
import { Conflict, type Comparison } from './Conflict'
import { Icon } from './icons'

export const Account = createContext<Me | null>(null)
export const useMe = () => useContext(Account)!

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
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const paused = hovered || focused || notice.busy
  const remaining = useRef(0)
  useEffect(() => {
    remaining.current = 10_000
    if (!notice.undo) setFocused(false)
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

  return <div role="status" className="toast"
    onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}
    onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}>
    <span>{notice.text}</span>
    {notice.undo && <SaveButton className="btn small" busy={!!notice.busy} busyText="正在撤回"
      onClick={undo}>{notice.retry ? '重试' : '撤回'}</SaveButton>}
  </div>
}

function Reading() {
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
  if (state.error) return <div className="actions" role="alert">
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
  return { ask, question }
}

function dialogControls(dialog: HTMLDialogElement) {
  const controls = dialog.querySelectorAll<HTMLElement>(
    'button, input:not([type=hidden]), select, textarea, a[href], summary, [tabindex]',
  )
  return Array.from(controls).filter(control =>
    !control.matches(':disabled, [tabindex="-1"]') && !control.closest('[hidden], [inert]') &&
    (control.tagName === 'SUMMARY' || !control.closest('details:not([open])')))
}

type ModalProps = { title: string, onClose: () => void, children: ReactNode, busy?: boolean }
export function Dialog({ title, onClose, children, busy, closeOnBackdrop, side }: ModalProps & {
  closeOnBackdrop?: boolean, side?: boolean
}) {
  const id = useId()
  const ref = useRef<HTMLDialogElement>(null)
  const changed = useRef(false)
  const { ask, question } = useQuestion()
  function discard(proceed: () => void) {
    ask('放弃修改', '继续编辑', '还没有保存，放弃后会丢失这次修改。', proceed)
  }
  function close() {
    if (busy) return
    if (changed.current) discard(onClose)
    else onClose()
  }
  useLayoutEffect(() => {
    const dialog = ref.current!
    const previous = document.activeElement
    const path = location.href
    if (dialog.showModal) dialog.showModal()
    else dialog.open = true
    const controls = dialogControls(dialog)
    const field = controls.find(control => control.matches('input, textarea, select')) ?? controls[0]
    field?.focus()
    function warn(event: BeforeUnloadEvent) {
      if (changed.current) event.preventDefault()
    }
    function leaving(event: HashChangeEvent) {
      if (!changed.current) return
      event.stopImmediatePropagation()
      const destination = location.href
      history.replaceState(null, '', path)
      if (dialog !== Array.from(document.querySelectorAll('dialog[open]')).at(-1)) return
      discard(() => {
        changed.current = false
        location.replace(destination)
      })
    }
    window.addEventListener('beforeunload', warn)
    window.addEventListener('hashchange', leaving, true)
    return () => {
      window.removeEventListener('beforeunload', warn)
      window.removeEventListener('hashchange', leaving, true)
      if (dialog.close) dialog.close()
      else dialog.dispatchEvent(new Event('close'))
      if (previous instanceof HTMLElement) previous.focus()
    }
  }, [])
  return createPortal(<dialog ref={ref} className={side ? 'side' : undefined} aria-labelledby={id} aria-modal="true"
    onChange={() => { changed.current = true }}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); close() }}
    onKeyDown={event => {
      event.stopPropagation()
      if (event.key === 'Escape') {
        event.preventDefault()
        close()
      }
      if (event.key !== 'Tab') return
      const controls = dialogControls(event.currentTarget)
      const start = controls[0]
      const end = controls.at(-1)
      if (!start || document.activeElement === event.currentTarget || document.activeElement === (event.shiftKey ? start : end)) {
        event.preventDefault()
        const next = event.shiftKey ? end : start
        next?.focus()
      }
    }}
    onClick={event => {
      if ((event.target as HTMLElement).closest('[data-dirty]')) changed.current = true
      event.stopPropagation()
      if (closeOnBackdrop && event.target === event.currentTarget) {
        const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect()
        if (event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom) close()
      }
    }}>
    <header><h2 id={id}>{title}</h2>
      <button type="button" className="btn icon" aria-label="关闭" disabled={busy} onClick={close}><Icon name="close" /></button>
    </header>
    {children}
    {question}
  </dialog>, document.body)
}

type Save = <R extends Write>(
  route: R, options: WriteOptions<R>, result: string, after?: (response: Endpoints[R]['response']) => void,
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
      const response = await request(route, options, undefined, previous.current.key)
      previous.current.input = ''
      if (response && 'overlaps' in response && response.overlaps.length) {
        result += '，与另外 ' + response.overlaps.length + ' 段安排重叠'
      }
      after?.(response)
      onClose?.()
      notify(result)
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
          overwrite: () => save(route, { ...options, [part]: { ...mine, version: current.version } }, result, after),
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
    {error && <div id={errorId} role="alert"><Status kind="bad">{error.text}</Status></div>}
    {conflict && <Dialog title="保存冲突" onClose={conflict.cancel}><Conflict {...conflict} /></Dialog>}
  </>
  return { save, busy: !!pending, removing: !!pending?.startsWith('DELETE '), feedback }
}

export function Editor({ title, onClose, children, submit = '保存', onSave, onDelete, deleteLabel = '删除记录', deletePrompt }: ModalProps & {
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
  return <Dialog title={title} onClose={onClose} busy={busy}>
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
