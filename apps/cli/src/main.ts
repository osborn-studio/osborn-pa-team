#!/usr/bin/env node
import { parse } from './args.js'
import { run } from './commands.js'
import { CliError } from './common.js'
import { mcp } from './mcp.js'
import { format } from './output.js'

const secrets = new Set<string>()
function protect(secret: string) {
  if (secret) secrets.add(secret)
}
protect(process.env.OSPA_PERSONAL_TOKEN?.trim() ?? '')
protect(process.env.OSPA_TOKEN ?? '')
function redact(text: string) {
  for (const secret of secrets) text = text.replaceAll(secret, '（已隐藏）')
  return text
}
function jsonLine(data: unknown) {
  return JSON.stringify(data ?? null, (key, value: unknown) => {
    if (redact(key) !== key) return undefined
    return typeof value === 'string' ? redact(value) : value
  })
}
const log = (line: string) => console.error(redact(line).replace(/\p{Cc}/gu, c => c === '\n' ? c : ' '))
let json = false
try {
  const args = parse(process.argv.slice(2))
  json = args.json
  if (args.help !== undefined) {
    if (json) console.log(jsonLine({ help: args.help }))
    else console.log(redact(args.help))
  } else if (args.command === 'mcp') {
    await mcp(protect, jsonLine)
  } else {
    const data = await run(args, log, protect)
    if (json) console.log(jsonLine(data))
    else console.log(redact(format(args.command, data)))
  }
} catch (error) {
  if (error instanceof CliError) {
    if (json && error.api) console.log(jsonLine(error.api))
    log(error.message)
    process.exitCode = error.code
  } else {
    log('操作失败，请检查配置和服务器连接')
    process.exitCode = 1
  }
}
