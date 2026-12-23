# Phase 0: verify login, entry point and calendar push

**Goal:** a page that opens inside Feishu (desktop and phone) over Tailscale, identifies the user, and shows whether calendar changes are pushed to us. If this fails, the entry point is redesigned before anything else is built.

**Architecture:** one Fastify process serves the API and the built web page; PostgreSQL stores users, login attempts, sessions and encrypted Feishu tokens; a Tailscale container named `osborn-pa` terminates HTTPS and is the only thing shared with colleagues.

**Stack:** Node 22, TypeScript (strict, ESM), Fastify 5, `pg`, zod, `@larksuiteoapi/node-sdk` (long connection only), React 19 + Vite, Vitest, PGlite for in-process database tests.

**Who does what:** Codex writes all code. Claude writes this plan, reviews every diff, runs the gates and deploys.

## Contracts

### Configuration (`apps/server/src/config.ts`)
`loadConfig(env)` validates with zod and throws one readable error listing every bad key, never a value.

| Key | Meaning |
| --- | --- |
| `PUBLIC_ORIGIN` | exact https origin, no path; `http://localhost:*` allowed only when `NODE_ENV !== production` |
| `DATABASE_URL` | PostgreSQL |
| `TOKEN_KEY` | 32 random bytes, base64; encrypts Feishu tokens |
| `ORGS` | comma list of org slugs, e.g. `dingmeng` |
| `ORG_<SLUG>_NAME`, `_APP_ID`, `_APP_SECRET`, `_TENANT_KEY` | per org, slug upper-cased |
| `PORT` | default 3000 |

### Database (`apps/server/migrations/001_init.sql`, runner `src/db/migrate.ts`)
Ordered `.sql` files, applied once each inside a transaction under an advisory lock, recorded in `schema_migrations`.

- `users(id uuid pk, org text, open_id text, union_id text, name text, avatar_url text, created_at, last_login_at, unique(org, open_id))`
- `login_attempts(state_hash bytea pk, org text, purpose text check in ('login','calendar'), code_verifier text, user_id uuid null, expires_at)`
- `sessions(token_hash bytea pk, user_id uuid fk on delete cascade, created_at, expires_at)`
- `feishu_tokens(user_id uuid pk fk on delete cascade, access_token_enc bytea, refresh_token_enc bytea null, scopes text[], access_expires_at, refresh_expires_at null, updated_at)`
- `probe_events(id bigserial pk, org text, event_type text, change_type text null, open_id text null, has_event_id boolean, feishu_created_at null, received_at)`

`src/db/index.ts` exports `interface Db { query(text, params?): Promise<{rows, rowCount}>; tx<T>(fn: (db: Db) => Promise<T>): Promise<T> }` with a `pg` implementation; tests supply a PGlite implementation of the same interface.

### Feishu client (`src/feishu/oauth.ts`)
- `authorizeUrl({ appId, redirectUri, state, codeChallenge, scopes })` → `https://accounts.feishu.cn/open-apis/authen/v1/authorize` with `response_type=code`, `code_challenge_method=S256`; `scope` omitted when empty.
- `exchangeCode({ appId, appSecret, code, redirectUri, codeVerifier })` → POST `https://open.feishu.cn/open-apis/authen/v2/oauth/token`, JSON body, `grant_type=authorization_code`. Success means HTTP 200 and `access_token` present and (`code` absent or 0).
- `getUserInfo(accessToken)` → GET `https://open.feishu.cn/open-apis/authen/v1/user_info`.
- 10 s timeout, injected `fetch`, errors carry Feishu `code`/`error` and never a token, code or secret.

### Routes
| Route | Behaviour |
| --- | --- |
| `GET /healthz` | 200 `{ok:true}` after `select 1`, else 503 |
| `GET /auth/feishu/start?org=` | unknown org → 404. With one configured org, `org` may be omitted. Creates an attempt (10 min), sets the login cookie, 302 to Feishu |
| `GET /auth/feishu/callback` | see rules below; success → 302 `/` |
| `POST /auth/logout` | deletes the session, clears the cookie, 204 |
| `GET /api/me` | 401 or `{ org, orgName, name, avatarUrl, calendarConnected }` |
| `GET /auth/feishu/calendar` | needs a session; same flow with purpose `calendar` and scopes `offline_access calendar:calendar:readonly` |
| `POST /api/probe/subscribe` | needs a session and calendar token; resolves the primary calendar (POST `/open-apis/calendar/v4/calendars/primary`) and subscribes (POST `/open-apis/calendar/v4/calendars/:id/events/subscription`) |
| `GET /api/probe` | needs a session; `{ connection: 'connected'|'connecting'|'down', lastEvents: last 5 for this user's org and open_id }` |

### Callback rules (security-critical)
1. Reject unless the `state` query parameter equals the login cookie value (constant-time), the attempt exists for `sha256(state)`, and it has not expired.
2. The attempt is deleted in the same statement that reads it, so a state works once, including under concurrent requests.
3. `error=access_denied` → friendly page "你取消了授权", no exchange.
4. `tenant_key` from Feishu must equal the org's configured `TENANT_KEY`; otherwise 403 and no user, session or token row is written. The browser never decides the org after `start`.
5. Purpose `calendar` must come back as the same `open_id` as the signed-in user, otherwise 403 and nothing stored.
6. Login creates a fresh random 32-byte session token; only its SHA-256 is stored; lifetime 30 days.

### Cookies, headers, requests
- `__Host-ospa_session` and `__Host-ospa_login`: `Secure; HttpOnly; SameSite=Lax; Path=/`.
- State-changing requests require `Origin` equal to `PUBLIC_ORIGIN`, otherwise 403.
- CSP: `default-src 'self'; img-src 'self' https: data:; frame-ancestors 'self' https://*.feishu.cn`. Also `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`.
- Logs never contain query strings, cookies, tokens, codes or secrets.

### Token storage (`src/crypto/seal.ts`)
AES-256-GCM, random 12-byte nonce, version byte, user id as additional data. A row copied to another user fails to decrypt.

### Long connection (`src/feishu/events.ts`)
One `WSClient` per org, subscribed to `calendar.calendar.event.changed_v4`. The handler checks `header.tenant_key` against the org, inserts one `probe_events` row per listed user, and returns quickly. It must not crash the web process when Feishu is unreachable.

### Web page (`apps/web`)
Chinese. Signed out → go straight to `/auth/feishu/start` (keep `?org=`), but after a failed or cancelled login show a button instead of looping. Signed in → name, avatar, company, connection status, "连接日历" and "开始订阅" buttons, and the last events with delay in seconds. Works at 375 px. No user-controlled HTML injection.

## Tests that must exist
- config: missing keys are all listed; values never appear in the message; http origin refused in production.
- migrations: running twice applies nothing the second time.
- oauth: exact authorize URL; exchange sends `code_verifier`; non-zero `code` with HTTP 200 is an error; error text contains no secret, code or token.
- callback: happy path; wrong cookie; unknown, expired and reused state; two concurrent callbacks with one state produce exactly one session; tenant mismatch writes nothing; `access_denied`; calendar purpose with another person's account stores nothing.
- sessions: expired session → 401; logout invalidates; cookie flags.
- seal: round trip; tampering fails; another user's id fails.
- origin check: missing or foreign `Origin` → 403.
- events: wrong tenant ignored; two users → two rows; handler error does not throw.
- web: signed-out redirect happens once; no loop after an error.

## Deployment (`deploy/`)
- `Dockerfile`: multi-stage, `node:22` from `public.ecr.aws/docker/library`, non-root, read-only root filesystem, healthcheck.
- `compose.yml`: `tailscale` (`ghcr.io/tailscale/tailscale`, hostname `osborn-pa`, persistent state volume, `TS_SERVE_CONFIG`, userspace networking), `app` (no published ports), `db` (`public.ecr.aws/docker/library/postgres:17`, no published ports, named volume). Memory limits on each. `restart: unless-stopped`.
- `serve.json`: HTTPS 443 → `http://app:3000`; Funnel explicitly off.
- `set-secret.sh KEY`: reads a value without echo and writes it to `~/osborn-pa/app.env` (mode 600). Never prints it.
- `.github/workflows/ci.yml`: typecheck, tests, build on every push; `image.yml`: on main, build amd64 and push to `ghcr.io/osborn-studio/osborn-pa-team` tagged with the commit SHA.

## Pass criteria
1. Opens from the Feishu workbench on a Mac and on a phone and shows the right person.
2. A Tailscale account the device is not shared with cannot open it; an account it is shared with can reach 443 and nothing else on DM server.
3. A calendar change arrives over the long connection; delay recorded.
4. Page load time recorded from each device used.
