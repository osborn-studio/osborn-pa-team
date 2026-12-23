#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

services=$(docker compose config --services)
[[ -n "$services" ]]
for service in $services; do
  id=$(docker compose ps -q "$service")
  if [[ -z "$id" || $(docker inspect -f '{{.State.Status}} {{.State.Health.Status}}' "$id") != 'running healthy' ]]; then
    echo "FAIL $service 未就绪" >&2
    exit 1
  fi
  echo "PASS $service"
done

# 经内部网关测试。凭据只在 app 容器内使用，禁止重定向。
docker compose exec -T app node --input-type=module <<'NODE'
import { randomUUID, randomBytes } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { createServerClient } from '@supabase/ssr'

const { SUPABASE_URL: base, SUPABASE_ANON_KEY: anon, SUPABASE_SERVICE_ROLE_KEY: service } = process.env
const origin = 'https://osbornpa.tailb3422a.ts.net'
const check = (ok, step) => { if (!ok) throw new Error(step) }
check(base === 'http://osbornpa:8080' && anon && service, '检查本地 Supabase 配置')
const http = (url, options) => fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(15000) })
const global = { fetch: http }
const options = { global, auth: { persistSession: false, autoRefreshToken: false } }
const admin = createClient(base, service, options)
const users = []
const text = 'smoke-' + randomUUID()

async function result(query, step) {
  const { data, error } = await query
  check(!error, step)
  return data
}

async function testUser() {
  const credentials = { email: 'smoke-' + randomUUID() + '@example.com', password: 'Aa1!' + randomBytes(24).toString('hex') }
  const { user } = await result(admin.auth.admin.createUser({ ...credentials, email_confirm: true }), '创建用户')
  users.push(user.id)
  const jar = new Map()
  const client = createServerClient(base, anon, { global, cookies: {
    getAll: () => Array.from(jar, ([name, value]) => ({ name, value })),
    setAll: entries => entries.forEach(({ name, value }) => jar.set(name, value))
  } })
  const { session } = await result(client.auth.signInWithPassword(credentials), '密码登录')
  check(session?.user.id === user.id, '登录身份不匹配')
  const cookie = Array.from(jar, ([k, v]) => k + '=' + v).join('; ')
  const response = await http(base + '/api/auth/session', { headers: { cookie, origin } })
  check(response.ok && (await response.json()).user_id === user.id, 'Next.js 会话或同源校验失败')
  // 两位都须通过 adminGate，否则 403 无法证明同权限用户间的数据隔离。
  await result(admin.from('profiles').update({ role: 'admin' }).eq('id', user.id).select('id').single(), '临时管理员授权')
  return { cookie, client }
}

async function goals({ cookie }, body) {
  const response = await http(base + '/api/life/goals', {
    method: body ? 'POST' : 'GET', body: JSON.stringify(body),
    headers: { cookie, origin, 'content-type': 'application/json' }
  })
  check(response.status === (body ? 201 : 200), '目标 API HTTP ' + response.status)
  return response.json()
}

try {
  const login = await http(base + '/login')
  check(login.ok && (await login.text()).includes('type="password"'), '登录页')
  const a = await testUser(), b = await testUser()
  const goal = await goals(a, { text, column: 'today' })
  const own = await goals(a), other = await goals(b)
  check(goal.id && own.some(g => g.id === goal.id && g.text === text), '目标读回')
  check(Array.isArray(other) && other.length === 0, '第二位用户的目标列表非空')
  const read = client => result(client.from('goals').select('id').eq('id', goal.id), 'REST 读取目标')
  check((await read(a.client))[0]?.id === goal.id && (await read(b.client)).length === 0, '目标 RLS')
  const { data, error, status } = await createClient(base, anon, options).from('goals').select('id').limit(1)
  // 允许 RLS 返回空集或数据库明确拒绝 SELECT。无效 JWT、网关故障等均应失败。
  const denied = [401, 403].includes(status) && error?.code === '42501' && !data
  check(denied || (!error && Array.isArray(data) && data.length === 0), '匿名 REST 未通过')
} catch (error) {
  console.error('FAIL', error.message)
  process.exitCode = 1
} finally {
  for (const id of users) {
    for (const action of [
      () => admin.from('profiles').update({ role: 'user' }).eq('id', id),
      () => admin.from('goals').delete().eq('user_id', id).eq('title', text),
      () => admin.auth.admin.deleteUser(id)
    ]) {
      try { await result(action(), '清理') }
      catch { console.error('FAIL 请核查测试账户及目标清理', id); process.exitCode = 1 }
    }
  }
}
if (!process.exitCode) console.log('PASS 登录、目标读写、跨用户隔离、匿名 REST、清理')
NODE
