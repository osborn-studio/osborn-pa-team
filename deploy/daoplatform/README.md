# PA Team in Feishu on Tencent Cloud

**Pilot image only. Keep DM running.** Release requires real Feishu desktop and mobile acceptance without a Tailscale connection. Keep the same Feishu app, member identities, permissions, task behavior, calendar, and CRM integration. The older independent-login proposal in ORCA #402 does not apply to this release.

## Release identity

| Component | Reviewed value |
| --- | --- |
| Public GitHub source | [osborn-studio/osborn-pa-team](https://github.com/osborn-studio/osborn-pa-team) |
| Running source baseline | [04a69a88c4240ec3bfefdaaa418a89bce2deed15](https://github.com/osborn-studio/osborn-pa-team/commit/04a69a88c4240ec3bfefdaaa418a89bce2deed15) |
| Source tree | `37662ffda9786c5b312494fad2ad0e95ba3e07f1` |
| Baseline evidence | [CI](https://github.com/osborn-studio/osborn-pa-team/actions/runs/52137859278) and [image](https://github.com/osborn-studio/osborn-pa-team/actions/runs/52137859280) |
| CRM integration baseline | Private `osborn-studio/os-crm-next`, `gilosbornhello/feishu-admin`, `416566b25cdf8a3e3a6f2d3e5cc83509464bc9fa` |
| Intended host | Tencent Cloud Lighthouse, Daoplatform, Singapore zone 4. Reconfirm account, instance, running workloads and capacity immediately before any change. |

The candidate incorporates the server changes and tests of local commits `59739e1` and `0209167` alongside the historical calendar marker change. Both original commits and their checkout are preserved. The original working copy included staged, unstaged and new files. The pilot uses the audited 1B commit. None of these changes belongs to the baseline image. The credential-free [client checklist](../../docs/plans/2026-12-30-feishu-acceptance.md) and [Agent access matrix](agent-access.md) have separate pending gates.

## Checks available now

From the repository root with existing tools, without any runtime files or service credentials:

```sh
python3 -B deploy/daoplatform/check-source.py
python3 -B deploy/daoplatform/check.py
node deploy/daoplatform/test-pa-compare.mjs
# macOS, with the existing external SSD tools already on PATH
/bin/bash deploy/daoplatform/review-local.sh
```

The source review fingerprints allowlisted working files without changing Git. Use `--require-clean --expect <reviewed-source-sha256>` in a clean release checkout. The route check requires Docker Compose with `config --no-env-resolution`, Caddy and Node 22. It renders synthetic values, tests the startup predicate, and exercises the adapted [Caddy routes](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy) on local Unix sockets. TLS, DNS and real application calls are excluded. The comparison unit test uses the installed PGlite dependency. The combined review uses ssd-run, an empty test home, PostgreSQL 17 Unix sockets, the existing dependencies and Node 22. It runs native restore and reverse restore, compares build inputs before and after, and fails if any workspace suite is missing or skipped. It performs no publication.

With existing GitHub read access, `python3 -B deploy/daoplatform/verify-github.py` checks the pinned public main baseline, both workflows and the published index digest. It stops on drift or expired evidence. For a new reviewed release use `--candidate SHA TREE sha256:INDEX CI_RUN IMAGE_RUN IMAGE_JOB` with all six values supplied independently, including the new digest. A baseline check cannot attest to the candidate. Separately validate registry visibility and read access from the actual target.

## Isolated 1C image

The release branch `pilot/pa-feishu-1c-0616e2a2` contains only the workflow, its checks and these notes. It builds commit `0616e2a26b6904d0eae71b12f87e437f34330b7b` (tree `65ce3a28c09e94e901c2a5e72a39247801ae6fac`). The release branch and the input commit must each have a successful CI run. No new main commit or default image tag is needed.

The runner verifies the linked private GHCR package and checks that the unique pilot tag is absent. It checks the OCI archive before copying the exact bytes, then reads back the index, linux/amd64 manifest, configuration and layers from GHCR. Verify the recorded identities independently with the release commit, its tree, its CI run, image run, image job and all three prefixed digests in that order.

```sh
python3 -B deploy/daoplatform/test-pilot.py
python3 -B deploy/daoplatform/verify-github.py --pilot RELEASE_SHA RELEASE_TREE RELEASE_CI IMAGE_RUN IMAGE_JOB sha256:INDEX sha256:MANIFEST sha256:CONFIG
```

The release evidence check uses the GitHub job log. A separate decision is required for a target pull. A successful image check provides no authority to deploy, switch traffic or start a consumer. If a copy result is uncertain, check the existing tag before any retry. Never repoint it or overwrite the baseline.

## Direct delivery after review

1. Approve a precise candidate diff. Exclude local work, ignored directories, archives, runtime settings, private addresses and production records. Keep the CLI free of an embedded production hostname. Check the protected deployment diff separately from the app input fingerprint. Never upload a checkout directory. Verify repository collaborators, package audience, build inputs and workflow effects. A push triggers CI. A push to main also publishes the image independently of CI.
2. After authorization, publish only reviewed source through the reviewed GitHub release workflow. Read back the full commit and tree. Review the independent CI and image results for that same commit. Pin the Linux amd64 image by its GitHub registry index digest and record the platform manifest. Repeat source, CI and digest checks with the new identifiers. Retain the previous approved tuple for rollback. No DM build, cached DM image or DM release relay.
3. Verify an already authorized, package-scoped read path from Daoplatform. If missing, stop for an explicit grant with owner, audience, minimum scope, duration and revocation procedure. Keep build credentials out of the application. Never change package visibility to solve a pull failure.
4. Before activation verify the app digest, PG 17.12 and Caddy digests, CPU, free memory, space for two restores plus rollback, filesystem ownership and existing services. The three digest inputs take 64 hexadecimal characters without a prefix. The external volume must hold a verified, isolated restored PG 17 cluster. The Compose template neither builds nor pulls images. The restore-only profile starts the isolated database. Run the one-shot verify service separately before single-writer and integration profiles. No profile or container health status grants permission to start.
5. Rehearse with synthetic data and an isolated test tenant first. Normal installations migrate on startup. In restored mode the application verifies an exact migration set before goal rollover, Feishu WebSocket connections and polling. Running the server can therefore change data even behind a closed edge. Never start it with live grants against a rehearsal copy. Verify exit and drain behavior before adopting a restart policy. Automatic restarts are deliberately disabled for the migration window.

## Restore identity and controlled start

- Pin the reviewed Linux amd64 image, PostgreSQL 17.12 and Caddy manifests in the three digest inputs. Only the external restore volume is eligible. Supply `PA_APPROVED_ORG` from the verified source, `PA_RESTORED_CLUSTER_ID` from the independently initialized restore, and `PA_CRM_APP_USER_ID` for the original active write integration. These values identify the approved deployment. Do not send connection strings or grants to the approval record.
- Supply the protected target runtime file with a target-only PostgreSQL URL for user `ospa`, host `db`, port 5432 and database `ospa`. Preserve the original encryption key, Feishu application, tenant and enabled organization. The migration template requires `LEGACY_PUBLIC_ORIGIN` to equal the original canonical HTTPS origin, distinct from the new one. It is only consulted for marker matching.
- After approval of isolated restoration, verify the target cluster identity independently. Run only the `verify` service on its internal data network with the database already running. It invokes `apps/server/dist/verify.js`, without starting main, migrations, OAuth, event reception, timer jobs or token refresh. It checks a read-only snapshot, manager, active CRM binding, exact migrations and decryption of all preserved grants. It does not prove provider authorization, single-writer status or a complete restore. Validate that the approved source and target database users already have the required catalog visibility, including `pg_control_system()`. Do not increase privileges to make checks pass.
- Complete the full cross-cluster comparison and a separate freeze decision before starting the application. Refuse the baseline image, an old receipt, a copied physical cluster, a role mismatch or a missing dependency. The app repeats its own startup checks. Do not auto-start the CRM gateway with the application until the private certificate and target are verified.

## Separate approvals

| Proposed action | Limits, verification and reversal |
| --- | --- |
| Public Feishu origin | After approval, add only `pa.daoplatform.ai` to the existing HTTPS edge. Test the maintenance fragment first. Review the full Caddy configuration, trusted TLS, abuse controls and removal of callback query strings, authorization headers and cookies from every log. Keep other sites intact. Revert that site and DNS independently. |
| Feishu configuration | Keep the existing app identity. Use the root workplace URL with the same enabled organization and register exactly `https://pa.daoplatform.ai/auth/feishu/callback`. Retain old callback and entry details for reversal. Verify Feishu visibility restricts login to the approved people. The baseline can create a member at first sign-in. Cloud mode sets EXISTING_MEMBERS_ONLY=true and refuses unrecognized identities. Block release if former private access boundaries cannot be preserved. |
| Private CRM path | Use `https://pa-api.daoplatform.ai` only as a private alias on `pa_crm_private`. No public DNS or published port. Require a trusted matching certificate, validation by CRM, existing scoped authorization, and reviewed mounts. No TLS bypass. Revert CRM origin and remove only approved new attachments after stopping consumers. |
| Networks and configuration | Only the existing edge and PA join `pa_web_private`. Only the CRM application and its PA gateway join `pa_crm_private`. Both must be isolated. Restrict `pa_feishu_egress` to approved dependencies. No change to DM VPN, firewall or node identities. Compose references pre-existing resources. Confirm host policy independently. |
| Runtime identity and data | Use approved custody for the original token encryption key, enabled Feishu identity and configuration. Supply a private target-only database connection. Preserve both stored organizations, enable only the existing active one. No automatic organization enrollment, credential creation, reauthorization or production data transfer. |

The public fragment is intentionally limited to browser and Feishu routes. It rejects Authorization-bearing traffic, CLI device login and downloads, MCP, and public health probes. The browser guide requires session validation. [agent.routes](agent.routes) is a disabled review fragment for an independently protected listener using the same origin. It is exercised only in the offline route test. Do not import it into the public listener. Restrict devices, TLS, logging and request rates independently before considering this variant. Only explicitly approved builds may display installation instructions via the exact HTTPS `VITE_OSPA_CLI_ORIGIN`. A build argument grants no access. The gateway marks personal and CRM requests separately. Neither header grants a session or bypasses identity checks. The CLI installer, alternative API clients and MCP require an independently approved restricted path and compatibility test before claiming full parity. Do not expose them anonymously. Preserve cookies, exact Origin, CSP framing, PKCE, redirect URI and idempotency headers. New host cookies require a fresh Feishu login.

## Freeze, compare and rollback

1. A confirmed primary-calendar authorization refusal (99991679) now pauses the affected connection for user consent without deleting reservations. HTTP 429 and 5xx still back off. Check the existing Feishu application's approved permissions and the actual grant separately. [Primary calendar documentation](https://open.feishu.cn/document/server-docs/calendar-v4/calendar/primary.md) lists `calendar:calendar:read` or `calendar:calendar:readonly`. Only after explicit authorization, `FEISHU_PRIMARY_SCOPE` may select one already approved read scope for a separate calendar consent. It defaults to unset. Sign-in never adds calendar permissions. Resolve the existing primary-calendar authorization error with the affected member through an approved consent flow. Distinguish a pending block without a reservation from a sent create whose reservation has no remote ID. Reconcile unknown creates, deletes and refresh results on the original side. Never disconnect the calendar to pause it. For other installations, the optional `LEGACY_PUBLIC_ORIGIN` accepts one canonical HTTPS origin solely for matching historical event markers. It sends no request to that host and never rewrites historical links. Ambiguous matches block that sync round. Old links still need a separately accepted solution.
2. Obtain a separate joint maintenance decision. Pause new CRM work, preserve pending jobs and drain in-flight calls. Restrict PA entry, stop workers, jobs, event consumption and refresh, then verify quiescence, including authenticated reads and restarts. Record a common checkpoint for both stores and any outstanding provider writes. Database locks cannot coordinate separate copies.
3. Preserve originals, grants, roles, volumes, required files, references and all backups. Use the approved private data channel only. Restore into isolated destinations. Never put a dump, secret or live record in GitHub or a build context.
4. Run `node deploy/daoplatform/pa-compare.mjs --compare` only with approved, independently verified libpq service aliases in `PA_SOURCE_SERVICE` and `PA_RESTORE_SERVICE`. Supply `PA_SOURCE_ORGS` and `PA_RESTORE_ORGS` from the two verified configurations. For CRM also supply `PA_CRM_SERVICE`, `PA_BRIDGE_ORG` and `CRM_BRIDGE_ORG`. Verify distinct endpoints, server identity and full authorized visibility. Individual read-only snapshots require a joint freeze. Exit 1 means unavailable, 2 means inconsistent, 3 means review needed and 0 means selected data checks matched. Separately verify files, secrets under custody, external state and both CRM and PA acceptance.
5. After explicit approval, start exactly one PA writer, then one CRM consumer. Check versioned activity, same-key replay and loss of a creation response across restart and edit. Pause ambiguous work instead of retrying with a new version key. Verify CRM's in-memory polling state and reconcile history beyond its replay window. Release only after the client checks below. Recheck pre-existing sites.
6. On any failed gate, stop both new producers. If no changes occurred, restore the original origin, Feishu entry, CRM destination and sole DM writer. After any new write, login, grant refresh or external side effect, freeze both sides, preserve all deltas, reconcile and verify reverse restoration before reopening DM. Image reversal cannot undo database migrations. Keep originals intact. After acceptance, verify the separate 02:00 Asia/Shanghai cloud-to-DM backup job with duplicate protection, alerting and an isolated restore.

## Acceptance record

Use approved test accounts and synthetic records. Record time, client version, device class, network, outcome and redacted counts only. Keep the release blocked until actual client evidence exists.

| Test | Pass condition | Status |
| --- | --- | --- |
| Feishu desktop and physical phone | Open from Workplace over ordinary Wi-Fi and mobile data without Tailscale. Fresh sign-in, reopen, logout, re-entry and links stay usable inside Feishu. | Pending |
| Membership and privacy | Existing IDs, roles, projects and scopes match. Reject disabled, unapproved and wrong-tenant users. No unintended account creation. | Pending |
| Calendar | Verify two-way create, edit and cancel, timed and all-day blocks, visibility, timezone, event delivery, fallback polling, historical links and no duplicates after retry. | Pending |
| CRM | One task, correct assignee and permissions, completion and reopen confirmed in both products after restart, interrupted delivery and replay. | Pending |
| Recovery | Confirm both snapshots, external effects, single consumers, recovery time and original sites. Rehearse rollback before live traffic. | Pending |
