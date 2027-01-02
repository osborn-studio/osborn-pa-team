import {
  createContext, useContext, useId, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { Visibility, type FreeSlot, type Person } from '@ospa/contract'
import { message } from './api'
import { calendarDate, dayName, period, today, weekday } from './dates'
import { ObjectiveForm } from './OkrForm'
import { ProjectForm } from './ProjectForm'
import { ScheduleDialog, TimeRetry, useTimedCreation } from './Schedule'
import {
  Chips, Dialog, type Editor, managerNames, Notify, SaveButton, Status, useMe,
  useQuestion, useWrite, type VisibilityPicker,
} from './ui'
import { WorkForm } from './WorkForm'

const types = [
  { value: 'task', label: '任务' }, { value: 'block', label: '安排' }, { value: 'goal', label: '目标' },
  { value: 'project', label: '项目' }, { value: 'okr', label: 'OKR' },
] as const
type CreateType = typeof types[number]['value']
const pages = { task: 'tasks', goal: 'goals', project: 'projects', okr: 'okr' }

export function useCreated() {
  // The shared toast renders its text as a React child.
  const notify = useContext(Notify) as (text: ReactNode) => void
  return (type: keyof typeof pages, ref: string) => {
    const text = type === 'okr' ? 'OKR 已建好' : types.find(option => option.value === type)!.label + '已建好'
    const page = '#' + pages[type]
    if (location.hash.split('/')[0] === page) notify(text)
    else notify(<>{text} <a className="btn form-view" href={page + '/' + ref}>去看</a></>)
  }
}

export const Draft = createContext<{
  scheduling: boolean, saveTask: ReturnType<typeof useTimedCreation>['saveTask'],
  title: string, setTitle: (value: string) => void, picker: ReactNode, setBusy: (busy: boolean) => void,
} | null>(null)

export function Create({ type = 'task', title = '', slot, initialDueDate, close, assignee, cycle = period(today()), onSaved }: {
  type?: CreateType, title?: string, slot?: FreeSlot, initialDueDate?: string, close: () => void, assignee?: Person,
  cycle?: string, onSaved?: ComponentProps<typeof ObjectiveForm>['onSaved'],
}) {
  const [selected, setSelected] = useState(type)
  const [name, setName] = useState(title)
  const [busy, setBusy] = useState(false)
  const { saveTask, failed, busy: scheduling } = useTimedCreation(close)
  if (failed) return <TimeRetry title="任务已建好，时间没排上" busy={scheduling} {...failed}
    reason={<div role="alert"><Status kind="bad">{failed.reason}</Status></div>} />
  const picker = <Chips label="要新建什么" options={types} value={selected} onChange={setSelected} />
  return <Dialog side title="新建" initiallyEdited={!!title.trim()} onClose={close} busy={busy || scheduling}>
    <Draft value={{ title: name, setTitle: setName, picker, setBusy, scheduling, saveTask }} key={selected}>
      {selected === 'task' && <WorkForm kind="任务" assignee={assignee} slot={slot} initialDueDate={initialDueDate} close={close} />}
      {selected === 'block' && <ScheduleDialog slot={slot} close={close} />}
      {selected === 'goal' && <WorkForm kind="目标" close={close} />}
      {selected === 'project' && <ProjectForm close={close} />}
      {selected === 'okr' && <ObjectiveForm cycle={cycle} onSaved={onSaved} close={close} />}
    </Draft>
  </Dialog>
}

export function TitleField({ label, value }: { label: string, value?: string }) {
  const draft = useContext(Draft)
  return <label className="form-title">{label}
    <input name="title" autoFocus={!!draft} autoComplete="off" required maxLength={200} defaultValue={value}
      value={draft?.title} onChange={event => draft?.setTitle(event.target.value)} />
  </label>
}

function fullDay(day: string) {
  if (!day) return '没有选日期'
  const name = dayName(day)
  const full = calendarDate(day, today()) + '，' + weekday(day)
  return name === full ? full : name + '，' + full
}

export function DateField({ label, name, value, defaultValue = '', required, onChange }: {
  label: string, name: string, value?: string, defaultValue?: string, required?: boolean, onChange?: (day: string) => void,
}) {
  const id = useId()
  const [date, setDate] = useState(defaultValue)
  const day = value ?? date
  return <div>
    <label>{label}<input type="date" name={name} required={required} value={day}
      aria-describedby={id} onChange={e => (onChange ?? setDate)(e.target.value)} /></label>
    <p className="meta" id={id}>{fullDay(day)}</p>
  </div>
}

export function CloseFooter({ close }: { close: () => void }) {
  return <footer className="actions"><button type="button" className="btn primary" onClick={close}>关闭</button></footer>
}

export function Choice({ name, label, options, value, defaultValue, onChange, asSelect }: {
  name?: string, label: string, options: readonly { value: string, label: string }[],
  value?: string, defaultValue?: string, onChange?: (value: string) => void, asSelect?: boolean,
}) {
  const [selected, setSelected] = useState(defaultValue ?? options[0]?.value ?? '')
  const current = value ?? selected
  function select(next: string) {
    setSelected(next)
    onChange?.(next)
  }
  if (asSelect || options.length > 5) return <label>{label}
    <select name={name} value={current} onChange={e => select(e.target.value)}>
      {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  </label>
  return <div>
    <Chips label={label} options={options} value={current} onChange={select} />
    {name && <input type="hidden" name={name} value={current} />}
  </div>
}

export function FormVisibility({ value, onChange, project, privateAllowed = true, person, children }:
  ComponentProps<typeof VisibilityPicker> & { children?: ReactNode }) {
  const me = useMe()
  const managers = managerNames(me)
  const other = person && person.id !== me.id
  const who = other ? '你、' + person.name : '你'
  const company = '公司负责人' + (managers ? '（' + managers + '）' : '')
  const labels = {
    private: other ? '仅' + person.name + '可见' : '仅自己可见',
    managers: '上级可见', project: '项目成员可见', org: '全公司可见',
  }
  const explanation = {
    private: labels.private + '。其他人只能看到忙碌时间，看不到内容。',
    managers: who + '和' + company + '可以看到这条内容。',
    project: who + '、' + company + '、项目负责人和项目成员可以看到这条内容。',
    org: me.orgName + '的所有成员都可以看到这条内容。',
  }
  const choices = Visibility.options.filter(v => v === 'private' ? privateAllowed : v !== 'project' || project)
  return <div>
    <Choice label="谁能看到" name="visibility" value={value} onChange={v => onChange(Visibility.parse(v))}
      options={choices.map(v => ({ value: v, label: labels[v] }))} />
    <p className="meta" aria-live="polite">{explanation[value]}{children}</p>
  </div>
}

function reveal(field: HTMLElement) {
  for (let parent = field.closest('details'); parent; parent = parent.parentElement?.closest('details') ?? null) {
    parent.open = true
  }
  field.focus()
}

function problem(field: HTMLInputElement | HTMLTextAreaElement) {
  if (field.validity.customError) return field.validationMessage
  if (field.required && !field.value.trim()) {
    if (field.name === 'title') return '请写一个名称。'
    return '请填写' + (field.labels?.[0]?.textContent?.trim() || '这一项') + '。'
  }
  if (field.validity.valid) return
  if (field instanceof HTMLInputElement && field.min && field.max) return '请填 ' + field.min + ' 到 ' + field.max + ' 之间的整数。'
  return '请检查这一项。'
}

function clearErrors(form: HTMLFormElement, changed?: EventTarget) {
  for (const field of form.querySelectorAll<HTMLElement>('[data-form-invalid]')) {
    if (changed instanceof Node && !field.contains(changed)) continue
    document.getElementById(field.dataset.formInvalid!)?.remove()
    field.removeAttribute('data-form-invalid')
    field.removeAttribute('aria-invalid')
    field.removeAttribute('aria-errormessage')
  }
  if (!changed) form.querySelectorAll('.form-error').forEach(error => error.remove())
  for (const group of form.querySelectorAll('[data-form-error]')) {
    if (!group.querySelector(':scope > .form-error')) group.removeAttribute('data-form-error')
  }
}

function validate(form: HTMLFormElement) {
  clearErrors(form)
  const messages: ReactNode[] = []
  let first: HTMLElement | undefined
  for (const field of form.querySelectorAll<HTMLElement>('input,textarea,[data-required]')) {
    const input = field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
    const reason = input ? problem(field) : field.dataset.required
    if (!reason) continue
    const error = document.createElement('div')
    error.id = crypto.randomUUID()
    error.className = 'form-error'
    error.setAttribute('role', 'alert')
    messages.push(createPortal(<Status kind="bad">{reason}</Status>, error, error.id))
    const target = input ? field : field.querySelector<HTMLElement>('[role=group]') ?? field
    const container = field.closest('label') ?? field
    container.after(error)
    if (container.parentElement?.matches('.pair, .form-numbers')) container.parentElement.setAttribute('data-form-error', '')
    target.dataset.formInvalid = error.id
    target.setAttribute('aria-invalid', 'true')
    target.setAttribute('aria-errormessage', error.id)
    first ??= target.querySelector('input') ?? target
  }
  if (first) reveal(first)
  return messages
}

type Save = ReturnType<typeof useWrite>['save']

// The shared Editor has a single completion step. These panels also need cancellation,
// field errors and a footer that stays open across a second write.
export function FormEditor({ title, existing, onClose, children, submit, onSave, onDelete, deleteLabel = '删除记录',
  deletePrompt, actions, manualClose, busy: working, feedback }: Omit<ComponentProps<typeof Editor>, 'onSave'> & {
  existing?: boolean,
  onSave: (data: FormData, save: Save, form: HTMLFormElement) => void | Promise<void>,
  actions?: (save: Save, removing: boolean) => ReactNode, manualClose?: boolean, feedback?: ReactNode,
}) {
  const draft = useContext(Draft)
  const form = useRef<HTMLFormElement>(null)
  const write = useWrite(manualClose ? undefined : onClose, form)
  const { ask, question } = useQuestion()
  const [error, setError] = useState('')
  const [messages, setMessages] = useState<ReactNode[]>([])
  const busy = write.busy || !!working || !!draft?.scheduling
  useLayoutEffect(() => { draft?.setBusy(busy) }, [draft?.setBusy, busy])
  useLayoutEffect(() => {
    if (busy) return
    const invalid = form.current?.querySelector<HTMLElement>('[aria-invalid=true]:not([data-form-invalid])')
    if (invalid) reveal(invalid)
  }, [busy])
  const content = <>
    <form ref={form} className="form-editor" noValidate onChange={e => clearErrors(e.currentTarget, e.target)}
      onSubmit={async event => {
        event.preventDefault()
        event.stopPropagation()
        if (busy) return
        const issues = validate(event.currentTarget)
        setMessages(issues)
        if (issues.length) return
        setError('')
        try {
          await onSave(new FormData(event.currentTarget), write.save, event.currentTarget)
        } catch (err) {
          setError(message(err))
        }
      }}>
      <fieldset className="fields" disabled={busy}>
        {draft?.picker}
        {children}
        {actions?.(write.save, write.removing)}
        {onDelete && <SaveButton busy={write.removing} busyText="正在删除" className="btn text danger form-delete"
          onClick={() => ask(deleteLabel, '取消', <>{deletePrompt}删除后不能撤回。</>, () => onDelete(write.save))}>
          {deleteLabel}
        </SaveButton>}
      </fieldset>
      <footer>
        {error && <div role="alert"><Status kind="bad">{error}</Status></div>}
        {write.feedback}
        {feedback}
        <div className="actions form-buttons">
          <button type="button" className="btn" disabled={busy} onClick={event =>
            event.currentTarget.closest('dialog')?.dispatchEvent(new Event('cancel', { cancelable: true }))}>取消</button>
          <SaveButton className="btn primary" type="submit" busy={busy && !write.removing} disabled={write.removing}>
            {submit}
          </SaveButton>
        </div>
      </footer>
    </form>
    {messages}
    {question}
  </>
  return draft ? content : <Dialog side existing={existing} title={title} onClose={onClose} busy={busy}>{content}</Dialog>
}
