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
const proxyRange = z.union([z.cidrv4(), z.cidrv6()]).refine(value => /\/[1-9]\d*$/.test(value))

export class ConfigError extends Error {}

export function loadConfig(env: NodeJS.ProcessEnv) {
  const base = z.object({
    PUBLIC_ORIGIN: z.string().refine(value => {
      if (!URL.canParse(value)) return false
      const url = new URL(value)
      return url.origin === value && (url.protocol === 'https:' ||
        (env.NODE_ENV !== 'production' && url.protocol === 'http:' && url.hostname === 'localhost'))
    }),
    TRUSTED_PROXY: z.union([z.literal(''), z.ipv4(), z.ipv6(), proxyRange]).optional(),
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
  if (!base.success || bad.size) throw new ConfigError(`Invalid configuration keys: ${[...bad].join(', ')}`)
  const { PUBLIC_ORIGIN, TRUSTED_PROXY, DATABASE_URL, TOKEN_KEY, PORT } = base.data
  return {
    publicOrigin: PUBLIC_ORIGIN, trustedProxy: TRUSTED_PROXY || undefined,
    databaseUrl: DATABASE_URL, tokenKey: TOKEN_KEY, port: PORT, orgs,
  }
}

export type Config = ReturnType<typeof loadConfig> & { webDist?: string }
