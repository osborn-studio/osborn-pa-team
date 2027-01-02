import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { Icon } from './icons'

afterEach(cleanup)

it('导航、操作和状态图标都有各自的线稿，读屏只读按钮文字', () => {
  const names = [
    'today', 'plan', 'goal', 'team', 'more', 'cust', 'deal', 'doc', 'staff', 'flow', 'pay', 'cal',
    'find', 'plus', 'r', 'l', 'd', 'x', 'ok', 'warn', 'bad', 'clock', 'note', 'lock', 'grip',
    'agent', 'sync', 'phone', 'copy', 'half', 'cam', 'eye',
  ] as const
  const { container } = render(<>{names.map(name => <Icon key={name} name={name} />)}</>)
  const icons = container.querySelectorAll('svg[aria-hidden="true"][viewBox="0 0 20 20"][stroke="currentColor"]')
  expect(icons.length).toBe(names.length)
  const drawings = Array.from(icons, icon => icon.querySelector('path')?.getAttribute('d'))
  expect(new Set(drawings.filter(Boolean)).size).toBe(names.length)
  expect(drawings[names.indexOf('goal')]).toBe('M5 17V4M5 4h10l-2.5 3.5L15 11H5')
  expect(drawings[names.indexOf('copy')]).toBe('M7 7h9v10H7zM4 13V3h9')
})

it('原型用的简称与已有图标画法一致', () => {
  const pairs = [
    ['find', 'search'], ['l', 'left'], ['r', 'right'], ['d', 'down'],
    ['x', 'close'], ['ok', 'good'], ['me', 'staff'],
  ] as const
  for (const [alias, name] of pairs) {
    const { container } = render(<><Icon name={alias} /><Icon name={name} /></>)
    expect(container.firstElementChild?.outerHTML).toBe(container.lastElementChild?.outerHTML)
  }
})
