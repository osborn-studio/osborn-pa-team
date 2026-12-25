import { expect, it } from 'vitest'
import { stamp, times } from './fake-feishu.js'
import { advance, lines, now } from './harness.js'
import { setup, sql } from './sync-fixture.js'
import { request } from './viewers.js'

it('keeps a manual retry requested while another block is being pushed', async () => {
  const { owner, create, fake, round, list, connection } = await setup()
  const block = await create()
  fake.fail('create', 400, 193100)
  await round()
  expect(await list()).toMatchObject([{ sync: 'failed' }])

  await create()
  fake.after = async ({ action }) => {
    if (action === 'create') await request(owner, 'POST', 'calendar/sync', 204)
  }
  await round()
  expect((await list()).find(b => b.id === block.id)?.sync).toBe('pending')
  expect(await connection()).toMatchObject({ requested_at: now(), next_run_at: new Date(+now() + 300_000) })
})

it('converges after 50 random edits on both sides and performs no writes on the third round', async () => {
  const { create, edit, fake, list, round, me } = await setup()
  let seed = 1225
  function pick(n: number) {
    seed = seed * 48271 % 2147483647
    return seed % n
  }
  const ids: string[] = []
  for (let i = 0; i < 4; i++) ids.push((await create({ title: '计划' + i })).id)
  const native = fake.add()
  await round()
  expect(fake.events.size).toBe(5)
  const events = ids.map(id => [...fake.events.values()].find(e => e.description?.includes(id))!)
  events.push(native)
  const imported = (await list()).find(b => b.source === 'feishu')!
  ids.push(imported.id)

  // Mix concurrent edits with rounds that establish a new agreed state.
  for (let batch = 0; batch < 10; batch++) {
    const versions = new Map((await list()).map(b => [b.id, b.version!]))
    for (let j = 0; j < 5; j++) {
      advance(1000)
      const index = pick(ids.length)
      const event = events[index]!
      const id = ids[index]!
      const rename = pick(2) === 0
      const title = '安排' + (batch * 5 + j)
      const time = Date.parse(times.start) + pick(200) * 3_600_000
      const start = new Date(time).toISOString()
      const end = new Date(time + 3_600_000).toISOString()
      if (event === native || pick(2) === 0) {
        if (rename) event.summary = title
        else Object.assign(event, { start_time: stamp(start), end_time: stamp(end) })
      } else {
        const block = await edit({ id, version: versions.get(id)! }, rename ? { title } : { start, end })
        versions.set(id, block.version)
      }
    }
    await round()
  }
  await round()
  const blocks = await list()
  expect(await me()).toMatchObject({ failing: false })
  expect(blocks).toHaveLength(ids.length)
  expect(fake.events.size).toBe(ids.length)
  expect(await sql('SELECT * FROM block_events')).toHaveLength(ids.length - 1)
  for (const [index, id] of ids.entries()) {
    const event = events[index]!
    const block = blocks.find(b => b.id === id)!
    expect(block).toMatchObject({ title: event.summary, sync: event === native ? 'none' : 'synced' })
    expect(event.start_time).toEqual(stamp(block.start))
    expect(event.end_time).toEqual(stamp(block.end))
  }

  const writes = fake.writes.length
  const calls = fake.calls.length
  const changes = lines.filter(line => line.includes('sync.changed')).length
  advance(1000)
  await round()
  expect(await me()).toMatchObject({ failing: false })
  expect(fake.calls.slice(calls).filter(c => c.action === 'view').length).toBeGreaterThanOrEqual(2)
  expect(await list()).toEqual(blocks)
  expect(fake.writes).toHaveLength(writes)
  expect(lines.filter(line => line.includes('sync.changed'))).toHaveLength(changes)
}, 20000)
