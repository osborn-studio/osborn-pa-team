import { useSyncExternalStore } from 'react'
import { local } from './storage'

export type Theme = 'system' | 'light' | 'dark'

const key = 'ospa.theme'
const listeners = new Set<() => void>()
let state: { theme: Theme, failed: boolean } = { theme: 'system', failed: false }
let media: MediaQueryList | undefined

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useTheme() {
  return useSyncExternalStore(subscribe, () => state)
}

export function current() {
  return state.theme
}

function prefersDark() {
  try { return !!media?.matches } catch { return false }
}

function apply(theme: Theme, failed: boolean, dark = prefersDark()) {
  document.documentElement.dataset.theme = theme === 'system' ? dark ? 'dark' : 'light' : theme
  state = { theme, failed }
  listeners.forEach(listener => listener())
}

export function choose(theme: Theme) {
  if (theme === 'system') local.remove(key)
  else local.write(key, theme)
  const saved = local.read(key) === (theme === 'system' ? null : theme)
  apply(theme, !saved)
  return saved
}

function restore() {
  const value = local.read(key)
  const theme = value === 'light' || value === 'dark' ? value : 'system'
  apply(theme, false)
}

export function startTheme() {
  try { media = window.matchMedia('(prefers-color-scheme:dark)') } catch { media = undefined }
  restore()
  function systemChanged(event: MediaQueryListEvent) {
    if (current() === 'system') apply('system', state.failed, event.matches)
  }
  function storageChanged(event: StorageEvent) {
    if (event.key !== key && event.key !== null) return
    try {
      if (event.storageArea && event.storageArea !== window.localStorage) return
    } catch { return }
    restore()
  }
  try { media?.addEventListener?.('change', systemChanged) } catch {}
  window.addEventListener('storage', storageChanged)
  return () => {
    try { media?.removeEventListener?.('change', systemChanged) } catch {}
    window.removeEventListener('storage', storageChanged)
  }
}
