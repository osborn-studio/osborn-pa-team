// @vitest-environment node
import postcss from 'postcss'
import { build } from 'vite'
import { expect, it } from 'vitest'

it('生产 CSS 保留旧 WebView 能读的断点、选择器列表和视口高度', async () => {
  const result = await build({ logLevel: 'silent', build: { write: false } })
  const media: string[] = []
  const textSize: string[] = []
  for (const bundle of Array.isArray(result) ? result : [result]) {
    if (!('output' in bundle)) continue
    for (const asset of bundle.output) {
      if (asset.type !== 'asset' || !asset.fileName.endsWith('.css')) continue
      const css = postcss.parse(String(asset.source))
      css.walkRules('html', rule => {
        rule.walkDecls(/text-size-adjust$/, decl => { textSize.push(decl.prop + ':' + decl.value) })
      })
      css.walkAtRules('media', rule => { media.push(rule.params) })
      const heights = new Set<string>()
      css.walkRules(rule => {
        const selectors = rule.selectors.map(selector => selector.includes(':has('))
        if (selectors.includes(true)) expect(selectors, rule.selector).not.toContain(false)
        rule.walkDecls(/height$/, decl => {
          const key = rule.selector + ' ' + decl.prop + ':' + decl.value
          if (decl.value.includes('dvh')) expect(heights, key).toContain(key.replace('dvh', 'vh'))
          heights.add(key)
        })
      })
    }
  }
  expect(media.filter(query => /[<>]|\(\s*not\b/i.test(query))).toEqual([])
  expect(media).toContainEqual(expect.stringMatching(/max-width:\s*760px/))
  expect(textSize).toEqual(expect.arrayContaining(['-webkit-text-size-adjust:100%', 'text-size-adjust:100%']))
})
