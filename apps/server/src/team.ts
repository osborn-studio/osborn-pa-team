import type { TeamQuery, TeamRow } from '@ospa/contract'
import { addDays, wallParts } from '@ospa/rules'
import { readable } from './access.js'
import type { Context } from './api.js'
import { memberFields } from './members.js'
import { progress, resultCounts } from './results.js'

function minutes(ranges: string) {
  return `coalesce((SELECT floor(sum(extract(epoch FROM upper(slot) - lower(slot))) / 60)::int
    FROM unnest(${ranges}) slot), 0)`
}

export async function team({ tx, now, query }: Context & { query: TeamQuery }) {
  const { date, weekday } = wallParts(now)
  const from = query.from ?? (query.to ? addDays(query.to, -6) : addDays(date, 1 - (weekday || 7)))
  const to = query.to ?? addDays(from, 6)
  const period = query.period ?? date.slice(0, 4) + 'Q' + Math.ceil(Number(date.slice(5, 7)) / 3)
  const { rows } = await tx.query<TeamRow>(`
    WITH ${resultCounts}, members AS (
      SELECT ${memberFields} FROM users m WHERE m.active AND m.app_access IS NULL AND ${readable('member', 'm')}
    ), targets AS (
      SELECT k.owner_id, count(*) AS total, avg(${progress}) AS progress,
        count(*) FILTER (WHERE coalesce(k.last_checkin_at, k.created_at) <= $4) AS stale,
        count(*) FILTER (WHERE k.confidence <> 'on_track') AS risk
      FROM key_results k JOIN objectives o ON o.id = k.objective_id LEFT JOIN counts ON counts.key_result_id = k.id
      WHERE ${readable('keyResult', 'k')} AND o.visibility <> 'private' AND o.period = $3
      GROUP BY k.owner_id
    ), plans AS (
      SELECT g.owner_id, count(*) FILTER (WHERE g.status = 'open') AS open,
        count(*) FILTER (WHERE g.status = 'done' AND g.done_at >= $1 AND g.done_at < $2) AS done
      FROM visible_goals g
      GROUP BY g.owner_id
    ), work AS (
      SELECT t.assignee_id, count(*) FILTER (WHERE t.status IN ('todo','doing')) AS open,
        count(*) FILTER (WHERE t.status IN ('todo','doing') AND t.due_date < $5) AS overdue,
        count(*) FILTER (WHERE t.status IN ('todo','doing') AND t.due_date BETWEEN $6 AND $7) AS due,
        count(*) FILTER (WHERE t.status = 'done' AND t.done_at >= $1 AND t.done_at < $2) AS done
      FROM visible_tasks t
      GROUP BY t.assignee_id
    ), schedule AS (
      SELECT b.owner_id, tstzrange(greatest(b.start_at, $1), least(b.end_at, $2)) AS slot,
        b.visibility <> 'private' AND ${readable('block', 'b')} AS visible
      FROM blocks b WHERE b.deleted_at IS NULL AND b.status <> 'cancelled'
        AND NOT b.all_day AND b.start_at < $2 AND b.end_at > $1
    ), times AS (
      SELECT owner_id, range_agg(slot) AS busy, range_agg(slot) FILTER (WHERE visible) AS planned
      FROM schedule GROUP BY owner_id
    )
    SELECT to_jsonb(m) AS member,
      jsonb_build_object('progress', k.progress, 'keyResults', coalesce(k.total, 0),
        'stale', coalesce(k.stale, 0), 'atRisk', coalesce(k.risk, 0)) AS okr,
      jsonb_build_object('open', coalesce(g.open, 0), 'done', coalesce(g.done, 0)) AS goals,
      jsonb_build_object('open', coalesce(t.open, 0), 'done', coalesce(t.done, 0),
        'overdue', coalesce(t.overdue, 0), 'due', coalesce(t.due, 0)) AS tasks,
      ${minutes('s.planned')} AS "plannedMinutes", ${minutes('s.busy')} AS "busyMinutes"
    FROM members m LEFT JOIN targets k ON k.owner_id = m.id LEFT JOIN plans g ON g.owner_id = m.id
      LEFT JOIN work t ON t.assignee_id = m.id LEFT JOIN times s ON s.owner_id = m.id
    ORDER BY m.name, m.id`, [from + 'T00:00:00+08:00', addDays(to, 1) + 'T00:00:00+08:00',
    period, new Date(now.getTime() - 14 * 86400000), date, from, to])
  return { from, to, period, members: rows }
}
