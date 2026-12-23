import { afterAll, expect, it } from 'vitest'
import { migrate } from '../src/db/migrate.js'
import { database } from './database.js'

const { db, close } = database()
afterAll(close)

it('applies migrations only once under the lock', async () => {
  expect(await migrate(db)).toEqual(['001_init.sql'])
  expect(await migrate(db)).toEqual([])
  expect((await db.query('select * from schema_migrations')).rows).toHaveLength(1)
}, 20000)
