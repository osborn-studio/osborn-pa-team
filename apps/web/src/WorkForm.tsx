import { useContext, useState } from 'react'
import { flushSync } from 'react-dom'
import {
  Bucket, GoalStatus, TaskStatus, type Block, type FreeSlot, type Goal, type Link, type Person, type Task, type Visibility,
} from '@ospa/contract'
import { useLoad } from './api'
import { Choice, CloseFooter, Create, DateField, Draft, FormEditor, FormVisibility, TitleField, useCreated } from './Create'
import { buckets, dateLabel, quadrants, today } from './dates'
import { useStatus } from './done'
import { Icon } from './icons'
import { visibilityText } from './OkrForm'
import { useTaskTime } from './Schedule'
import { DueStatus } from './status'
import { Dialog, Load, PersonPicker, SaveButton, useMe, type useWrite } from './ui'

export const statuses = {
  open: '未完成', todo: '未开始', doing: '进行中', done: '已完成', cancelled: '已放弃', all: '全部状态',
}

type WorkProps = { kind: '目标' | '任务', item?: Goal | Task, assignee?: Person, slot?: FreeSlot }
type FormProps = WorkProps & { close: () => void, initialDueDate?: string }

function LinkField<T extends Link>({ label, name, value, items, onChange }: {
  label: string, name: string, value?: Link | null, items: T[], onChange?: (link: T | null) => void
}) {
  const [selected, setSelected] = useState(value)
  const link = onChange ? value : selected
  const options = [{ value: '', label: '不关联' }]
  if (link && !items.some(i => i.id === link.id)) options.push({ value: link.id, label: link.title })
  options.push(...items.map(i => ({ value: i.id, label: i.title + '（' + i.ref + '）' })))
  return <Choice asSelect name={name} label={label} options={options} value={link?.id ?? ''} onChange={id => {
    const next = items.find(i => i.id === id) ?? null
    if (onChange) onChange(next)
    else setSelected(next)
  }} />
}

function ParentTask({ task, onChange }: { task?: Task, onChange: (task: Task | null) => void }) {
  const tasks = useLoad('GET /api/tasks', { query: { assignee: 'all', status: 'all' } })
  const [parent, setParent] = useState(task?.parent)
  return <>
    <Load state={tasks} what="任务" />
    <LinkField label="上级任务" name="parentId" value={parent}
      items={tasks.data?.items.filter(t => !task || t.id !== task.id && t.parent?.id !== task.id) ?? []}
      onChange={item => {
        setParent(item)
        onChange(item)
      }} />
  </>
}

function Relations({ kind, item, project, setProject, onParent }: {
  kind: '目标' | '任务', item?: Goal | Task, project: Link | null, setProject: (value: Link | null) => void,
  onParent: (parent: Task | null) => void
}) {
  const projects = useLoad('GET /api/projects', { query: { owner: 'all' } })
  const goals = useLoad('GET /api/goals', { query: { owner: 'all', status: 'all' } })
  const objectives = useLoad('GET /api/objectives', { query: { owner: 'all' } })
  const task = item && 'assignee' in item ? item : undefined
  return <div className="fields">
    <Load state={goals} what="目标" />
    {kind === '任务' ? <>
      <LinkField label="所属目标" name="goalId" value={task?.goal} items={goals.data?.items ?? []} />
      <ParentTask task={task} onChange={onParent} />
    </> : <LinkField label="上级目标" name="parentId" value={item?.parent}
      items={goals.data?.items.filter(g => !item || g.id !== item.id && g.parent?.id !== item.id) ?? []} />}
    <Load state={projects} what="项目" />
    <LinkField label="所属项目" name="projectId" value={project} items={projects.data?.items ?? []} onChange={setProject} />
    <Load state={objectives} what="关键结果" />
    <LinkField label="关键结果" name="keyResultId" value={item?.keyResult}
      items={objectives.data?.items.flatMap(o => o.keyResults) ?? []} />
  </div>
}

function linkedTitles(item: Goal | Task) {
  const goal = 'assignee' in item ? item.goal : null
  return [goal, item.parent, item.project, item.keyResult].filter(Boolean).map(link => link?.title).join('、')
}

function Facts({ item }: { item: Goal | Task }) {
  const owner = 'bucket' in item ? item.owner : item.assignee
  const creator = 'creator' in item && item.creator.id !== owner.id ? item.creator : null
  const me = useMe()
  return <>
    <dl className="form-facts">
      <dt>负责人</dt><dd>{owner.id === me.id ? '你' : owner.name}</dd>
      <dt>截止</dt><dd>{dateLabel(item.dueDate)}</dd>
      <dt>状态</dt><dd>{statuses[item.status]}</dd>
      {'bucket' in item && <><dt>计划时间</dt><dd>{buckets[item.bucket]}</dd></>}
      <dt>关联</dt><dd>{linkedTitles(item) || '没有可见的关联'}</dd>
      {item.note && <><dt>备注</dt><dd>{item.note}</dd></>}
    </dl>
    {!item.canEdit && <p className="meta"><Icon name="lock" /> 请联系{owner.name}{creator && '、' + creator.name}或公司负责人修改。</p>}
  </>
}

function WorkActions({ kind, item, canManage, abandon, save, removing }: WorkProps & {
  item: (Goal | Task) & { blocks?: Block[] }, canManage: boolean, abandon: () => void,
  save: ReturnType<typeof useWrite>['save'], removing: boolean
}) {
  const [asking, setAsking] = useState(false)
  const dismiss = () => setAsking(false)
  const active = item.status !== 'cancelled'
  const planned = item.nextBlockAt || item.blocks?.some(block => block.status === 'planned')
  function remove() {
    flushSync(dismiss)
    void save(kind === '目标' ? 'DELETE /api/goals/:id' : 'DELETE /api/tasks/:id',
      { params: { id: item.id }, query: { version: item.version } }, kind + '已删除')
  }
  return <div className="form-end">
    {active && <button type="button" className="btn text" onClick={abandon}>放弃这个{kind}</button>}
    {canManage && <SaveButton className="btn text danger" busy={removing} busyText="正在删除"
      onClick={() => setAsking(true)}>删除这个{kind}</SaveButton>}
    {asking && <Dialog title={'删除「' + item.title + '」？'} onClose={dismiss}>
      <p>删除后找不回来，不能撤回。
        {'subtasks' in item ? item.subtasks.total > 0 && '子任务会保留。' : '如有子目标和关联的任务，都会保留。'}
        {planned && '排好的时间会保留在日历里，名称变为「未命名安排」。'}</p>
      {active && <p>只是不想做了，可以改成放弃，以后还能恢复。</p>}
      <footer className="actions form-confirm">
        <button type="button" className="btn" onClick={dismiss}>取消</button>
        {active && <button type="button" className="btn" onClick={() => {
          flushSync(dismiss)
          abandon()
        }}>改成放弃</button>}
        <button type="button" className="btn danger" onClick={remove}>删除{kind}</button>
      </footer>
    </Dialog>}
  </div>
}

function Weight({ name, value, change }: { name: string, value: string, change: (value: string) => void }) {
  const checked = Number(value) >= 50
  return <button type="button" className="chip" aria-pressed={checked} data-dirty
    onClick={() => change(checked ? '25' : '75')}>{checked && <Icon name="good" />}{name}</button>
}

function WorkEditor({ kind, item, assignee, slot, initialDueDate, close }: FormProps) {
  const me = useMe()
  const created = useCreated()
  const status = useStatus(close)
  const goal = item && 'bucket' in item ? item : undefined
  const task = item && 'assignee' in item ? item : undefined
  const [person, setPerson] = useState<Person>(task?.assignee ?? assignee ?? me)
  const [project, setProject] = useState(item?.project ?? null)
  const [expanded, setExpanded] = useState(false)
  const [inherit, setInherit] = useState<Visibility>()
  const [chosen, setChosen] = useState<Visibility | undefined>(item?.visibility)
  const canManage = !task || task.creator.id === me.id || me.role === 'manager'
  const privateAllowed = kind === '目标' || person.id === (task?.creator.id ?? me.id)
  const privacyHint = !privateAllowed && <>
    {person.id === me.id ? '别人指派给你的任务不能设为仅自己可见。' : '指派给别人的任务不能设为仅自己可见。'}
    {task && task.creator.id !== me.id && '任务创建人' + task.creator.name + '也能看到这项任务。'}
  </>
  const projectAllowed = !!project || (item?.visibility === 'project' && !item.project)
  const proposed = chosen ?? inherit ?? (project ? 'project' : 'managers')
  const visibility = (proposed === 'project' && !projectAllowed || proposed === 'private' && !privateAllowed)
    ? 'managers' : proposed
  const cancelled = item?.status === 'cancelled'
  const time = useTaskTime({ task, slot, close, enabled: kind === '任务' && !cancelled &&
    person.id === me.id && (!task || task.assignee.id === me.id) })
  const [due, setDue] = useState(item ? item.dueDate ?? '' : initialDueDate)
  const dueDate = due ?? (kind === '任务' ? time.day ?? today() : '')
  const [importance, setImportance] = useState(String(goal?.importance ?? 25))
  const [urgency, setUrgency] = useState(String(goal?.urgency ?? 25))
  const quadrant = Number(importance) >= 50
    ? Number(urgency) >= 50 ? 'important_urgent' : 'important_not_urgent'
    : Number(urgency) >= 50 ? 'not_important_urgent' : 'not_important_not_urgent'

  if (time.partial) return time.partial
  const extras = <>
    {kind === '目标' && <div className="pair">
      <label>重要性（0 到 100）<input name="importance" type="number" min="0" max="100" required
        value={importance} onChange={e => setImportance(e.target.value)} /></label>
      <label>紧急性（0 到 100）<input name="urgency" type="number" min="0" max="100" required
        value={urgency} onChange={e => setUrgency(e.target.value)} /></label>
    </div>}
    <div className="pair">
      {kind === '任务' && (canManage
        ? <PersonPicker name="assigneeId" label="负责人" value={person.id} onChange={(_, p) => setPerson(p)} />
        : <p>你负责，{task?.creator.name}指派。只有创建人或公司负责人能更换负责人和可见范围。</p>)}
      <DateField label="截止日期" name="dueDate" value={dueDate} onChange={setDue} />
    </div>
    <details className="form-more" onToggle={e => { if (e.currentTarget.open) setExpanded(true) }}>
      <summary>关联 <span className="meta">{!expanded && item && linkedTitles(item) ||
        (kind === '任务' ? '目标、上级任务、项目或关键结果' : '上级目标、项目或关键结果')}</span></summary>
      {expanded && <Relations kind={kind} item={item} project={project} setProject={setProject}
        onParent={parent => {
          if (!task) {
            setInherit(parent?.visibility)
            if (parent?.project) setProject(parent.project)
          }
        }} />}
    </details>
    {canManage
      ? <FormVisibility value={visibility} onChange={setChosen} project={projectAllowed}
        privateAllowed={privateAllowed} person={kind === '任务' ? person : goal?.owner}>{privacyHint}</FormVisibility>
      : task && <div>谁能看到　{visibilityText[task.visibility]}<p className="meta">{privacyHint}</p></div>}
    <label>备注<textarea name="note" defaultValue={item?.note} maxLength={10000} /></label>
  </>
  return <FormEditor existing={!!item} title={(cancelled ? '已放弃的' : item ? '编辑' : '新建') + kind} onClose={close}
    submit={(cancelled ? '恢复' : '保存') + kind} manualClose={!item && kind === '任务'}
    busy={time.busy || status.busy} feedback={<>{time.feedback}{status.feedback}</>}
    actions={(save, removing) => item && <WorkActions kind={kind} item={item} canManage={canManage}
      abandon={() => status.abandon(item)} save={save} removing={removing} />}
    onSave={(form, save, element) => {
      if (cancelled) return status.restore(item)
      const value = (key: string) => String(form.get(key) ?? '')
      // A missing link may be hidden by permissions. Only send explicit changes.
      function changedLink(key: string, current?: Link | null) {
        if (!form.has(key) || value(key) === (current?.id ?? '')) return undefined
        return value(key) || null
      }
      const fields = {
        title: value('title'), note: value('note') === item?.note ? undefined : value('note'), dueDate: dueDate || null,
        projectId: changedLink('projectId', item?.project), keyResultId: changedLink('keyResultId', item?.keyResult),
        parentId: changedLink('parentId', item?.parent),
        visibility: canManage && visibility !== item?.visibility ? visibility : undefined,
      }
      if (kind === '目标') {
        const body = { ...fields, bucket: Bucket.parse(value('bucket')), importance: Number(importance), urgency: Number(urgency) }
        return goal ? save('PATCH /api/goals/:id', { params: { id: goal.id },
          body: { ...body, version: goal.version, status: GoalStatus.parse(value('status')) } }, '目标已保存')
          : save('POST /api/goals', { body }, undefined, saved => created('goal', saved.ref))
      }
      return time.save(save, element, { ...fields, goalId: changedLink('goalId', task?.goal),
        assigneeId: canManage && person.id !== task?.assignee.id ? person.id : undefined,
        ...(task && { status: TaskStatus.parse(value('status')) }) })
    }}>
    {cancelled ? <>
      <b>{item.title}</b>
      <Facts item={item} />
      <p className="meta">恢复只会更改{kind}状态，不会改动日历。</p>
    </> : <>
      {item && item.status !== 'done' && item.dueDate && item.dueDate < today() &&
        <div className="form-overdue"><DueStatus item={item} /></div>}
      <TitleField label={kind + '名称'} value={item?.title} />
      {kind === '任务' ? time.fields(dueDate) : <>
        <div>
          <label>计划什么时候做<select name="bucket" defaultValue={goal?.bucket ?? 'inbox'}>
            {Bucket.options.map(bucket => <option key={bucket} value={bucket}>{buckets[bucket]}</option>)}
          </select></label>
          <p className="meta">到期没做完会自动顺延。</p>
        </div>
        <div role="group" aria-label="轻重缓急">
          <div className="chip-label">轻重缓急</div>
          <div className="chips">
            <Weight name="重要" value={importance} change={setImportance} />
            <Weight name="紧急" value={urgency} change={setUrgency} />
          </div>
          <p className="meta" aria-live="polite">会归到「{quadrants[quadrant]}」。选中记为 75，没选记为 25，可以填准确数值。</p>
        </div>
      </>}
      {item && extras}
      <details className="form-more">
        <summary>更多设置 <span className="meta">{item ? '状态' :
          (kind === '任务' ? '负责人、' + (dueDate ? '截止' + dateLabel(dueDate) : '无截止日期') : '准确数值、截止日期') +
          '、关联、谁能看到、备注'}</span></summary>
        {item ? <Choice name="status" label="状态" defaultValue={item.status}
          options={(goal ? GoalStatus : TaskStatus).options.filter(s => s !== 'cancelled')
            .map(s => ({ value: s, label: statuses[s] }))} />
          : <div className="fields">{extras}</div>}
      </details>
    </>}
  </FormEditor>
}

export function WorkForm(props: FormProps) {
  const { kind, item, assignee, slot, initialDueDate, close } = props
  const draft = useContext(Draft)
  if (!item && !draft) return <Create type={kind === '任务' ? 'task' : 'goal'}
    assignee={assignee} slot={slot} initialDueDate={initialDueDate} close={close} />
  if (item && !item.canEdit) return <Dialog side existing title={item.title} onClose={close}>
    <Facts item={item} />
    <CloseFooter close={close} />
  </Dialog>
  return <WorkEditor {...props} />
}

type ButtonProps = { label?: string, className?: string, withTitle?: boolean }

function WorkButton({ label, className, withTitle, ...props }: WorkProps & ButtonProps) {
  const [editing, setEditing] = useState<WorkProps>()
  return <>
    <button className={className ?? (props.item ? 'who' : 'btn primary')} type="button"
      aria-label={withTitle && label && props.item ? label + '：' + props.item.title : undefined}
      onClick={() => setEditing(props)}>{label ?? props.item?.title ?? '新建' + props.kind}</button>
    {editing && <WorkForm {...editing} close={() => setEditing(undefined)} />}
  </>
}

export function GoalButton({ goal, ...props }: ButtonProps & { goal?: Goal }) {
  return <WorkButton kind="目标" item={goal} {...props} />
}

export function TaskButton({ task, ...props }: ButtonProps & { task?: Task, assignee?: Person }) {
  return <WorkButton kind="任务" item={task} {...props} />
}
