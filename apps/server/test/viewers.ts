import { randomUUID } from 'node:crypto'
import { ApiError } from '@ospa/contract'
import { expect } from 'vitest'
import { app, config, db, now, origin, session, sha } from './harness.js'

export async function seed() {
  config.orgs.set('other', { ...config.orgs.get('dm')!, slug: 'other' })
  const users = {
    manager: randomUUID(), owner: randomUUID(), lead: randomUUID(),
    member: randomUUID(), colleague: randomUUID(), outsider: randomUUID(),
  }
  await db.tx(async tx => {
    for (const [name, id] of Object.entries(users)) {
      const org = name === 'outsider' ? 'other' : 'dm'
      await tx.query("SELECT set_config('app.org', $1, true)", [org])
      await tx.query(`INSERT INTO users (org, id, open_id, name, role, last_login_at)
        VALUES ($1, $2, $3, $3, $4, $5)`,
      [org, id, name, name === 'manager' || name === 'outsider' ? 'manager' : 'member', now()])
      await tx.query(`INSERT INTO sessions (org, user_id, token_hash, expires_at)
        VALUES ($1, $2, $3, $4)`, [org, id, sha(id), new Date(now().getTime() + 86400000)])
    }
  })
  return users
}

export async function request(user: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string,
  status = 200, payload?: Record<string, unknown>, key: string = randomUUID()) {
  const result = await app.inject({ method, url: '/api/' + path, cookies: { [session]: user }, payload,
    headers: { origin, 'idempotency-key': key } })
  expect(result.statusCode, `${method} ${path}: ${result.body}`).toBe(status)
  const body: unknown = result.body ? result.json() : undefined
  if (status >= 400) {
    const { error } = ApiError.parse(body)
    if (status === 404 || status === 403) expect(error.code).toBe(status === 404 ? 'not_found' : 'forbidden')
  }
  return body
}
