import { readFileSync } from 'node:fs'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { choose, current, startTheme, useTheme } from './theme'

const key = 'ospa.theme'
const root = document.documentElement
let stop: (() => void) | undefined

afterEach(() => {
  cleanup()
  stop?.()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
  delete root.dataset.theme
})

function blocked(): never {
  throw new DOMException('禁止访问')
}

function checkStartup(expected: string) {
  const script = readFileSync(`${import.meta.dirname}/../public/theme.js`, 'utf8')
  new Function(script)()
  expect(root.dataset.theme).toBe(expected)
  delete root.dataset.theme
  stop = startTheme()
  expect(root.dataset.theme).toBe(expected)
}

it.each([
  [null, false, 'light'],
  [null, true, 'dark'],
  ['light', true, 'light'],
  ['dark', false, 'dark'],
  ['system', true, 'dark'],
  ['system', false, 'light'],
  ['rubbish', true, 'dark'],
  ['rubbish', false, 'light'],
] as const)('首屏脚本与启动结果一致，本地 %s，系统深色 %s', (stored, matches, expected) => {
  if (stored) localStorage.setItem(key, stored)
  vi.stubGlobal('matchMedia', () => ({ matches }))
  checkStartup(expected)
  expect(current()).toBe(stored === 'dark' || stored === 'light' ? stored : 'system')
})

it.each([undefined, blocked])('系统外观不可用时首屏和启动都用浅色', media => {
  vi.stubGlobal('matchMedia', media)
  checkStartup('light')
  expect(choose('dark')).toBe(true)
  expect(root.dataset.theme).toBe('dark')
})

it.each(['light', 'dark'])('存储不可访问时首屏和启动跟随系统 %s，选择仍在本页生效', system => {
  vi.stubGlobal('matchMedia', () => ({ matches: system === 'dark' }))
  vi.spyOn(window, 'localStorage', 'get').mockImplementation(blocked)
  checkStartup(system)
  const choice = system === 'dark' ? 'light' : 'dark'
  expect(choose(choice)).toBe(false)
  expect(root.dataset.theme).toBe(choice)
  expect(current()).toBe(choice)
})

it.each(['light', 'dark'])('读取方法报错时首屏和启动跟随系统 %s', system => {
  vi.stubGlobal('matchMedia', () => ({ matches: system === 'dark' }))
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked)
  checkStartup(system)
})

it('只在跟随系统时响应系统变化，选择写入原文，跟随系统移除选择', () => {
  const media = Object.assign(new EventTarget(), { matches: true })
  const matchMedia = vi.fn(() => media)
  vi.stubGlobal('matchMedia', matchMedia)
  stop = startTheme()
  expect(matchMedia).toHaveBeenCalledWith('(prefers-color-scheme:dark)')
  expect(root.dataset.theme).toBe('dark')
  media.matches = false
  media.dispatchEvent(new Event('change'))
  expect(root.dataset.theme).toBe('light')
  expect(choose('light')).toBe(true)
  expect(localStorage.getItem(key)).toBe('light')
  media.matches = true
  media.dispatchEvent(new Event('change'))
  expect(root.dataset.theme).toBe('light')
  expect(choose('system')).toBe(true)
  expect(localStorage.getItem(key)).toBeNull()
  expect(root.dataset.theme).toBe('dark')
})

it('跨页更新外观选择，包括清空，忽略其他键，卸载时停止监听', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  stop = startTheme()
  const { result } = renderHook(useTheme)
  localStorage.setItem(key, 'dark')
  const changed = (key: string | null) => act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key }))
  })
  changed('other')
  expect(result.current.theme).toBe('system')
  act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key, storageArea: sessionStorage }))
  })
  expect(result.current.theme).toBe('system')
  changed(key)
  expect(root.dataset.theme).toBe('dark')
  expect(result.current.theme).toBe('dark')
  localStorage.clear()
  changed(null)
  expect(root.dataset.theme).toBe('light')
  expect(result.current.theme).toBe('system')
  stop()
  localStorage.setItem(key, 'dark')
  changed(key)
  expect(current()).toBe('system')
})

it('写入、删除后读回不符才提示，恢复后清除提示', () => {
  localStorage.setItem(key, 'light')
  stop = startTheme()
  const { result } = renderHook(useTheme)
  const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {})
  act(() => { choose('light') })
  expect(result.current.failed).toBe(false)
  act(() => { choose('dark') })
  expect(result.current).toEqual({ theme: 'dark', failed: true })
  write.mockRestore()
  const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(blocked)
  act(() => { choose('system') })
  expect(result.current).toEqual({ theme: 'system', failed: true })
  remove.mockRestore()
  act(() => { choose('system') })
  expect(result.current).toEqual({ theme: 'system', failed: false })
})

it('浏览器禁止读取系统外观或监听变化时仍可使用外观选择', () => {
  vi.stubGlobal('matchMedia', () => ({
    get matches() { return blocked() },
    addEventListener: blocked,
    removeEventListener: blocked,
  }))
  checkStartup('light')
  choose('dark')
  expect(root.dataset.theme).toBe('dark')
  choose('system')
  expect(root.dataset.theme).toBe('light')
})
