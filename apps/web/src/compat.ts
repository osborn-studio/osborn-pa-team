// 飞书旧版 WebView。先于 React 和接口校验加载，保留原生实现。
function define(target: object, name: string, value: unknown) {
  Object.defineProperty(target, name, { value, writable: true, configurable: true })
}

if (!Object.hasOwn) {
  define(Object, 'hasOwn', (object: object, key: PropertyKey) => Object.prototype.hasOwnProperty.call(object, key))
}

if (!Array.prototype.at) {
  define(Array.prototype, 'at', function (this: unknown[], index: number) {
    const offset = Math.trunc(index) || 0
    const i = offset < 0 ? this.length + offset : offset
    return i < 0 || i >= this.length ? undefined : this[i]
  })
}

if (!crypto.randomUUID) {
  define(crypto, 'randomUUID', () => {
    const bytes = crypto.getRandomValues(new Uint8Array(16))
    bytes[6] = (bytes[6]! & 0x0f) | 0x40
    bytes[8] = (bytes[8]! & 0x3f) | 0x80
    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
  })
}

if (!URL.canParse) {
  define(URL, 'canParse', (url: string, base?: string) => {
    try {
      new URL(url, base)
      return true
    } catch {
      return false
    }
  })
}
