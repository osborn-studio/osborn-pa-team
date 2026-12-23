import { expect, it } from 'vitest'
import { createLogger, errorFields } from '../src/log.js'

it('whitelists fields at runtime and emits one line per known event', () => {
  const lines: string[] = []
  const log = createLogger(line => lines.push(line))
  const data = { org: 'dm', url: 'private', cookie: 'private', toJSON: () => 'private' }
  log('event.recorded', data)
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
  expect(JSON.parse(lines[0]!)).toMatchObject({ org: 'dm', level: 'info', event: 'event.recorded' })
})
