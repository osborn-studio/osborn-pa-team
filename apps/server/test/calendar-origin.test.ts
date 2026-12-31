import { expect, it } from 'vitest'
import { blockUrl } from '../src/calendar-event.js'
import { syncRound } from '../src/calendar-sync.js'
import { loadConfig } from '../src/config.js'
import { env } from './fixtures.js'
import { lines, origin } from './harness.js'
import { setup, sql } from './sync-fixture.js'

const target = 'https://new.example.invalid'
const future = { start: '2027-07-17T08:00Z', end: '2027-07-17T09:00Z' }

function roundAt({ owner, deps }: Awaited<ReturnType<typeof setup>>, publicOrigin: string, legacyPublicOrigin?: string) {
  return syncRound({ ...deps, config: { ...deps.config, publicOrigin, legacyPublicOrigin } }, owner)
}

it('matches a legacy marker only when configured with a canonical HTTPS origin', () => {
  expect(loadConfig(env).legacyPublicOrigin).toBeUndefined()
  const migrated = loadConfig({ ...env, PUBLIC_ORIGIN: target, LEGACY_PUBLIC_ORIGIN: origin })
  expect(migrated.legacyPublicOrigin).toBe(origin)
  expect(migrated.publicOrigin).toBe(target)
  for (const legacy of ['', 'http://old.invalid', target + '/path', target + '?data', target + '#cal']) {
    expect(() => loadConfig({ ...env, LEGACY_PUBLIC_ORIGIN: legacy })).toThrow('LEGACY_PUBLIC_ORIGIN')
  }
})

it.each([
  ['normal', {}, origin, target],
  ['future', future, origin, target],
  ['rollback', {}, target, origin],
  ['current', {}, target, target],
] as const)('recovers a lost create after provider deduplication expires (%s)', async (_, times, before, after) => {
  const scenario = await setup()
  const { fake, create, remote } = scenario
  const block = await create(times)
  fake.fail('create', 'after')
  await roundAt(scenario, before)
  const id = remote().event_id
  expect(remote().description).toContain(blockUrl(before, block.id))
  fake.keys.clear()
  const legacy = after === origin ? target : origin
  await roundAt(scenario, after, legacy)
  await roundAt(scenario, after, legacy)
  expect(fake.events.size).toBe(1)
  expect(fake.writes).toHaveLength(1)
  expect(await sql('SELECT remote_id FROM block_events')).toEqual([{ remote_id: id }])
  expect(await sql('SELECT id FROM blocks')).toEqual([{ id: block.id }])
})

it('writes only current links and does not re-create an acknowledged event', async () => {
  const scenario = await setup()
  const { fake, create, round, remote } = scenario
  const original = await create()
  await round()
  const id = remote().event_id
  const newer = await create()
  await roundAt(scenario, target, origin)
  await roundAt(scenario, target, origin)
  expect(fake.writes).toHaveLength(2)
  expect(fake.events.get(id)?.description).toContain(blockUrl(origin, original.id))
  expect(fake.writes[1]?.body.description).toContain(blockUrl(target, newer.id))
})

it('does not use a different host as an identity marker unless opted in', async () => {
  const scenario = await setup()
  const { fake, create, round, remote } = scenario
  const block = await create()
  fake.fail('create', 'after')
  await round()
  const original = remote().event_id
  fake.add({ description: blockUrl(target, block.id) })
  fake.keys.clear()
  await roundAt(scenario, origin)
  expect(await sql('SELECT remote_id FROM block_events')).toEqual([{ remote_id: original }])
  expect(fake.writes).toHaveLength(1)
})

it.each([
  ['both markers in the current window', {}, target],
  ['two legacy markers', {}, origin],
  ['one marker in each window', future, target],
] as const)('refuses an ambiguous recovery before reconciling or writing (%s)', async (_, times, second) => {
  const scenario = await setup()
  const { fake, create, round } = scenario
  const block = await create(times)
  fake.fail('create', 'after')
  await round()
  fake.keys.clear()
  fake.add({ description: blockUrl(second, block.id) })
  await roundAt(scenario, target, origin)
  expect(fake.writes).toHaveLength(1)
  expect(await sql('SELECT remote_id FROM block_events')).toEqual([{ remote_id: null }])
  expect(await sql('SELECT id FROM blocks')).toEqual([{ id: block.id }])
  expect(lines.some(line => JSON.parse(line).errorCode === 'E_CALENDAR_MARKER_AMBIGUOUS')).toBe(true)
})
