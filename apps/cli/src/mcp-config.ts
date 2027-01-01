import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

function quote(path: string) {
  const apostrophe = process.platform === 'win32' ? "''" : "'\\''"
  return "'" + path.replaceAll("'", apostrophe) + "'"
}

function nodeCommand() {
  const node = process.execPath
  const opt = node.replace(/\/Cellar\/(node(?:@\d+)?)\/\d[^/]*\/bin\/node$/, '/opt/$1/bin/node')
  if (opt === node) return node
  try {
    return realpathSync(opt) === realpathSync(node) ? opt : node
  } catch {
    return node
  }
}

export function mcpConfig() {
  const installed = join(homedir(), '.local', 'bin', 'ospa.mjs')
  const file = existsSync(installed) ? installed : resolve(process.argv[1]!)
  const command = nodeCommand()
  const launch = `osborn-pa -- ${quote(command)} ${quote(file)} mcp`
  return {
    mcpServers: { 'osborn-pa': { command, args: [file, 'mcp'] } },
    claude: 'claude mcp add --transport stdio ' + launch,
    codex: 'codex mcp add ' + launch,
  }
}

export type McpConfig = ReturnType<typeof mcpConfig>

export function formatMcpConfig({ mcpServers, claude, codex }: McpConfig) {
  return [JSON.stringify({ mcpServers }, null, 2), 'Claude Code\n' + claude, 'Codex\n' + codex].join('\n\n')
}
