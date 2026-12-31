import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync,
  renameSync, rmSync, writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join, relative } from 'node:path'
import skill from '../skill/SKILL.md'
import { CliError } from './common.js'

const home = homedir()
const binDir = join(home, '.local', 'bin')
const shim = '#!/bin/sh\nexec node "$(dirname "$0")/ospa.mjs" "$@"\n'
const tools = {
  '.agents': '通用（Codex、Gemini、Kimi Code、ZCode、DeepSeek Harness）',
  '.claude': 'Claude Code',
  '.workbuddy': 'WorkBuddy',
  '.gemini/antigravity-cli': 'Antigravity CLI',
  '.gemini/config': 'Antigravity',
  '.minimax': 'MiniMax Code',
}

function replace(file: string, data: Buffer | string, executable = false) {
  const temp = file + '.' + randomUUID()
  try {
    writeFileSync(temp, data, { flag: 'wx' })
    if (executable) chmodSync(temp, 0o755)
    renameSync(temp, file)
  } finally {
    rmSync(temp, { force: true })
  }
}

function canReplaceLauncher(file: string) {
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return true
  if (!stat.isFile()) return false
  const text = readFileSync(file, 'utf8')
  // Older installs put the entire Node bundle at this path.
  return text === shim || (text.startsWith('#!/usr/bin/env node\n') &&
    text.includes('ospa goal add') && text.includes('OSPA_TOKEN') && text.includes('.config/ospa/config.json'))
}

function installCli() {
  const launcher = join(binDir, 'ospa')
  const bundle = join(binDir, 'ospa.mjs')
  try {
    if (!canReplaceLauncher(launcher)) throw new CliError(`${launcher} 已被其他程序占用，未做任何更改。请先将它移走再安装。`)
    mkdirSync(binDir, { recursive: true })
    if (!existsSync(bundle) || realpathSync(bundle) !== import.meta.filename) {
      replace(bundle, readFileSync(import.meta.filename))
    }
    replace(launcher, shim, true)
    if (process.platform === 'win32') replace(launcher + '.cmd', '@node "%~dp0ospa.mjs" %*\r\n')
  } catch (error) {
    if (error instanceof CliError) throw error
    throw new CliError(`无法安装 ospa，请检查 ${binDir} 的读写权限。`)
  }
}

function ownsSkill(text: string) {
  const [before, header, body] = text.split(/^---[ \t]*\r?$/m, 3)
  if (before?.trim() || !header || body === undefined) return false
  return /^name:[ \t]*(['"]?)osborn-pa-team\1(?:[ \t]+#.*)?[ \t]*$/m.test(header)
}

function installSkills() {
  const skills: string[] = []
  const warnings: string[] = []
  for (const [folder, name] of Object.entries(tools)) {
    const root = join(home, folder)
    if (folder !== '.agents' && !existsSync(root)) continue
    // Respect existing shared and CLI-specific Antigravity skill directories.
    if (folder.startsWith('.gemini/') && !existsSync(join(root, 'skills'))) continue
    const dir = join(root, 'skills', 'osborn-pa-team')
    const file = join(dir, 'SKILL.md')
    try {
      mkdirSync(dir, { recursive: true })
      const existing = lstatSync(file, { throwIfNoEntry: false })
      if (existing && (!existing.isFile() || !ownsSkill(readFileSync(file, 'utf8')))) {
        warnings.push(`${name} 的使用说明名称不符，已保留 ${file}`)
        continue
      }
      replace(file, skill)
      skills.push(name)
    } catch {
      warnings.push(`${name} 的使用说明未安装，无法写入 ${file}`)
    }
  }
  return { skills, warnings }
}

const windowsPath = String.raw`
$ErrorActionPreference = 'Stop'
$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
$raw = $key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
$entries = $raw -split ';' | ForEach-Object {
  [Environment]::ExpandEnvironmentVariables($_.Trim().Trim([char]34)).Replace('/', '\').TrimEnd('\')
}
if ($entries -contains $env:OSPA_BIN) { return 'present' }
if ($raw -and !$raw.EndsWith(';')) { $raw += ';' }
$key.SetValue('Path', $raw + $env:OSPA_BIN, [Microsoft.Win32.RegistryValueKind]::ExpandString)
$key.Close()
# Broadcast the change without expanding the existing user Path.
$dummy = 'OSPA_' + [guid]::NewGuid()
[Environment]::SetEnvironmentVariable($dummy, '1', 'User')
[Environment]::SetEnvironmentVariable($dummy, $null, 'User')
`

function bashProfile() {
  if (process.platform !== 'darwin') return '.bashrc'
  if (!existsSync(join(home, '.bash_profile')) && existsSync(join(home, '.profile'))) return '.profile'
  return '.bash_profile'
}

function updatePath() {
  const manual = `请手动将 ${binDir} 加入 PATH`
  try {
    if (process.platform === 'win32') {
      const result = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', windowsPath], {
        env: { ...process.env, OSPA_BIN: binDir }, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8',
      })
      return result.trim() === 'present' ? '用户 PATH 已包含安装目录' : '已将安装目录加入用户 PATH'
    }
    const shell = process.env.SHELL ?? ''
    const profile = shell.endsWith('zsh') ? '.zshrc' : shell.endsWith('bash') ? bashProfile() : undefined
    if (!profile) return manual
    const file = join(home, profile)
    const text = existsSync(file) ? readFileSync(file, 'utf8') : ''
    if (text.includes('.local/bin')) return `~/${profile} 已有 .local/bin，未修改 PATH`
    const newline = text && !text.endsWith('\n') ? '\n' : ''
    appendFileSync(file, newline + 'export PATH="$HOME/.local/bin:$PATH"\n')
    return `已在 ~/${profile} 中将安装目录加入 PATH`
  } catch {
    return manual
  }
}

export function install(signedIn: boolean) {
  const version = process.versions.node
  if (Number(version.split('.')[0]) < 22) {
    throw new CliError(`需要 Node.js 22 以上，当前是 ${version}。请安装新版后再运行一次。`)
  }
  installCli()
  const onPath = process.env.PATH?.split(delimiter).some(dir => dir && relative(dir, binDir) === '')
  const path = onPath ? 'PATH 已包含安装目录' : updatePath()
  const login = '运行 ospa login --server URL（将 URL 换成管理员确认的团队版 HTTPS 地址），用本人飞书账号确认设备'
  const nextStep = [!onPath && '重新打开终端', signedIn ? '已有登录配置，迁移后请重新' + login : login]
    .filter(Boolean).join('，')
  return { binDir, ...installSkills(), path, nextStep }
}

export type InstallResult = ReturnType<typeof install>
