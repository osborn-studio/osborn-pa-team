import { buildApp } from './app.js'
import { startSync } from './calendar-sync.js'
import { ConfigError, loadConfig } from './config.js'
import { postgres } from './db/index.js'
import { migrate } from './db/migrate.js'
import { verifyRestore } from './db/verify-restore.js'
import { startEvents } from './feishu/events.js'
import { errorFields, log } from './log.js'

let stage: 'config' | 'database' | 'migrate' | 'listen' = 'config'

try {
  const config = loadConfig(process.env)
  stage = 'database'
  const { db, close } = postgres(config.databaseUrl)
  const now = () => new Date()
  try {
    stage = 'migrate'
    const directory = import.meta.filename.endsWith('.ts') ? '../migrations/' : './migrations/'
    const migrations = new URL(directory, import.meta.url)
    if (config.restoredClusterId) await verifyRestore(db, config, migrations)
    else await migrate(db, migrations)
    stage = 'listen'
    const events = startEvents(config.orgs.values(), db, now)
    try {
      const deps = { config, db, fetch, now, log }
      const app = buildApp(deps)
      const shutdown = new Promise<void>(resolve => {
        process.once('SIGTERM', () => resolve())
        process.once('SIGINT', () => resolve())
      })
      try {
        await app.listen({ host: '0.0.0.0', port: config.port })
        const sync = startSync(deps)
        try {
          await shutdown
        } finally {
          await sync.close()
        }
      } finally {
        await app.close()
      }
    } finally {
      await events.close()
    }
  } finally {
    await close()
  }
} catch (error) {
  process.exitCode = 1
  log('server.failed', { stage, ...errorFields(error) })
  if (error instanceof ConfigError) process.stderr.write(error.message + '\n')
}
