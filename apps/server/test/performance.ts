// node --import tsx test/performance.ts [--explain] [tasks|team|today]
import assert from 'node:assert/strict'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import type { Db } from '../src/db/index.js'
import { migrate } from '../src/db/migrate.js'
import { hash, sessionCookie } from '../src/session.js'
import { database } from './database.js'
import { env } from './fixtures.js'

const { db, close } = database()
const now = () => new Date('2026-12-23T10:00:00+08:00')

async function seed(tx: Db) {
  await tx.query(`
    SET LOCAL app.org = 'dm';
    INSERT INTO users (org, open_id, name, role, last_login_at)
      SELECT 'dm', i, '成员' || i, CASE WHEN i = 1 THEN 'manager' ELSE 'member' END, now()
      FROM generate_series(1,30) i;
    INSERT INTO projects (org, ref, title, owner_id, next_review)
      SELECT org, 'P-' || open_id, '项目' || open_id, id, '2026-12-23' FROM users;
    INSERT INTO project_members (org, project_id, user_id)
      SELECT p.org, p.id, u.id FROM projects p JOIN users o ON p.owner_id = o.id
      JOIN users u ON (u.open_id::int + 30 - o.open_id::int) % 30 BETWEEN 1 AND 5;
    INSERT INTO objectives (org, ref, owner_id, title, period)
      SELECT org, 'O-' || open_id, id, '方向' || open_id, '2026Q4' FROM users;
    INSERT INTO key_results (org, ref, objective_id, owner_id, title, metric)
      SELECT o.org, 'K-' || u.open_id, o.id, u.id, '结果' || u.open_id, 'tasks'
      FROM objectives o JOIN users u ON o.owner_id = u.id;
    INSERT INTO goals (org, ref, owner_id, title, project_id, key_result_id, visibility, bucket, last_shift_date)
      SELECT 'dm', 'G-' || i, p.owner_id, '目标' || i, p.id, k.id,
        (ARRAY['project','project','private','org','managers','managers','org'])[1 + i % 7],
        CASE WHEN i % 11 = 0 THEN 'today' ELSE 'this_week' END, '2026-12-23'
      FROM generate_series(1,5000) i JOIN projects p ON p.ref = 'P-' || (1 + i % 30)
      JOIN key_results k ON k.owner_id = p.owner_id;
    INSERT INTO tasks (org, ref, creator_id, assignee_id, title, goal_id, project_id, key_result_id,
        visibility, due_date, status, done_at)
      SELECT 'dm', 'T-' || i, g.owner_id, g.owner_id, '任务' || i, g.id, g.project_id,
        CASE WHEN i % 3 = 0 THEN g.key_result_id END, g.visibility, date '2026-12-20' + i % 13,
        CASE i % 11 WHEN 0 THEN 'cancelled' WHEN 1 THEN 'doing' WHEN 2 THEN 'done' ELSE 'todo' END,
        CASE WHEN i % 11 = 2 THEN timestamptz '2026-12-22 17:00+08' END
      FROM generate_series(1,20000) i JOIN goals g ON g.ref = 'G-' || (1 + i % 5000);
    INSERT INTO blocks (org, owner_id, goal_id, task_id, visibility, start_at, end_at)
      SELECT 'dm', t.assignee_id, t.goal_id, t.id, t.visibility, slot, slot + interval '45 minutes'
      FROM generate_series(1,20000) i JOIN tasks t ON t.ref = 'T-' || i
      CROSS JOIN LATERAL (SELECT timestamptz '2026-12-01 09:00+08'
        + (i / 360) * interval '1 day' + (i / 30 % 12) * interval '40 minutes' AS slot) s;
    ANALYZE users, projects, project_members, objectives, key_results, goals, tasks, blocks;
  `)
  for (const id of ['1', '2']) {
    await tx.query(`INSERT INTO sessions (org, user_id, token_hash, expires_at)
      SELECT org, id, $2, '2027-01-01' FROM users WHERE open_id = $1`, [id, hash(id)])
  }
  const { rows } = await tx.query<{ id: string }>("SELECT id FROM users WHERE open_id = '30'")
  return rows[0]!.id
}

// Explain in the original transaction, with the request's role, RLS settings and bind values.
let explain = false
const traced: Db = {
  ...db,
  tx: run => db.tx(tx => run({
    ...tx,
    async query<T>(sql: string, params?: unknown[]) {
      if (explain && /^\s*(SELECT|WITH)\b/i.test(sql) && !/^\s*SELECT set_config/i.test(sql)) {
        const { rows } = await tx.query<{ 'QUERY PLAN': string }>(
          'EXPLAIN (ANALYZE, TIMING OFF, BUFFERS) ' + sql, params)
        const lines = rows.map(row => row['QUERY PLAN'])
        console.log((process.argv.includes('--explain') ? lines : [lines[0], lines.at(-1)]).join('\n'))
      }
      return tx.query<T>(sql, params)
    },
  })),
}
const app = buildApp({ db: traced, config: loadConfig(env), now, fetch, events: { status: () => 'down' } })
try {
  await migrate(db)
  const colleague = await db.tx(seed)
  await app.ready()
  const filter = process.argv.slice(2).find(arg => !arg.startsWith('--'))
  // The owner branch can short-circuit the membership tests. Also measure another person's work.
  for (const path of ['tasks', 'tasks?assignee=all', 'team', 'today', 'today?user=' + colleague]) {
    if (filter && filter !== path.split('?')[0]) continue
    for (const id of ['1', '2']) {
      const url = '/api/' + path
      console.log(url, id === '1' ? '管理者' : '普通成员')
      async function request() {
        const start = performance.now()
        const response = await app.inject({ url, cookies: { [sessionCookie]: id } })
        const elapsed = performance.now() - start
        assert.equal(response.statusCode, 200, response.body)
        return Math.round(elapsed)
      }
      explain = true
      await request()
      explain = false
      const times = [await request(), await request(), await request()]
      console.log('请求耗时（毫秒）', times.join(' / '))
      if (times.filter(ms => ms > 300).length >= 2) process.exitCode = 1
    }
  }
} finally {
  await app.close()
  await close()
}
