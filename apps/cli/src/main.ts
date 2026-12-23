#!/usr/bin/env node
import { parse } from './args.js'
import { run } from './commands.js'
import { CliError } from './common.js'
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
function printJson(data: unknown) {
  console.log(JSON.stringify(data ?? null, (key, value: unknown) => {
    if (redact(key) !== key) return undefined
    return typeof value === 'string' ? redact(value) : value
  }))
}
const log = (line: string) => console.error(redact(line).replace(/\p{Cc}/gu, c => c === '\n' ? c : ' '))
let json = false
try {
  const args = parse(process.argv.slice(2))
  json = args.json
  if (args.help !== undefined) {
    if (json) printJson({ help: args.help })
    else console.log(redact(args.help))
  } else {
    const data = await run(args, log, protect)
    if (json) printJson(data)
    else console.log(redact(format(args.command, data)))
  }
} catch (error) {
  if (error instanceof CliError) {
    if (json && error.api) printJson(error.api)
    log(error.message)
    process.exitCode = error.code
  } else {
    log('操作失败，请检查配置和服务器连接')
    process.exitCode = 1
  }
}
