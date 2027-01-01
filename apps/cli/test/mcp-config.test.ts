import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { parse } from '../src/args.js'
import { fake, token } from './fake.js'

function nodeOptions(node: string, platform: string = process.platform) {
  const preload = `Object.defineProperty(process, 'platform', { value: '${platform}' })
    process.execPath = ${JSON.stringify(node)}`
  return '--import=data:text/javascript,' + encodeURIComponent(preload)
}

it('documents both MCP commands and rejects extra arguments', () => {
  const help = parse(['--help']).help
  expect(help).toMatch(/\n +mcp +/)
  expect(help).toContain('mcp config')
  expect(() => parse(['mcp', 'unknown'])).toThrow()
  expect(() => parse(['mcp', 'config', 'extra'])).toThrow()
})

it('uses the running bundle before installation, even with invalid server settings', async () => {
  const { run, home, calls } = await fake()
  const node = join(home, 'bin/node')
  const result = await run(['mcp', 'config', '--json'], {
    OSPA_TOKEN: undefined, OSPA_SERVER: 'invalid', NODE_OPTIONS: nodeOptions(node),
  })
  expect(result.code, result.stderr).toBe(0)
  expect(JSON.parse(result.stdout).mcpServers).toEqual({
    'osborn-pa': { command: node, args: [join(home, 'dist/ospa.mjs'), 'mcp'] },
  })
  expect(calls).toHaveLength(0)
})

it.skipIf(process.platform === 'win32').each([
  ['node', '26.15.0', '26.15.0'],
  ['node@22', '22.1.0', '22.1.0'],
  ['node', '26.15.0', null],
  ['node', '26.15.0', '26.16.0'],
] as const)('configures Homebrew %s %s with opt linked to %s', async (formula, version, linked) => {
  const { run, home } = await fake()
  const cellar = join(home, 'Cellar', formula)
  const opt = join(home, 'opt', formula)
  for (const v of new Set([version, linked])) {
    if (!v) continue
    mkdirSync(join(cellar, v, 'bin'), { recursive: true })
    writeFileSync(join(cellar, v, 'bin/node'), '')
  }
  mkdirSync(join(home, 'opt'))
  if (linked) symlinkSync(join(cellar, linked), opt)

  const node = join(cellar, version, 'bin/node')
  const result = await run(['mcp', 'config', '--json'], { NODE_OPTIONS: nodeOptions(node) })
  expect(result.code, result.stderr).toBe(0)
  const { mcpServers, claude, codex } = JSON.parse(result.stdout)
  const command = linked === version ? join(opt, 'bin/node') : node
  expect(mcpServers['osborn-pa'].command).toBe(command)
  expect(claude).toContain(`-- '${command}' `)
  expect(codex).toContain(`-- '${command}' `)
})

it.each(['linux', 'win32'])('quotes both paths for %s in text and JSON', async platform => {
  const { run, home } = await fake()
  const dir = join(home, "O'Brien $test")
  const file = join(dir, '.local/bin/ospa.mjs')
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, '')
  const node = platform === 'win32' ? "C:\\Node JS\\O'Brien\\node.exe" : "/opt/Node JS/O'Brien/node"
  const env = { HOME: dir, USERPROFILE: dir, NODE_OPTIONS: nodeOptions(node, platform) }
  const json = await run(['mcp', 'config', '--json'], env)
  const text = await run(['mcp', 'config'], env)
  for (const result of [json, text]) {
    expect(result.code, result.stderr).toBe(0)
    expect(result.stdout + result.stderr).not.toContain(token)
  }
  const { mcpServers, claude, codex } = JSON.parse(json.stdout)
  expect(mcpServers).toEqual({ 'osborn-pa': { command: node, args: [file, 'mcp'] } })
  expect(text.stdout).toContain(JSON.stringify({ mcpServers }, null, 2))
  const quoted = platform === 'win32' ? "O''Brien" : "O'\\''Brien"
  const args = `-- '${node.replace("O'Brien", quoted)}' '${file.replace("O'Brien", quoted)}' mcp`
  expect(claude).toBe('claude mcp add --transport stdio osborn-pa ' + args)
  expect(codex).toBe('codex mcp add osborn-pa ' + args)
  expect(text.stdout).toContain(claude)
  expect(text.stdout).toContain(codex)
})
