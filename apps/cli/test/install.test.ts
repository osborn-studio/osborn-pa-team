import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { parse } from '../src/args.js'
import { fake, metadata, token } from './fake.js'

const windows = process.platform === 'win32'
const skill = readFileSync('skill/SKILL.md', 'utf8')
const skillFile = 'skills/osborn-pa-team/SKILL.md'
const universal = '通用（Codex、Gemini、Kimi Code、ZCode、DeepSeek Harness）'
const shim = '#!/bin/sh\nexec node "$(dirname "$0")/ospa.mjs" "$@"\n'

async function fixture(preload = '') {
  const f = await fake()
  const bin = join(f.home, '.local/bin')
  // Keep the test bin on PATH on Windows so local tests never need the user registry.
  const env = { HOME: f.home, USERPROFILE: f.home, OSPA_TOKEN: undefined, SHELL: '/bin/zsh',
    NODE_OPTIONS: preload ? '--import=data:text/javascript,' + encodeURIComponent(preload) : undefined,
    PATH: [bin, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter) }
  return { ...f, bin, env, install: (...args: string[]) => f.run(['install', ...args], env) }
}

it('rejects Node.js below 22 before changing anything', async () => {
  const { home, install } = await fixture("Object.defineProperty(process.versions, 'node', { value: '21.7.3' })")
  const before = readdirSync(home)
  const result = await install()
  expect(result.code).toBe(1)
  expect(result.stderr.trim()).toBe('需要 Node.js 22 以上，当前是 21.7.3。请安装新版后再运行一次。')
  expect(readdirSync(home)).toEqual(before)
})

it('installs a standalone bundle, working shim and only the detected tools without signing in', async () => {
  const { home, bin, env, install, calls } = await fixture()
  mkdirSync(join(home, '.claude'))
  const result = await install()
  expect(result.code, result.stderr).toBe(0)
  expect(calls).toHaveLength(0)
  for (const text of [bin, universal, 'Claude Code', '运行 ospa login']) expect(result.stdout).toContain(text)
  expect(result.stdout).not.toMatch(/重新打开终端|WorkBuddy|MiniMax Code/)
  expect(readFileSync(join(bin, 'ospa.mjs'), 'utf8')).toBe(readFileSync('dist/ospa.mjs', 'utf8'))
  for (const tool of ['.agents', '.claude']) expect(readFileSync(join(home, tool, skillFile), 'utf8')).toBe(skill)
  for (const tool of ['.workbuddy', '.minimax']) expect(existsSync(join(home, tool))).toBe(false)
  expect(existsSync(join(home, '.zshrc'))).toBe(false)
  expect(readFileSync(join(bin, 'ospa'), 'utf8')).toBe(shim)
  if (windows) {
    expect(readFileSync(join(bin, 'ospa.cmd'), 'utf8')).toBe('@node "%~dp0ospa.mjs" %*\r\n')
  } else {
    expect(statSync(join(bin, 'ospa')).mode & 0o777).toBe(0o755)
    const help = spawnSync(join(bin, 'ospa'), ['--help'], { env, encoding: 'utf8' })
    expect(help.status, help.stderr).toBe(0)
    expect(help.stdout).toContain('安装或更新 ospa，并给本机的 AI 工具装上使用说明')
  }
})

it('upgrades a single-file installation and can rerun from the installed copy', async () => {
  const { bin, home, env, install } = await fixture()
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'ospa'), readFileSync('dist/ospa.mjs', 'utf8') + '\n// prior version\n')
  expect((await install()).code).toBe(0)
  expect(readFileSync(join(bin, 'ospa'), 'utf8')).toBe(shim)
  const entry = join(bin, 'ospa.mjs')
  writeFileSync(entry, '// older bundle')
  expect((await install()).code).toBe(0)
  expect(readFileSync(entry, 'utf8')).toBe(readFileSync('dist/ospa.mjs', 'utf8'))
  const inode = statSync(entry).ino
  const file = join(home, '.agents', skillFile)
  writeFileSync(file, '---\nname: osborn-pa-team\n---\noutdated')
  const update = spawnSync(process.execPath, [entry, 'install'], { env, encoding: 'utf8' })
  expect(update.status, update.stderr).toBe(0)
  expect(statSync(entry).ino).toBe(inode)
  expect(readFileSync(file, 'utf8')).toBe(skill)
})

it('can install offline even with invalid server settings and an unreadable login', async () => {
  const { run, env, config, calls } = await fixture()
  mkdirSync(dirname(config), { recursive: true })
  writeFileSync(config, 'invalid-private-config')
  const result = await run(['install', '--json'], { ...env, OSPA_SERVER: 'invalid' })
  expect(result.code, result.stderr).toBe(0)
  expect(JSON.parse(result.stdout).nextStep).toContain('运行 ospa login --server URL')
  expect(JSON.parse(result.stdout).nextStep).toContain('本人飞书账号')
  expect(result.stdout + result.stderr).not.toContain('invalid-private-config')
  expect(readFileSync(config, 'utf8')).toBe('invalid-private-config')
  expect(calls).toHaveLength(0)
})

it('leaves all files alone when another program owns ospa', async () => {
  const { bin, home, env, install } = await fixture()
  mkdirSync(bin, { recursive: true })
  const foreign = '#!/usr/bin/env node\nconsole.log("another ospa")\n'
  writeFileSync(join(bin, 'ospa'), foreign)
  if (!windows) env.PATH = '/usr/bin'
  const result = await install()
  expect(result.code).toBe(1)
  expect(result.stderr).toMatch(/ospa/)
  expect(result.stderr).toMatch(/\p{Script=Han}/u)
  expect(readFileSync(join(bin, 'ospa'), 'utf8')).toBe(foreign)
  expect(readdirSync(bin)).toEqual(['ospa'])
  expect(existsSync(join(home, '.zshrc'))).toBe(false)
  expect(existsSync(join(home, '.agents'))).toBe(false)
})

it.skipIf(windows).each([
  ['zsh', 'darwin', '.zshrc'],
  ['bash', 'linux', '.bashrc'],
  ['bash', 'darwin', '.bash_profile'],
  ['bash', 'darwin', '.profile'],
])('appends PATH once for %s on %s to an unterminated %s', async (shell, platform, file) => {
  const { home, env, install } = await fixture(`Object.defineProperty(process, 'platform', { value: '${platform}' })`)
  env.SHELL = '/bin/' + shell
  env.PATH = '/usr/bin:/bin'
  const profile = join(home, file)
  if (file === '.bash_profile') writeFileSync(join(home, '.profile'), '# fallback')
  writeFileSync(profile, '# keep')
  const first = await install()
  expect(first.code, first.stderr).toBe(0)
  expect(first.stdout).toContain('重新打开终端，运行 ospa login')
  expect((await install()).code).toBe(0)
  expect(readFileSync(profile, 'utf8')).toBe('# keep\nexport PATH="$HOME/.local/bin:$PATH"\n')
  if (file === '.profile') expect(existsSync(join(home, '.bash_profile'))).toBe(false)
})

it.skipIf(windows)('respects custom PATH setup and gives manual instructions for other shells', async () => {
  const { home, bin, env, install } = await fixture()
  env.PATH = '/usr/bin:/bin'
  const profile = join(home, '.zshrc')
  const custom = 'path+=("$HOME/.local/bin")'
  writeFileSync(profile, custom)
  expect((await install()).code).toBe(0)
  expect(readFileSync(profile, 'utf8')).toBe(custom)
  env.SHELL = '/bin/fish'
  const result = await install('--json')
  expect(result.code, result.stderr).toBe(0)
  expect(JSON.parse(result.stdout).path).toContain(bin)
  expect(existsSync(join(home, '.bashrc'))).toBe(false)
})

it('reports foreign and blocked Skills but updates a linked Skill folder', async () => {
  const { home, bin, config, origin, install, calls } = await fixture()
  const foreign = join(home, '.agents', skillFile)
  const original = '---\nname: another\n---\nname: osborn-pa-team\n'
  mkdirSync(dirname(foreign), { recursive: true })
  writeFileSync(foreign, original)
  mkdirSync(join(home, '.workbuddy'))
  writeFileSync(join(home, '.workbuddy/skills'), 'blocked')
  const linked = dirname(join(home, '.minimax', skillFile))
  const target = join(home, 'shared')
  mkdirSync(dirname(linked), { recursive: true })
  mkdirSync(target)
  symlinkSync(target, linked, windows ? 'junction' : 'dir')
  mkdirSync(dirname(config), { recursive: true })
  writeFileSync(config, JSON.stringify({ server: origin, token }))
  const result = await install('--json')
  expect(result.code, result.stderr).toBe(0)
  expect(calls).toHaveLength(0)
  expect(result.stdout + result.stderr).not.toContain(token)
  expect(result.stdout + result.stderr).not.toContain(origin)
  const data = JSON.parse(result.stdout)
  expect(data).toMatchObject({ binDir: bin, skills: ['MiniMax Code'], path: expect.any(String),
    nextStep: expect.stringContaining('迁移后请重新运行 ospa login --server URL') })
  expect(data.warnings).toEqual(expect.arrayContaining([expect.stringContaining(universal), expect.stringContaining('WorkBuddy')]))
  expect(readFileSync(foreign, 'utf8')).toBe(original)
  expect(lstatSync(linked).isSymbolicLink()).toBe(true)
  expect(readFileSync(join(target, 'SKILL.md'), 'utf8')).toBe(skill)
})

it('installs the same team Skill in detected WorkBuddy and Antigravity profiles without login', async () => {
  const { home, install, calls, config } = await fixture()
  const cli = '.gemini/antigravity-cli'
  const shared = '.gemini/config'
  mkdirSync(join(home, '.workbuddy'))
  mkdirSync(join(home, cli, 'skills'), { recursive: true })
  mkdirSync(join(home, shared))
  const first = await install('--json')
  expect(first.code, first.stderr).toBe(0)
  expect(JSON.parse(first.stdout).skills).toEqual([universal, 'WorkBuddy', 'Antigravity CLI'])
  expect(existsSync(join(home, shared, 'skills'))).toBe(false)
  mkdirSync(join(home, shared, 'skills'))
  const next = await install('--json')
  expect(next.code, next.stderr).toBe(0)
  expect(JSON.parse(next.stdout).skills).toEqual([universal, 'WorkBuddy', 'Antigravity CLI', 'Antigravity'])
  for (const folder of ['.agents', '.workbuddy', cli, shared]) {
    expect(readFileSync(join(home, folder, skillFile), 'utf8')).toBe(skill)
  }
  expect(skill).toContain('ospa me --json')
  expect(skill).not.toContain('Tailscale')
  expect(existsSync(config)).toBe(false)
  expect(calls).toHaveLength(0)
})

it('rejects install arguments and unrelated options', () => {
  expect(() => parse(['install', 'extra'])).toThrow()
  expect(() => parse(['install', '--server', 'https://example.com'])).toThrow()
  expect(parse(['install', '--help']).help).toContain('安装或更新 ospa')
})

it('accepts every full ospa command in the Skill tables', () => {
  const examples = skill.split('\n').filter(row => row.startsWith('|'))
    .flatMap(row => row.split(/(?<=`)，(?=`)/))
    .flatMap(entry => Array.from(entry.matchAll(/`ospa ([^`]+)`/g), match => match[1]!))
  expect(examples).toEqual(expect.arrayContaining(['me', 'sync']))
  for (const example of examples) {
    const command = example.replaceAll('<编号>', metadata.id)
    const args = Array.from(command.matchAll(/"([^"]*)"|(\S+)/g), match => match[1] ?? match[2]!)
    expect(() => parse(args), example).not.toThrow()
  }
})
