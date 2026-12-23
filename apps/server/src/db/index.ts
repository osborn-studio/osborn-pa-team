import { errorFields, log } from '../log.js'
import { Pool, type PoolClient } from 'pg'

export interface Db {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: T[], rowCount: number }>
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>
}

export function postgres(connectionString: string) {
  const pool = new Pool({ connectionString })
  pool.on('error', error => log('database.failed', errorFields(error)))

  function adapt(client: Pool | PoolClient): Db {
    return {
      async query<T>(text: string, params?: unknown[]) {
        const result = await client.query(text, params)
        // A migration file can return one result per statement.
        const last = Array.isArray(result) ? result.at(-1) : result
        return { rows: last.rows as T[], rowCount: last.rowCount ?? 0 }
      },
      async tx(fn) {
        if (client !== pool) return fn(adapt(client))
        const connection = await pool.connect()
        try {
          await connection.query('BEGIN')
          const result = await fn(adapt(connection))
          await connection.query('COMMIT')
          return result
        } catch (error) {
          await connection.query('ROLLBACK')
          throw error
        } finally {
          connection.release()
        }
      },
    }
  }
  return { db: adapt(pool), close: () => pool.end() }
}
