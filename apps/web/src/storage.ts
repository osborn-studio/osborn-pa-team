// Keep existing plain strings readable. Store the expiry with the value in a single write.
const prefix = 'ospa:expires:'

function storage(area: 'local' | 'session') {
  const get = () => area === 'local' ? window.localStorage : window.sessionStorage
  return {
    read(key: string): string | null {
      try {
        const store = get()
        const raw = store.getItem(key)
        if (!raw?.startsWith(prefix)) return raw
        const { value, expires } = JSON.parse(raw.slice(prefix.length))
        if (typeof value === 'string' && (expires === null || expires > Date.now())) return value
        store.removeItem(key)
      } catch {}
      return null
    },
    write(key: string, value: string, minutes?: number) {
      try {
        const expires = minutes === undefined ? null : Date.now() + minutes * 60_000
        const raw = expires === null && !value.startsWith(prefix) ? value : prefix + JSON.stringify({ value, expires })
        get().setItem(key, raw)
      } catch {}
    },
    remove(key: string) {
      try { get().removeItem(key) } catch {}
    },
  }
}

export const local = storage('local')
export const session = storage('session')
