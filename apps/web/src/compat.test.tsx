import { readFileSync } from 'node:fs'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { request } from './api'
import { fake, list, me, now, self } from './fake'
import { Calendar } from './Calendar'
import { Close } from './Close'
import { Account, Chips, Dialog, Editor, Load, useNotice } from './ui'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

beforeEach(() => {
  const css = ['tokens', 'style', 'shell', 'today', 'plan', 'close'].map(name =>
    readFileSync(import.meta.dirname + '/' + name + '.css', 'utf8')).join('\n')
  // jsdom 不执行容器查询，移除不支持的选择器列表，启用手机断点。
  const style = document.createElement('style')
  style.textContent = css.replaceAll(/env\(safe-area-inset-\w+(?:, 0px)?\)/g, '0px')
  document.head.append(style)
  function phone(sheet: CSSStyleSheet | CSSGroupingRule) {
    for (let i = sheet.cssRules.length - 1; i >= 0; i--) {
      const rule = sheet.cssRules[i]!
      if (rule instanceof CSSStyleRule && rule.selectorText.includes(':has(')) sheet.deleteRule(i)
      if (rule instanceof CSSMediaRule && rule.conditionText === '(max-width: 760px)') {
        rule.media.mediaText = 'screen'
        phone(rule)
      }
    }
  }
  phone(style.sheet!)
  return () => style.remove()
})

it('没有 URLSearchParams.size 也带上筛选和下一页游标', async () => {
  vi.stubGlobal('URLSearchParams', class extends URLSearchParams {
    constructor() {
      super()
      Object.defineProperty(this, 'size', { value: undefined })
    }
  })
  const pages = vi.fn().mockReturnValueOnce({ ...list(), nextCursor: 'a+b' }).mockReturnValueOnce(list())
  fake({ 'GET /api/tasks': pages })
  await request('GET /api/tasks', { query: { status: 'open' } })
  expect(pages.mock.calls.map(([, url]) => url.search)).toEqual(['?status=open', '?status=open&cursor=a%2Bb'])
})

it('不支持关系选择器也能分辨单选、按下和停用状态', () => {
  const choices = <Chips label="单位" value={1} options={[{ value: 1, label: '天' }, { value: 2, label: '周' }]} onChange={vi.fn()} />
  render(<>{choices}<button className="chip" aria-pressed>月</button><fieldset disabled>{choices}</fieldset></>)
  const colors = Array.from(document.querySelectorAll('.chip'), chip => getComputedStyle(chip).backgroundColor)
  expect(colors[0]).not.toBe(colors[1])
  expect(colors[0]).toBe(colors[2])
  expect(colors[3]).toBe(colors[4])
  expect(colors[3]).not.toBe(colors[0])
})

it('没有原生 dialog 时用 open 属性显示两层弹窗，关闭后不锁住页面', () => {
  // 未知元素的 open 属性不会映射到 HTML 特性。
  vi.spyOn(HTMLDialogElement.prototype, 'open', 'set').mockImplementation(() => {})
  const outer = render(<Dialog title="编辑" onClose={vi.fn()}><input /></Dialog>)
  const inner = render(<Dialog title="确认" onClose={vi.fn()}><button>继续</button></Dialog>)
  const dialogs = document.querySelectorAll('dialog[open]')
  expect(dialogs).toHaveLength(2)
  const last = dialogs[1]!
  expect(last.contains(document.activeElement)).toBe(true)
  const style = getComputedStyle(last)
  expect(style.display).toBe('block')
  expect(style.position).toBe('fixed')
  expect(style.overflow).toBe('auto')
  expect(Number(style.zIndex)).toBeGreaterThan(50)
  expect(Number(style.zIndex)).toBeGreaterThanOrEqual(Number(getComputedStyle(dialogs[0]!).zIndex))
  last.removeAttribute('open')
  expect(getComputedStyle(last).display).toBe('none')
  last.setAttribute('open', '')
  inner.unmount()
  expect(last.hasAttribute('open')).toBe(false)
  expect(getComputedStyle(document.body).overflow).toBe('hidden')
  outer.unmount()
  expect(document.documentElement.hasAttribute('data-dialog')).toBe(false)
  expect(getComputedStyle(document.body).overflow).not.toBe('hidden')
})

it('无 inert 时失焦后 Tab 仍在最上层弹窗，最后一层关闭才恢复滚动', () => {
  const inert = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'inert')
  Reflect.deleteProperty(HTMLElement.prototype, 'inert')
  try {
    const outer = render(<Editor title="编辑" onClose={vi.fn()} onSave={vi.fn()}><input /></Editor>)
    const inner = render(<Dialog title="确认" onClose={vi.fn()}><footer><button>继续</button></footer></Dialog>)
    const button = screen.getByText('继续')
    button.blur()
    fireEvent.keyDown(document.body, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(button)
    expect(getComputedStyle(button.closest('dialog')!).paddingBottom).toBe('0px')
    inner.unmount()
    expect(getComputedStyle(document.body).overflow).toBe('hidden')
    outer.unmount()
    expect(getComputedStyle(document.body).overflow).not.toBe('hidden')
  } finally {
    if (inert) Object.defineProperty(HTMLElement.prototype, 'inert', inert)
  }
})

it('不支持容器查询时排期按钮仍可打开，标题单行，详情不溢出', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  fake({}, '#cal')
  await act(async () => { render(<Calendar />) })
  const button = screen.getByRole('button', { name: /项目例会/ })
  expect(getComputedStyle(button.querySelector('b span')!).whiteSpace).toBe('nowrap')
  expect(getComputedStyle(button.querySelector('.plan-details')!).display).toBe('none')
  expect(getComputedStyle(button).overflow).toBe('hidden')
  fireEvent.click(button)
  expect(screen.getByRole('dialog', { name: '项目例会' })).toBeTruthy()
})

it('浏览器忽略事件选项 signal 时，刷新和离开页面时解绑监听器', async () => {
  const add = window.addEventListener.bind(window)
  vi.spyOn(window, 'addEventListener').mockImplementation((type, fn, options) => {
    add(type, fn, typeof options === 'object' ? options.capture : options)
  })
  const remove = vi.spyOn(window, 'removeEventListener')
  fake({}, '#cal')
  const page = render(<Calendar />)
  await act(async () => window.dispatchEvent(new Event('data-changed')))
  page.unmount()
  expect(remove.mock.calls.some(([name]) => name === 'data-changed')).toBe(true)
  expect(remove.mock.calls.some(([name]) => name === 'pointermove')).toBe(true)
})

it('清单行显示错误时换行，重试成功后复原', () => {
  const row = (error: string) => <ul className="today-grid"><li className="li">
    <Load state={{ error, retry: vi.fn(), data: [] }} />
  </li></ul>
  const view = render(row('请重试'))
  const item = screen.getByRole('listitem')
  expect(getComputedStyle(item).flexWrap).toBe('wrap')
  view.rerender(row(''))
  expect(getComputedStyle(item).flexWrap).not.toBe('wrap')
})

it('手机提示跟随待排抽屉和结束今天的底栏，切换页面不残留占位', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  const task = {
    id: crypto.randomUUID(), ref: 'T-1', title: '准备资料', assignee: self, creator: self, status: 'todo',
    version: 1, createdAt: now, updatedAt: now, canEdit: true, visibility: 'managers', note: '', doneAt: null,
    dueDate: null, nextBlockAt: null, parent: null, project: null, keyResult: null, goal: null, subtasks: { done: 0, total: 0 },
  }
  fake({ 'GET /api/today': (_, url) => ({
    date: url.searchParams.get('date') ?? now.slice(0, 10), dueTasks: [task],
    blocks: [], goals: [], freeSlots: [], reviews: [], focus: null,
  }) })
  function Notice() {
    const { toast, notify } = useNotice()
    return <><button onClick={() => notify('已保存')}>显示提示</button>{toast}</>
  }
  render(<Notice />)
  fireEvent.click(screen.getByText('显示提示'))
  const bottom = () => getComputedStyle(screen.getByText('已保存').parentElement!).bottom
  const base = bottom()
  const page = render(<Calendar />)
  const folded = bottom()
  expect(folded).not.toBe(base)
  fireEvent.click(screen.getByText('展开'))
  expect(bottom()).not.toBe(folded)
  page.rerender(<Account value={me}><Close /></Account>)
  await screen.findByText('一次处理全部')
  expect(bottom()).not.toBe(base)
  fireEvent.click(screen.getByText('逐件处理'))
  expect(bottom()).toBe(base)
})
