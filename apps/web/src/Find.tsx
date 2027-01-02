import { useEffect, useState } from 'react'
import { useLoad } from './api'
import { Icon } from './icons'
import { Dialog, Empty, Load } from './ui'

const types = {
  T: ['tasks', '任务'], G: ['goals', '目标'], P: ['projects', '项目'], O: ['okr', 'OKR'],
} as const

function Results({ q, close, fromDraft }: { q: string, close: () => void, fromDraft: boolean }) {
  const state = useLoad('GET /api/search', { query: { q } })
  if (!state.data || state.error) return <Load state={state} what="查找结果" />
  const { items, nextCursor } = state.data
  if (!items.length) return <Empty>
    <b role="status">没有找到「{q}」</b>换个名称试试。你没有权限看的内容不会出现在这里。
  </Empty>
  return <>
    <p className="meta" role="status">{nextCursor
      ? '先显示前 ' + items.length + ' 条，写得更完整可以缩小范围'
      : '找到 ' + items.length + ' 条'}</p>
    <ul className="shell-results">{items.map(item => {
      const [page, label] = types[item.ref[0] as keyof typeof types]
      return <li key={item.ref}>
        <a className="li" href={'#' + page + '/' + item.ref}
          data-direct-record={fromDraft && page !== 'projects' ? '' : undefined} onClick={e => {
          if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) close()
        }}>
          <span className="shell-seal" aria-hidden="true">程</span>
          <span className="bd"><span className="t">{item.title}</span><span className="m">{label}</span></span>
          <Icon name="right" />
        </a>
      </li>
    })}</ul>
  </>
}

export function Find({ close }: { close: () => void }) {
  // Capture the calendar entry before Find creates its own.
  const [fromDraft] = useState(() => location.hash === '#cal' && !!history.state?.ospaPanel)
  const [text, setText] = useState('')
  const [composing, setComposing] = useState(false)
  const [query, setQuery] = useState('')
  useEffect(() => {
    if (composing || !text.trim()) return
    const timer = setTimeout(() => setQuery(text.trim()), 250)
    return () => clearTimeout(timer)
  }, [text, composing])
  return <Dialog side title="查找" onClose={close}>
    <div className="stack shell-read">
      <input type="search" aria-label="查找任务、目标、项目" placeholder="查找任务、目标、项目"
        maxLength={200} value={text}
        onCompositionStart={() => { setComposing(true); setQuery('') }}
        onCompositionEnd={e => { setText(e.currentTarget.value); setComposing(false) }}
        onChange={e => {
          // A search term is not an unsaved edit in Dialog.
          e.stopPropagation()
          setText(e.currentTarget.value)
          setQuery('')
        }} />
      {!text.trim() && <p className="meta">输入名称或编号，查找任务、目标、项目和 OKR。</p>}
      {query && <Results q={query} close={close} fromDraft={fromDraft} />}
    </div>
  </Dialog>
}
