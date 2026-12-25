import { expect, it } from 'vitest'
import { createLogger, errorFields } from '../src/log.js'

it('whitelists fields at runtime and emits one line per known event', () => {
  const lines: string[] = []
  const log = createLogger(line => lines.push(line))
  const data = { org: 'dm', url: 'private', cookie: 'private', toJSON: () => 'private' }
  log('event.ignored', data)
  // @ts-expect-error arbitrary messages are forbidden
  log('private')
  // @ts-expect-error raw errors are forbidden
  log('event.failed', new Error('private'))
  // @ts-expect-error nested errors are forbidden
  log('event.failed', { org: new Error('private') })
  log('request.failed', errorFields(Object.assign(new Error('private'), { name: 'private', code: 'private' })))
  expect(lines).toHaveLength(4)
  for (const line of lines) {
    expect(line.split('\n')).toHaveLength(2)
    expect(line).not.toContain('private')
  }
  expect(JSON.parse(lines[0]!)).toMatchObject({ org: 'dm', level: 'info', event: 'event.ignored' })
})

it('allows sync stages, ids and counts without logging remote content', () => {
  const lines: string[] = []
  const log = createLogger(line => lines.push(line))
  const userId = 'b6618c3c-1543-4977-aa60-56a24343ea73'
  const data = { org: 'dm', userId, title: 'private', token: 'private', email: 'private' }
  log('sync.failed', { ...data, stage: 'view', feishuCode: 190004, status: 429 })
  log('sync.changed', { ...data, imported: 1, updated: 2, removed: 3, pulled: 4, pushed: 5 })
  log('sync.failed', { userId: 'private' })
  expect(lines.join('')).not.toContain('private')
  expect(lines.map(line => JSON.parse(line))).toMatchObject([
    { event: 'sync.failed', level: 'error', org: 'dm', userId, stage: 'view', feishuCode: 190004, status: 429 },
    { event: 'sync.changed', userId, imported: 1, updated: 2, removed: 3, pulled: 4, pushed: 5 },
    { event: 'sync.failed' },
  ])
})
