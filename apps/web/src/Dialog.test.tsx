import { StrictMode, useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { App } from './App'
import { fake } from './fake'
import { Dialog, Editor } from './ui'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('拼音选词时忽略 Escape 和原生取消事件，结束选词后 Escape 才关闭', () => {
  const close = vi.fn()
  render(<Dialog title="查找" onClose={close}><input type="search" /></Dialog>)
  const field = screen.getByRole('searchbox')
  const dialog = screen.getByRole('dialog')
  fireEvent.compositionStart(field)
  fireEvent.keyDown(field, { key: 'Escape' })
  const cancel = new Event('cancel', { cancelable: true })
  fireEvent(dialog, cancel)
  expect(cancel.defaultPrevented).toBe(true)
  expect(close).not.toHaveBeenCalled()
  fireEvent.compositionEnd(field)
  fireEvent.keyDown(field, { key: 'Escape' })
  expect(close).toHaveBeenCalledOnce()
})

it.each([{ isComposing: true }, { keyCode: 229 }])('输入法标记 %o 的 Escape 不触发放弃修改', ime => {
  render(<Dialog title="任务" onClose={vi.fn()}><input /></Dialog>)
  const field = screen.getByRole('textbox')
  fireEvent.change(field, { target: { value: '整理' } })
  fireEvent.keyDown(field, { key: 'Escape', ...ime })
  expect(screen.queryByText('放弃修改')).toBeNull()
  fireEvent.keyDown(field, { key: 'Escape' })
  expect(screen.getByRole('dialog', { name: '放弃修改？' })).toBeTruthy()
})

it.each(['输入', '按钮'])('%s产生的修改同时标记弹窗并拦截登录过期，关闭后不再拦截', action => {
  const signOut = () => window.dispatchEvent(new Event('signed-out', { cancelable: true }))
  const view = render(<Dialog title="编辑" onClose={vi.fn()}>
    <input /><button data-dirty>添加相关人</button>
  </Dialog>)
  const dialog = screen.getByRole('dialog')
  expect(dialog.hasAttribute('data-unsaved')).toBe(false)
  expect(signOut()).toBe(true)
  if (action === '输入') fireEvent.change(screen.getByRole('textbox'), { target: { value: '草稿' } })
  else click('添加相关人')
  expect(dialog.hasAttribute('data-unsaved')).toBe(true)
  expect(signOut()).toBe(false)
  view.unmount()
  expect(signOut()).toBe(true)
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
  fireEvent.change(screen.getByLabelText('任务名称'), { target: { value: '草稿' } })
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

const task = '#tasks/T-1'
const earlier = ['#team', '#goals', '#today']

function openTask(side = true, dirty = true) {
  for (const page of ['#today', '#goals', '#team', task]) history.pushState({ page }, '', page)
  function Task() {
    const [open, setOpen] = useState(true)
    const close = () => setOpen(false)
    if (!open) return <button onClick={() => setOpen(true)}>再打开</button>
    return <Dialog side={side} title="编辑任务" onClose={close}>
      <label>名称<input /></label>
      <button onClick={close}>保存</button>
      <a href="#settings" onClick={close}>去设置</a>
    </Dialog>
  }
  render(<StrictMode><Task /></StrictMode>)
  if (dirty) fireEvent.change(screen.getByLabelText('名称'), { target: { value: '草稿' } })
  return history.state
}

function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }))
}

async function back(steps = 1) {
  await act(async () => {
    const popped = new Promise(resolve => window.addEventListener('popstate', resolve, { once: true }))
    history.go(-steps)
    await popped
  })
}

// The panel and its page share a URL. Check the state at each position too.
async function expectTrail(...pages: string[]) {
  for (const [i, page] of pages.entries()) {
    if (i) await back()
    await waitFor(() => expect([location.hash, history.state]).toEqual([page, { page }]))
  }
}

it('a) 侧栏跳两步后继续编辑，再返回放弃，停在任务页，前一页仍是团队', async () => {
  const panel = openTask()
  await back(2)
  click('继续编辑')
  expect([location.hash, history.state]).toEqual([task, panel])
  await back()
  click('放弃修改')
  await expectTrail(task, ...earlier)
})

it('b) 侧栏跳两步后直接放弃，停在原来的团队页', async () => {
  openTask()
  await back(2)
  click('放弃修改')
  await expectTrail(...earlier)
})

it('c) 侧栏跳两步后继续编辑并保存，关闭时退到任务页', async () => {
  openTask()
  await back(2)
  click('继续编辑')
  click('保存')
  await expectTrail(task, ...earlier)
})

it('侧栏关闭的 popstate 到达时，记录页可以去掉任务编号，不改写团队页', async () => {
  openTask()
  await back(2)
  click('继续编辑')
  window.addEventListener('popstate', () => {
    if (location.hash === task && !history.state?.ospaPanel) history.replaceState({ page: '#tasks' }, '', '#tasks')
  }, { once: true })
  click('保存')
  await expectTrail('#tasks', ...earlier)
})

it('d) 普通弹窗返回后继续编辑，再返回放弃，只退到上一页', async () => {
  openTask(false)
  await back()
  click('继续编辑')
  await back()
  click('放弃修改')
  await expectTrail(...earlier)
})

it('e) 侧栏连续三次继续编辑，保留草稿和每一页历史', async () => {
  const panel = openTask()
  for (const steps of [2, 1, 1]) {
    await back(steps)
    click('继续编辑')
    expect([location.hash, history.state]).toEqual([task, panel])
    expect(screen.getByDisplayValue('草稿')).toBeTruthy()
  }
  click('保存')
  await expectTrail(task, ...earlier)
})

it('放弃修改的提问已经打开时再跳两步，原提问和历史都保留', async () => {
  const panel = openTask()
  await back(2)
  const question = screen.getByRole('dialog', { name: '放弃修改？' })
  await back(2)
  expect(screen.getByRole('dialog', { name: '放弃修改？' })).toBe(question)
  expect([location.hash, history.state]).toEqual([task, panel])
  click('放弃修改')
  await expectTrail(...earlier)
})

it('上次关闭还未返回就再打开，跳两步后恢复的是新侧栏', async () => {
  openTask()
  click('保存')
  await Promise.resolve()
  const popped = new Promise(resolve => window.addEventListener('popstate', resolve, { once: true }))
  click('再打开')
  await act(async () => { await popped })
  const panel = history.state
  fireEvent.change(screen.getByLabelText('名称'), { target: { value: '新草稿' } })
  await back(2)
  click('继续编辑')
  expect(history.state).toEqual(panel)
  click('保存')
  await expectTrail(task, ...earlier)
})

it.each([true, false])('侧栏链接只替换侧栏这一项，有草稿时在跳转前提问（草稿 %s）', async dirty => {
  const panel = openTask(true, dirty)
  const link = screen.getByRole('link', { name: '去设置' })
  fireEvent.click(link)
  if (dirty) {
    expect([location.hash, history.state]).toEqual([task, panel])
    click('继续编辑')
    expect(screen.getByDisplayValue('草稿')).toBeTruthy()
    fireEvent.click(link)
    expect([location.hash, history.state]).toEqual([task, panel])
    click('放弃修改')
  }
  expect(location.hash).toBe('#settings')
  expect(screen.queryByRole('dialog')).toBeNull()
  await back()
  await expectTrail(task, ...earlier)
})
