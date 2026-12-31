import { z } from 'zod'

export interface Org {
  slug: string
  name: string
  appId: string
  appSecret: string
  tenantKey: string
}

const required = z.string().trim().min(1)
const orgSlug = z.string().regex(/^[a-z][a-z0-9_-]*$/)

export class ConfigError extends Error {}

export function loadConfig(env: NodeJS.ProcessEnv) {
  const base = z.object({
    EXISTING_MEMBERS_ONLY: z.enum(['true', 'false']).optional(),
    RESTORED_CLUSTER_ID: z.string().regex(/^[1-9][0-9]{0,19}$/).optional(),
    CRM_APP_USER_ID: z.uuid().optional(),
    // Separately approved read scope for the primary calendar. Never requested at sign-in.
    FEISHU_PRIMARY_SCOPE: z.enum(['calendar:calendar:read', 'calendar:calendar:readonly']).optional(),
    PUBLIC_ORIGIN: z.string().refine(value => {
      if (!URL.canParse(value)) return false
      const url = new URL(value)
      return url.origin === value && (url.protocol === 'https:' ||
        (env.NODE_ENV !== 'production' && url.protocol === 'http:' && url.hostname === 'localhost'))
    }),
    // Historical calendar markers only. Never an alternate browser or OAuth origin.
    LEGACY_PUBLIC_ORIGIN: z.string().refine(value => {
      if (!URL.canParse(value)) return false
      const url = new URL(value)
      return url.protocol === 'https:' && url.origin === value
    }).optional(),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }).refine(s => URL.canParse(s) && !!new URL(s).hostname),
    TOKEN_KEY: z.base64().transform(value => Buffer.from(value, 'base64')).refine(key => key.length === 32),
    PORT: z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(1).max(65535)).default(3000),
  }).safeParse(env)
  const bad = new Set(base.error?.issues.map(issue => String(issue.path[0])))
  const orgs = new Map<string, Org>()
  for (const part of (env.ORGS ?? '').split(',')) {
    const slug = part.trim()
    if (!orgSlug.safeParse(slug).success || orgs.has(slug)) {
      bad.add('ORGS')
      continue
    }
    const prefix = `ORG_${slug.toUpperCase()}_`
    function read(field: string) {
      const key = prefix + field
      const result = required.safeParse(env[key])
      if (!result.success) bad.add(key)
      return result.data ?? ''
    }
    orgs.set(slug, {
      slug, name: read('NAME'), appId: read('APP_ID'),
      appSecret: read('APP_SECRET'), tenantKey: read('TENANT_KEY'),
    })
  }
  if (env.RESTORED_CLUSTER_ID && !env.CRM_APP_USER_ID) bad.add('CRM_APP_USER_ID')
  if (env.RESTORED_CLUSTER_ID && (env.EXISTING_MEMBERS_ONLY !== 'true' || orgs.size !== 1)) {
    bad.add('EXISTING_MEMBERS_ONLY')
    bad.add('ORGS')
  }
  if (!base.success || bad.size) throw new ConfigError(`Invalid configuration keys: ${[...bad].join(', ')}`)
  const { PUBLIC_ORIGIN, DATABASE_URL, TOKEN_KEY, PORT } = base.data
  return {
    existingMembersOnly: base.data.EXISTING_MEMBERS_ONLY === 'true',
    restoredClusterId: base.data.RESTORED_CLUSTER_ID,
    crmAppUserId: base.data.CRM_APP_USER_ID,
    primaryScope: base.data.FEISHU_PRIMARY_SCOPE,
    publicOrigin: PUBLIC_ORIGIN, legacyPublicOrigin: base.data.LEGACY_PUBLIC_ORIGIN,
    databaseUrl: DATABASE_URL, tokenKey: TOKEN_KEY, port: PORT, orgs,
  }
}

export type Config = ReturnType<typeof loadConfig> & { webDist?: string }
