import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { App } from './App'
import { fake } from './fake'
import { Dialog, Editor } from './ui'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('侧栏打开后聚焦输入框，两个方向都能循环焦点，按 Escape 后回到入口', async () => {
  const initial = history.state
  function Example() {
    const [open, setOpen] = useState(false)
    return <>
      <button onClick={() => setOpen(true)}>打开任务</button>
      {open && <Dialog side title="任务" onClose={() => setOpen(false)}>
        <div hidden><input /></div>
        <label>标题<input /></label>
        <button>保存</button>
        <button disabled>删除</button>
        <button hidden>更多</button>
      </Dialog>}
    </>
  }
  render(<Example />)
  const launch = screen.getByRole('button', { name: '打开任务' })
  launch.focus()
  fireEvent.click(launch)
  const panel = screen.getByRole('dialog', { name: '任务' })
  expect(panel.classList.contains('side')).toBe(true)
  expect(document.activeElement).toBe(within(panel).getByLabelText('标题'))
  const close = within(panel).getByRole('button', { name: '关闭' })
  const save = within(panel).getByRole('button', { name: '保存' })
  save.focus()
  fireEvent.keyDown(save, { key: 'Tab' })
  expect(document.activeElement).toBe(close)
  fireEvent.keyDown(close, { key: 'Tab', shiftKey: true })
  expect(document.activeElement).toBe(save)
  fireEvent.keyDown(save, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(launch)
  await waitFor(() => expect(history.state).toEqual(initial))
})

it('删除前显示关联项的去留，焦点留在提问中，按 Escape 只关闭提问，确认后才删除', () => {
  const remove = vi.fn()
  const close = vi.fn()
  const prompt = '删除任务？关联的子项会保留。'
  render(<Editor title="编辑任务" onClose={close} onSave={vi.fn()}
    onDelete={remove} deleteLabel="删除任务" deletePrompt={prompt}>
    <label>标题<input /></label>
  </Editor>)
  const input = screen.getByLabelText('标题')
  fireEvent.change(input, { target: { value: '保留的草稿' } })
  const trigger = screen.getByRole('button', { name: '删除' })
  trigger.focus()
  fireEvent.click(trigger)
  const question = screen.getByText(prompt).closest('dialog')!
  expect(question.textContent).toContain('不能撤回')
  expect(question.contains(document.activeElement)).toBe(true)
  const yes = within(question).getByRole('button', { name: '删除任务' })
  yes.focus()
  fireEvent.keyDown(yes, { key: 'Tab' })
  expect(document.activeElement).toBe(within(question).getByRole('button', { name: '关闭' }))
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  expect(document.activeElement).toBe(trigger)
  expect(close).not.toHaveBeenCalled()
  expect(screen.getByDisplayValue('保留的草稿')).toBe(input)
  fireEvent.click(trigger)
  fireEvent.click(screen.getByRole('button', { name: '先不删除' }))
  expect(remove).not.toHaveBeenCalled()
  fireEvent.click(trigger)
  fireEvent.click(screen.getByRole('button', { name: '删除任务' }))
  expect(remove).toHaveBeenCalledOnce()
})

it('切换地址先保留草稿，继续编辑不离开，放弃修改后才切换页面', async () => {
  fake({}, '#tasks')
  render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: '新建任务' }))
  fireEvent.change(screen.getByLabelText('标题'), { target: { value: '草稿' } })
  const unload = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(unload)
  expect(unload.defaultPrevented).toBe(true)
  const leave = () => act(() => {
    history.replaceState(null, '', '#settings')
    window.dispatchEvent(new HashChangeEvent('hashchange'))
  })
  leave()
  fireEvent.click(screen.getByRole('button', { name: '继续编辑' }))
  expect(location.hash).toBe('#tasks')
  expect(screen.getByDisplayValue('草稿')).toBeTruthy()
  leave()
  fireEvent.click(screen.getByRole('button', { name: '放弃修改' }))
  await screen.findByRole('heading', { name: '设置' })
  expect(location.hash).toBe('#settings')
  expect(screen.queryByRole('dialog')).toBeNull()
})
