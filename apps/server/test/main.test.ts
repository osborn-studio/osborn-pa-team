import { expect, it, vi } from 'vitest'
import { env } from './fixtures.js'

const mocks = vi.hoisted(() => ({
  postgres: vi.fn(), migrate: vi.fn(), listen: vi.fn(), close: vi.fn(),
}))
vi.mock('../src/db/index.js', () => ({ postgres: mocks.postgres }))
vi.mock('../src/db/migrate.js', () => ({ migrate: mocks.migrate }))
vi.mock('../src/feishu/events.js', () => ({ startEvents: () => ({ close() {} }) }))
vi.mock('../src/app.js', () => ({ buildApp: () => ({ listen: mocks.listen, close() {} }) }))

it.each(['config', 'database', 'migrate', 'listen'] as const)('reports %s startup failure safely', async stage => {
  vi.resetModules()
  const previous = process.exitCode
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  const signals = vi.spyOn(process, 'once').mockReturnValue(process)
  try {
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value)
    vi.stubEnv('PORT', stage === 'config' ? 'private' : '3000')
    mocks.postgres.mockReturnValue({ db: {}, close: mocks.close })
    const error = Object.assign(new Error('private'), { code: '23505' })
    if (stage === 'database') mocks.postgres.mockImplementationOnce(() => { throw error })
    if (stage === 'migrate') mocks.migrate.mockRejectedValueOnce(error)
    mocks.listen.mockRejectedValue(error)
    await import('../src/main.js')
    expect(process.exitCode).toBe(1)
    const lines = stderr.mock.calls.map(call => String(call[0]))
    expect(JSON.parse(lines[0]!)).toMatchObject({ event: 'server.failed', stage, errorName: 'Error',
      ...(stage === 'config' ? {} : { errorCode: '23505' }) })
    expect(lines.slice(1)).toEqual(stage === 'config' ? ['Invalid configuration keys: PORT\n'] : [])
    expect(lines.join('')).not.toContain('private')
  } finally {
    process.exitCode = previous
    signals.mockRestore()
    stderr.mockRestore()
    vi.unstubAllEnvs()
  }
})

it('starts sync after listen and drains rounds before closing postgres', async () => {
  vi.resetModules()
  const steps: string[] = []
  const signals = vi.spyOn(process, 'once').mockImplementation((event, listener) => {
    if (event === 'SIGTERM') queueMicrotask(() => listener())
    return process
  })
  try {
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value)
    mocks.postgres.mockReturnValue({ db: {}, close: () => steps.push('db') })
    mocks.listen.mockImplementation(async () => { await Promise.resolve(); steps.push('listen') })
    vi.doMock('../src/calendar-sync.js', () => ({ startSync() {
      steps.push('start')
      return { async close() { await Promise.resolve(); steps.push('drain') } }
    } }))
    await import('../src/main.js')
    expect(steps).toEqual(['listen', 'start', 'drain', 'db'])
  } finally {
    vi.doUnmock('../src/calendar-sync.js')
    signals.mockRestore()
    vi.unstubAllEnvs()
  }
})
