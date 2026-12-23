import { z } from 'zod'
import { Instant, PageQuery, Title, Uuid, listOf } from './common.js'
import { Me } from './members.js'

export const UserCode = z.string().regex(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/)
export const UserCodeParams = z.strictObject({ userCode: UserCode })
export const CliLoginRequest = z.strictObject({ name: Title })
export const CliLoginResponse = z.strictObject({
  deviceCode: z.string().min(1), userCode: UserCode, expiresAt: Instant,
  verifyUrl: z.url({ protocol: /^https?$/ }), interval: z.int().positive(),
}).refine(r => URL.canParse(r.verifyUrl) && r.verifyUrl === new URL(r.verifyUrl).origin + '/?cli=' + r.userCode,
  { path: ['verifyUrl'] })
export const CliLoginInfo = z.strictObject({ name: Title, userCode: UserCode, expiresAt: Instant })
export const CliTokenRequest = z.strictObject({ deviceCode: z.string().min(1) })
export const CliTokenResponse = z.strictObject({
  token: z.string().regex(/^ospa_[A-Za-z0-9_-]{43}$/), expiresAt: Instant, user: Me,
})
export const CliToken = z.strictObject({
  id: Uuid, name: Title, createdAt: Instant, expiresAt: Instant, lastUsedAt: Instant.nullable(),
})
export const CliTokenQuery = PageQuery
export const CliTokenList = listOf(CliToken)

export type UserCode = z.infer<typeof UserCode>
export type UserCodeParams = z.infer<typeof UserCodeParams>
export type CliLoginRequest = z.infer<typeof CliLoginRequest>
export type CliLoginResponse = z.infer<typeof CliLoginResponse>
export type CliLoginInfo = z.infer<typeof CliLoginInfo>
export type CliTokenRequest = z.infer<typeof CliTokenRequest>
export type CliTokenResponse = z.infer<typeof CliTokenResponse>
export type CliToken = z.infer<typeof CliToken>
export type CliTokenQuery = z.infer<typeof CliTokenQuery>
export type CliTokenList = z.infer<typeof CliTokenList>
