import { readFileSync } from 'node:fs'
import { ApiError, Change, NoContent, WriteHeaders, appRoutes, endpoints, type Endpoints } from '@ospa/contract'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'

declare const OSPA_GUIDE: string
const guideTemplate = typeof OSPA_GUIDE === 'undefined' ? readFileSync(new URL('./guide.md', import.meta.url), 'utf8') : OSPA_GUIDE

function schema(type: z.ZodType, io: 'input' | 'output' = 'output') {
  const { $schema, $defs, ...json } = z.toJSONSchema(type, {
    io,
    override({ zodSchema, jsonSchema }) {
      // An empty schema accepts any JSON, without z.json() references to a standalone document's $defs.
      if (zodSchema === Change.shape.old || zodSchema === Change.shape.new) delete jsonSchema.$ref
    },
  })
  return json
}

function parameters(type: z.ZodType, location: 'query' | 'path' | 'header') {
  const { properties, required } = schema(type)
  return Object.entries(properties ?? {}).map(([key, schema]) => ({
    name: key === 'idempotency-key' ? 'Idempotency-Key' : key,
    in: location, required: required?.includes(key) ?? false, schema,
  }))
}

const content = (schema: object) => ({ 'application/json': { schema } })

function access(route: keyof Endpoints) {
  if (appRoutes.read.includes(route)) return '对接应用可读取。'
  if (appRoutes.write.includes(route)) return '对接应用需有读写权限。'
  return '仅限个人使用。'
}

function openapi() {
  const paths: Record<string, Record<string, unknown>> = {}
  const optionalHeaders = parameters(WriteHeaders.partial(), 'header')
  for (const [route, spec] of Object.entries(endpoints)) {
    const [method, url] = route.split(' ') as [string, string]
    if (/^\/api\/(cli|import|apps)\b/.test(url)) continue
    const path = url.replace(/:(\w+)/g, '{$1}')
    const status = spec.response === NoContent ? 204 : method === 'POST' ? 201 : 200
    const operations = paths[path] ??= {}
    operations[method.toLowerCase()] = {
      description: access(route as keyof Endpoints),
      parameters: [
        ...('params' in spec ? parameters(spec.params, 'path') : []),
        ...('query' in spec ? parameters(spec.query, 'query') : []),
        ...('headers' in spec ? parameters(spec.headers, 'header')
          : method === 'PATCH' || method === 'DELETE' ? optionalHeaders : []),
      ],
      requestBody: 'body' in spec ? { required: true, content: content(schema(spec.body, 'input')) } : undefined,
      responses: {
        [status]: {
          description: '成功',
          content: status === 204 ? undefined : content(schema(spec.response)),
        },
        default: { description: '请求失败', content: content({ $ref: '#/components/schemas/ApiError' }) },
      },
    }
  }
  return {
    openapi: '3.1.0', info: { title: 'Osborn PA', version: '1.0.0' },
    security: [{ bearer: [] }],
    components: {
      securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } },
      schemas: { ApiError: schema(ApiError) },
    },
    paths,
  }
}

export function registerDocs(app: FastifyInstance, publicOrigin: string) {
  const document = JSON.stringify(openapi())
  const guide = guideTemplate.replaceAll('{{PUBLIC_ORIGIN}}', publicOrigin)
  app.get('/api/openapi.json', async (_, reply) => reply.type('application/json').send(document))
  app.get('/api/guide', async (_, reply) => reply.type('text/plain; charset=utf-8').send(guide))
}
