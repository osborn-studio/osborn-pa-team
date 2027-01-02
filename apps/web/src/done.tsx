/*
 * 任务、目标看自己的状态。安排自己完成，或关联任务、目标任一完成，就算完成。
 * 安排只带关联项的编号和标题。useLinked(blocks, known) 优先用已加载的任务和目标，
 * 只补读本人在应用里排的时间所缺的记录。最多同时读六条，刷新时保留旧值，无权读取则清空。
 * isDone(target, lookup) 和 DoneCheck 共用这份按 id 查询的表。
 * useDone(lookup?).toggle(target, done) 优先完成可编辑的关联任务，其次目标，否则完成安排。
 * 多条记录都完成时，一次只改一条，先改安排，再改可编辑的关联项。任务恢复已知的进行中状态，
 * 默认回到 todo。目标和安排分别回到 open、planned。
 * useStatus(onClose?) 的 abandon、restore 只改传入的记录。接口里目标放弃也叫 cancelled。
 * 两种操作都用返回的版本撤回到写入前的状态，避免覆盖后续修改。
 */
import { useContext, useEffect, useRef, useState } from 'react'
import type { Block, Goal, Link, Task } from '@ospa/contract'
import { message, refresh, request, RequestError } from './api'
import { Notify, rowError, Status, useMe, useWrite, writeWithRetry } from './ui'

type Work = Task | Goal
type Target = Work | Block
type Visible = Exclude<Target, { busyOnly: true }>
export type Lookup = Record<string, Work | undefined>

function links(block: Block) {
  return [block.task, block.goal].filter((link): link is Link => !!link)
}

async function readLink({ id, ref }: Link, signal?: AbortSignal): Promise<Work> {
  const params = { id }
  if (ref.startsWith('T-')) return request('GET /api/tasks/:id', { params }, signal)
  const { children, blocks, tasks, ...goal } = await request('GET /api/goals/:id', { params }, signal)
  const active = tasks.filter(task => task.status !== 'cancelled')
  return { ...goal, tasks: { total: active.length, done: active.filter(task => task.status === 'done').length } }
}

export function useLinked(blocks: readonly Block[], known: readonly Work[] = []): Lookup {
  return useLinkedState(blocks, known).lookup
}

export function useLinkedState(blocks: readonly Block[], known: readonly Work[]) {
  const me = useMe()
  const [loaded, setLoaded] = useState<Lookup>({})
  const lookup: Lookup = Object.fromEntries(known.map(item => [item.id, item]))
  const missing = new Map<string, Link>()
  for (const block of blocks) {
    if (block.busyOnly || block.source !== 'app' || block.owner.id !== me.id) continue
    for (const link of links(block)) {
      if (!lookup[link.id]) missing.set(link.id, link)
    }
  }
  // 未读完的编号还不在表里。读过但不可用的编号保留为 undefined。
  let pending = false
  for (const id of missing.keys()) {
    if (Object.hasOwn(loaded, id)) lookup[id] = loaded[id]
    else pending = true
  }

  // 任务完成后会离开待办清单，补读时仍用之前已知的最新版本。
  const knownKey = JSON.stringify(known.map(item => [item.id, item.version, item.canEdit]))
  const key = JSON.stringify([...missing.values()].sort((a, b) => a.id.localeCompare(b.id)))
  useEffect(() => { setLoaded(lookup) }, [key, knownKey])

  useEffect(() => {
    const records: Link[] = JSON.parse(key)
    if (!records.length) return
    let controller: AbortController
    function load() {
      controller?.abort()
      controller = new AbortController()
      const { signal } = controller
      const queue = records.values()
      async function worker() {
        // StrictMode 首次挂载时先清理上一次订阅，再发出请求。
        await Promise.resolve()
        for (const link of queue) {
          if (signal.aborted) return
          let item: Work | undefined
          let keep = false
          try {
            item = await readLink(link, signal)
          } catch (error) {
            keep = !(error instanceof RequestError && ['not_found', 'forbidden', 'unauthorized'].includes(error.detail.code))
          }
          if (!signal.aborted) setLoaded(old => ({ ...old, [link.id]: keep ? old[link.id] : item }))
        }
      }
      for (let i = 0; i < Math.min(6, records.length); i++) void worker()
    }
    load()
    window.addEventListener('data-changed', load)
    return () => {
      controller.abort()
      window.removeEventListener('data-changed', load)
    }
  }, [key])
  return { lookup, pending }
}

export function isDone(target: Target, lookup: Lookup = {}) {
  return target.status === 'done' || ('busyOnly' in target && links(target).some(link => lookup[link.id]?.status === 'done'))
}

function editable(target: Target): target is Visible {
  return !!target.canEdit && (!('busyOnly' in target) || (!target.busyOnly && target.source === 'app'))
}

function title(target: Visible) {
  return 'busyOnly' in target ? target.title || target.task?.title || target.goal?.title || '未命名安排' : target.title
}

type Action = 'complete' | 'reopen' | 'abandon' | 'restore'

function notice(item: Visible, action: Action, alsoDone?: Work) {
  const name = '「' + title(item) + '」'
  if (action === 'reopen') {
    if (!alsoDone) return '已改回没完成'
    const kind = 'busyOnly' in item ? '安排' : 'bucket' in item ? '目标' : '任务'
    return kind + '已改回没完成，关联' + ('bucket' in alsoDone ? '目标' : '任务') + '仍标为已完成'
  }
  if (action === 'restore') return '已恢复' + name
  if (action === 'abandon') {
    if ('busyOnly' in item) return '已取消排期' + (item.task ? '，任务还在' : item.goal ? '，目标还在' : '')
    return '已放弃' + name + '，在「已放弃」里可以恢复'
  }
  if ('bucket' in item && item.tasks.total > item.tasks.done) {
    return '目标' + name + '已完成，还有 ' + (item.tasks.total - item.tasks.done) + ' 件任务没做完'
  }
  return name + '已完成'
}

function useChange(onClose?: () => void, onSaved?: (item: Visible) => void) {
  const { save, busy, feedback } = useWrite(onClose)
  const notify = useContext(Notify)
  const doing = useRef(new Map<string, number>())

  async function change(target: Target, action: Action, alsoDone?: Work) {
    if (!editable(target) || busy) return
    const { id, version } = target
    const params = { id }
    const route = 'busyOnly' in target ? 'PATCH /api/blocks/:id'
      : 'bucket' in target ? 'PATCH /api/goals/:id' : 'PATCH /api/tasks/:id'
    const status = action === 'complete' ? 'done' : action === 'abandon' ? 'cancelled'
      : 'busyOnly' in target ? 'planned' : 'bucket' in target ? 'open'
      : action === 'reopen' && doing.current.get(id) === version ? 'doing' : 'todo'
    await save(route, { params, body: { version, status } }, undefined, (saved, replaced) => {
      onSaved?.(saved)
      const before = replaced && ('busyOnly' in replaced || 'bucket' in replaced || 'assignee' in replaced)
        ? replaced.status ?? target.status : target.status
      if (before === 'doing' && saved.status === 'done') doing.current.set(id, saved.version)
      else doing.current.delete(id)
      const key = crypto.randomUUID()
      notify(notice(saved, action, alsoDone), async () => {
        await writeWithRetry(route, { params, body: { version: saved.version, status: before } }, key, 'undo')
        refresh()
      })
    })
  }

  return { change, busy, feedback }
}

export function useStatus(onClose?: () => void) {
  const { change, busy, feedback } = useChange(onClose)
  return {
    abandon: (target: Target) => change(target, 'abandon'),
    restore: (target: Target) => change(target, 'restore'),
    busy, feedback,
  }
}

export function useDone(lookup: Lookup = {}, onSaved?: (item: Visible) => void) {
  const { change, busy, feedback } = useChange(undefined, onSaved)
  const [reading, setReading] = useState(false)
  const [error, setError] = useState('')

  async function toggle(target: Target, done: boolean) {
    if (busy || reading || !editable(target) || target.status === 'cancelled') return
    setError('')
    const action = done ? 'complete' : 'reopen'
    if (done && isDone(target, lookup)) return
    if (!('busyOnly' in target)) return change(target, action)
    const linked = links(target)
    function otherDone(id: string) {
      return linked.map(link => lookup[link.id]).find(item => item?.status === 'done' && item.id !== id)
    }
    if (target.status === 'done') return change(target, action, otherDone(target.id))
    setReading(true)
    try {
      for (const link of linked) {
        const item = lookup[link.id] ?? await readLink(link).catch(error => {
          if (error instanceof RequestError && ['not_found', 'forbidden'].includes(error.detail.code)) return
          throw error
        })
        if (done && item?.status === 'done') {
          onSaved?.(item)
          return refresh()
        }
        if (item?.canEdit && item.status !== 'cancelled' && (done || item.status === 'done')) {
          return change(item, action, otherDone(item.id))
        }
      }
      if (done) return change(target, action)
    } catch (error) {
      setError(message(error))
    } finally {
      setReading(false)
    }
  }

  return { toggle, busy: busy || reading, feedback: error
    ? <div role="alert" ref={rowError}><Status kind="bad">{error}</Status></div> : feedback }
}

export function DoneCheck({ target, lookup = {} }: { target: Target, lookup?: Lookup }) {
  const [next, setNext] = useState(false)
  const [saved, setSaved] = useState<Visible>()
  const { toggle, busy, feedback } = useDone(lookup, setSaved)
  // 勾选安排时，写回的可能是关联任务或目标，安排自己的版本不会变。
  const current = saved && (saved.id === target.id ? target : lookup[saved.id])
  const waiting = !!saved && (current?.version ?? 0) < saved.version
  useEffect(() => {
    if (!saved) return
    if (!waiting) return setSaved(undefined)
    // 列表刷新失败会保留旧数据，勾选框收不到错误，超时后按最后读到的状态恢复操作。
    const timer = setTimeout(() => setSaved(undefined), 10_000)
    return () => clearTimeout(timer)
  }, [saved, waiting])

  if (!editable(target) || target.status === 'cancelled') return null
  const done = isDone(target, lookup)
  if (done && 'busyOnly' in target && target.status !== 'done' &&
      !links(target).some(({ id }) => lookup[id]?.canEdit && lookup[id]?.status === 'done')) return null
  const pending = busy || waiting
  const kind = 'busyOnly' in target ? '安排' : 'bucket' in target ? '目标' : ''
  return <>
    <label className="done-check" onClick={event => event.stopPropagation()}>
      <input type="checkbox" checked={pending ? next : done} aria-disabled={pending}
        aria-label={(done ? '取消完成' : '完成') + kind + '：' + title(target)}
        onChange={event => {
          event.stopPropagation()
          if (pending) return
          setNext(event.currentTarget.checked)
          void toggle(target, event.currentTarget.checked)
        }} />
    </label>
    {feedback}
  </>
}
