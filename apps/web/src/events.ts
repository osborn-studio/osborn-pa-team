// Chrome 87 忽略 addEventListener 的 signal 选项，需要在中止时自行解绑。
export function listen<K extends string>(
  target: EventTarget, type: K, handler: (event: K extends keyof WindowEventMap ? WindowEventMap[K] : Event) => void,
  options: AddEventListenerOptions & { signal: AbortSignal },
) {
  const { signal } = options
  if (signal.aborted) return
  let supported = false
  target.addEventListener(type, handler as EventListener, {
    ...options,
    get signal() {
      supported = true
      return signal
    },
  })
  if (!supported) {
    signal.addEventListener('abort', () => target.removeEventListener(type, handler as EventListener, options.capture), { once: true })
  }
}
