import { readdir, readFile } from 'node:fs/promises'
import type { Db } from './index.js'

export async function migrate(db: Db, directory = new URL('../../migrations/', import.meta.url)) {
  const files = (await readdir(directory)).filter(file => file.endsWith('.sql')).sort()
  return db.tx(async tx => {
    await tx.query('SELECT pg_advisory_xact_lock($1)', [728314])
    await tx.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      filename text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now()
    )`)
    const { rows } = await tx.query<{ filename: string }>('SELECT filename FROM schema_migrations')
    const applied = new Set(rows.map(row => row.filename))
    const pending = files.filter(file => !applied.has(file))
    for (const file of pending) {
      await tx.query(await readFile(new URL(file, directory), 'utf8'))
      await tx.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file])
    }
    return pending
  })
}
