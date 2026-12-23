import { addDays, planPeriodShift, wallParts, wallToInstant, type ShiftGoal } from '@ospa/rules'
import type { FastifyInstance } from 'fastify'
import { setCompany } from './api.js'
import type { Deps } from './app.js'
import { errorFields } from './log.js'

type ShiftDeps = Pick<Deps, 'db' | 'config' | 'now'>

export async function shiftGoals({ db, config, now }: ShiftDeps) {
  const time = now()
  const today = wallParts(time).date
  for (const org of config.orgs.keys()) {
    await db.tx(async tx => {
      await setCompany(tx, org)
      await tx.query('SELECT pg_advisory_xact_lock(728315, hashtext($1))', [org])
      const { rows } = await tx.query<ShiftGoal>(`
        SELECT id, version AS revision, bucket, last_shift_date::text AS "lastShiftDate"
        FROM goals WHERE status = 'open' AND deleted_at IS NULL
          AND (last_shift_date IS NULL OR last_shift_date < $1)`, [today])
      const { updates } = planPeriodShift(rows, today)
      if (!updates.length) return
      // Advancing the checkpoint alone must not invalidate an editor's version.
      await tx.query(`
        UPDATE goals AS g SET bucket = u.bucket, last_shift_date = $2,
          version = g.version + u.moved::int,
          updated_at = CASE WHEN u.moved THEN $3 ELSE g.updated_at END
        FROM jsonb_to_recordset($1::jsonb) AS u(id uuid, "expectedRevision" integer, bucket text, moved boolean)
        WHERE g.id = u.id AND g.version = u."expectedRevision" AND g.status = 'open' AND g.deleted_at IS NULL`,
      [JSON.stringify(updates), today, time])
    })
  }
}

export function registerShift(app: FastifyInstance, deps: ShiftDeps & Pick<Deps, 'log'>) {
  let timer: NodeJS.Timeout
  let pending: Promise<void>
  async function run() {
    const tomorrow = addDays(wallParts(deps.now()).date, 1)
    let next = wallToInstant(tomorrow + 'T00:00')!
    try {
      await shiftGoals(deps)
    } catch (error) {
      deps.log('database.failed', errorFields(error))
      next = Math.min(next, deps.now().getTime() + 60_000)
    }
    timer = setTimeout(() => { pending = run() }, next - deps.now().getTime()).unref()
  }
  app.addHook('onReady', async () => {
    pending = run()
    await pending
  })
  app.addHook('onClose', async () => {
    await pending
    clearTimeout(timer)
  })
}
