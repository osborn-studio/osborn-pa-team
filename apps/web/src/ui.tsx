import {
  createContext, useContext, useId, useLayoutEffect, useRef, useState,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import type { Endpoints, Me, Person, Visibility } from '@ospa/contract'
import { useLoad, message, refresh, request, RequestError, type Write, type WriteOptions } from './api'
import { Conflict, type Comparison } from './Conflict'

export const Account = createContext<Me | null>(null)
export const useMe = () => useContext(Account)!
export const Notify = createContext<(text: string) => void>(() => {})

export function Load({ state }: { state: { data?: unknown, error: string, retry: () => void } }) {
  if (state.error) return <div className="actions late" role="alert">
    {state.error}<button type="button" className="btn" onClick={state.retry}>重新加载</button>
  </div>
  return state.data ? null : <p className="meta" role="status">正在加载…</p>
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

type ModalProps = { title: string, onClose: () => void, children: ReactNode, busy?: boolean }
export function Dialog({ title, onClose, children, busy, closeOnBackdrop }: ModalProps & { closeOnBackdrop?: boolean }) {
  const id = useId()
  const ref = useRef<HTMLDialogElement>(null)
  const changed = useRef(false)
  function close() {
    if (!busy && (!changed.current || window.confirm('有内容尚未保存，确定放弃修改吗？'))) onClose()
  }
  useLayoutEffect(() => {
    const dialog = ref.current!
    const previous = document.activeElement
    const path = location.href
    if (dialog.showModal) dialog.showModal()
    else dialog.open = true
    const field = dialog.querySelector<HTMLElement>('input:not(:disabled), textarea, select') ?? dialog.querySelector('button')
    field?.focus()
    function warn(event: BeforeUnloadEvent) {
      if (changed.current) event.preventDefault()
    }
    function leaving(event: HashChangeEvent) {
      if (!changed.current || window.confirm('有内容尚未保存，确定离开此页吗？')) return
      event.stopImmediatePropagation()
      history.replaceState(null, '', path)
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
  return createPortal(<dialog ref={ref} aria-labelledby={id} aria-modal="true"
    onChange={() => { changed.current = true }}
    onCancel={event => { event.preventDefault(); close() }}
    onKeyDown={event => {
      event.stopPropagation()
      if (event.key === 'Escape') {
        event.preventDefault()
        close()
      }
      if (event.key !== 'Tab') return
      const controls = event.currentTarget.querySelectorAll<HTMLElement>(
        'button:enabled, input:enabled:not([type=hidden]), select:enabled, textarea:enabled, a[href], summary',
      )
      const start = controls[0]
      const end = controls[controls.length - 1]
      if (document.activeElement === (event.shiftKey ? start : end)) {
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
      <button type="button" className="btn text" disabled={busy} onClick={close}>关闭</button>
    </header>
    {children}
  </dialog>, document.body)
}

type Save = <R extends Write>(
  route: R, options: WriteOptions<R>, result: string, after?: (response: Endpoints[R]['response']) => void,
) => Promise<void>

export function useWrite(onClose?: () => void, form?: React.RefObject<HTMLFormElement | null>) {
  const notify = useContext(Notify)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState<Comparison>()
  const previous = useRef({ input: '', key: '' })

  const save: Save = async (route, options, result, after) => {
    const input = JSON.stringify([route, options])
    if (input !== previous.current.input) previous.current = { input, key: crypto.randomUUID() }
    setBusy(true)
    setError('')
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
        form?.current?.querySelectorAll('option:checked').forEach(option => {
          if (option instanceof HTMLOptionElement && option.value) labels.set(option.value, option.text)
        })
        setConflict({
          current, mine, labels, deleting: part === 'query',
          overwrite: () => save(route, { ...options, [part]: { ...mine, version: current.version } }, result, after),
          reload: () => { setConflict(undefined); onClose?.(); refresh(); notify('已采用最新内容') },
          cancel: () => setConflict(undefined),
        })
      } else {
        const text = message(e)
        setError(text.includes('请') ? text : text + ' 请检查后重试。')
      }
    } finally {
      setBusy(false)
    }
  }

  const feedback = <>
    {error && <div className="late" role="alert">{error}</div>}
    {conflict && <Dialog title="保存冲突" onClose={conflict.cancel}><Conflict {...conflict} /></Dialog>}
  </>
  return { save, busy, feedback }
}

export function Editor({ title, onClose, children, submit = '保存', onSave, onDelete, deletePrompt }: ModalProps & {
  submit?: string, onSave: (form: FormData, save: Save) => Promise<void> | void,
  onDelete?: (save: Save) => Promise<void> | void, deletePrompt?: string,
}) {
  const form = useRef<HTMLFormElement>(null)
  const { save, busy, feedback } = useWrite(onClose, form)
  const [error, setError] = useState('')
  const [removing, setRemoving] = useState(false)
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
        {error && <div className="late" role="alert">{error}</div>}
        {feedback}
        <div className="actions">
          {onDelete && <button type="button" className="btn danger" disabled={busy} onClick={async () => {
            if (!confirm(deletePrompt ?? '确定删除这条记录吗？')) return
            setRemoving(true)
            await onDelete(save)
            setRemoving(false)
          }}>{removing ? '删除中…' : '删除'}</button>}
          <button className="btn primary" type="submit" disabled={busy}>{busy && !removing ? '保存中…' : submit}</button>
        </div>
      </footer>
    </form>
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
    <Load state={members} />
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
