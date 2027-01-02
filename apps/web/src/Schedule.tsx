import { useState } from 'react'
import { BlockStatus, type Block, type FreeSlot, type Goal, type Task, type Visibility } from '@ospa/contract'
import { shanghai, today } from './dates'
import { hour } from './lanes'
import { Dialog, Editor, SaveButton, Status, useWrite, VisibilityPicker } from './ui'

export type Work = Goal | Task
export type VisibleBlock = Extract<Block, { busyOnly: false }>
export type Appointment = { item?: Work, block?: Block, slot?: FreeSlot }

export const calendarNames = { feishu: '飞书日程', google: '谷歌日历' }

export function span(start: number, length = hour) {
  return { start: shanghai(start) + ':00+08:00', end: shanghai(start + length) + ':00+08:00' }
}

export function defaultSlot(date = today()) {
  const nine = Date.parse(date + 'T09:00:00+08:00')
  return span(date === today() ? Math.max(nine, Math.ceil(Date.now() / hour) * hour) : nine)
}

export function titleOf(block: Block) {
  if (block.busyOnly) return '忙碌'
  if (block.source !== 'app') return block.title ?? '无标题'
  return block.title || block.task?.title || block.goal?.title || '未命名安排'
}

export function editable(block: Block): block is VisibleBlock & { canEdit: true, source: 'app' } {
  return !block.busyOnly && block.canEdit && block.source === 'app'
}

export function link(item?: Work) {
  if (!item) return {}
  return 'bucket' in item ? { goalId: item.id } : { taskId: item.id }
}

export function SyncFailure() {
  const [queued, setQueued] = useState(false)
  const { busy, save, feedback } = useWrite()
  if (queued) return <div role="status"><Status kind="note">待同步到飞书</Status></div>
  return <div className="actions">
    <Status kind="bad">没有写进飞书</Status>
    <SaveButton className="btn" busy={busy} busyText="正在重试" onClick={() =>
      save('POST /api/calendar/sync', {}, '已开始同步', () => setQueued(true))}>重试</SaveButton>
    {feedback}
  </div>
}

export function ScheduleDialog({ item, block, slot, close }: Appointment & { close: () => void }) {
  const [visibility, setVisibility] = useState<Visibility>(block?.visibility ?? item?.visibility ?? 'managers')
  if (block && !editable(block)) {
    return <Dialog title={titleOf(block)} onClose={close}>
      {block.allDay ? <p>全天</p>
        : <p>{shanghai(block.start).replace('T', ' ')} 至 {shanghai(block.end).replace('T', ' ')}（上海时间）</p>}
      <p className="meta">{block.busyOnly ? '私人安排，只显示忙碌时间。'
        : block.source === 'app' ? '只有本人可以修改这段安排。' : calendarNames[block.source] + '，只读'}</p>
      {!block.busyOnly && block.source !== 'app' && block.url && <p>
        <a href={block.url} target="_blank" rel="noopener">{block.source === 'feishu' ? '在飞书中修改' : '在谷歌日历中修改'}</a>
      </p>}
      {block.sync === 'failed' && <SyncFailure />}
    </Dialog>
  }
  const { start, end } = slot ?? block ?? defaultSlot()
  const related = item ?? block?.goal ?? block?.task
  return <Editor title={block ? '编辑安排' : item ? '排期' : '新建安排'} onClose={close}
    deleteLabel="删除安排"
    onDelete={block && (save => save('DELETE /api/blocks/:id', {
      params: { id: block.id }, query: { version: block.version },
    }, '已删除安排'))}
    onSave={(form, save) => {
      const fields = { title: String(form.get('title')).trim(), visibility }
      if (!fields.title) throw new Error('请填写安排的标题。')
      const times = { start: form.get('start') + ':00+08:00', end: form.get('end') + ':00+08:00' }
      // Feishu may have extended an existing block beyond the 24-hour input limit.
      const changed = form.get('start') !== shanghai(start) || form.get('end') !== shanghai(end)
      const duration = Date.parse(times.end) - Date.parse(times.start)
      if ((!block || changed) && (duration <= 0 || duration > 24 * hour)) {
        throw new Error('结束时间需晚于开始时间，时长不能超过 24 小时。')
      }
      return block ? save('PATCH /api/blocks/:id', {
        params: { id: block.id },
        body: { ...fields, ...changed && times, version: block.version, status: BlockStatus.parse(form.get('status')) },
      }, '安排已更新') : save('POST /api/blocks', { body: { ...fields, ...times, ...link(item) } }, '已排期')
    }}>
    {block?.sync === 'failed' && <SyncFailure />}
    {related && <div className="meta">关联{related.ref.startsWith('T') ? '任务' : '目标'} · {related.title}</div>}
    <label>标题<input name="title" required maxLength={200} defaultValue={block ? titleOf(block) : item?.title} /></label>
    <div className="pair">
      <label>开始时间<input type="datetime-local" name="start" required defaultValue={shanghai(start)} /></label>
      <label>结束时间<input type="datetime-local" name="end" required defaultValue={shanghai(end)} /></label>
    </div>
    <div className="meta">按上海时间排期，最长 24 小时。无权查看内容的同事只能看到忙碌时间。</div>
    {block && <label>状态<select name="status" defaultValue={block.status}>
      <option value="planned">已安排</option><option value="done">已完成</option><option value="cancelled">已取消</option>
    </select></label>}
    <VisibilityPicker value={visibility} onChange={setVisibility}
      project={!!item?.project || item?.visibility === 'project' || block?.visibility === 'project'} />
  </Editor>
}

export function ScheduleButton({ item, slot, label = '排期', className = 'btn text' }:
  { item?: Work, slot?: FreeSlot, label?: string, className?: string }) {
  const [draft, setDraft] = useState<Appointment>()
  const { save, busy, feedback } = useWrite()
  return <>
    <SaveButton className={className} busy={busy} busyText="正在排期" onClick={() => item && slot
      ? save('POST /api/blocks', { body: { ...slot, ...link(item) } }, '已排期')
      : setDraft({ item, slot: slot ?? defaultSlot() })}>{label}</SaveButton>
    {feedback}
    {draft && <ScheduleDialog {...draft} close={() => setDraft(undefined)} />}
  </>
}

export function BlockButton({ block }: { block: Block }) {
  const [draft, setDraft] = useState<Block>()
  return <>
    <button type="button" className="who" onClick={() => setDraft(block)}>{titleOf(block)}</button>
    {draft && <ScheduleDialog block={draft} close={() => setDraft(undefined)} />}
  </>
}
