// @vitest-environment node
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { createContext, runInContext } from 'node:vm'
import { expect, it, vi } from 'vitest'

it('旧内核只补缺失的方法，写入键使用随机字节并设置 UUID 版本和变体', () => {
  const getRandomValues = vi.fn((bytes: Uint8Array) => bytes.fill(255))
  const context = createContext({ crypto: { getRandomValues }, URL: class extends URL {} })
  const run = (script: string) => runInContext(script, context)
  run('delete Array.prototype.at; delete Object.hasOwn; URL.canParse = undefined')
  const script = stripTypeScriptTypes(readFileSync(import.meta.dirname + '/compat.ts', 'utf8'))
  run(script)
  expect(run('Object.hasOwn({a: 1}, "a") && !Object.hasOwn({}, "toString")')).toBe(true)
  expect(run('[3,4].at(-1)')).toBe(4)
  expect(run('[3,4].at(-3)')).toBeUndefined()
  expect(run('Object.keys(Array.prototype)')).not.toContain('at')
  expect(run('crypto.randomUUID()')).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff')
  expect(getRandomValues).toHaveBeenCalledOnce()
  expect(run('URL.canParse("/a", "https://example.com") && !URL.canParse("/a")')).toBe(true)
  const originals = run('[Object.hasOwn, Array.prototype.at, crypto.randomUUID, URL.canParse]')
  run(script)
  expect(run('[Object.hasOwn, Array.prototype.at, crypto.randomUUID, URL.canParse]')).toEqual(originals)
})
