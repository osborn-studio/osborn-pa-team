# Phase 2: one availability per person, Google Calendar, Feishu tasks and reminders

Goal: wherever somebody looks (app, Feishu, Google Calendar), they see the same busy times, and wherever somebody plans, the other places follow. Design: section 7 of `docs/design/2026-12-23-osborn-pa-team-design.md`. This file is the binding contract; phase 1 (`2026-12-23-phase-1-core.md`) stays valid, only the changes named here apply. The server makes outbound connections only.

Decided 2026-12-23: 伴圆智能科技 is the only company in use; 町萌 has the same people and becomes a sales entity. So there is no linking of accounts and nothing that crosses companies. The `org` column, the row-level security and `ORGS` stay as they are.

Order: A Feishu calendar and availability, B Google Calendar, C Feishu tasks and reminders, D Feishu OKR (only when the company is known to use it). Each part ships alone.

## Shared parts

**Imported events are blocks.** `blocks.source` becomes `app | feishu | google`. Everything that already works on blocks (read rules, redaction, team numbers, overlaps, free slots) then works for them too.

- `feishu`: an event of the person's Feishu primary calendar. Title and times come from Feishu; read-only in the app. Visibility `managers`, or `private` when the Feishu event is private. `url` opens it in Feishu.
- `google`: busy time of the person's Google calendars; no title is ever fetched. Visibility `private`; the owner sees `label` "谷歌日历".
- Free, declined and cancelled events are not imported. The 24-hour limit applies to `source = 'app'` only; all-day and multi-day events are stored once with `allDay`.
- `Block` gains `allDay: boolean`, `url: string|null`, `label: string|null`. PATCH and DELETE on a source other than `app` answer 403.
- Window: 7 days back to 60 days ahead. Imported blocks outside it are deleted.

**Migration 004**, tables not readable by `ospa_app` unless noted:

- `google_accounts (org, user_id, email, refresh_token_enc, access_token_enc, access_expires_at, scopes, detail: 'titles'|'busy', team: boolean, status, last_sync_at, last_error)`.
- `sync_links (org, user_id, provider, kind, record_id, remote_calendar, remote_id, hash, remote_updated_at, state)`: which remote object belongs to which record. Unique on record and target, and on the remote id. `kind`: `block | task | mirror | google_event`.
- `sync_jobs (id, org, user_id, provider, kind, record_id, run_after, attempts, last_error)`: outbox, one row per target, written in the same transaction as the change. Workers claim with `FOR UPDATE SKIP LOCKED`, retry after 5 s, 30 s, 2 min, 10 min, then hourly; after 24 h the block or task shows `sync: failed` with a "重试" action. A 429 waits for the time the provider names.

**Rules for every connector**

1. The app never changes or deletes a remote object that has no row in `sync_links`.
2. An object the app wrote is recognised by its remote id and never imported back as a new event or task. This is what prevents loops between providers.
3. `hash` is the hash of the content last agreed on both sides. Remote content equal to it is not a change; local content equal to it is not pushed.
4. Creating uses an idempotency key derived from the record id, so a retry after a lost answer makes no duplicate. Where the provider has none, search for our marker first.
5. Titles of private records never leave the app. A private block is written to the owner's own Feishu calendar as a private event with its title only because the owner alone can read it there; to all other targets as "忙碌".
6. Logs contain ids and error codes, never titles, e-mail addresses or tokens. Tokens are sealed as in phase 0.

## A. Feishu calendar and availability

Contract for the build of 2026-12-25. Where it differs from "Shared parts", this section wins for Feishu; `sync_jobs` and the 24-hour rule are not built.

**Scopes** requested when connecting: `offline_access calendar:calendar`. Somebody connected with the read-only scope keeps the import and sees "重新授权后可双向同步".

**Facts about the Feishu API** (documents, SDK types and lark-cli source read on 2026-12-25)

- `GET /calendar/v4/calendars/:id/events/instance_view?start_time&end_time` (seconds as strings): span below 40 days (193103), below 1000 instances (193104), no paging. Repeating events are expanded: instance id `<uid>_<original start in seconds>`, `recurring_event_id` `<uid>_0`. A single event is `<uid>_0`. Items carry `self_rsvp_status` (not in the documents, present in the SDK), `free_busy_status`, `status`, `visibility`, `app_link`, `description`; attendees are only rooms.
- Times are `{ timestamp, timezone }` in seconds, or `{ date }` for all-day events, where the end date is exclusive.
- Create: query `idempotency_key` (32 to 128 characters, lifetime not documented). Without `vchat.vc_type: no_meeting` Feishu may add a video meeting. Without `reminders` there is none.
- Patch is partial; `start_time` and `end_time` only work together. Delete takes `need_notification=false`.
- `GET …/events/:id?need_attendee=true` returns attendees with `user_id` (open_id) and `rsvp_status`. An empty list is left out, so a missing `attendees` means that nobody was invited. `items` in the view can be missing for the same reason.
- Gone: 193000 or 193001 (not found), 193003 (deleted), or `status: cancelled`.
- Limits: 1000 requests a minute and 50 a second per app; 429 or 190004, 190005, 190010 when exceeded, seconds to wait in the header `x-ogw-ratelimit-reset`.
- Refresh: `POST /authen/v2/oauth/token` with `grant_type: refresh_token` (tokens from v2 must be refreshed with v2). The refresh token works once and the answer carries the next one. 20037, 20064, 20073, 20026, 20024, 20010, 20008, 20066: the person must authorise again. Everything else is temporary.
- `calendar.calendar.event.changed_v4` names the affected people, not reliably the event. Changes are combined by Feishu within 3 seconds. Our own writes may trigger it too.

**Migration 004**

- `blocks`: `all_day boolean`, `url text`, `remote_id text`; `source` also allows `google`; the 24-hour check becomes `end_at > start_at` (the API keeps 24 hours for what people enter); unique `(org, owner_id, source, remote_id)`.
- `calendar_connections`: one row per connected person, without secrets, readable by `ospa_app`, which may also set `requested_at` and `next_run_at`: `org, user_id, can_write, status ('ok'|'expired'), calendar_id, subscribed_at, requested_at, next_run_at, failures, last_error, last_sync_at`. Filled from the existing `feishu_tokens`.
- `block_events`: which Feishu event belongs to which `app` block: `org, block_id, user_id, key uuid, remote_id, agreed jsonb`. Unique on the block and on the remote id. Not readable by `ospa_app`. `agreed` is the content both sides had last: title, start, end, allDay, visibility.

**The queue is `blocks.sync`.** Saving, cancelling or deleting an `app` block of somebody with a writable connection sets `sync = 'pending'` and `requested_at` in the same transaction. The same happens to blocks without their own title when the title of their goal or task changes. Changing `sync` never raises `version`.

**One round per person** does everything in this order, so import and export cannot disagree. A round never runs twice at the same time for one person.

1. Get a valid access token. Refresh when it expires within 5 minutes, under a lock on the row, and store the new pair before using it.
2. Once a day: find the primary calendar and subscribe to it. A failed subscription is logged and does not stop the round.
3. Read the window, 7 days back to 60 days ahead, in parts of at most 35 days. A part with too many instances is halved. If any part fails, the round ends here and nothing changes.
4. For linked events that should be in the window but are not in the answer, and for linked events of pending blocks outside the window: read the event itself. Only "gone" counts as deleted.
5. In one transaction: make the stored `feishu` blocks equal to the answer, and take over changes to linked events.
6. For every pending block: create, patch or delete its event, each result stored on its own.
7. Store `last_sync_at`; next round in 5 minutes.

Rounds are due when `next_run_at` has passed, or one second after `requested_at` when the last round succeeded. The event handler only sets `requested_at`. After a temporary error the next try comes after 5 s, 30 s, 2 min, then every 10 min, or later when Feishu names a time. An expired authorisation stops the rounds until the person connects again. A refusal that concerns one block only (for example rejected content) marks that block `failed` and does not stop the others; "立即同步" and any edit try again.

**Import.** Everything in the window becomes a read-only `feishu` block of its owner, except: linked events, free, declined and cancelled events. Title up to 200 characters, none stays none. `private` in Feishu gives visibility `private`, all others `managers`. All-day events run from 00:00 Shanghai time of the first day to 00:00 after the last. Imported blocks create no activity entries. When an answer is completely empty although blocks are stored, one stored event is read directly; if it still exists, the answer counts as failed.

**Export.** Event for an `app` block with status `planned` or `done`: title as the owner sees it, else "时间块"; `free_busy_status: busy`; `visibility: default` only for `org` blocks and `private` for all others, because Feishu cannot limit a title to managers; `vchat.vc_type: no_meeting`; `need_notification: false`; no attendees; description "来自 Osborn PA 团队版" and the link `<origin>/?block=<id>#cal`. Only changed fields are patched; the description is never touched again. Blocks that ended before the window are not created in Feishu. After connecting with write access, blocks that end in the future are queued.

A creation first stores `block_events` with a new `key`, uses it as `idempotency_key`, then stores the remote id. After a lost answer the next round first looks in the window for an event whose description contains the block's link and takes it over. A repeated creation sends the stored first content, because Feishu answers a known key with the first event; later changes follow as a patch.

| Found for one of our events | Result |
| --- | --- |
| time or title changed in Feishu | the block changes, activity action `feishu_update` |
| the same field changed on both sides | Feishu wins; the activity entry keeps the app's value |
| different fields changed | both are kept |
| deleted in Feishu | `planned` becomes `cancelled` (`feishu_cancel`); `done` stays; goal and task stay; the link is dropped, and a later edit in the app creates a new event |
| made all-day or longer than 24 hours in Feishu | the block takes the times as they are |
| made repeating in Feishu | the block itself becomes the `feishu` block of its occurrence, the others are imported |
| cancelled or deleted in the app | the event is deleted. If other people were invited in Feishu, it stays and is imported like any other event |
| changed in Feishu and cancelled in the app | the cancellation counts |

**API**

- `Block` gains `allDay: boolean` and `url: string|null`; the busy form gains `allDay`. `canEdit` is false unless `source` is `app`; PATCH and DELETE answer 403 "这是飞书里的日程，请在飞书中修改。".
- `Me.calendarConnected` is replaced by `calendar: { status: 'off'|'read'|'write'|'expired', lastSyncAt: Instant|null, failing: boolean }`.
- `POST /api/calendar/sync` → 204: failed blocks become pending and a round is due now. 403 without a connection.
- `DELETE /api/calendar` → 204: disconnect. Tokens, connection and `feishu` blocks are deleted, `sync` becomes `none`. Events already written stay in Feishu and `block_events` stays, so that connecting again makes no duplicates.
- `/api/probe`, `/api/probe/subscribe` are removed. `probe_events` stays unused.
- All-day blocks do not count in planned or busy minutes, and they do remove free slots.

**Later in A** (not in this build): finding a common time and booking a meeting from the app (`GET /api/free`, `POST /api/meetings`, `ospa free`, `ospa meet`). Mirrors of `google` blocks come with part B.

Availability: the union of the person's busy blocks from `app`, `feishu` and `google`. What Feishu does not have itself (`google` blocks) is written there as mirror events in the primary calendar: title "已占用 · 谷歌日历", private, busy, no reminder, no notification. Adjacent and overlapping mirrors are merged. A mirror is never a source.

Finding a time: `GET /api/free?users=<id,…>&from&to&minutes` returns common free slots between 09:00 and 19:00 on working days, from busy times only. `POST /api/meetings { title, start, end, userIds, note?, video: boolean }` creates the event in the caller's Feishu calendar with attendees; Feishu sends the invitations. The attendee list is limited to the caller's company.

CLI: `ospa free NAME... [--minutes 30] [--week]`, `ospa meet NAME... --title T --start S --minutes M`, `ospa cal` shows sources.

## B. Google Calendar

The production server cannot reach Google (measured 2026-12-23), the Singapore server can. All Google requests therefore go through `GOOGLE_PROXY`, an HTTP CONNECT proxy on the Singapore server: `deploy/google-relay/`, one small Node file in a container next to its own Tailscale container, reachable only inside the tailnet, access limited to the node `osborn-pa` by a Tailscale rule, and to the targets `oauth2.googleapis.com:443`, `www.googleapis.com:443` and `openidconnect.googleapis.com:443`. TLS stays end to end between our server and Google; the relay logs only time, target host and byte counts. When it is unreachable, jobs wait and the settings page says so.

OAuth web client, code flow with PKCE, `access_type=offline`, `prompt=consent`, scopes `openid email https://www.googleapis.com/auth/calendar.app.created https://www.googleapis.com/auth/calendar.freebusy`. Redirect `<origin>/auth/google/callback`. Client id and secret come from the server's environment; without them the section says that the administrator has not set it up. Loopback alternative in case Google refuses the redirect: `ospa google connect` listens on 127.0.0.1, completes the consent there and hands the code to the server.

The app creates secondary calendars: "我的安排"; for managers who switch it on, "<company> · 团队". Calendars deleted by the owner in Google switch that part off instead of being recreated.

| Calendar | Events |
| --- | --- |
| 我的安排 | the person's `app` and `feishu` blocks, with titles |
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

First a read-only check whether the company has Feishu OKR and which cycles exist. Then a separate contract.

## Required tests

1. For every row of every table above: a test against fake Feishu and Google servers that keep state.
2. Loops: Feishu and Google connected for one person, 50 random edits on all sides, then two full sync rounds: no duplicate, no further writes in the third round.
3. Lost answers and crashes between the remote write and the local commit: no duplicate after the retry.
4. A failed, empty or partial remote read deletes nothing.
5. Privacy: recorded requests to Google contain no title of a private block.
6. A colleague asking Feishu for the person's free/busy sees every busy time of every source exactly covered (checked on the fake server's calendar content).
7. Token refresh for two jobs at the same time uses the single-use refresh token once.
