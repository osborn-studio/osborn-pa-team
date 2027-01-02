import { useState } from 'react'
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Chips, Dialog, Segments, useMobile, useNow } from './ui'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('同页两组原生单选各用一个名称，可以不选，选中只显示一个勾', () => {
  const options = [{ value: 30, label: '30 分钟' }, { value: 60, label: '1 小时' }]
  function Length() {
    const [minutes, setMinutes] = useState<number>()
    return <>
      <Chips label="要多久" options={options} value={minutes} onChange={setMinutes} />
      <Chips hideLabel label="默认时长" options={options} value={30} onChange={vi.fn()} />
    </>
  }
  render(<Length />)
  const group = screen.getByRole('group', { name: '要多久' })
  const defaults = screen.getByRole('group', { name: '默认时长' })
  const choices = within(group).getAllByRole<HTMLInputElement>('radio')
  const selected = within(defaults).getByRole<HTMLInputElement>('radio', { checked: true })
  expect(choices.map(input => input.type)).toEqual(['radio', 'radio'])
  expect(choices[0]!.name).toBeTruthy()
  expect(choices[0]!.name).toBe(choices[1]!.name)
  expect(selected.name).not.toBe(choices[0]!.name)
  expect(within(group).queryByRole('radio', { checked: true })).toBeNull()
  expect(screen.getByText('默认时长').classList.contains('sr')).toBe(true)
  fireEvent.click(within(group).getByText('1 小时'))
  expect(within(group).getByRole('radio', { checked: true })).toBe(choices[1])
  fireEvent.click(choices[0]!)
  expect(within(group).getByRole('radio', { checked: true })).toBe(choices[0])
  expect(group.querySelectorAll('.chip svg[aria-hidden="true"]')).toHaveLength(1)
  expect(selected.checked).toBe(true)
})

it('分段按钮切换视图，保留按下状态', () => {
  const change = vi.fn()
  render(<Segments options={['日', '周']} value="周" onChange={change} />)
  expect(screen.getByRole('button', { pressed: true }).textContent).toBe('周')
  fireEvent.click(screen.getByRole('button', { pressed: false }))
  expect(change).toHaveBeenCalledWith('日')
})

it('弹窗里的一组单选只占一个 Tab 位置，循环时聚焦选中项', () => {
  const options = ['今天', '明天', '后天'].map(label => ({ value: label, label }))
  render(<Dialog title="选日期" onClose={vi.fn()}>
    <Chips label="日期" options={options} value="明天" onChange={vi.fn()} />
  </Dialog>)
  const current = screen.getByRole('radio', { checked: true })
  const close = screen.getByRole('button', { name: '关闭' })
  expect(document.activeElement).toBe(current)
  fireEvent.keyDown(current, { key: 'Tab' })
  expect(document.activeElement).toBe(close)
  fireEvent.keyDown(close, { key: 'Tab', shiftKey: true })
  expect(document.activeElement).toBe(current)
})

it('没有 matchMedia 时按电脑显示', () => {
  vi.stubGlobal('matchMedia', undefined)
  expect(renderHook(useMobile).result.current).toBe(false)
})

it('随手机宽度查询变化，并在卸载时移除监听', () => {
  const media = Object.assign(new EventTarget(), { matches: true })
  const matchMedia = vi.fn(() => media)
  vi.stubGlobal('matchMedia', matchMedia)
  const remove = vi.spyOn(media, 'removeEventListener')
  const { result, unmount } = renderHook(useMobile)
  expect(matchMedia).toHaveBeenCalledWith('(max-width:760px)')
  expect(result.current).toBe(true)
  media.matches = false
  act(() => { media.dispatchEvent(Object.assign(new Event('change'), { matches: false })) })
  expect(result.current).toBe(false)
  unmount()
  expect(remove).toHaveBeenCalledWith('change', expect.any(Function))
})

it('时间按整分钟更新，重新可见时立即校准，卸载后停止', () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2027-01-05T11:59:58.500+08:00'))
  const { result, unmount } = renderHook(useNow)
  const start = Date.now()
  expect(result.current).toBe(start)
  act(() => vi.advanceTimersByTime(1499))
  expect(result.current).toBe(start)
  act(() => vi.advanceTimersByTime(1))
  expect(result.current).toBe(Date.now())
  act(() => vi.advanceTimersByTime(60_000))
  expect(result.current).toBe(Date.now())
  vi.setSystemTime(new Date('2027-01-05T14:12:59.000+08:00'))
  const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  fireEvent(document, new Event('visibilitychange'))
  expect(result.current).not.toBe(Date.now())
  visible.mockReturnValue('visible')
  fireEvent(document, new Event('visibilitychange'))
  expect(result.current).toBe(Date.now())
  act(() => vi.advanceTimersByTime(1000))
  expect(result.current).toBe(Date.now())
  unmount()
  expect(vi.getTimerCount()).toBe(0)
})
