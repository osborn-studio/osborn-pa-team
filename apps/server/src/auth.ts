import { timingSafeEqual } from 'node:crypto'
import type { FastifyInstance, FastifyReply } from 'fastify'
import type { Deps } from './app.js'
import type { Org } from './config.js'
import { authorizeUrl, exchangeCode, getUserInfo } from './feishu/oauth.js'
import {
  createSession, currentUser, flags, hash, loginCookie, randomToken, sessionCookie, sessionSeconds,
} from './session.js'
import { FeishuError } from './feishu/http.js'
import type { AuthStage } from './log.js'
import { saveTokens } from './tokens.js'

const callback = '/auth/feishu/callback'
const failed = '/?login=failed'
const attemptSeconds = 600

interface Attempt {
  org: string
  purpose: 'login' | 'calendar'
  code_verifier: string
  user_id: string | null
}

export function authPage(reply: FastifyReply, title: string, message: string, link?: string) {
  reply.type('text/html; charset=utf-8')
  return `<!doctype html><html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark"><title>${title}</title>
</head><body><p>${message}</p>${link ? `<a href="/">${link}</a>` : ''}</body></html>`
}

function forbidden(reply: FastifyReply, message: string) {
  return authPage(reply.code(403), '授权失败', message)
}

export function authRoutes(app: FastifyInstance, deps: Deps) {
  const { config, db, now, fetch } = deps
  const calendarScopes = ['offline_access', 'calendar:calendar']
  if (config.primaryScope) calendarScopes.push(config.primaryScope)
  const redirectUri = config.publicOrigin + callback

  async function start(reply: FastifyReply, org: Org, userId?: string) {
    const state = randomToken()
    const verifier = randomToken()
    const started = now()
    await db.query(`WITH expired AS (DELETE FROM login_attempts WHERE expires_at <= $7)
      INSERT INTO login_attempts (state_hash, org, purpose, code_verifier, user_id, expires_at)
      VALUES ($1, $2, $3, $4, $5, $6)`, [hash(state), org.slug, userId ? 'calendar' : 'login',
      verifier, userId ?? null, new Date(started.getTime() + attemptSeconds * 1000), started])
    reply.setCookie(loginCookie, state, { ...flags, maxAge: attemptSeconds })
    return reply.redirect(authorizeUrl({
      appId: org.appId, redirectUri, state, codeChallenge: hash(verifier).toString('base64url'),
      scopes: userId ? calendarScopes : [],
    }))
  }

  app.get<{ Querystring: { org?: string | string[] } }>('/auth/feishu/start', async (req, reply) => {
    const { org: slug } = req.query
    let org: Org | undefined
    if (typeof slug === 'string') org = config.orgs.get(slug)
    else if (slug === undefined && config.orgs.size === 1) org = config.orgs.values().next().value
    if (!org) {
      const message = slug === undefined ? '请从飞书工作台打开 Osborn PA 团队版。'
        : '这家公司还没有开通 Osborn PA 团队版，请联系管理员开通。'
      return authPage(reply.code(404), '无法登录', message)
    }
    return start(reply, org)
  })

  app.get('/auth/feishu/calendar', async (req, reply) => {
    const user = await currentUser(deps, req)
    if (!user) return authPage(reply.code(401), '登录已过期', '登录已过期，请重新登录。', '重新登录')
    return start(reply, user.org, user.id)
  })

  app.get<{ Querystring: Record<string, unknown> }>(callback, async (req, reply) => {
    const { state, code, error } = req.query
    let purpose: Attempt['purpose'] = 'login'
    let slug: string | undefined
    let stage: AuthStage = 'attempt'
    function failure(at: AuthStage, cause?: unknown) {
      const feishu = cause instanceof FeishuError ? cause : undefined
      deps.log(`${purpose}.failed`, { org: slug, stage: at, feishuCode: feishu?.code, feishuError: feishu?.error })
    }
    const cookie = req.cookies[loginCookie]
    if (typeof state !== 'string' || !cookie || !timingSafeEqual(hash(state), hash(cookie))) {
      failure('state')
      return reply.redirect(failed)
    }
    reply.clearCookie(loginCookie, flags)
    try {
      const { rows: [attempt] } = await db.query<Attempt>(`
        DELETE FROM login_attempts WHERE state_hash = $1 AND expires_at > $2
        RETURNING org, purpose, code_verifier, user_id`, [hash(state), now()])
      const org = attempt && config.orgs.get(attempt.org)
      if (attempt) purpose = attempt.purpose
      slug = org?.slug
      if (attempt && error === 'access_denied') {
        failure('cancelled')
        return reply.redirect('/?login=cancelled')
      }
      if (!attempt || !org || error !== undefined || typeof code !== 'string' || !code) {
        failure(org ? 'oauth_error' : 'attempt')
        return reply.redirect(failed)
      }

      if (attempt.purpose === 'calendar' && !req.cookies[sessionCookie]) {
        failure('person')
        return forbidden(reply, '请重新登录后再授权日历。')
      }
      stage = 'exchange'
      const tokens = await exchangeCode({
        appId: org.appId, appSecret: org.appSecret, code, redirectUri, codeVerifier: attempt.code_verifier,
      }, fetch)
      stage = 'profile'
      const profile = await getUserInfo(tokens.access_token, fetch)
      if (profile.tenant_key !== org.tenantKey) {
        failure('tenant')
        return forbidden(reply, '该飞书账号不属于此企业。')
      }
      if (attempt.purpose === 'calendar') {
        stage = 'person'
        const user = await currentUser(deps, req)
        if (!user || user.org.slug !== org.slug || user.id !== attempt.user_id || user.open_id !== profile.open_id) {
          failure('person')
          return forbidden(reply, '请使用当前登录的飞书账号授权日历。')
        }
        stage = 'save'
        await saveTokens(deps, user.id, tokens, org.slug)
      } else {
        stage = 'save'
        const token = await createSession(db, org.slug, profile, now(), config.existingMembersOnly)
        reply.setCookie(sessionCookie, token, { ...flags, maxAge: sessionSeconds })
      }
      deps.log(`${purpose}.ok`, { org: slug })
      return reply.redirect('/')
    } catch (cause) {
      failure(stage, cause)
      return reply.redirect(failed)
    }
  })

  app.post('/auth/logout', async (req, reply) => {
    const token = req.cookies[sessionCookie]
    if (token) await db.query('DELETE FROM sessions WHERE token_hash = $1', [hash(token)])
    return reply.clearCookie(sessionCookie, flags).code(204).send()
  })
}
