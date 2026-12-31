import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { postgres } from '../src/db/index.js'

// Opt in with OSPA_TEST_PG17_BIN and OSSTACK_SCRATCH_ROOT. Never dump a caller-supplied database.
export function privatePg17(bin: string) {
  const scratch = process.env.OSSTACK_SCRATCH_ROOT
  if (!scratch || !isAbsolute(scratch) || !isAbsolute(bin)) throw new Error('Expected absolute test paths')
  mkdirSync(scratch, { recursive: true })
  const root = mkdtempSync(join(scratch, 'pa17-'))
  const data = join(root, 'data')
  const port = '54547'
  const env = { HOME: root, TMPDIR: root, PATH: '/usr/bin:/bin', LC_ALL: 'C', TZ: 'UTC',
    PGHOST: root, PGPORT: port, PGDATABASE: 'postgres' }
  const tool = (name: string, ...args: string[]) =>
    execFileSync(join(bin, name), args, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const pools: ReturnType<typeof postgres>[] = []

  function stop() {
    if (existsSync(join(data, 'postmaster.pid'))) tool('pg_ctl', '-D', data, '-w', '-m', 'fast', 'stop')
    rmSync(root, { recursive: true, force: true })
  }
  try {
    if (!/PostgreSQL\) 17\./.test(tool('postgres', '--version'))) throw new Error('Expected PostgreSQL 17')
    tool('initdb', '-D', data, '--locale=C', '--encoding=UTF8')
    // pg_ctl passes -o through a shell. Keep the socket path out of shell syntax.
    const socket = "'" + root.replaceAll("'", "'\\''") + "'"
    tool('pg_ctl', '-D', data, '-l', join(root, 'server.log'), '-w', '-o',
      `-h '' -k ${socket} -p ${port} -c shared_buffers=24MB -c max_connections=24 -c max_parallel_workers=0`, 'start')
    if (tool('psql', '-XwAt', '-c', `SELECT current_setting('listen_addresses') = ''
        AND inet_server_addr() IS NULL AND current_setting('server_version_num')::int / 10000 = 17`) !== 't') {
      throw new Error('Expected private socket-only PostgreSQL 17')
    }
  } catch (error) {
    stop()
    throw error
  }

  function create(name: string) {
    tool('createdb', '-w', '-T', 'template0', name)
    const url = new URL('postgresql:///' + name)
    url.searchParams.set('host', root)
    url.searchParams.set('port', port)
    const pool = postgres(url.href)
    pools.push(pool)
    return { name, db: pool.db, url: url.href }
  }

  function restore(source: string, empty: string) {
    const dump = join(root, source + '.dump')
    tool('pg_dump', '-w', '-Fc', '-d', source, '-f', dump)
    tool('pg_restore', '-w', '--exit-on-error', '--single-transaction', '-d', empty, dump)
  }

  async function close() {
    try { await Promise.all(pools.map(pool => pool.close())) } finally { stop() }
  }
  return { create, restore, close }
}
