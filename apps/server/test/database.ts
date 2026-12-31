import { randomUUID } from 'node:crypto'
import { PGlite, type Transaction } from '@electric-sql/pglite'
import { postgres, type Db } from '../src/db/index.js'

function isolatedPostgres(url: URL) {
  const schema = 'ospa_test_' + randomUUID().replaceAll('-', '')
  // Every connection in the pool must see only this test's tables, including during migrations.
  const options = url.searchParams.get('options') ?? ''
  url.searchParams.set('options', `${options} -csearch_path=${schema}`.trim())
  const pool = postgres(url.href)
  let created: Promise<unknown> | undefined
  const ready = () => created ??= pool.db.query(`CREATE SCHEMA ${schema}`)
  const db: Db = {
    async query<T>(text: string, params?: unknown[]) {
      await ready()
      return pool.db.query<T>(text, params)
    },
    async session(fn) {
      await ready()
      return pool.db.session(fn)
    },
    async tx(fn) {
      await ready()
      return pool.db.tx(fn)
    },
  }
  async function close() {
    try {
      if (created) {
        await created
        await pool.db.query(`DROP SCHEMA ${schema} CASCADE`)
      }
    } finally {
      await pool.close()
    }
  }
  return { db, close }
}

export function database() {
  if (process.env.TEST_DATABASE_URL) return isolatedPostgres(new URL(process.env.TEST_DATABASE_URL))
  return embeddedDatabase()
}

export function embeddedDatabase(directory?: string) {
  const pg = new PGlite(directory)
  function adapt(client: PGlite | Transaction): Db {
    return {
      async query<T>(text: string, params?: unknown[]) {
        const result = params
          ? await client.query<T>(text, params)
          : (await client.exec(text)).at(-1)
        const rows = (result?.rows ?? []) as T[]
        return { rows, rowCount: result?.affectedRows || rows.length }
      },
      session: fn => fn(adapt(client)),
      tx: fn => client === pg ? pg.transaction(t => fn(adapt(t))) : fn(adapt(client)),
    }
  }
  return { db: adapt(pg), close: () => pg.close() }
}
