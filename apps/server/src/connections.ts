import { ApiFailure, type Context, type Register } from './api.js'

export async function removeImported({ tx, user, now }: Context, keep: string[] = []) {
  const args = [user.org.slug, user.id, keep]
  const expired = `b.org = $1 AND b.owner_id = $2 AND b.source = 'feishu' AND b.deleted_at IS NULL
    AND (b.remote_id IS NULL OR b.remote_id <> ALL($3::text[]))`
  const removed = await tx.query(`DELETE FROM blocks b WHERE ${expired}
    AND NOT EXISTS (SELECT FROM activity a WHERE a.org = b.org AND a.block_id = b.id)
    AND NOT EXISTS (SELECT FROM import_sources i WHERE i.org = b.org AND i.block_id = b.id)`, args)
  // A converted occurrence can still be referenced by the original block's history.
  const cleared = await tx.query(`UPDATE blocks b SET deleted_at = $4, title = NULL,
    remote_id = NULL, url = NULL, goal_id = NULL, task_id = NULL WHERE ${expired}`, [...args, now])
  return removed.rowCount + cleared.rowCount
}

export function connectionRoutes(route: Register) {
  route('POST /api/calendar/sync', async ({ tx, user, now }) => {
    const result = await tx.query(`UPDATE calendar_connections SET next_run_at = $2, requested_at = $2
      WHERE user_id = $1 AND status = 'ok' RETURNING user_id`, [user.id, now])
    if (!result.rows.length) throw new ApiFailure('forbidden', '请先连接飞书日历或重新授权。')
    await tx.query(`UPDATE blocks SET sync = 'pending'
      WHERE owner_id = $1 AND source = 'app' AND sync = 'failed'`, [user.id])
    return undefined
  })

  route('DELETE /api/calendar', async ctx => {
    const { tx, user } = ctx
    const owner = [user.org.slug, user.id]
    await tx.query('SET LOCAL ROLE NONE')
    await tx.query('DELETE FROM calendar_connections WHERE org = $1 AND user_id = $2', owner)
    await tx.query('DELETE FROM feishu_tokens WHERE org = $1 AND user_id = $2', owner)
    await removeImported(ctx)
    await tx.query(`UPDATE blocks SET sync = 'none'
      WHERE org = $1 AND owner_id = $2 AND source = 'app' AND sync <> 'none'`, owner)
    await tx.query('SET LOCAL ROLE ospa_app')
    return undefined
  })
}
