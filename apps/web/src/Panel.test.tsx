import { StrictMode, useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fake } from './fake'
import { Dialog, Editor } from './ui'

const page = { filter: '待办' }

beforeEach(() => {
  history.replaceState(null, '', '#today')
  history.pushState(page, '', '#tasks')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }))
}

async function back() {
  await act(async () => {
    const popped = new Promise(resolve => window.addEventListener('popstate', resolve, { once: true }))
    history.back()
    await popped
  })
}

function Panels() {
  const [open, setOpen] = useState('新建')
  const [nested, setNested] = useState(false)
  return <>
    <button onClick={() => setOpen('编辑')}>再打开</button>
    {open && <Dialog key={open} side title={open} onClose={() => setOpen('')}>
      <button onClick={() => setOpen('编辑')}>下一步</button>
      <button onClick={() => setNested(true)}>查看说明</button>
      <label>紧急<input type="checkbox" /></label>
      <select aria-label="类型"><option>任务</option></select>
      <label>名称<input /></label>
      <a href="#settings" onClick={() => setOpen('')}>去设置</a>
      {nested && <Dialog title="说明" onClose={() => setNested(false)}>
        <button onClick={() => setNested(false)}>知道了</button>
      </Dialog>}
    </Dialog>}
  </>
}

it('严格模式只压入一项，普通弹窗不增加历史，返回一次关闭侧栏并保留原地址和状态', async () => {
  const length = history.length
  render(<StrictMode><Panels /></StrictMode>)
  expect(document.activeElement).toBe(screen.getByLabelText('名称'))
  expect(location.hash).toBe('#tasks')
  expect(history.length).toBe(length + 1)
  const marked = history.state
  expect(marked).not.toEqual(page)
  click('查看说明')
  expect(document.activeElement).toBe(screen.getByText('知道了'))
  expect(history.length).toBe(length + 1)
  expect(history.state).toEqual(marked)
  click('知道了')
  await back()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(location.hash).toBe('#tasks')
  expect(history.state).toEqual(page)
  await back()
  expect(location.hash).toBe('#today')
})

it('返回和 Escape 同样询问，继续编辑保留草稿和历史，再返回放弃只退一次', async () => {
  render(<Panels />)
  const marked = history.state
  const field = screen.getByLabelText('名称')
  fireEvent.change(field, { target: { value: '保留的草稿' } })
  fireEvent.keyDown(field, { key: 'Escape' })
  const prompt = screen.getByRole('dialog', { name: '放弃修改？' }).textContent
  click('继续编辑')
  await back()
  expect(screen.getByRole('dialog', { name: '放弃修改？' }).textContent).toBe(prompt)
  click('继续编辑')
  expect(screen.getByDisplayValue('保留的草稿')).toBe(field)
  expect(history.state).toEqual(marked)
  expect(location.hash).toBe('#tasks')
  await back()
  click('放弃修改')
  expect(screen.queryByRole('dialog')).toBeNull()
  await waitFor(() => expect(history.state).toEqual(page))
  expect(location.hash).toBe('#tasks')
  await back()
  expect(location.hash).toBe('#today')
})

it('有普通弹窗时先返回到原侧栏，下一次返回才关闭侧栏', async () => {
  render(<Panels />)
  const marked = history.state
  click('查看说明')
  await back()
  expect(screen.getByRole('dialog', { name: '新建' })).toBeTruthy()
  expect(screen.queryByRole('dialog', { name: '说明' })).toBeNull()
  expect(history.state).toEqual(marked)
  await back()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(history.state).toEqual(page)
})

it('两个侧栏接连替换，关闭后不会再经过第一个侧栏的历史', async () => {
  const length = history.length
  render(<StrictMode><Panels /></StrictMode>)
  click('下一步')
  expect(screen.getByRole('dialog', { name: '编辑' })).toBeTruthy()
  expect(history.length).toBe(length + 1)
  click('关闭')
  await waitFor(() => expect(history.state).toEqual(page))
  expect(location.hash).toBe('#tasks')
  await back()
  expect(location.hash).toBe('#today')
})

it('关闭后在返回事件到达前再打开，第二个侧栏保持打开', async () => {
  render(<Panels />)
  const length = history.length
  const popped = new Promise(resolve => window.addEventListener('popstate', resolve, { once: true }))
  click('关闭')
  await Promise.resolve()
  click('再打开')
  await act(async () => { await popped })
  expect(screen.getByRole('dialog', { name: '编辑' })).toBeTruthy()
  expect(history.length).toBe(length)
  await back()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(history.state).toEqual(page)
})

it.each(['', '_self'])('点击侧栏内的链接同时关掉侧栏，不会退回旧地址（目标 %s）', async target => {
  const goBack = vi.spyOn(history, 'back')
  render(<Panels />)
  const link = screen.getByRole('link', { name: '去设置' })
  link.setAttribute('target', target)
  // The hash updates before the link's popstate, which back() must not consume.
  const navigated = new Promise(resolve => window.addEventListener('hashchange', resolve, { once: true }))
  fireEvent.click(link)
  await navigated
  expect(location.hash).toBe('#settings')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(goBack).not.toHaveBeenCalled()
  await back()
  expect(location.hash).toBe('#tasks')
  expect(history.state).toEqual(page)
})

it('主动切换地址后卸载，即使带着原状态也不退回，新页面能继续开关侧栏', async () => {
  const goBack = vi.spyOn(history, 'back')
  const panel = render(<Panels />)
  history.replaceState(history.state, '', '#goals')
  panel.unmount()
  await Promise.resolve()
  expect(goBack).not.toHaveBeenCalled()
  expect(location.hash).toBe('#goals')
  render(<Panels />)
  await back()
  expect(location.hash).toBe('#goals')
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('侧栏编辑器保存中返回不会关闭或丢失记录，保存成功自动退出且不再询问', async () => {
  let finish!: () => void
  fake({ 'POST /api/calendar/sync': () => new Promise<void>(resolve => { finish = resolve }) }, '#tasks')
  history.replaceState(page, '', '#tasks')
  function Form() {
    const [open, setOpen] = useState(true)
    return open && <Editor side title="编辑" onClose={() => setOpen(false)}
      onSave={(_, save) => save('POST /api/calendar/sync', {}, '已保存')}>
      <label>标题<input name="title" /></label>
    </Editor>
  }
  render(<StrictMode><Form /></StrictMode>)
  const dialog = screen.getByRole('dialog')
  expect(dialog.classList.contains('side')).toBe(true)
  const marked = history.state
  fireEvent.change(screen.getByLabelText('标题'), { target: { value: '修改' } })
  click('保存')
  await back()
  expect(history.state).toEqual(marked)
  expect(within(dialog).getByText('正在保存')).toBeTruthy()
  expect(screen.queryByText('放弃修改')).toBeNull()
  await act(async () => finish())
  await waitFor(() => expect(history.state).toEqual(page))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(location.hash).toBe('#tasks')
  await back()
  expect(location.hash).toBe('#today')
})

it('手机侧栏标题左侧显示返回箭头，正文无输入框时聚焦第一个可用操作', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  render(<Dialog side title="任务" onClose={vi.fn()}>
    <button disabled>修改</button>
    <a href="#more">更多</a>
  </Dialog>)
  const arrow = screen.getByRole('button', { name: '返回' })
  expect(arrow.querySelector('path')?.getAttribute('d')).toBe('M12 5l-5 5 5 5')
  expect(arrow.nextElementSibling).toBe(screen.getByRole('heading'))
  expect(screen.queryByRole('button', { name: '关闭' })).toBeNull()
  expect(document.activeElement).toBe(screen.getByRole('link'))
  cleanup()
  await waitFor(() => expect(history.state).toEqual(page))
})
