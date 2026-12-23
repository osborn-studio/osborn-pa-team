export const env = {
  PUBLIC_ORIGIN: 'https://pa.example.org',
  DATABASE_URL: 'postgres://localhost/pa',
  TOKEN_KEY: Buffer.alloc(32, 7).toString('base64'),
  ORGS: 'dm',
  ORG_DM_NAME: '町萌',
  ORG_DM_APP_ID: 'cli_dm',
  ORG_DM_APP_SECRET: 'private-value',
  ORG_DM_TENANT_KEY: 'dm-tenant',
}

export function fakeFetch() {
  const requests: Request[] = []
  const replies: Response[] = []
  const fetch: typeof globalThis.fetch = async (input, init) => {
    requests.push(new Request(input, init))
    const next = replies.shift()
    if (!next) throw new Error('Unexpected request')
    return next
  }
  return {
    fetch, requests,
    reply: (body: unknown, status = 200) => replies.push(Response.json(body, { status })),
  }
}
