# Phase 2: one availability per person, Google Calendar, Feishu tasks and reminders

Goal: wherever somebody looks (app, Feishu, Google Calendar), they see the same busy times, and wherever somebody plans, the other places follow. Design: section 7 of `docs/design/2026-12-23-osborn-pa-team-design.md`. This file is the binding contract; phase 1 (`2026-12-23-phase-1-core.md`) stays valid, only the changes named here apply. The server makes outbound connections only.

Order: A Feishu calendar and shared availability, B Google Calendar, C Feishu tasks and reminders, D Feishu OKR (only after both companies are known to use it). Each part ships alone.

## Shared parts

**Imported events are blocks.** `blocks.source` becomes `app | feishu | google | linked`. Everything that already works on blocks (read rules, redaction, team numbers, overlaps, free slots) then works for them too.

- `feishu`: an event of the person's Feishu primary calendar. Title and times come from Feishu; read-only in the app. Visibility `managers`, or `private` when the Feishu event is private. `url` opens it in Feishu.
- `google`: busy time of the person's Google calendars; no title is ever fetched. `linked`: busy time of the same person in the other company; title null. Both have visibility `private`; the owner sees `label` ("谷歌日历", or the other company's name).
- Free, declined and cancelled events are not imported. The 24-hour limit applies to `source = 'app'` only; all-day and multi-day events are stored once with `allDay`.
- `Block` gains `allDay: boolean`, `url: string|null`, `label: string|null`. PATCH and DELETE on a source other than `app` answer 403.
- Window: 7 days back to 60 days ahead. Imported blocks outside it are deleted.

**Migration 003**, tables not readable by `ospa_app` unless noted:

- `identities (person_id, org, user_id)`, unique per user: accounts of one human in several companies.
- `google_accounts (org, user_id, email, refresh_token_enc, access_token_enc, access_expires_at, scopes, detail: 'titles'|'busy', team: boolean, status, last_sync_at, last_error)`.
- `sync_links (org, user_id, provider, kind, record_id, remote_calendar, remote_id, hash, remote_updated_at, state)`: which remote object belongs to which record. Unique on record and target, and on the remote id. `kind`: `block | task | mirror | google_event`.
- `sync_jobs (id, org, user_id, provider, kind, record_id, run_after, attempts, last_error)`: outbox, one row per target, written in the same transaction as the change. Workers claim with `FOR UPDATE SKIP LOCKED`, retry after 5 s, 30 s, 2 min, 10 min, then hourly; after 24 h the block or task shows `sync: failed` with a "重试" action. A 429 waits for the time the provider names.

**Rules for every connector**

1. The app never changes or deletes a remote object that has no row in `sync_links`.
2. An object the app wrote is recognised by its remote id and never imported back as a new event or task. This is what prevents loops between companies and providers.
3. `hash` is the hash of the content last agreed on both sides. Remote content equal to it is not a change; local content equal to it is not pushed.
4. Creating uses an idempotency key derived from the record id, so a retry after a lost answer makes no duplicate. Where the provider has none, search for our marker first.
5. Titles of private records never leave the app. A private block is written to the owner's own Feishu calendar as a private event with its title only because the owner alone can read it there; to all other targets as "忙碌".
6. Nothing crosses companies except start and end times.
7. Logs contain ids and error codes, never titles, e-mail addresses or tokens. Tokens are sealed as in phase 0.

## A. Feishu calendar and shared availability

Scopes requested when connecting: `offline_access calendar:calendar`. Somebody connected with the read-only scope keeps the import and sees "重新授权后可双向同步".

Import: on the persistent-connection event for a person, and every 5 minutes for everyone connected, read the window through `events/instance_view` (recurring events expanded) and make the stored `feishu` blocks equal to it. The event handler only marks the person; imports for one person never run at the same time and are combined when several events arrive within 2 seconds. An empty answer after a failed or partial read never deletes anything.

Export: an `app` block of a connected person with status `planned` or `done` is an event in the primary calendar: `free_busy_status: busy`, `need_notification: false`, `visibility: private` for private blocks else `default`, the description ends with the app link, no attendees, `vchat.vc_type: no_meeting`. Cancelling or deleting the block deletes the event.

| Found while importing one of our events | Result |
| --- | --- |
| time or title changed in Feishu | the block changes, activity entry "在飞书中修改" |
| deleted in Feishu | block `cancelled`; its goal or task stays |
| changed on both sides since the last agreement | Feishu wins; activity entry keeps the app's values |

Linking accounts: in 设置 → 我的账号, "关联另一家公司的账号" starts a Feishu login for the other company while the current session stays. Both logins together prove it is one person. The link is stored under one `person_id`; unlinking removes the `linked` blocks and mirrors on both sides. Only companies configured on the server are offered.

Availability: the union of busy blocks from `app`, `feishu`, `google` of all linked accounts. Each account receives the parts it does not have itself as `linked` or `google` blocks, and as mirror events in its Feishu primary calendar: title "已占用 · <label>", private, busy, no reminder, no notification. Adjacent and overlapping mirrors are merged. A mirror is never a source.

Finding a time: `GET /api/free?users=<id,…>&from&to&minutes` returns common free slots between 09:00 and 19:00 on working days, from busy times only. `POST /api/meetings { title, start, end, userIds, note?, video: boolean }` creates the event in the caller's Feishu calendar with attendees; Feishu sends the invitations. The attendee list is limited to the caller's company.

CLI: `ospa free NAME... [--minutes 30] [--week]`, `ospa meet NAME... --title T --start S --minutes M`, `ospa cal` shows sources.

## B. Google Calendar

The production server cannot reach Google (measured 2026-12-23), the Singapore server can. All Google requests therefore go through `GOOGLE_PROXY`, an HTTP CONNECT proxy on the Singapore server: `deploy/google-relay/`, one small Node file in a container next to its own Tailscale container, reachable only inside the tailnet, access limited to the node `osborn-pa` by a Tailscale rule, and to the targets `oauth2.googleapis.com:443`, `www.googleapis.com:443` and `openidconnect.googleapis.com:443`. TLS stays end to end between our server and Google; the relay logs only time, target host and byte counts. When it is unreachable, jobs wait and the settings page says so.

OAuth web client, code flow with PKCE, `access_type=offline`, `prompt=consent`, scopes `openid email https://www.googleapis.com/auth/calendar.app.created https://www.googleapis.com/auth/calendar.freebusy`. Redirect `<origin>/auth/google/callback`. Client id and secret come from the server's environment; without them the section says that the administrator has not set it up. Loopback alternative in case Google refuses the redirect: `ospa google connect` listens on 127.0.0.1, completes the consent there and hands the code to the server.

The app creates secondary calendars: "我的安排"; for managers who switch it on, one "<company> · 团队" per company in which they are a manager. Calendars deleted by the owner in Google switch that part off instead of being recreated.

| Calendar | Events |
| --- | --- |
| 我的安排 | the person's `app` and `feishu` blocks of all linked accounts, with titles |
| <company> · 团队 | blocks of every other active member as the manager may read them: "<name> · <title>", or "<name> · 忙碌" for private ones; with `detail: busy` always "<name> · 忙碌" |

- Event ids are derived from calendar and block id, so inserts are idempotent. `transparency: transparent` in the team calendar, so that colleagues' meetings do not block the manager's own free/busy; `reminders: { useDefault: false }`.
- One direction. Every hour the window is compared and manual changes are overwritten.
- Free/busy is read every 5 minutes for the person's own calendars, without the ones the app created, and becomes `google` blocks.
- A manager who loses the role, is deactivated or disconnects: the team calendar is deleted from Google at once, and the token is revoked on disconnect.
- Target: a change in Feishu is visible in Google within 2 minutes.

## C. Feishu tasks and reminders

Additional app scopes: `task:task:write`, `im:message:send_as_bot`. Additional user scope for private tasks and "我的飞书任务": `task:task:write`.

| App | Feishu task |
| --- | --- |
| title, note, due date (all day), assignee | `summary`, `description`, `due`, member with role `assignee` |
| creator, if different | member with role `follower` |
| status `done` / reopened | `completed_at` |
| sub-task | sub-task |
| link back | `origin.href`, set on creation |
| deleted or cancelled | deleted, with an activity entry |

- Created with the app's identity, `client_token` from the record id. Private tasks stay in the app unless their owner switches it on; then they are created with the owner's identity.
- Changes from Feishu are taken from task events when the persistent connection delivers them, and by comparing open and recently changed linked tasks every 5 minutes. Later change wins by time; the other value stays in the activity log.
- "显示我的飞书任务" (off by default) lists the person's other Feishu tasks read-only under 任务, with "转为应用任务".

Reminders. One thing reminds once: meetings through Feishu Calendar, due tasks through Feishu Tasks. The bot sends only what follows, each with a switch per person:

| Message | When (Asia/Shanghai) |
| --- | --- |
| 今日安排: focus, blocks, due and overdue tasks | working days 08:30, only when there is something |
| 关键结果该更新了, with buttons 正常 / 有风险 / 打开 | Monday 10:00, for key results without a check-in for 7 days |
| 有人约了你已占用的时间 | when an import finds a new meeting overlapping a busy block of another source |
| 同步出错, needs action | once per problem and day |
| 团队周报, for managers | Monday 09:00 |

Card buttons arrive over the persistent connection as `card.action.trigger`; the handler answers within 3 seconds and checks that the clicking person is the addressee and may write the record. Messages carry an idempotent `uuid`. A person outside the app's availability is skipped and logged once.

## D. Feishu OKR

First a read-only check whether each company has Feishu OKR and which cycles exist. Then a separate contract.

## Required tests

1. For every row of every table above: a test against fake Feishu and Google servers that keep state.
2. Loops: two companies and Google connected for one person, 50 random edits on all sides, then two full sync rounds: no duplicate, no further writes in the third round.
3. Lost answers and crashes between the remote write and the local commit: no duplicate after the retry.
4. A failed, empty or partial remote read deletes nothing.
5. Privacy: recorded requests to Google and to the other company contain no title of a private block and, across companies, no title at all.
6. A colleague asking Feishu for the person's free/busy sees every busy time of every source exactly covered (checked on the fake server's calendar content).
7. Token refresh for two jobs at the same time uses the single-use refresh token once.
