import { errorFields, log } from '../log.js'
import { Pool, type PoolClient } from 'pg'

export interface Db {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: T[], rowCount: number }>
  session(fn: (db: Db) => Promise<void>): Promise<void>
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>
}

export function postgres(connectionString: string) {
  const pool = new Pool({ connectionString })
  pool.on('error', error => log('database.failed', errorFields(error)))

  function adapt(session?: PoolClient, inTransaction = false): Db {
    return {
      async query<T>(text: string, params?: unknown[]) {
        const result = await (session ?? pool).query(text, params)
        // A migration file can return one result per statement.
        const last = Array.isArray(result) ? result.at(-1) : result
        return { rows: last.rows as T[], rowCount: last.rowCount ?? 0 }
      },
      async session(fn) {
        if (session) return fn(this)
        const connection = await pool.connect()
        let discard = false
        function onError(error: Error) {
          discard = true
          log('database.failed', errorFields(error))
        }
        connection.on('error', onError)
        try {
          await fn(adapt(connection))
        } catch (error) {
          // Discard a session if cleanup of a session-level lock failed.
          discard = true
          throw error
        } finally {
          connection.off('error', onError)
          connection.release(discard)
        }
      },
      async tx(fn) {
        if (inTransaction) return fn(this)
        const connection = session ?? await pool.connect()
        try {
          await connection.query('BEGIN')
          const result = await fn(adapt(connection, true))
          await connection.query('COMMIT')
          return result
        } catch (error) {
          await connection.query('ROLLBACK')
          throw error
        } finally {
          if (!session) connection.release()
        }
      },
    }
  }
  return { db: adapt(), close: () => pool.end() }
}
