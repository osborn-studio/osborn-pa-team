import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { parse } from '../src/args.js'
import { fake, token } from './fake.js'

it('documents both MCP commands and rejects extra arguments', () => {
  const help = parse(['--help']).help
  expect(help).toMatch(/\n +mcp +/)
  expect(help).toContain('mcp config')
  expect(() => parse(['mcp', 'unknown'])).toThrow()
  expect(() => parse(['mcp', 'config', 'extra'])).toThrow()
})

it('uses the running bundle before installation, even with invalid server settings', async () => {
  const { run, home, calls } = await fake()
  const result = await run(['mcp', 'config', '--json'], { OSPA_TOKEN: undefined, OSPA_SERVER: 'invalid' })
  expect(result.code, result.stderr).toBe(0)
  expect(JSON.parse(result.stdout).mcpServers).toEqual({
    'osborn-pa': { command: process.execPath, args: [join(home, 'dist/ospa.mjs'), 'mcp'] },
  })
  expect(calls).toHaveLength(0)
})

it.each(['linux', 'win32'])('quotes both paths for %s in text and JSON', async platform => {
  const { run, home } = await fake()
  const dir = join(home, "O'Brien $test")
  const file = join(dir, '.local/bin/ospa.mjs')
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, '')
  const node = platform === 'win32' ? "C:\\Node JS\\O'Brien\\node.exe" : "/opt/Node JS/O'Brien/node"
  const preload = `Object.defineProperty(process, 'platform', { value: '${platform}' })
    process.execPath = ${JSON.stringify(node)}`
  const env = { HOME: dir, USERPROFILE: dir, NODE_OPTIONS: '--import=data:text/javascript,' + encodeURIComponent(preload) }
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
