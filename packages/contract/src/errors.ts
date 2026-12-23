import { z } from 'zod'
import { Block } from './blocks.js'
import { KeyResult, Objective } from './okr.js'
import { Project } from './projects.js'
import { Goal, Task } from './work.js'

export const ErrorCode = z.enum([
  'invalid', 'unauthorized', 'forbidden', 'not_found', 'conflict', 'key_reused', 'expired', 'rate_limited', 'internal',
])
export const ApiError = z.strictObject({
  error: z.strictObject({
    code: ErrorCode, message: z.string().min(1),
    fields: z.record(z.string(), z.union([z.string(), z.array(z.string())])).optional(),
    current: z.union([Objective, KeyResult, Goal, Task, Project, Block]).optional(),
  }),
}).refine(e => e.error.code !== 'conflict' || e.error.current !== undefined, { path: ['error', 'current'] })

export type ErrorCode = z.infer<typeof ErrorCode>
export type ApiError = z.infer<typeof ApiError>
