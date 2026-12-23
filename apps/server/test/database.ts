import { PGlite, type Transaction } from '@electric-sql/pglite'
import type { Db } from '../src/db/index.js'

export function database() {
  const pg = new PGlite()
  function adapt(client: PGlite | Transaction): Db {
    return {
      async query<T>(text: string, params?: unknown[]) {
        const result = params
          ? await client.query<T>(text, params)
          : (await client.exec(text)).at(-1)
        const rows = (result?.rows ?? []) as T[]
        return { rows, rowCount: result?.affectedRows || rows.length }
      },
      tx: fn => client === pg ? pg.transaction(t => fn(adapt(t))) : fn(adapt(client)),
    }
  }
  return { db: adapt(pg), close: () => pg.close() }
}
