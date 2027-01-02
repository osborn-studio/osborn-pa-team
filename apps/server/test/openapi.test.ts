import { appRoutes, endpoints, NoContent } from '@ospa/contract'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { expect, it } from 'vitest'
import { app, origin } from './harness.js'

it('publishes OpenAPI 3.1 with bearer auth, contract parameters, responses and resolvable references', async () => {
  const response = await app.inject('/api/openapi.json')
  expect(response.statusCode).toBe(200)
  expect(response.headers['content-type']).toMatch(/^application\/json/)
  const doc = response.json()
  expect(doc.openapi).toMatch(/^3\.1\.\d+$/)
  expect(doc.info).toMatchObject({ title: expect.any(String), version: expect.any(String) })
  expect(doc.security).toEqual([{ bearer: [] }])
  expect(doc.components.securitySchemes.bearer).toMatchObject({ type: 'http', scheme: 'bearer' })
  expect(doc.components.schemas.ApiError.properties.error.required).toContain('code')
  const ajv = new Ajv2020()
  function validate(schema: object) {
    expect(ajv.validateSchema(schema), ajv.errorsText()).toBe(true)
  }
  validate(doc.components.schemas.ApiError)
  for (const [, ref] of response.body.matchAll(/"\$ref":"#\/([^"]+)"/g)) {
    expect(doc).toHaveProperty(ref!.split('/'))
  }
  const listed = Object.keys(doc.paths).flatMap(path =>
    Object.keys(doc.paths[path]).map(method => method.toUpperCase() + ' ' + path.replace('{id}', ':id')))
  expect(listed).toEqual(expect.arrayContaining([...appRoutes.write]))
  expect(listed.some(route => / \/api\/(cli|apps|import)\b/.test(route))).toBe(false)
  for (const [route, spec] of Object.entries(endpoints)) {
    if (/ \/api\/(cli|apps|import)\b/.test(route)) continue
    const [method, path] = route.split(' ') as [string, string]
    const op = doc.paths[path.replace(':id', '{id}')][method.toLowerCase()]
    expect(op, route).toBeDefined()
    for (const parameter of op.parameters ?? []) validate(parameter.schema)
    if ('params' in spec) expect(op.parameters).toContainEqual(expect.objectContaining({
      name: 'id', in: 'path', required: true,
    }))
    if ('headers' in spec || method === 'PATCH' || method === 'DELETE') {
      expect(op.parameters).toContainEqual(expect.objectContaining({
        name: 'Idempotency-Key', in: 'header', required: 'headers' in spec,
      }))
    }
    if ('query' in spec) for (const name of Object.keys(spec.query.shape)) {
      expect(op.parameters).toContainEqual(expect.objectContaining({ in: 'query', name }))
    }
    if ('body' in spec) {
      expect(op.requestBody.required).toBe(true)
      validate(op.requestBody.content['application/json'].schema)
    }
    const code = spec.response === NoContent ? 204 : method === 'POST' ? 201 : 200
    expect(op.responses[code].description).toBeTruthy()
    if (code === 204) expect(op.responses[code].content).toBeUndefined()
    else validate(op.responses[code].content['application/json'].schema)
    expect(op.responses.default.content['application/json'].schema).toEqual({ $ref: '#/components/schemas/ApiError' })
  }
})

it('serves the public UTF-8 guide with the configured origin in every example', async () => {
  const response = await app.inject('/api/guide')
  expect(response.statusCode).toBe(200)
  expect(response.headers['content-type']).toBe('text/plain; charset=utf-8')
  expect(response.body).toContain(`<${origin}>`)
  expect(response.body).toContain(origin + '/api/me')
  expect(response.body).toContain(origin + '/mcp')
  expect(response.body).toContain('每批最多 20 条')
  expect(response.body).toContain('请负责人')
  expect(response.body).not.toContain('管理者')
  for (const term of ['curl', 'Bearer', 'Idempotency-Key', 'version', 'nextCursor', '600', 'unionId', 'since']) {
    expect(response.body).toContain(term)
  }
})
