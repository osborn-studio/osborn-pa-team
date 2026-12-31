import { Uuid } from '@ospa/contract'

// Embedded browsers may deny even access to the storage object. These hints
// are optional. Only /api/me can establish the authenticated account.
type Area = 'localStorage' | 'sessionStorage'

export function readHint(key: string, area: Area = 'sessionStorage') {
  try {
    return window[area].getItem(key)
  } catch {
    return null
  }
}

export function writeHint(key: string, value: string | null, area: Area = 'sessionStorage') {
  try {
    if (value === null) window[area].removeItem(key)
    else window[area].setItem(key, value)
    return readHint(key, area) === value
  } catch {
    return false
  }
}

const loginKey = 'ospa.feishuLogin'

// Match the server's 10-minute login attempt. Never store a full URL, OAuth
// parameters, or arbitrary fragments from a Workplace or calendar link.
export function rememberLogin(routes: string[]) {
  const page = location.hash?.slice(1)
  const block = new URLSearchParams(location.search).get('block')
  const hint = new URLSearchParams({ at: String(Date.now()) })
  if (routes.includes(page)) hint.set('page', page)
  if (page === 'cal' && block && Uuid.safeParse(block).success) hint.set('block', block)
  return writeHint(loginKey, hint.toString())
}

export function pendingLogin(routes: string[]) {
  const hint = new URLSearchParams(readHint(loginKey) ?? '')
  if (!hint.has('at')) return
  const elapsed = Date.now() - Number(hint.get('at'))
  if (!(elapsed >= 0 && elapsed < 600_000)) return
  const page = hint.get('page')
  const block = hint.get('block')
  if (page === 'cal' && Uuid.safeParse(block).success) return '/?block=' + block + '#cal'
  return page && routes.includes(page) ? '/#' + page : '/'
}

export function finishLogin() {
  writeHint(loginKey, null)
}

// This controls instructions only. The gateway and API enforce access.
export function showCliSetup() {
  const origin = import.meta.env.VITE_OSPA_CLI_ORIGIN
  if (!origin) return import.meta.env.DEV && location.hostname === 'localhost'
  return origin.startsWith('https://') && location.origin === origin
}
