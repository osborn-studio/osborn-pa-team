// Run one round in its own Node process, outside the test runner's in-memory running map.
import { dirname } from 'node:path'
import { syncRound } from '../src/calendar-sync.js'
import { loadConfig } from '../src/config.js'
import { postgres } from '../src/db/index.js'
import { FakeFeishu } from './fake-feishu.js'
import { env } from './fixtures.js'

const [connection, owner, instant] = process.argv.slice(2)
const url = new URL(connection!)
const directory = url.searchParams.get('host')
if (!directory || !directory.startsWith('/') || dirname(directory) !== process.env.OSSTACK_SCRATCH_ROOT) {
  throw new Error('Expected a private test socket')
}
const { db, close } = postgres(url.href)
const fake = new FakeFeishu()
try {
  await syncRound({ db, config: loadConfig(env), now: () => new Date(instant!), fetch: fake.fetch, log: () => {} }, owner!)
  process.stdout.write(JSON.stringify(fake.calls.map(c => c.action)))
} finally {
  await close()
}
