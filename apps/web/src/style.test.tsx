import { readFileSync } from 'node:fs'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Chips, Editor, Empty, Segments } from './ui'

const styles = ['tokens', 'style'].map(name => readFileSync(`${import.meta.dirname}/${name}.css`, 'utf8')).join('\n')
beforeEach(() => {
  const style = document.createElement('style')
  style.textContent = styles
  document.head.append(style)
  return () => style.remove()
})
afterEach(cleanup)

const css = (selector: string) => getComputedStyle(document.querySelector(selector)!)

it('只在 iOS 上重置日期和时间控件，值靠左，大小与文字输入框一致', () => {
  // jsdom 不提供原生选择器。用相邻的 span 代替 WebKit 显示值的伪元素。
  const style = document.querySelector('style')!
  const fields = ['date', 'time']
  const rules = 'input[type=date], input[type=time] { -webkit-appearance: auto; box-sizing: content-box }' +
    'input + span { text-align: center; margin: auto }' + styles.replaceAll('::-webkit-date-and-time-value', ' + span')
  render(<label><input type="text" /><input type="date" /><span /><input type="time" /><span /></label>)
  style.textContent = rules
  for (const type of fields) expect(css('input[type=' + type + ']').appearance).toBe('auto')
  style.textContent = rules.replace('@supports (-webkit-touch-callout: none)', '@media screen')
  const text = css('input[type=text]')
  for (const type of fields) {
    const selector = 'input[type=' + type + ']'
    const input = css(selector)
    expect(input.appearance).toBe('none')
    expect([input.boxSizing, input.width, input.height]).toEqual([text.boxSizing, text.width, text.height])
    expect(css(selector + ' + span').textAlign).toBe('left')
    expect(css(selector + ' + span').margin).toBe('0px')
  }
})

it('横屏时保持原有字号比例', () => {
  expect(css('html').getPropertyValue('text-size-adjust')).toBe('100%')
  expect(css('html').getPropertyValue('-webkit-text-size-adjust')).toBe('100%')
})

it.each([
  { mobile: false, left: 0, right: 0 }, { mobile: false, left: 54, right: 44 },
  { mobile: true, left: 0, right: 0 }, { mobile: true, left: 44, right: 54 },
])('页面、导航和浮层避开左右安全区，保留原有最小间距（$mobile，$left，$right）', ({ mobile, left, right }) => {
  // jsdom 没有设备安全区，代入两侧的实际长度并启用对应宽度的规则。
  const style = document.querySelector('style')!
  const insets = { left, right, top: 32, bottom: 21 }
  style.textContent = ['tokens', 'style', 'shell', 'plan', 'close', 'settings']
    .map(name => readFileSync(`${import.meta.dirname}/${name}.css`, 'utf8')).join('\n')
    .replace(/env\(safe-area-inset-(\w+)(?:, 0px)?\)/g, (_, side: keyof typeof insets) => insets[side] + 'px')
  const active = ['(max-width: 1180px)', mobile ? '(max-width: 760px)' : '(min-width: 760.01px)']
  if (!mobile) active.push('(min-width: 760.01px) and (max-width: 1023.99px)')
  for (const rule of style.sheet!.cssRules) {
    if (rule instanceof CSSMediaRule) rule.media.mediaText = active.includes(rule.conditionText) ? 'screen' : 'print'
  }
  render(<>
    <header className="shell-top"><button className="shell-find">查找</button></header>
    <main className="shell-main" /><main className="set-approval" />
    <dialog open className="side" data-footer=""><header /><footer /></dialog><nav className="shell-nav" />
    <dialog open className="side"><header /></dialog>
    <div className="close-stick" /><div className="plan-pool" />
    <div className="toast" /><div className="plan-save" />
  </>)
  function padding(selector: string, l: number, r = l) {
    expect(css(selector).paddingLeft, selector).toBe(Math.max(l, left) + 'px')
    expect(css(selector).paddingRight, selector).toBe(Math.max(r, right) + 'px')
  }
  padding('.shell-main', 16)
  padding('.set-approval', mobile ? 16 : 32)
  padding('.shell-top', mobile ? 12 : 16, mobile ? 8 : 16)
  expect(css('.shell-top').paddingTop).toBe('32px')
  expect(css('.shell-top').height).toBe('88px')
  expect(css('dialog.side > header').paddingTop).toBe(mobile ? '40px' : '32px')
  expect(css('dialog.side footer').paddingBottom).toBe(mobile ? '33px' : '21px')
  expect(css('dialog.side[data-footer]').paddingBottom).toBe('0px')
  expect(css('dialog.side:not([data-footer])').paddingBottom).toBe('21px')
  if (mobile) {
    padding('dialog.side', 16)
    padding('.shell-nav', 0)
    padding('.close-stick', 16)
    padding('.plan-pool', 16)
    expect(css('.close-stick').bottom).toBe(css('.shell-nav').height)
  } else {
    expect(css('.shell-find').minWidth).toBe(left ? '44px' : '96px')
    expect(css('dialog.side').paddingRight).toBe(Math.max(24, right) + 'px')
  }
  expect(css('.toast').maxWidth).toBe(`calc(100% - ${2 * Math.max(12, left, right)}px)`)
  expect(css('.plan-save').maxWidth).toBe(`calc(100% - ${2 * Math.max(16, left, right)}px)`)
})

it.each(['style', 'shell', 'plan', 'today', 'close', 'settings'])('%s.css 只在支持悬停时改变底色、边框、文字颜色或下划线', name => {
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(readFileSync(`${import.meta.dirname}/${name}.css`, 'utf8'))
  function check(rules: CSSRuleList, media = '') {
    for (const rule of rules) {
      if (rule instanceof CSSMediaRule) check(rule.cssRules, rule.conditionText)
      if (!(rule instanceof CSSStyleRule) || !rule.selectorText.includes(':hover')) continue
      if (!Array.from(rule.style).some(key => /^(background|border|color|text-decoration|text-underline)\b/.test(key))) continue
      // 排期抽屉在触屏上仅恢复原底色，选中行保留选中色。
      if (name === 'plan' && media === '(hover: none)') {
        const color = rule.selectorText === '.plan-pick[aria-pressed=true]:hover' ? 'var(--os-selected)' : 'transparent'
        expect(rule.style.cssText).toBe(`background-color: ${color};`)
      } else {
        expect(media, rule.selectorText).toBe('(hover: hover)')
      }
    }
  }
  expect.hasAssertions()
  check(sheet.cssRules)
})

it('页签用下划线标出当前页，单选和分段按钮保留完整点击高度', () => {
  render(<>
    <nav className="tabs"><a href="#tasks" aria-current="page">任务</a><a href="#goals">目标</a></nav>
    <Segments options={['日', '周']} value="日" onChange={vi.fn()} />
    <Chips label="范围" options={[{ value: 1, label: '全部' }, { value: 2, label: '我的' }]} value={2} onChange={vi.fn()} />
  </>)
  expect(css('.tabs [aria-current]').borderBottomWidth).toBe('3px')
  expect(css('.tabs [aria-current]').borderBottomColor).not.toBe(css('.tabs a:last-child').borderBottomColor)
  expect(css('.chip').minHeight).toBe('44px')
  expect(css('.chip:first-child').backgroundColor).not.toBe(css('.chip:last-child').backgroundColor)
  expect(css('.seg button').minHeight).toBe('44px')
})

it('清单行给标题留出收缩空间，勾选有足够的点击区域，完成后显示删除线', () => {
  render(<ul><li className="li done">
    <label className="done-check"><input type="checkbox" aria-label="收尾" /></label>
    <div className="bd"><div className="t">收尾</div><div className="m">昨天</div></div>
    <div className="acts"><button>查看</button></div>
  </li></ul>)
  expect(css('.li').display).toBe('flex')
  expect(css('.li .bd').minWidth).toBe('0px')
  expect(css('.li .t').textDecoration).toContain('line-through')
  expect(css('.li .acts').display).toBe('flex')
  expect(css('.done-check').width).toBe('44px')
  expect(css('.done-check').height).toBe('44px')
})

it('手机今日清单和日程只在名称宽度内扩展 44px 触控区，不撑高按钮', () => {
  // jsdom 不计算伪元素样式，用子元素读取同一条规则。
  const today = readFileSync(`${import.meta.dirname}/today.css`, 'utf8').replaceAll('::before', ' > i')
  const name = <button className="who"><i />核对报价</button>
  render(<div className="today-grid">
    <style>{today}</style>
    <div className="today-next"><div className="li"><div className="t">{name}</div></div></div>
    <div className="today-entry">{name}</div>
  </div>)
  for (const rule of document.querySelector<HTMLStyleElement>('.today-grid style')!.sheet!.cssRules) {
    if (rule instanceof CSSMediaRule && rule.conditionText === '(max-width: 760px)') rule.media.mediaText = 'screen'
  }
  for (const selector of ['.today-next .who', '.today-entry .who']) {
    expect(css(selector).position).toBe('relative')
    expect(css(selector).minHeight).toBe('0px')
    const area = css(selector + ' > i')
    expect(area.position).toBe('absolute')
    expect(area.height).toBe('44px')
    expect(area.insetInline).toBe('0px')
  }
})

it('小标题带计数，进度填满轨道高度，蓝底主次按钮有区分，空状态用虚线', () => {
  render(<>
    <div className="sh"><h2>待办</h2><span className="n">1</span></div>
    <div className="pg"><i /></div>
    <div className="slab">
      <div className="prog"><i /></div>
      <button className="btn primary">完成</button><button className="btn">改时间</button>
    </div>
    <Empty>没有记录</Empty>
  </>)
  expect(css('.sh .n').color).not.toBe(css('.sh h2').color)
  expect(css('.pg i').height).toBe('100%')
  expect(css('.slab .prog i').backgroundColor).toBe(css('.slab').color)
  expect(css('.slab .primary').color).toBe(css('.slab').backgroundColor)
  expect(css('.slab .btn:last-child').color).toBe(css('.slab').color)
  expect(getComputedStyle(screen.getByText('没有记录')).borderTopStyle).toBe('dashed')
})

it('侧栏表单中只有正文滚动，保存按钮留在底部', () => {
  render(<Editor side title="新建" onClose={vi.fn()} onSave={vi.fn()}><input /></Editor>)
  expect(css('dialog').overflow).toBe('hidden')
  expect(css('dialog form').display).toBe('flex')
  expect(css('dialog form').flexDirection).toBe('column')
  expect(css('dialog .fields').overflowY).toBe('auto')
  expect(css('dialog footer').flexShrink).toBe('0')
})
