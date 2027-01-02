import { afterEach, expect, it, vi } from 'vitest'
import { local, session } from './storage'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  localStorage.clear()
  sessionStorage.clear()
})

it('本地和会话互不影响，能读取已有的值', () => {
  sessionStorage.setItem('key', 'pending')
  local.write('key', '1')
  expect(local.read('key')).toBe('1')
  expect(session.read('key')).toBe('pending')
  session.remove('key')
  expect(session.read('key')).toBeNull()
  expect(local.read('key')).toBe('1')
})

it('到指定分钟即失效，重写未设时限的值不再过期', () => {
  vi.useFakeTimers()
  session.write('return', '?block=1#cal', 10)
  local.write('key', 'old', 1)
  local.write('key', '')
  vi.advanceTimersByTime(599_999)
  expect(session.read('return')).toBe('?block=1#cal')
  vi.advanceTimersByTime(1)
  expect(session.read('return')).toBeNull()
  expect(sessionStorage.getItem('return')).toBeNull()
  expect(local.read('key')).toBe('')
})

function blocked(): never {
  throw new DOMException('禁止访问')
}

it('访问存储对象本身被禁止时，读写删除均可继续', () => {
  vi.spyOn(window, 'localStorage', 'get').mockImplementation(blocked)
  vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(blocked)
  for (const store of [local, session]) {
    store.write('key', 'value')
    expect(store.read('key')).toBeNull()
    store.remove('key')
  }
})

it('存储方法报错时也能继续', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked)
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked)
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(blocked)
  session.write('key', 'value', 10)
  expect(session.read('key')).toBeNull()
  session.remove('key')
})
