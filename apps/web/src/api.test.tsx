import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { refresh, useLoad } from './api'
import { fake, list, me, other, self } from './fake'
import { Dialog } from './ui'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('刷新移除正在编辑的行，保留未保存的文字，关闭后只显示最新列表', async () => {
  const member = { ...self, role: me.role, active: true, lastActiveAt: null }
  const load = vi.fn().mockReturnValueOnce(list(member)).mockReturnValueOnce(list())
    .mockReturnValueOnce(list({ ...member, ...other }))
  fake({ 'GET /api/members': load })
  function Members() {
    const { data } = useLoad('GET /api/members')
    return data?.items.map(person => person.id === self.id
      ? <Dialog key={person.id} title={person.name} onClose={vi.fn()}><textarea /></Dialog>
      : <span key={person.id}>{person.name}</span>)
  }
  render(<Members />)
  const dialog = await screen.findByRole('dialog')
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '还没写完' } })
  dialog.setAttribute('data-unsaved', '')
  await act(async () => refresh())
  expect(screen.getByDisplayValue('还没写完')).toBeTruthy()
  await act(async () => refresh())
  expect(screen.getByDisplayValue('还没写完')).toBeTruthy()
  expect(screen.queryByText(other.name)).toBeNull()
  fireEvent(dialog, new Event('close'))
  expect(screen.getByText(other.name)).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(load).toHaveBeenCalledTimes(3)
})

it('未保存时仍立即显示首次和换日的结果，普通对话框不阻塞非轮询刷新', async () => {
  const dialog = render(<dialog open />).getByRole('dialog')
  dialog.setAttribute('data-unsaved', '')
  let freeSlots: { start: string, end: string }[] = []
  fake({ 'GET /api/today': (_, url) => ({
    date: url.searchParams.get('date'), blocks: [], focus: null, dueTasks: [], goals: [], reviews: [], freeSlots,
  }) })
  const { result, rerender } = renderHook((date: string) => useLoad('GET /api/today', { query: { date } }),
    { initialProps: '2027-01-05' })
  await waitFor(() => expect(result.current.data?.date).toBe('2027-01-05'))
  await act(async () => rerender('2027-01-06'))
  expect(result.current.data?.date).toBe('2027-01-06')
  dialog.removeAttribute('data-unsaved')
  freeSlots = [{ start: '2027-01-06T09:00:00+08:00', end: '2027-01-06T10:00:00+08:00' }]
  await act(async () => refresh())
  expect(result.current.data?.freeSlots).toEqual(freeSlots)
})
