import { readFileSync, renameSync, writeFileSync } from 'node:fs'

const enabled = process.env.JOBS_ENABLED === 'on'
const secret = process.env.CRON_SECRET
const { crons } = JSON.parse(readFileSync('/vercel.json', 'utf8'))
for (const { path, schedule } of crons) {
  if (!/^\/api\/[a-z/-]+(\?[a-z]+=[a-z0-9]+)?$/.test(path) ||
      !/^([0-5]?\d) ([01]?\d|2[0-3]) \* \* (\*|[0-6])$/.test(schedule) || !secret)
    throw Error('Invalid cron configuration')
}
console.log('UTC scheduler', enabled ? 'enabled' : 'disabled')

async function invoke(path) {
  try {
    const res = await fetch('http://app:3000' + path, {
      method: path === '/api/auto-shift' ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + secret },
      redirect: 'error', signal: AbortSignal.timeout(300000),
    })
    await res.arrayBuffer()
    console.log(path, res.status)
  } catch {
    console.error(path, 'request failed')
  }
}

// Record before dispatch. Never replay a possibly committed job on restart.
function tick() {
  writeFileSync('/tmp/tick', '')
  if (!enabled) return
  const now = new Date()
  const minute = now.toISOString().slice(0, 16)
  const jobs = crons.filter(({ schedule }) => {
    const [m, h, , , d] = schedule.split(' ')
    return +m === now.getUTCMinutes() && +h === now.getUTCHours() &&
      (d === '*' || +d === now.getUTCDay())
  })
  if (!jobs.length) return
  try {
    if (readFileSync('/state/last', 'utf8') >= minute) return
  } catch (e) { if (e.code !== 'ENOENT') throw e }
  writeFileSync('/state/next', minute)
  renameSync('/state/next', '/state/last')
  for (const { path } of jobs) void invoke(path)
}
tick()
setInterval(tick, 10000)
