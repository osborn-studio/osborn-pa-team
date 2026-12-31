// Independent entry point. Older images lack this file and cannot inadvertently
// run their normal server when asked to perform a read-only restore check.
import { loadConfig } from './config.js'
import { postgres } from './db/index.js'
import { verifyRestore } from './db/verify-restore.js'

try {
  const config = loadConfig(process.env)
  if (!config.restoredClusterId || !config.crmAppUserId) throw new Error()
  const pool = postgres(config.databaseUrl)
  try {
    await verifyRestore(pool.db, config, new URL('./migrations/', import.meta.url))
  } finally {
    await pool.close()
  }
  process.stdout.write('PASS restore identity, migrations, manager, CRM binding and stored grant decryption\n')
} catch {
  process.stderr.write('STOP restore not verified. No consumers started.\n')
  process.exitCode = 1
}
