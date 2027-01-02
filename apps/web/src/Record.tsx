import { useEffect, useLayoutEffect, useState } from 'react'
import type { Goal, KeyResult, Objective, Task } from '@ospa/contract'
import { message, request, RequestError } from './api'
import { confidence, ObjectiveForm } from './OkrForm'
import { Dialog, Load } from './ui'
import { WorkForm } from './WorkForm'

const titles = { tasks: '任务', goals: '目标', okr: 'OKR' }
type Page = keyof typeof titles
type Item = Task | Goal | Objective

function progressText(result: KeyResult) {
  if (result.progress === null) return '没有记录'
  if (result.metric === 'done') return result.progress ? '已完成' : '未完成'
  return Math.round(result.progress * 100) + '%'
}

async function read(page: Page, id: string, signal: AbortSignal): Promise<Item | undefined> {
  if (page === 'tasks') return request('GET /api/tasks/:id', { params: { id } }, signal)
  if (page === 'goals') {
    const { tasks, children, blocks, ...goal } = await request('GET /api/goals/:id', { params: { id } }, signal)
    return { ...goal, tasks: {
      total: tasks.filter(t => t.status !== 'cancelled').length,
      done: tasks.filter(t => t.status === 'done').length,
    } }
  }
  const { items } = await request('GET /api/objectives', { query: { owner: 'all' } }, signal)
  return items.find(o => o.ref === id.toUpperCase() || o.id.toLowerCase() === id.toLowerCase())
}

export function Record({ page, id }: { page: Page, id: string }) {
  const [item, setItem] = useState<Item | null>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [closed, setClosed] = useState(false)
  const close = () => setClosed(true)
  const retry = () => { setError(''); setAttempt(n => n + 1) }

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    read(page, id, signal).then(result => {
      if (!signal.aborted) setItem(result ?? null)
    }).catch(err => {
      if (signal.aborted) return
      if (err instanceof RequestError && ['not_found', 'forbidden'].includes(err.detail.code)) setItem(null)
      else setError(message(err))
    })
    return () => controller.abort()
  }, [page, id, attempt])

  // Unmount the editor before navigating. A side dialog first removes its own history entry.
  useLayoutEffect(() => {
    if (!closed) return
    function leave() {
      if (location.hash !== '#' + page + '/' + id) return
      history.replaceState(null, '', '#' + page)
      window.dispatchEvent(new HashChangeEvent('hashchange'))
    }
    if (history.state?.ospaPanel?.path !== location.href) return leave()
    window.addEventListener('popstate', leave, { once: true })
    return () => window.removeEventListener('popstate', leave)
  }, [closed, page, id])

  if (closed) return null
  if (item === null) return <Dialog title="没有找到这条内容" onClose={close}>
    <p>可能已经删除，或者你没有权限查看。</p>
  </Dialog>
  if (!item) return <Dialog side existing title={titles[page]} onClose={close}>
    <div className="shell-read"><Load state={{ error, retry }} /></div>
  </Dialog>
  if (!('period' in item)) return <WorkForm kind={'bucket' in item ? '目标' : '任务'} item={item} close={close} />
  if (item.canEdit) return <ObjectiveForm initial={item} cycle={item.period} close={close} />
  return <Dialog side existing title={item.title} onClose={close}>
    <p>{item.ref} · {item.owner.name}负责 · {item.period.slice(0, 4)} {item.period.slice(4) || '全年'}</p>
    {item.note && <p>{item.note}</p>}
    {item.keyResults.length ? <ul className="shell-key-results" aria-label="关键结果">
      {item.keyResults.map(result => <li className="li" key={result.id}>
        <div className="bd">
          <div className="t">{result.title}</div>
          <div className="m">{progressText(result)} · {confidence[result.confidence]}</div>
        </div>
      </li>)}
    </ul> : <p className="meta">关键结果没有记录</p>}
    <p className="meta">你可以查看这项 OKR。如需修改，请联系负责人。</p>
  </Dialog>
}
