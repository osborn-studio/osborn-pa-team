import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { Bucket, ImportPersonal } from '@ospa/contract'
import { expect, it } from 'vitest'
import { fake, personal, token } from './fake.js'

const goals = 'POST /api/agent/v1/pa.goals.list'
const events = 'POST /api/agent/v1/pa.schedule.list'
const upload = 'POST /api/import/personal'
const args = (origin: string) => ['import', 'personal', '--from-server', origin, '--json',
  '--from', '2027-01-01', '--to', '2027-07-04']
const counts = (created: number) => ({ created, updated: 0, unchanged: 0, skipped: 0 })
const rows = (size: number, offset = 0) => Array.from({ length: size }, (_, i) => ({ id: offset + i, text: '目标' }))

it('fetches each horizon and status separately and uses contiguous windows of 92 days without dry-run writes', async () => {
  const { origin, run, calls, config } = await fake(({ route, body }) => {
    if (route === goals) return { data: { goals: rows(body.horizon === 'today' && body.status === 'todo' ? 200 : 0), has_more: false } }
    expect(route).toBe(events)
    return { data: { events: [{ id: body.from, date: body.from, title: '开会' }], has_more: false } }
  })
  const result = await run([...args(origin), '--dry-run'], { OSPA_TOKEN: undefined })
  expect(result.code, result.stderr).toBe(0)
  expect(JSON.parse(result.stdout)).toEqual({ goals: 200, events: 3 })
  expect(existsSync(config)).toBe(false)
  for (const c of calls) expect(c.headers.authorization).toBe('Bearer ' + personal)
  const pairs = calls.filter(c => c.route === goals).map(c => c.body)
  expect(pairs).toHaveLength(Bucket.options.length * 6)
  for (const horizon of Bucket.options) {
    expect(pairs.filter(b => b.horizon === horizon).map(b => b.status).sort())
      .toEqual(['blocked', 'cancelled', 'deferred', 'done', 'in_progress', 'todo'])
  }
  expect(pairs.every(p => p.limit === 200 && p.include_done && p.include_archived)).toBe(true)
  expect(calls.filter(c => c.route === events).map(c => c.body)).toEqual([
    { from: '2027-01-01', to: '2027-04-02' }, { from: '2027-04-03', to: '2027-07-03' },
    { from: '2027-07-04', to: '2027-07-04' },
  ])
})

it.each([200, 201])('refuses an incomplete goal slice before any write (%i records)', async size => {
  const { origin, run, calls } = await fake(() => ({ data: { goals: rows(size), has_more: size === 200 } }))
  const result = await run(args(origin))
  expect(result.code).toBe(1)
  expect(result.stderr).toMatch(/inbox.*todo.*200/)
  expect(calls.map(c => c.route)).toEqual([goals])
})

it('keeps batches within both limits, sums results and sends only team credentials to the importer', async () => {
  let offset = 0
  const { origin, run, calls, config } = await fake(({ route, body, headers }) => {
    if (route === goals) {
      const batch = rows(Math.min(200, 501 - offset), offset)
      offset += batch.length
      return { data: { goals: batch, has_more: false } }
    }
    if (route === events) {
      const batch = Array.from({ length: 200 }, (_, i) => ({ id: body.from + '-' + i, title: '会议', date: body.from }))
      return { data: { events: batch, has_more: false } }
    }
    expect(route).toBe(upload)
    expect(headers.authorization).toBe('Bearer ' + token)
    expect(JSON.stringify(body)).not.toContain(personal)
    const batch = ImportPersonal.parse(body)
    expect(batch.visibility).toBe('private')
    return { data: { goals: counts(batch.goals.length), events: counts(batch.events.length), skipped: [] } }
  })
  mkdirSync(dirname(config), { recursive: true })
  const stored = JSON.stringify({ server: origin, token })
  writeFileSync(config, stored, { mode: 0o600 })
  const result = await run(args(origin), { OSPA_TOKEN: undefined, OSPA_SERVER: undefined })
  expect(result.code, result.stderr).toBe(0)
  expect(JSON.parse(result.stdout)).toEqual({ goals: counts(501), events: counts(600), skipped: [] })
  const writes = calls.filter(c => c.route === upload)
  expect(writes.map(c => ImportPersonal.parse(c.body)).map(b => [b.goals.length, b.events.length]))
    .toEqual([[500, 0], [1, 500], [0, 100]])
  expect(new Set(writes.map(c => c.headers['idempotency-key'])).size).toBe(3)
  expect(readFileSync(config, 'utf8')).toBe(stored)
})

it('never echoes the personal token in errors or uploads a reflected credential', async () => {
  let echo = false
  const { origin, run, calls, config } = await fake(() => echo
    ? { data: { goals: [{ id: 1, text: personal }], has_more: false } }
    : { status: 401, data: { error: { code: 'unauthorized', message: '凭据无效 ' + personal } } })
  expect((await run(args(origin))).code).toBe(4)
  echo = true
  expect((await run(args(origin))).code).toBe(1)
  expect(calls.every(c => c.route === goals)).toBe(true)
  expect(existsSync(config)).toBe(false)
})

it('redacts a token in both JSON and messages returned by the team server', async () => {
  const { run } = await fake(() => ({ status: 400,
    data: { error: { code: 'invalid', message: '校验失败 ' + personal, fields: { note: [personal] } } } }))
  const result = await run(['today', '--json'])
  expect(result.code).toBe(1)
  expect(JSON.parse(result.stdout).error.message).toContain('已隐藏')
  expect(result.stderr).toContain('已隐藏')
})

it('splits dense windows, keeping the personal gateway truncation warning off JSON stdout', async () => {
  const { origin, run, calls } = await fake(({ route, body }) => {
    if (route === goals) return { data: { goals: [], has_more: false } }
    if (route === events) return { data: {
      events: [{ id: body.from, date: body.from, title: '标题' }], has_more: body.from !== body.to, truncated: true,
    } }
    return { data: { goals: counts(0), events: counts(2), skipped: [] } }
  })
  const result = await run(['import', 'personal', '--from-server', origin, '--from', '2027-01-01', '--to', '2027-01-02', '--json'])
  expect(result.code, result.stderr).toBe(0)
  expect(JSON.parse(result.stdout).events).toEqual(counts(2))
  expect(result.stderr).toContain('截短')
  expect(ImportPersonal.parse(calls.at(-1)?.body).events.map(e => e.id)).toEqual(['2027-01-01', '2027-01-02'])
})

it('does not accept an unmasked token from non-interactive input', async () => {
  const { origin, run, calls } = await fake()
  const missing = await run(args(origin), { OSPA_PERSONAL_TOKEN: undefined })
  expect(missing.code).toBe(4)
  expect(missing.stderr).toContain('OSPA_PERSONAL_TOKEN')
  expect(calls).toHaveLength(0)
})
