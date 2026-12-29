# API, Remote MCP, and CLI Reference

## Authentication, Request Tracing, and Error Envelope

API and Remote MCP endpoints support three authentication mechanisms (evaluated in strict precedence order):

1. **Bearer / API Key Header** (`Authorization: Bearer <token>` or `X-API-Key: <token>`):
   - Tokens starting with `okf_ses_` authenticate as a CLI/API **human session** (`kind: "session"`).
   - Other tokens (`okf_*`) authenticate as a **workspace-scoped API key** (`kind: "api_key"`) with role, optional `scopes` intersection (`role ∩ scopes`), and optional `allowedKbIds` allowlist.
2. **HttpOnly Session Cookie** (`okf_session`):
   - Issued by `POST /api/v1/auth/setup`, `POST /api/v1/auth/login` (`clientType: "web"`), `POST /api/v1/auth/register`, and `POST /api/v1/auth/invitations/:token/accept` with `HttpOnly`, `SameSite=Lax` (configurable via `COOKIE_SAME_SITE`), and sliding renewal.
   - Mutating cookie-authenticated requests (`POST`/`PUT`/`PATCH`/`DELETE`) enforce stateless CSRF checks (`Sec-Fetch-Site` + `Origin`/`Referer` allowlist).
3. **Local Development Fallback (`AUTH_REQUIRED=false`)**:
   - Unauthenticated requests default to `kind: "dev_fallback"` (`user-default-owner`, `platform_admin`, `ws-default` `owner`), and `DEV_API_KEY` (default `okf_dev_local_key`) is seeded for local tools.
   - When `AUTH_REQUIRED=true` and `NODE_ENV=production`, `DEV_API_KEY` is never seeded and is rejected if presented. Bootstrap either via `BOOTSTRAP_ADMIN_EMAIL` + `BOOTSTRAP_ADMIN_PASSWORD` or the one-time `POST /api/v1/auth/setup` flow.

Login, setup, register, and invitation acceptance endpoints are protected by a dedicated per-IP rate limiter (`10 req / 5 min`) and per-email login lockout (`5 failures / 15 min` -> `429 rate_limited` + `Retry-After`). General rate limiting hashes the `Authorization`/`X-API-Key` header or `okf_session` cookie before falling back to client IP. Idempotency keys are scoped by authenticated actor (`userId` / `apiKeyId`).

### Request Tracing, Error Taxonomy & Universal Guards

- **W3C Trace Propagation & Request ID**: Every request accepts optional `X-Request-Id` and W3C `traceparent` (`00-<32hex traceId>-<16hex spanId>-<2hex flags>`) headers (generating them when absent), echoes `X-Request-Id`, `traceparent`, and `X-API-Version: v1` (on `/api/v1/*`) on responses, binds them via `AsyncLocalStorage` across structured logs and child spans (`withSpan`), and propagates `traceparent` + `X-Request-Id` downstream to `services/docreader`.
- **Sensitive-Field Redaction & Metrics-in-Logs**: Structured logs recursively redact credentials/tokens (`authorization`, `cookie`, `password`, `secret`, `token`, `api_key`, `access_key`, `private_key` -> `"[REDACTED]"`). Route counters and p50/p95 latencies flush as structured `metrics_snapshot` log lines on `METRICS_LOG_INTERVAL_MS` and graceful shutdown (ready for future ingestion without external Prometheus/OTel SDKs).
- **Rate Limiting, CORS & Proxy Trust**: Sliding-window per-key/IP rate limiting controlled by `RATE_LIMIT_RPM` (default `300`, emitting `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`, and `429 rate_limited` + `Retry-After`). `X-Forwarded-For` is trusted only when `TRUST_PROXY=true`; `CORS_ORIGINS` controls allowed origins.
- **Body Limits, Timeouts & Idempotency**:
  - JSON payloads exceeding `MAX_JSON_BODY_BYTES` (default 2 MiB) or uploads exceeding `MAX_UPLOAD_BYTES` (default 25 MiB) return `413 payload_too_large`.
  - Requests exceeding `REQUEST_TIMEOUT_MS` (default `30000`) return `504 gateway_timeout` (SSE `/api/v1/ask` and `/mcp` streams are exempt).
  - `POST` mutations (`/api/v1/workspaces`, `/api/v1/workspaces/:wsId/kbs`, `/api/v1/kbs/:kbId/sources`, `/api/v1/kbs/:kbId/compile`) honor `Idempotency-Key` (TTL `IDEMPOTENCY_TTL_SEC`, backed by memory or `Bun.RedisClient`), replaying cached responses with `Idempotency-Replayed: true` and returning `409 conflict` if reused with a different request fingerprint.
- **Standard Error Envelope & Code Taxonomy**:

```json
{
  "error": {
    "code": "forbidden",
    "message": "Requires admin or owner role",
    "requestId": "req_01J...",
    "traceId": "4bf92f3577b34da6a3ce929d0e0e4736"
  }
}
```

Canonical error codes (`ErrorCodeSchema` in `@okf-kb/shared`): `bad_request` (400), `validation_error` (400/422), `unauthorized` (401), `forbidden` (403), `not_found` (404), `conflict` (409), `payload_too_large` (413), `unprocessable_entity` (422), `rate_limited` (429), `bad_gateway` (502), `service_unavailable` (503), `gateway_timeout` (504), `internal_error` (500). Unexpected 500 stack traces are logged server-side only and never exposed to clients.

### Universal Pagination, Sorting & Filtering

All 8 list endpoints (`GET /api/v1/workspaces`, `/workspaces/:wsId/api-keys`, `/workspaces/:wsId/audit-logs`, `/workspaces/:wsId/kbs`, `/kbs/:kbId/pages`, `/kbs/:kbId/pages/history`, `/kbs/:kbId/sources`, `/kbs/:kbId/jobs`) support:

- Query parameters: `page` (default `1`), `pageSize` (`1..100`, default `20`), backwards-compatible `limit`/`offset`, opaque base64url `cursor`, `sortBy`, `sortOrder` (`asc` | `desc`), and `q` (case-insensitive filter).
- Response metadata returned alongside existing collection fields:

```json
{
  "pagination": {
    "page": 1,
    "pageSize": 20,
    "total": 42,
    "totalPages": 3,
    "hasNext": true,
    "hasPrev": false,
    "nextCursor": "eyJvZmZzZXQiOjIwfQ"
  }
}
```

## RBAC Permission Matrix

All routes, all 25 MCP tools, and all MCP Resources enforce 16 atomic `resource:action` permissions. Workspace API keys further intersect role permissions with optional `scopes` (`kb:read`, `kb:write`, `kb:compile`, `kb:admin`, `sync:manage`, `audit:read`, `workspace:admin`, `workspace:owner`) and optional `allowedKbIds`.

| Capability                                                                                                                                     | Atomic Permission                        | `viewer` | `editor` | `admin` | `owner` |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | :------: | :------: | :-----: | :-----: |
| Health probes, OpenAPI `/openapi.json`, `/docs`, public `/api/v1/auth/*`                                                                       | Public                                   |   Yes    |   Yes    |   Yes   |   Yes   |
| View workspace, overview, member list                                                                                                          | `workspace:read`                         |   Yes    |   Yes    |   Yes   |   Yes   |
| Read KBs, pages, history, diff, graph, claims, export, sources, chunks, jobs, search, read, read/batch, context/pack, ask, chat, MCP resources | `kb:read`                                |   Yes    |   Yes    |   Yes   |   Yes   |
| List sync connections & run logs                                                                                                               | `sync:read`                              |   Yes    |   Yes    |   Yes   |   Yes   |
| Create/update Knowledge Bases, verify pages, migrate to OKF v0.3, share/pull sanitized patterns                                                | `kb:create`, `kb:update`                 |    No    |   Yes    |   Yes   |   Yes   |
| Upsert/move/delete/rollback/claims/import on OKF pages & MCP authoring (`kb_begin..kb_finish`)                                                 | `page:write`                             |    No    |   Yes    |   Yes   |   Yes   |
| Ingest/sync/delete data sources (`kb_ingest_source`)                                                                                           | `source:write`                           |    No    |   Yes    |   Yes   |   Yes   |
| Trigger KB compile jobs                                                                                                                        | `compile:run`                            |    No    |   Yes    |   Yes   |   Yes   |
| Create/update/delete/test/browse/run external sync connections                                                                                 | `sync:manage`                            |    No    |   Yes    |   Yes   |   Yes   |
| Delete Knowledge Bases & storage (`DELETE /kbs/:kbId`)                                                                                         | `kb:delete`                              |    No    |    No    |   Yes   |   Yes   |
| Update workspace metadata (`PATCH /workspaces/:wsId`)                                                                                          | `workspace:update`                       |    No    |    No    |   Yes   |   Yes   |
| Manage workspace members & invitations (anti-escalation + atomic last-owner protection)                                                        | `member:manage`                          |    No    |    No    |   Yes   |   Yes   |
| Manage workspace API keys (anti-escalation on role, scopes & `allowedKbIds`)                                                                   | `apikey:manage`                          |    No    |    No    |   Yes   |   Yes   |
| View workspace Audit Logs                                                                                                                      | `audit:read`                             |    No    |    No    |   Yes   |   Yes   |
| Delete workspace (`DELETE /workspaces/:wsId`) & transfer ownership                                                                             | `workspace:delete`, `workspace:transfer` |    No    |    No    |   No    |   Yes   |

- **Workspace creation (`POST /api/v1/workspaces`)**: Allowed for authenticated human `session` users (gated by `ALLOW_USER_WORKSPACE_CREATE`, always allowed for `platform_admin`) and local dev fallback; forbidden for workspace-scoped API keys.
- **Platform Admin (`systemRole === "platform_admin"`)**: Manages instance users via `/api/v1/admin/users*` and has break-glass `owner`-equivalent workspace access (recorded with `metadata.platformAdminOverride = true` in `audit_logs`).

## Health Probes & OpenAPI Discovery

| Method & Path       | Description                                                                                                                                                                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /health`       | Basic server status (`{ status, runtime, storageMode, version }`).                                                                                                                                                                                                  |
| `GET /health/live`  | Liveness probe (`{ status: "ok", uptimeSeconds }`).                                                                                                                                                                                                                 |
| `GET /health/ready` | Readiness probe checking Database (`SELECT 1` + `latencyMs`), Redis (`PING`), Docreader (`/health`), and reporting `capabilities` (`{ okfVersion: "0.3", epistemicGraph: true, bm25: true }`). Returns `200` (`ok`/`degraded`) when DB is healthy, `503` otherwise. |
| `GET /openapi.json` | Full OpenAPI 3.1 specification covering REST endpoints, probes, `/mcp`, and security schemes.                                                                                                                                                                       |
| `GET /docs`         | Self-contained HTML API Explorer backed by `/openapi.json` (zero external CDN dependencies).                                                                                                                                                                        |
| `GET /metrics`      | Prometheus text exposition (`text/plain; version=0.0.4; charset=utf-8`) enabled by `METRICS_ENABLED=true`. When `METRICS_TOKEN` is set, requires constant-time `Authorization: Bearer <token>` or `X-Metrics-Token: <token>` (`401` on mismatch).                   |

## REST API (`/api/v1`)

### Authentication, Sessions, Profile & Platform Admin

| Method & Path                                 | Description                                                                                                        |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `GET /api/v1/auth/status`                     | Public auth configuration (`{ authRequired, setupRequired, registrationMode, allowWorkspaceCreate, providers }`).  |
| `POST /api/v1/auth/setup`                     | One-time first-run `platform_admin` bootstrap (`{ email, name, password, workspaceName? }`) + `Set-Cookie`.        |
| `POST /api/v1/auth/login`                     | Email/password login (`{ email, password, clientType?: "web"\|"cli" }`); sets cookie for `web` or returns `token`. |
| `POST /api/v1/auth/register`                  | Public registration (`{ email, name, password }`, requires `AUTH_REGISTRATION_MODE=open`).                         |
| `GET /api/v1/auth/invitations/:token`         | Inspect pending invitation (`{ workspaceName, role, emailMasked, expiresAt, userExists }`).                        |
| `POST /api/v1/auth/invitations/:token/accept` | Accept invitation (`{ name?, password? }`), join workspace, and set session cookie.                                |
| `GET /api/v1/auth/me`                         | Active `{ principal, user, workspaces }` (with each workspace's `{ role, permissions }`) for session or API key.   |
| `POST /api/v1/auth/logout`                    | Revoke current session and clear `okf_session` cookie.                                                             |
| `POST /api/v1/auth/logout-all`                | Revoke all active sessions for the current user (`{ revokedCount }`).                                              |
| `GET /api/v1/auth/sessions`                   | List active sessions for the current user (`current: boolean`).                                                    |
| `DELETE /api/v1/auth/sessions/:sessionId`     | Revoke a specific user session.                                                                                    |
| `PATCH /api/v1/users/me`                      | Update current user `{ name?, avatarUrl? }`.                                                                       |
| `POST /api/v1/users/me/password`              | Verify `currentPassword`, update to `newPassword`, and revoke all other sessions.                                  |
| `GET /api/v1/admin/users`                     | Paginated user directory (`platform_admin` only).                                                                  |
| `PATCH /api/v1/admin/users/:userId`           | Update user `{ status?, systemRole? }` (`platform_admin`; protects sole admin & sole workspace owner).             |

### Workspaces, Invitations, Members, API Keys, and Audit Logs

| Method & Path                                           | Description                                                                                                                                                                                                 |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/workspaces`                                | List workspaces accessible to caller.                                                                                                                                                                       |
| `POST /api/v1/workspaces`                               | Create workspace (`{ name, slug?, description? }`; human session / `platform_admin`, creator=owner).                                                                                                        |
| `GET /api/v1/workspaces/:wsId`                          | Get workspace metadata and member list (`workspace:read`).                                                                                                                                                  |
| `PATCH /api/v1/workspaces/:wsId`                        | Update workspace `{ name?, description? }` (`workspace:update`, `admin`+).                                                                                                                                  |
| `DELETE /api/v1/workspaces/:wsId`                       | Delete workspace, KBs, and storage (`workspace:delete`, `owner` only).                                                                                                                                      |
| `POST /api/v1/workspaces/:wsId/transfer-ownership`      | Atomically transfer ownership (`{ targetMemberId, demoteSelfTo?: "admin"\|"editor" }`, `owner`).                                                                                                            |
| `GET /api/v1/workspaces/:wsId/overview`                 | Project console overview: summary KPIs and per-KB stats (`workspace:read`).                                                                                                                                 |
| `GET /api/v1/workspaces/:wsId/usage?days=30`            | Workspace token metering summary (`days` clamped `1..365`, `byKind`, `byKb`, `monthlyQuotaTokens`, `quotaExceeded`; `kb:read`). Compile & Q&A enforce `WORKSPACE_MONTHLY_TOKEN_QUOTA` (`429 rate_limited`). |
| `GET /api/v1/workspaces/:wsId/invitations`              | List pending workspace invitations (`member:manage`, `admin`+).                                                                                                                                             |
| `POST /api/v1/workspaces/:wsId/invitations`             | Create 7-day invitation (`{ email, role }`, returns `{ invitation, inviteUrl }`, `member:manage`).                                                                                                          |
| `DELETE /api/v1/workspaces/:wsId/invitations/:inviteId` | Revoke pending invitation (`member:manage`).                                                                                                                                                                |
| `POST /api/v1/workspaces/:wsId/members`                 | Add workspace member (`{ email, role, name?, userId? }`, `member:manage`, anti-escalation).                                                                                                                 |
| `PATCH /api/v1/workspaces/:wsId/members/:memberId`      | Update member RBAC role (`{ role }`, `member:manage`, anti-escalation & atomic last-owner guard).                                                                                                           |
| `DELETE /api/v1/workspaces/:wsId/members/:memberId`     | Remove workspace member (`member:manage`, anti-escalation & atomic last-owner guard).                                                                                                                       |
| `GET /api/v1/workspaces/:wsId/api-keys`                 | List workspace API keys (masked prefixes, `apikey:manage`).                                                                                                                                                 |
| `POST /api/v1/workspaces/:wsId/api-keys`                | Issue scoped API key (`{ name, role?, scopes?, allowedKbIds?, expiresAt? }`, `apikey:manage`).                                                                                                              |
| `DELETE /api/v1/workspaces/:wsId/api-keys/:keyId`       | Revoke API key (`apikey:manage`, anti-escalation).                                                                                                                                                          |
| `GET /api/v1/workspaces/:wsId/audit-logs?limit=50`      | List workspace governance audit events with human & key actor attribution (`audit:read`).                                                                                                                   |

### Knowledge Bases

| Method & Path                               | Description                                                                                                                                                                                                                    |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/v1/workspaces/:wsId/kbs`          | List Knowledge Bases in workspace.                                                                                                                                                                                             |
| `POST /api/v1/workspaces/:wsId/kbs`         | Create KB (`{ name, slug?, description?, mode?: "docs"\|"code"\|"hybrid", language? }`).                                                                                                                                       |
| `GET /api/v1/kbs/:kbId`                     | Get KB metadata.                                                                                                                                                                                                               |
| `PATCH /api/v1/kbs/:kbId`                   | Update KB metadata (`name`, `description`, `mode`, `language`, `qaConfig`, `protectStablePages`).                                                                                                                              |
| `DELETE /api/v1/kbs/:kbId`                  | Delete KB, section index, and Git storage (`kb:delete`, `admin`+).                                                                                                                                                             |
| `GET /api/v1/kbs/:kbId/faqs`                | List curated standard Q&A FAQs (`?enabledOnly=true`, `?q=`, `page`, `pageSize`; `kb:read`).                                                                                                                                    |
| `POST /api/v1/kbs/:kbId/faqs`               | Create a curated FAQ entry (`{ question, similarQuestions?, answer, sourcePage?, tags?, enabled? }`; `page:write`, `201`).                                                                                                     |
| `PATCH /api/v1/kbs/:kbId/faqs/:faqId`       | Update a curated FAQ entry (`page:write`).                                                                                                                                                                                     |
| `DELETE /api/v1/kbs/:kbId/faqs/:faqId`      | Delete a curated FAQ entry (`page:write`).                                                                                                                                                                                     |
| `POST /api/v1/kbs/:kbId/faqs/from-feedback` | Promote a chat feedback record into a curated FAQ (`{ feedbackId, question?, answer, similarQuestions?, sourcePage?, tags?, resolveFeedback? }`; auto-resolves feedback unless `resolveFeedback: false`, `page:write`, `201`). |

### OKF Pages, Git History, Diff, Rollback, Graph, Claims, and Export

| Method & Path                                                      | Description                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/v1/kbs/:kbId/pages`                                      | List OKF page summaries (`type`, `status`, `tags`, `sources`, `verified`, `generated`, `versionHash`).                                                                                                                                                                                                                                                                                           |
| `GET /api/v1/kbs/:kbId/pages/content?path=<path>`                  | Read page Markdown, frontmatter validation report, and Grounded Claims.                                                                                                                                                                                                                                                                                                                          |
| `PUT /api/v1/kbs/:kbId/pages/content`                              | Upsert page (`{ path, markdown, commitMessage?, force? }`), repair OKF frontmatter, commit to Git, sync `index.md`, and re-index H2 sections. Rejects with `409 proposal_required` when `protectStablePages` is enabled and an `api_key` modifies a `stable` or `verified` page without `force: true`.                                                                                           |
| `DELETE /api/v1/kbs/:kbId/pages/content?path=<path>`               | Delete page and commit deletion to Git.                                                                                                                                                                                                                                                                                                                                                          |
| `POST /api/v1/kbs/:kbId/pages/move`                                | Atomically move/rename a page (`{ fromPath, toPath, rewriteLinks?, commitMessage? }`), rewrite outbound and inbound relative `.md` links outside fenced code blocks, migrate `page_claims`, sync `index.md`, commit to Git, and re-index (`page:write`, `editor`+).                                                                                                                              |
| `GET /api/v1/kbs/:kbId/pages/history?path=<path>`                  | List Git commit revisions for a page.                                                                                                                                                                                                                                                                                                                                                            |
| `GET /api/v1/kbs/:kbId/pages/diff?path=<path>&from=<sha>&to=<sha>` | Return unified diff, additions/deletions, and before/after snapshots.                                                                                                                                                                                                                                                                                                                            |
| `POST /api/v1/kbs/:kbId/pages/verify`                              | Stamp an OKF v0.3 human verification event (`human:<id>`) elevating the page to `trustTier: "human-reviewed"`, commit to Git, reindex, and prepend a newest-first `## YYYY-MM-DD` entry to `log.md` (`{ page\|path, humanId?, note?, commitMessage? }`, returns `{ kbId, page, verifiedBy, verifiedAt, trustTier, commitSha }`, `kb:update`, `editor`+).                                         |
| `POST /api/v1/kbs/:kbId/pages/claims`                              | Apply grounded claim mutations (`{ path, operations }`, `page:write`, `editor`+).                                                                                                                                                                                                                                                                                                                |
| `POST /api/v1/kbs/:kbId/pages/check-duplicate`                     | Pre-write duplicate safety guard checking `{ path?, title, markdown, aliases?, threshold?, limit? }` against existing KB pages, returning `{ kbId, createSafety: "exists"\|"probable"\|"unknown", hasDuplicates, hasPotentialDuplicates, candidates }` (`kb:read`).                                                                                                                              |
| `POST /api/v1/kbs/:kbId/pages/rollback`                            | Restore a page to `{ path, targetSha }` (alias `revisionSha`) and create a rollback Git commit.                                                                                                                                                                                                                                                                                                  |
| `GET /api/v1/kbs/:kbId/graph`                                      | Return `WikiGraph` (`root`, `generatedAt`, `types`, `nodes` with `links`/`backlinks`/`aliases`/`trustTier`/`status`/`supersededBy`, typed epistemic `edges`).                                                                                                                                                                                                                                    |
| `GET /api/v1/kbs/:kbId/lint`                                       | Run strict OKF v0.3 bundle linter returning `{ pageCount, warnings, wantedPages }` across all 10 lint codes (`dlp_leak`, `stale_verification`, `invalid_mermaid`, `table_escaped_pipe`, `broken_link`, `orphan_page`, `expired_stale_after`, `dangling_footnote`, `invalid_attested_computation`, `reserved_file_frontmatter`; `kb:read`).                                                       |
| `POST /api/v1/kbs/:kbId/facts/sweep`                               | Tri-state fact sweep (`{ targetPath, staleClaim, newFact, applyAsProposals?, replaceRestatementsWithLink?, summary? }`) updating authoritative + restatement pages (preserving inline and fenced code spans, and optionally replacing restatements with relative links) while strictly preserving historical records (`kb:read` `200` dry-run; `page:write` `201` when proposals are created).   |
| `POST /api/v1/kbs/:kbId/migrate-v03`                               | Upgrade a KB bundle to OKF v0.3 (`{ dryRun?, portableLinks?, commitMessage? }`): migrates legacy `sources`, normalizes bare epistemic keys to `x-kc-*`, reorders `log.md` newest-first `## YYYY-MM-DD`, strips frontmatter from reserved sub-index/log files, and optionally converts `[[wikilink]]` targets to RFC-3986 relative `.md` links (`kb:update`, `editor`+).                          |
| `POST /api/v1/kbs/:kbId/patterns/share`                            | Sanitize and federate a pattern page (`{ page, targetKbId?, targetPath?, entityReplacements?, customDenylist?, allowedDomains?, dryRun? }`): blocks DLP/secret/HR/PII leaks (`blocked: true`), anonymizes entities, defangs non-allowlisted external URLs to `hxxps://`, checks target duplicate safety, and commits to the target KB (`kb:read` on source; `kb:update` on target when writing). |
| `POST /api/v1/kbs/:kbId/patterns/pull`                             | Pull sanitized pattern pages from a source KB into `:kbId` (`{ sourceKbId, prefix?, dryRun?, overwrite? }`), skipping duplicates (`skippedDuplicates`) and blocking DLP leaks (`blocked`), returning `{ targetKbId, sourceKbId, dryRun, pulled, skippedDuplicates, blocked, commitSha? }` (`kb:update` on target, `kb:read` on source).                                                          |
| `GET /api/v1/kbs/:kbId/claims`                                     | Return all page Claims and deterministic drift issues (`stale` / `unresolved`).                                                                                                                                                                                                                                                                                                                  |
| `POST /api/v1/kbs/:kbId/claims/check-diff`                         | Check a unified `gitDiff` and/or `changedFiles` against KB grounded claims and page sources, returning affected pages/claims and optional `repairPrompt` (`kb:read`).                                                                                                                                                                                                                            |
| `POST /api/v1/kbs/:kbId/proposals`                                 | Submit a draft OKF page revision proposal with unified diff, lint warnings (including `dlp_leak`), and optional claim preflight (`{ path, markdown, summary?, baseVersionHash?, claimOps?, blockOnDlp? }`, `page:write`, `201`; returns `422 unprocessable_entity` with `dlp_violation` when `blockOnDlp: true` and DLP leaks are detected).                                                     |
| `GET /api/v1/kbs/:kbId/proposals`                                  | List page revision proposals (`?status=open\|approved\|rejected\|superseded\|all`, `page`, `pageSize`; returns `{ items, pagination, openCount }`, `kb:read`).                                                                                                                                                                                                                                   |
| `GET /api/v1/kbs/:kbId/proposals/:proposalId`                      | Get a single page revision proposal (`kb:read`).                                                                                                                                                                                                                                                                                                                                                 |
| `POST /api/v1/kbs/:kbId/proposals/:proposalId/approve`             | Approve an open proposal (`{ note?, force? }`), check `baseVersionHash` (`409 version_conflict` unless `force: true`), commit to Git, apply stored `claimOps`, and re-index (`page:write`).                                                                                                                                                                                                      |
| `POST /api/v1/kbs/:kbId/proposals/:proposalId/reject`              | Reject an open proposal with optional `note` (`page:write`).                                                                                                                                                                                                                                                                                                                                     |
| `GET /api/v1/kbs/:kbId/export/okf`                                 | Export full OKF v0.3 bundle (`{ okfVersion: "0.3", kbId, files }`).                                                                                                                                                                                                                                                                                                                              |
| `POST /api/v1/kbs/:kbId/import/okf`                                | Import an OKF v0.3 bundle (`{ files: [{ path, content }], mode?: "merge"\|"replace", commitMessage? }`), enforcing `KB_MAX_PAGES`, syncing `index.md`, committing atomically to Git, and re-indexing (`page:write`, `editor`+).                                                                                                                                                                  |

### Data Sources & Compile Jobs

| Method & Path                                   | Description                                                                                                                                                                                                                             |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/kbs/:kbId/sources`                 | List ingested data sources.                                                                                                                                                                                                             |
| `POST /api/v1/kbs/:kbId/sources`                | Ingest source via `multipart/form-data` (`file`, `name?`) or JSON (`type: upload\|git\|url\|feishu\|notion`, `name`, `uri?`, `content?`, `contentBase64?`, `config?`).                                                                  |
| `POST /api/v1/kbs/:kbId/sources/:sourceId/sync` | Re-sync a source and run Claims drift preflight (`{ source, driftIssues }`).                                                                                                                                                            |
| `DELETE /api/v1/kbs/:kbId/sources/:sourceId`    | Delete a data source.                                                                                                                                                                                                                   |
| `POST /api/v1/kbs/:kbId/compile`                | Enqueue asynchronous OKF wiki compile job (`{ mode?: "full"\|"incremental", sourceIds?, language?, resumeJobId? }`, returns `202 { job }`). Passing `resumeJobId` resumes from a prior job's saved plan and completed-pages checkpoint. |
| `POST /api/v1/kbs/:kbId/reindex`                | Rebuild the zero-vector OKF v0.3 H2 section BM25/trigram search index (`page:write` / `editor`+, returns `200 { kbId, pageCount, sectionCount }`).                                                                                      |
| `GET /api/v1/kbs/:kbId/jobs`                    | List compile/sync jobs for a KB.                                                                                                                                                                                                        |
| `GET /api/v1/jobs/:jobId`                       | Poll individual compile job status (`pending` -> `planning` -> `generating` -> `finalizing` -> `complete` \| `failed`).                                                                                                                 |

### External Data Source Sync & Connector Plugins

| Method & Path                                            | Description                                                                                                                                                                                                                                         |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/connectors/plugins`                         | List all registered `ConnectorPlugin` manifests (built-in `github`, `gitlab`, `feishu`, `lark` + dynamic `CONNECTOR_PLUGIN_MODULES`) and their `configFields`.                                                                                      |
| `GET /api/v1/kbs/:kbId/sync-connections`                 | List external sync connections for a KB (paginated, secrets masked in `configSummary`).                                                                                                                                                             |
| `POST /api/v1/kbs/:kbId/sync-connections`                | Create an external sync connection (`editor`+, supports `Idempotency-Key`, encrypts credentials at rest via AES-256-GCM).                                                                                                                           |
| `PATCH /api/v1/kbs/:kbId/sync-connections/:connId`       | Update connection config, schedule (`every:1h` / cron), `status`, `autoCompile`, or `syncDeletions` (`editor`+).                                                                                                                                    |
| `DELETE /api/v1/kbs/:kbId/sync-connections/:connId`      | Delete an external sync connection (`editor`+).                                                                                                                                                                                                     |
| `POST /api/v1/kbs/:kbId/sync-connections/test`           | Test unsaved connector credentials/connectivity against the plugin (`{ type, config }`).                                                                                                                                                            |
| `POST /api/v1/kbs/:kbId/sync-connections/:connId/test`   | Test a saved connection's live connectivity.                                                                                                                                                                                                        |
| `POST /api/v1/kbs/:kbId/sync-connections/browse`         | Browse remote repos, projects, Wiki spaces, or Drive folders for an unsaved config (`{ type, config, parentId? }`).                                                                                                                                 |
| `POST /api/v1/kbs/:kbId/sync-connections/:connId/browse` | Browse remote resources for a saved connection (`{ parentId? }`).                                                                                                                                                                                   |
| `POST /api/v1/kbs/:kbId/sync-connections/:connId/run`    | Trigger incremental or full sync (`{ syncMode? }`, `editor`+); runs drift preflight and auto-enqueues OKF compile job (`{ syncRun, compileJob }`).                                                                                                  |
| `GET /api/v1/kbs/:kbId/sync-connections/:connId/logs`    | List paginated `SyncRunLog` execution history (`itemsAdded/Updated/Deleted/Skipped`, `compileJobId`, `driftIssueCount`, `traceId`).                                                                                                                 |
| `POST /api/v1/webhooks/sync/:connId`                     | Public push webhook receiver authenticated by constant-time `X-Hub-Signature-256` (GitHub, supports `X-GitHub-Event: ping`) or `X-Gitlab-Token` (GitLab) against the connection's `webhookSecret`. Returns `202 { accepted, syncRun, compileJob }`. |

### OKF Section Retrieval & Streaming Q&A

| Method & Path               | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/search`       | Zero-vector OKF v0.3 multi-field BM25 + 1-hop typed epistemic graph retrieval (`{ query, kbId?, workspaceId?, paths?, limit?, mode?: "graph"\|"bm25"\|"exact", expandHops?: 0\|1, includeRaw?: boolean }`; `kbIds` accepted; legacy `"hybrid"` mode aliases to `"graph"`). Scores bilingual `aliases`, titles, headings, tags, and prose with BM25 + CJK trigram (`bm25`), exact substring (`exact`), or 1-hop epistemic graph expansion (`graph`, promoting `SUPERSEDES` replacements, surfacing `CONTRADICTS` `epistemicAlerts`, `viaEdges`, `graphBoost`, and `trustTier`). Applies `0.4x` lifecycle demotion to `deprecated`/`archived`/`superseded` pages and surfaces `status` + `supersededBy` on hits. When `includeRaw: true`, uncompiled `source_chunks` fallback hits are ranked below OKF sections, fenced inside `<untrusted-snippet source="...">`, and tagged with `untrusted: true` (excluded when `includeRaw: false`). |
| `POST /api/v1/read`         | Exact section reader (`{ kbId, page, sections, includeProvenance? }`). Also resolves `faq/<faqId>` hits returned by FAQ-boosted search without 404.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `POST /api/v1/read/batch`   | Token-budgeted batch section reader (`{ items: [{ kbId, page, sections?, includeProvenance? }], maxTokens? }`). Deduplicates targets and packs sections up to `maxTokens` (default `6000`), returning `{ items, totalTokens, maxTokens, truncated, omittedCount }`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `POST /api/v1/context/pack` | Progressive coding-agent context assembler (`{ workspaceId?, kbId?, kbIds?, query?, activeFiles?, gitDiff?, maxTokens?, includeGraphNeighbors?, includeProvenance? }`). Reverse-matches file paths and diff headers against claims/sources, prioritizes 1-hop graph neighbors by typed epistemic edge weights (`supersedes: 0.85`, `contradicts: 0.48`, `corroborates: 0.42`, `extends: 0.38`, `complements: 0.28`, `links_to: 0.10`), surfaces `relation`, `epistemicAlert`, and lifecycle/contradiction warnings, and returns L0–L3 `packedMarkdown` plus structured metadata.                                                                                                                                                                                                                                                                                                                                                         |
| `POST /api/v1/ask`          | Autonomous Q&A agent (`{ kbId, question, maxTurns?, mode?, stream?, conversationHistory? }`). Uses zero-vector multi-field BM25 + 1-hop epistemic graph search over OKF sections. Streams `text/event-stream` `KbAskStreamEvent` (`tool_call`, `tool_result`, `delta`, `citations`, `done`, `error`) when `stream: true` or `Accept: text/event-stream`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `POST /api/v1/chat`         | Vercel AI SDK v7 UI Message Stream (`x-vercel-ai-ui-message-stream: v1`) wrapping the Claude Agent SDK Q&A runtime for web chat components.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

## Remote Streamable HTTP MCP Server (`ALL /mcp`)

Stateless Streamable HTTP MCP endpoint compatible with Claude Code, Cursor, Codex, OpenCode, and Antigravity (authenticate with `Authorization: Bearer <api-key>`, optional KB scoping via `?kbId=<kbId>` or `X-OKF-KB-Id`, and optional toolset profile via `?profile=agent|read|full` or `X-OKF-MCP-Profile`, defaulting to `full`). Exposes up to **25 tools**, **4 `okf://` resource templates**, and **5 coding-agent prompts**:

- `agent`: registers 6 high-signal coding-agent tools (`kb_context`, `kb_search`, `kb_read_batch`, `kb_check_diff`, `kb_check_duplicate`, `kb_propose_page`) + all 4 resources & 5 prompts.
- `read`: registers 4 read-only tools (`kb_context`, `kb_search`, `kb_read`, `kb_read_batch`) + all 4 resources & 5 prompts.
- `full` (default): registers all 25 tools + all 4 resources & 5 prompts.

The HTTP endpoint and CLI bridge use MCP TypeScript SDK v2 with the 2025-era initialization handshake. When an application resource lookup returns 404, the JSON-RPC error uses `-32602` and includes `error.data.status: 404`.

### Retrieval & Operations Tools (12)

| Tool                 | Purpose                                                                                                                                                                                                                                   |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kb_list_workspaces` | List workspaces accessible with the active API key.                                                                                                                                                                                       |
| `kb_list_kbs`        | List Knowledge Bases in a workspace (`workspaceId?`).                                                                                                                                                                                     |
| `kb_search`          | Pure OKF v0.3 multi-field BM25 + 1-hop typed epistemic graph search (`mode: graph\|bm25\|exact`, `expandHops: 0\|1`, `includeRaw`), returning `trustTier`, `viaEdges`, `epistemicAlerts`, and fenced `<untrusted-snippet>` raw fallbacks. |
| `kb_read`            | Read exact Markdown sections by heading anchor with optional OKF `sources` + Claims provenance.                                                                                                                                           |
| `kb_read_batch`      | Token-budgeted batch read across multiple pages/sections (`items`, `maxTokens?`), inheriting scoped `defaultKbId` per item when omitted.                                                                                                  |
| `kb_context`         | Assemble token-budgeted coding-agent context (`packedMarkdown` + budget, matched pages, typed epistemic graph neighbors, citations, warnings) from `query`/`activeFiles`/`gitDiff`.                                                       |
| `kb_ask`             | Run autonomous Q&A over a Knowledge Base returning grounded answer and citations.                                                                                                                                                         |
| `kb_ingest_source`   | Ingest a new upload, URL, Git repo, Feishu, or Notion source into a KB.                                                                                                                                                                   |
| `kb_compile_status`  | Inspect compile job status (`kbId`, optional `jobId`).                                                                                                                                                                                    |
| `kb_check_diff`      | Check a unified `gitDiff` or `changedFiles` against KB claims/sources for drift and optionally generate a Coding Agent repair prompt.                                                                                                     |
| `kb_check_duplicate` | Pre-write duplicate guard checking candidate `title`, `aliases`, and `markdown` against existing KB pages with `createSafety: "exists"\|"probable"\|"unknown"` (`kb:read`).                                                               |
| `kb_list_faqs`       | List curated FAQ standard Q&A entries for a KB (`kbId`, `enabledOnly?`, `q?`, `page?`, `pageSize?`; `full` profile only, `kb:read`).                                                                                                      |

### Collaborative Authoring, Governance & Federation Tools (13)

| Tool                     | Purpose                                                                                                                                                                                                                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kb_begin`               | Start a DB-persisted collaborative wiki authoring session (`kbId`, `mode?`, `language?`), snapshotting provenance.                                                                                                        |
| `kb_submit_plan`         | Register planned pages (`path`, `title`, `type?`, `description?`, `sourceIds?`) and optional removals for `sessionId`.                                                                                                    |
| `kb_next_page`           | Claim the next unauthored page from `sessionId` along with source context.                                                                                                                                                |
| `kb_inspect_page_claims` | Inspect existing Grounded Claims and drift issues for a target page (`kbId`, `page`, `sessionId?`).                                                                                                                       |
| `kb_submit_page`         | Submit authored OKF Markdown and atomic Claim mutations (`add`/`confirm`/`update`/`retract`) for a page.                                                                                                                  |
| `kb_finish`              | Finalize `sessionId`: run OKF frontmatter/provenance/index/claims synchronization, commit to Git, and re-index search.                                                                                                    |
| `kb_propose_page`        | Submit a draft OKF page revision proposal (unified diff + lint/DLP report + optional `blockOnDlp` + optional claim ops) for human approval.                                                                               |
| `kb_list_proposals`      | List page revision proposals for a KB filtered by status (`open`, `approved`, `rejected`, `superseded`, `all`).                                                                                                           |
| `kb_fact_sweep`          | Plan (`kb:read`) or apply as proposals (`page:write`, `applyAsProposals: true`) a tri-state fact sweep (preserving code spans and supporting `replaceRestatementsWithLink`) while strictly preserving historical records. |
| `kb_verify_page`         | Stamp an OKF v0.3 human verification event (`human:<id>`) elevating a page to `human-reviewed`, committing to Git, reindexing, and prepending `log.md`.                                                                   |
| `kb_migrate_v03`         | Upgrade a KB bundle to OKF v0.3 (`dryRun?`, `portableLinks?`, `commitMessage?`), converting `[[wikilink]]` targets to RFC-3986 relative `.md` links.                                                                      |
| `kb_share_pattern`       | Sanitize and anonymize a pattern page with DLP leak blocking, entity anonymization, and external link defanging, optionally publishing to a target KB.                                                                    |
| `kb_pull_patterns`       | Pull sanitized, non-blocked, duplicate-safe pattern pages from a source KB into a target KB (`sourceKbId`, `prefix?`, `dryRun?`, `overwrite?`).                                                                           |

### MCP Resources & Resource Templates (`okf://`)

All resources enforce RBAC `kb:read` and API key `allowedKbIds` (with `resources/list` also honoring `?kbId` / `X-OKF-KB-Id` scoping).

| URI Template                      | MIME Type          | Purpose                                                                                                                                        |
| --------------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `okf://kbs/{kbId}/index`          | `text/markdown`    | Read the KB's `index.md` (or a synthesized Markdown table of contents if absent). Enumerated in `resources/list` for accessible KBs.           |
| `okf://kbs/{kbId}/pages/{+path}`  | `text/markdown`    | Read full OKF Markdown page content; `{+path}` matches nested multi-segment paths (e.g. `architecture/auth.md`).                               |
| `okf://kbs/{kbId}/graph`          | `application/json` | Read the KB `WikiGraph` (`nodes` with links/backlinks and `edges`). Enumerated in `resources/list` for accessible KBs.                         |
| `okf://kbs/{kbId}/claims/{+path}` | `application/json` | Read grounded claims, `stale`/`unresolved` drift issues, and a preflight summary (`totalClaims`, `staleCount`, `unresolvedCount`, `hasDrift`). |

### MCP Prompts (5)

| Prompt                | Arguments                             | Purpose                                                                                                                                         |
| --------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `kb-orient-task`      | `task`, `activeFiles?`, `kbId?`       | Instructs the coding agent to call `kb_context` with `activeFiles` and `task` to orient on architecture, invariants, and modules.               |
| `kb-review-diff`      | `diff`, `kbId?`                       | Guides the agent to call `kb_context` with `gitDiff` and review for architectural drift, contract violations, and stale docs.                   |
| `kb-debug-trace`      | `symptom`, `activeFiles?`, `kbId?`    | Guides the agent to trace call paths and runbooks using `kb_context` and `kb_read_batch`.                                                       |
| `kb-update-docs`      | `summary`, `changedFiles?`, `kbId?`   | Guides the agent to inspect affected pages/claims via `kb_context` and `kb_inspect_page_claims` and update docs cleanly.                        |
| `okf_distill_session` | `kbId?`, `topic?`, `findingsSummary?` | Guides session distillation through `kb_check_duplicate`, contradiction/fact-sweep check (`kb_fact_sweep`), DLP hygiene, and `kb_propose_page`. |

## `okfkb` CLI Reference

Config is stored in `~/.okfkb/config.json` (override with `OKFKB_CONFIG_DIR`). All network commands support `--timeout <ms>`.

```bash
# Auth & diagnostics
okfkb login --server http://localhost:3100 [--email user@example.com]
okfkb login --server http://localhost:3100 --api-key okf_dev_local_key [--workspace ws-default]
okfkb whoami [--json]
okfkb logout
okfkb status [--json]
okfkb doctor [--json]
okfkb audit [--workspace <wsId>] [--page <n>] [--page-size <n>] [--sort-order asc|desc] [--limit 50] [--json]

# Workspaces & Knowledge Bases
okfkb workspace list [--page <n>] [--page-size <n>] [--sort-order asc|desc] | create <name> [--slug <slug>] [--use] | use <wsId> | usage [wsId] [--days 30] [--json]
okfkb kb list [--page <n>] [--page-size <n>] [--sort-order asc|desc] | create <name> [--mode docs|code|hybrid] | use <kbId> | pages | claims | graph | lint [kbId] [--json] | reindex [kbId] [--json]
okfkb kb verify <kbId> <page> [--human-id <id>] [--note <note>] [--message <msg>] [--json]
okfkb kb migrate-v03 <kbId> [--dry-run] [--portable-links] [--message <msg>] [--json]
okfkb kb share-pattern <kbId> <page> [--target-kb <id>] [--target-path <path>] [--dry-run] [--json]
okfkb kb pull-patterns <kbId> --from <sourceKbId> [--prefix <prefix>] [--dry-run] [--overwrite] [--json]
okfkb faq list [--kb <kbId>] [--q <query>] [--page <n>] [--page-size <n>] [--json] | add --question <q> --answer <a> [--similar <q2>]... [--source-page <path>] [--tags <csv>] [--kb <kbId>] | delete <faqId> [--kb <kbId>]
okfkb fact-sweep --target <path> --stale <oldClaim> --new <newFact> [--kb <kbId>] [--propose] [--summary <text>] [--json]

# Ingest, external sync, compile, and export
okfkb push <fileOrDir> [--kb <kbId>] [--compile]
okfkb sync plugins [--json]
okfkb sync list [--kb <kbId>] [--page <n>] [--page-size <n>] [--json]
okfkb sync add <type> --name <name> [--kb <kbId>] [--owner <o> --repo <r> | --project-id <id> | --space-id <s>] [--token <t>] [--schedule <expr>] [--config-json '<json>'] [--set key=value]
okfkb sync test <connId> [--kb <kbId>]
okfkb sync run <connId> [--kb <kbId>] [--mode incremental|full] [--wait]
okfkb sync logs <connId> [--kb <kbId>] [--page <n>] [--page-size <n>] [--json]
okfkb sync delete <connId> [--kb <kbId>]
okfkb compile [--kb <kbId>] [--mode full|incremental] [--wait]
okfkb pull <outDir> [--kb <kbId>] [--format okf]

# Retrieval & streaming Q&A (supports --local <dir> for offline OKF markdown search & context)
okfkb search "<query>" [--local <dir>] [--kb <kbId>] [--path <hint>] [--limit 5] [--mode graph|bm25|exact] [--expand-hops 0|1] [--include-raw] [--json]
okfkb context [query] [--local <dir>] [--kb <kbId>] [--files <csv>] [--diff [range]] [--max-tokens <n>] [--format markdown|json] [--json]
okfkb read <page>#<anchor> [--kb <kbId>] [--provenance] [--json]
okfkb ask "<question>" [--kb <kbId>] [--no-stream]

# Project onboarding, CI drift gate & MCP setup/stdio bridge
okfkb init [--kb <kbId>] [--profile agent|read|full] [--ci github|gitlab] [--dir <path>] [--dry-run] [--json]
okfkb mcp install <claude|cursor|codex|antigravity|opencode> [--kb <kbId>] [--profile agent|read|full] [--dry-run] [--project <path>]
okfkb mcp serve [--kb <kbId>] [--profile agent|read|full]
```
