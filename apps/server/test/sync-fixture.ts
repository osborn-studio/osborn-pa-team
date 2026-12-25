import { BlockList, BlockWrite, Me } from '@ospa/contract'
import type { Db } from '../src/db/index.js'
import { startSync, syncRound } from '../src/calendar-sync.js'
import { createLogger } from '../src/log.js'
import { saveTokens } from '../src/tokens.js'
import { FakeFeishu, times } from './fake-feishu.js'
import { config, db, lines, now } from './harness.js'
import { request, seed } from './viewers.js'

export async function sql<T = Record<string, unknown>>(text: string, args?: unknown[]) {
  return db.tx(async (tx: Db) => {
    await tx.query("SELECT set_config('app.org', 'dm', true)")
    return (await tx.query<T>(text, args)).rows
  })
}

export async function setup(write = true) {
  const users = await seed()
  const { owner } = users
  const fake = new FakeFeishu()
  const deps = { db, config, now, fetch: fake.fetch, log: createLogger(line => lines.push(line)) }
  const connect = (id = owner, org = 'dm') => saveTokens(deps, id, {
    access_token: 'access', refresh_token: 'refresh', expires_in: 7200, refresh_token_expires_in: 30 * 86400,
    scope: write ? 'calendar:calendar' : 'calendar:calendar:readonly',
  }, org)
  await connect()
  return {
    ...users, fake, connect, deps, round: () => syncRound(deps, owner), start: () => startSync(deps),
    me: async () => Me.parse(await request(owner, 'GET', 'me')).calendar,
    list: async () => BlockList.parse(await request(owner, 'GET', 'blocks?from=2026-12-19&to=2027-01-15')).items,
    create: async (body = {}) => BlockWrite.parse(await request(owner, 'POST', 'blocks', 201, { ...times, ...body })),
    edit: async (block: { id: string, version: number }, body: Record<string, unknown>) =>
      BlockWrite.parse(await request(owner, 'PATCH', 'blocks/' + block.id, 200, { version: block.version, ...body })),
    remote: () => [...fake.events.values()][0]!,
    connection: async () => (await sql('SELECT * FROM calendar_connections WHERE user_id = $1', [owner]))[0],
  }
}
