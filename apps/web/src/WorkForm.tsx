import { useState } from 'react'
import { Bucket, GoalStatus, TaskStatus, type Goal, type Link, type Person, type Task, type Visibility } from '@ospa/contract'
import { useLoad } from './api'
import { buckets, dateLabel } from './dates'
import { Dialog, Editor, Load, PersonPicker, useMe, VisibilityPicker } from './ui'

export const statuses = {
  open: '未完成', todo: '未开始', doing: '进行中', done: '已完成', cancelled: '已取消', all: '全部状态',
}

function LinkField<T extends Link>({ label, name, value, items, onChange }: {
  label: string, name: string, value?: Link | null, items: T[], onChange?: (link: T | null) => void
}) {
  const [selected, setSelected] = useState(value)
  const link = onChange ? value : selected
  return <label>{label}
    <select name={name} value={link?.id ?? ''} onChange={e => {
      const next = items.find(i => i.id === e.target.value) ?? null
      if (onChange) onChange(next)
      else setSelected(next)
    }}>
      <option value="">无</option>
      {link && !items.some(i => i.id === link.id) && <option value={link.id}>{link.title}</option>}
      {items.map(i => <option key={i.id} value={i.id}>{i.title}（{i.ref}）</option>)}
    </select>
  </label>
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
  return <div className="pair">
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

type WorkProps = { kind: '目标' | '任务', item?: Goal | Task, assignee?: Person }

export function WorkForm({ kind, item, assignee, close }: WorkProps & { close: () => void }) {
  const me = useMe()
  const goal = item && 'bucket' in item ? item : undefined
  const task = item && 'assignee' in item ? item : undefined
  const [person, setPerson] = useState<Person>(task?.assignee ?? assignee ?? me)
  const [project, setProject] = useState(item?.project ?? null)
  const [expanded, setExpanded] = useState(false)
  const [inherit, setInherit] = useState<Visibility>()
  const [chosen, setChosen] = useState<Visibility | undefined>(item?.visibility)
  const canManage = !task || task.creator.id === me.id || me.role === 'manager'
  const privateAllowed = kind === '目标' || person.id === (task?.creator.id ?? me.id)
  const projectAllowed = !!project || (item?.visibility === 'project' && !item.project)
  const proposed = chosen ?? inherit ?? (project ? 'project' : 'managers')
  const visibility = (proposed === 'project' && !projectAllowed || proposed === 'private' && !privateAllowed)
    ? 'managers' : proposed
  const links = [task?.goal, item?.parent, item?.project, item?.keyResult].filter(Boolean).map(link => link?.title)

  if (item && !item.canEdit) return <Dialog title={item.title} onClose={close}>
    <p>{item.ref} · {goal?.owner.name ?? task?.assignee.name}负责 · {statuses[item.status]}</p>
    <p>{goal && buckets[goal.bucket] + ' · '}截止日期 {dateLabel(item.dueDate)}</p>
    {links.length > 0 && <p>关联了{links.join('、')}</p>}
    {item.note && <p>{item.note}</p>}
    <p className="meta">你可以查看这项{kind}。如需修改，请联系负责人。</p>
  </Dialog>

  return <Editor title={(item ? '编辑' : '新建') + kind} onClose={close}
    deleteLabel={'删除' + kind}
    deletePrompt={`删除「${item?.title}」？关联的子项会保留。`}
    onDelete={item && canManage ? save => save(kind === '目标' ? 'DELETE /api/goals/:id' : 'DELETE /api/tasks/:id',
      { params: { id: item.id }, query: { version: item.version } }, kind + '已删除') : undefined}
    onSave={(form, save) => {
      const value = (key: string) => String(form.get(key) ?? '')
      // A missing link may be hidden by permissions. Only send explicit changes.
      function changedLink(key: string, current?: Link | null) {
        if (!form.has(key) || value(key) === (current?.id ?? '')) return undefined
        return value(key) || null
      }
      const fields = {
        title: value('title'), note: value('note'), dueDate: value('dueDate') || null,
        projectId: changedLink('projectId', item?.project), keyResultId: changedLink('keyResultId', item?.keyResult),
        parentId: changedLink('parentId', item?.parent),
        visibility: canManage && visibility !== item?.visibility ? visibility : undefined,
      }
      if (kind === '目标') {
        const body = { ...fields, bucket: Bucket.parse(value('bucket')),
          importance: Number(value('importance')), urgency: Number(value('urgency')) }
        return goal ? save('PATCH /api/goals/:id', { params: { id: goal.id },
          body: { ...body, version: goal.version, status: GoalStatus.parse(value('status')) } }, '目标已保存')
          : save('POST /api/goals', { body }, '目标已创建')
      }
      const body = { ...fields, goalId: changedLink('goalId', task?.goal),
        assigneeId: canManage && person.id !== task?.assignee.id ? person.id : undefined }
      return task ? save('PATCH /api/tasks/:id', { params: { id: task.id },
        body: { ...body, version: task.version, status: TaskStatus.parse(value('status')) } }, '任务已保存')
        : save('POST /api/tasks', { body }, '任务已创建')
    }}>
    <label>标题<input name="title" defaultValue={item?.title} required maxLength={200} /></label>
    <div className="pair">
      {kind === '目标' ? <label>计划时间<select name="bucket" defaultValue={goal?.bucket ?? 'inbox'}>
        {Bucket.options.map(bucket => <option key={bucket} value={bucket}>{buckets[bucket]}</option>)}
      </select></label> : canManage
        ? <PersonPicker name="assigneeId" label="负责人" value={person.id} onChange={(_, p) => setPerson(p)} />
        : <p>{person.name}负责 · {task?.creator.name}指派</p>}
      <label>截止日期<input type="date" name="dueDate" defaultValue={item?.dueDate ?? ''} /></label>
      {kind === '目标' && <>
        <label>重要性（0–100）<input name="importance" type="number" min="0" max="100" required defaultValue={goal?.importance ?? 50} /></label>
        <label>紧急性（0–100）<input name="urgency" type="number" min="0" max="100" required defaultValue={goal?.urgency ?? 35} /></label>
      </>}
      {item && <label>状态<select name="status" defaultValue={item.status}>
        {(goal ? GoalStatus : TaskStatus).options.map(s => <option key={s} value={s}>{statuses[s]}</option>)}
      </select></label>}
    </div>
    <label>备注<textarea name="note" defaultValue={item?.note} maxLength={10000} /></label>
    <details onToggle={e => { if (e.currentTarget.open) setExpanded(true) }}>
      <summary>{kind === '任务' ? '关联目标、上级任务、项目或关键结果' : '关联上级目标、项目或关键结果'}
        {!expanded && links.length > 0 && <span className="meta"> · {links.join('、')}</span>}
      </summary>
      {expanded && <Relations kind={kind} item={item} project={project} setProject={setProject}
        onParent={parent => {
          if (!task) {
            setInherit(parent?.visibility)
            if (parent?.project) setProject(parent.project)
          }
        }} />}
    </details>
    {canManage && <VisibilityPicker value={visibility} onChange={setChosen} project={projectAllowed}
      privateAllowed={privateAllowed} person={kind === '任务' ? person : goal?.owner} />}
    {canManage && task && task.creator.id !== me.id && task.creator.id !== person.id &&
      <div className="meta">任务创建人{task.creator.name}也能看到这项任务。</div>}
  </Editor>
}

type ButtonProps = { label?: string, className?: string }

function WorkButton({ label, className, ...props }: WorkProps & ButtonProps) {
  const [editing, setEditing] = useState<WorkProps>()
  return <>
    <button className={className ?? (props.item ? 'who' : 'btn primary')} type="button"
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
