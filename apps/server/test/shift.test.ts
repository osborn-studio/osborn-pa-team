import Fastify from 'fastify'
import { expect, it, vi } from 'vitest'
import { setCompany } from '../src/api.js'
import { registerShift, shiftGoals } from '../src/shift.js'
import { config, db } from './harness.js'

it('shifts only open goals once at Shanghai midnight and replays missed days', async () => {
  const { rows: [user] } = await db.query<{ id: string }>(`
    INSERT INTO users (org, open_id, name, last_login_at)
    VALUES ('dm', 'u', '小王', now()) RETURNING id`)
  await db.tx(async tx => {
    await setCompany(tx, 'dm')
    await tx.query(`
      INSERT INTO goals (org, ref, title, owner_id, status, bucket, last_shift_date, deleted_at) VALUES
        ('dm', 'G-1', '下周', $1, 'open', 'next_week', '2026-11-01', NULL),
        ('dm', 'G-2', '完成', $1, 'done', 'tomorrow', '2026-11-01', NULL),
        ('dm', 'G-3', '取消', $1, 'cancelled', 'tomorrow', '2026-11-01', NULL),
        ('dm', 'G-4', '删除', $1, 'open', 'tomorrow', '2026-11-01', now()),
        ('dm', 'G-5', '新建', $1, 'open', 'tomorrow', NULL, NULL),
        ('dm', 'G-6', '跨月', $1, 'open', 'this_month', '2026-10-30', NULL),
        ('dm', 'G-7', '超期', $1, 'open', 'next_month', '2026-09-01', NULL)`, [user!.id])
  })
  const read = () => db.tx(async tx => {
    await setCompany(tx, 'dm')
    return (await tx.query('SELECT ref, bucket, version, last_shift_date::text AS day FROM goals ORDER BY ref')).rows
  })
  const run = (time: string) => shiftGoals({ config, db, now: () => new Date(time) })
  await run('2026-11-01T15:59:59.999Z')
  const sunday = await read()
  expect(sunday[0]).toMatchObject({ bucket: 'next_week', version: 1 })
  expect(sunday[4]).toMatchObject({ bucket: 'tomorrow', version: 1, day: '2026-11-01' })
  expect(sunday[5]).toMatchObject({ bucket: 'this_week', version: 2, day: '2026-11-01' })
  const midnight = '2026-11-01T16:00:00Z'
  await Promise.all([run(midnight), run(midnight)])
  expect(await read()).toEqual([
    { ref: 'G-1', bucket: 'this_week', version: 2, day: '2026-11-02' },
    { ref: 'G-2', bucket: 'tomorrow', version: 1, day: '2026-11-01' },
    { ref: 'G-3', bucket: 'tomorrow', version: 1, day: '2026-11-01' },
    { ref: 'G-4', bucket: 'tomorrow', version: 1, day: '2026-11-01' },
    { ref: 'G-5', bucket: 'today', version: 2, day: '2026-11-02' },
    { ref: 'G-6', bucket: 'today', version: 3, day: '2026-11-02' },
    { ref: 'G-7', bucket: 'next_month', version: 1, day: '2026-09-01' },
  ])
})

it('runs at startup and each Shanghai midnight until shutdown', async () => {
  const app = Fastify()
  const tx = vi.spyOn(db, 'tx').mockResolvedValue(undefined)
  vi.useFakeTimers({ now: Date.parse('2026-12-31T15:59:59Z'), toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  try {
    registerShift(app, { db, config, now: () => new Date(), log: vi.fn() })
    await app.ready()
    expect(tx).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(999)
    expect(tx).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(tx).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(86_400_000)
    expect(tx).toHaveBeenCalledTimes(3)
    await app.close()
    await vi.advanceTimersByTimeAsync(86_400_000)
    expect(tx).toHaveBeenCalledTimes(3)
  } finally {
    vi.useRealTimers()
    tx.mockRestore()
  }
})
