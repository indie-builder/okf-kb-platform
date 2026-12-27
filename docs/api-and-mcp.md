# API, Remote MCP, and CLI Reference

## Authentication, Request Tracing, and Error Envelope

Every API and MCP endpoint accepts workspace-scoped API keys via either header:

- `Authorization: Bearer <api-key>`
- `X-API-Key: <api-key>`

When `AUTH_REQUIRED=false` (local development default), unauthenticated requests default to the seeded `ws-default` workspace with `owner` privileges (`DEV_API_KEY`, default `okf_dev_local_key`). Set `AUTH_REQUIRED=true` in production to require valid API keys on all `/api/v1/*` and `/mcp` calls.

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

| Capability                                                                                                               | `viewer` | `editor` | `admin` | `owner` |
| ------------------------------------------------------------------------------------------------------------------------ | :------: | :------: | :-----: | :-----: |
| Health probes, OpenAPI `/openapi.json`, `/docs`                                                                          |   Yes    |   Yes    |   Yes   |   Yes   |
| List/read workspaces, KBs, pages, history, diff, graph, claims, sources, jobs                                            |   Yes    |   Yes    |   Yes   |   Yes   |
| OKF section search (`POST /api/v1/search`), section read (`POST /api/v1/read`), Q&A (`POST /api/v1/ask`, `/api/v1/chat`) |   Yes    |   Yes    |   Yes   |   Yes   |
| Edit/delete/rollback OKF pages, ingest/sync/delete sources, trigger compiles, MCP authoring                              |    No    |   Yes    |   Yes   |   Yes   |
| Create/update/delete Knowledge Bases                                                                                     |    No    |   Yes    |   Yes   |   Yes   |
| Manage workspace members, API keys, and view Audit Logs                                                                  |    No    |    No    |   Yes   |   Yes   |
| Create/modify/delete Workspaces and transfer ownership                                                                   |    No    |    No    |   No    |   Yes   |

## Health Probes & OpenAPI Discovery

| Method & Path       | Description                                                                                                                                                                   |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /health`       | Basic server status (`{ status, runtime, storageMode, version }`).                                                                                                            |
| `GET /health/live`  | Liveness probe (`{ status: "ok", uptimeSeconds }`).                                                                                                                           |
| `GET /health/ready` | Readiness probe checking Database (`SELECT 1` + `latencyMs`), Redis (`PING`), and Docreader (`/health`). Returns `200` (`ok`/`degraded`) when DB is healthy, `503` otherwise. |
| `GET /openapi.json` | Full OpenAPI 3.1 specification covering REST endpoints, probes, `/mcp`, and security schemes.                                                                                 |
| `GET /docs`         | Self-contained HTML API Explorer backed by `/openapi.json` (zero external CDN dependencies).                                                                                  |

## REST API (`/api/v1`)

### Workspaces, Members, API Keys, and Audit Logs

| Method & Path                                       | Description                                                                   |
| --------------------------------------------------- | ----------------------------------------------------------------------------- |
| `GET /api/v1/workspaces`                            | List workspaces accessible to caller.                                         |
| `POST /api/v1/workspaces`                           | Create workspace (`{ name, slug?, description? }`).                           |
| `GET /api/v1/workspaces/:wsId`                      | Get workspace metadata and member list.                                       |
| `GET /api/v1/workspaces/:wsId/overview`             | Project console overview: summary KPIs and per-KB stats (`viewer`+).          |
| `POST /api/v1/workspaces/:wsId/members`             | Add workspace member (`{ email, role, name?, userId? }`).                     |
| `PATCH /api/v1/workspaces/:wsId/members/:memberId`  | Update member RBAC role (`{ role }`).                                         |
| `DELETE /api/v1/workspaces/:wsId/members/:memberId` | Remove workspace member (`admin`+, prevents removing last `owner`).           |
| `GET /api/v1/workspaces/:wsId/api-keys`             | List workspace API keys (masked prefixes).                                    |
| `POST /api/v1/workspaces/:wsId/api-keys`            | Issue API key (`{ name, role?, scopes?, expiresAt? }`); secret returned once. |
| `DELETE /api/v1/workspaces/:wsId/api-keys/:keyId`   | Revoke API key.                                                               |
| `GET /api/v1/workspaces/:wsId/audit-logs?limit=50`  | List workspace governance audit events (`admin`/`owner`).                     |

### Knowledge Bases

| Method & Path                       | Description                                                                              |
| ----------------------------------- | ---------------------------------------------------------------------------------------- |
| `GET /api/v1/workspaces/:wsId/kbs`  | List Knowledge Bases in workspace.                                                       |
| `POST /api/v1/workspaces/:wsId/kbs` | Create KB (`{ name, slug?, description?, mode?: "docs"\|"code"\|"hybrid", language? }`). |
| `GET /api/v1/kbs/:kbId`             | Get KB metadata.                                                                         |
| `PATCH /api/v1/kbs/:kbId`           | Update KB metadata.                                                                      |
| `DELETE /api/v1/kbs/:kbId`          | Delete KB and associated metadata.                                                       |

### OKF Pages, Git History, Diff, Rollback, Graph, Claims, and Export

| Method & Path                                                      | Description                                                                                                                           |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/kbs/:kbId/pages`                                      | List OKF page summaries (`type`, `status`, `tags`, `sources`, `verified`, `generated`, `versionHash`).                                |
| `GET /api/v1/kbs/:kbId/pages/content?path=<path>`                  | Read page Markdown, frontmatter validation report, and Grounded Claims.                                                               |
| `PUT /api/v1/kbs/:kbId/pages/content`                              | Upsert page (`{ path, markdown, commitMessage? }`), repair OKF frontmatter, commit to Git, sync `index.md`, and re-index H2 sections. |
| `DELETE /api/v1/kbs/:kbId/pages/content?path=<path>`               | Delete page and commit deletion to Git.                                                                                               |
| `GET /api/v1/kbs/:kbId/pages/history?path=<path>`                  | List Git commit revisions for a page.                                                                                                 |
| `GET /api/v1/kbs/:kbId/pages/diff?path=<path>&from=<sha>&to=<sha>` | Return unified diff, additions/deletions, and before/after snapshots.                                                                 |
| `POST /api/v1/kbs/:kbId/pages/rollback`                            | Restore a page to `{ path, targetSha }` (alias `revisionSha`) and create a rollback Git commit.                                       |
| `GET /api/v1/kbs/:kbId/graph`                                      | Return `WikiGraph` (`root`, `generatedAt`, `types`, `nodes` with `links`/`backlinks`, `edges`).                                       |
| `GET /api/v1/kbs/:kbId/claims`                                     | Return all page Claims and deterministic drift issues (`stale` / `unresolved`).                                                       |
| `GET /api/v1/kbs/:kbId/export/okf`                                 | Export full OKF v0.3 bundle (`{ okfVersion: "0.3", kbId, files }`).                                                                   |

### Data Sources & Compile Jobs

| Method & Path                                   | Description                                                                                                                                                            |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/kbs/:kbId/sources`                 | List ingested data sources.                                                                                                                                            |
| `POST /api/v1/kbs/:kbId/sources`                | Ingest source via `multipart/form-data` (`file`, `name?`) or JSON (`type: upload\|git\|url\|feishu\|notion`, `name`, `uri?`, `content?`, `contentBase64?`, `config?`). |
| `POST /api/v1/kbs/:kbId/sources/:sourceId/sync` | Re-sync a source and run Claims drift preflight (`{ source, driftIssues }`).                                                                                           |
| `DELETE /api/v1/kbs/:kbId/sources/:sourceId`    | Delete a data source.                                                                                                                                                  |
| `POST /api/v1/kbs/:kbId/compile`                | Enqueue asynchronous OKF wiki compile job (`{ mode?: "full"\|"incremental", sourceIds?, language? }`, returns `202 { job }`).                                          |
| `GET /api/v1/kbs/:kbId/jobs`                    | List compile/sync jobs for a KB.                                                                                                                                       |
| `GET /api/v1/jobs/:jobId`                       | Poll individual compile job status (`pending` -> `planning` -> `generating` -> `finalizing` -> `complete` \| `failed`).                                                |

### External Data Source Sync & Connector Plugins

| Method & Path                                            | Description                                                                                                                                                    |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/connectors/plugins`                         | List all registered `ConnectorPlugin` manifests (built-in `github`, `gitlab`, `feishu`, `lark` + dynamic `CONNECTOR_PLUGIN_MODULES`) and their `configFields`. |
| `GET /api/v1/kbs/:kbId/sync-connections`                 | List external sync connections for a KB (paginated, secrets masked in `configSummary`).                                                                        |
| `POST /api/v1/kbs/:kbId/sync-connections`                | Create an external sync connection (`editor`+, supports `Idempotency-Key`, encrypts credentials at rest via AES-256-GCM).                                      |
| `PATCH /api/v1/kbs/:kbId/sync-connections/:connId`       | Update connection config, schedule (`every:1h` / cron), `status`, `autoCompile`, or `syncDeletions` (`editor`+).                                               |
| `DELETE /api/v1/kbs/:kbId/sync-connections/:connId`      | Delete an external sync connection (`editor`+).                                                                                                                |
| `POST /api/v1/kbs/:kbId/sync-connections/test`           | Test unsaved connector credentials/connectivity against the plugin (`{ type, config }`).                                                                       |
| `POST /api/v1/kbs/:kbId/sync-connections/:connId/test`   | Test a saved connection's live connectivity.                                                                                                                   |
| `POST /api/v1/kbs/:kbId/sync-connections/browse`         | Browse remote repos, projects, Wiki spaces, or Drive folders for an unsaved config (`{ type, config, parentId? }`).                                            |
| `POST /api/v1/kbs/:kbId/sync-connections/:connId/browse` | Browse remote resources for a saved connection (`{ parentId? }`).                                                                                              |
| `POST /api/v1/kbs/:kbId/sync-connections/:connId/run`    | Trigger incremental or full sync (`{ syncMode? }`, `editor`+); runs drift preflight and auto-enqueues OKF compile job (`{ syncRun, compileJob }`).             |
| `GET /api/v1/kbs/:kbId/sync-connections/:connId/logs`    | List paginated `SyncRunLog` execution history (`itemsAdded/Updated/Deleted/Skipped`, `compileJobId`, `driftIssueCount`, `traceId`).                            |

### OKF Section Retrieval & Streaming Q&A

| Method & Path         | Description                                                                                                                                                                                                                                                          |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/search` | Pure OKF H2 section search (`{ query, kbId?, workspaceId?, paths?, limit?, mode?: "bm25"\|"exact" }`; `kbIds` accepted). Uses BM25 + CJK trigram ranking (`bm25`) or exact substring matching (`exact`) with source-path boosting.                                   |
| `POST /api/v1/read`   | Exact section reader (`{ kbId, page, sections, includeProvenance? }`).                                                                                                                                                                                               |
| `POST /api/v1/ask`    | Autonomous Q&A agent (`{ kbId, question, maxTurns?, mode?, stream?, conversationHistory? }`). Streams `text/event-stream` `KbAskStreamEvent` (`tool_call`, `tool_result`, `delta`, `citations`, `done`, `error`) when `stream: true` or `Accept: text/event-stream`. |
| `POST /api/v1/chat`   | Vercel AI SDK v7 UI Message Stream (`x-vercel-ai-ui-message-stream: v1`) wrapping the Claude Agent SDK Q&A runtime for web chat components.                                                                                                                          |

## Remote Streamable HTTP MCP Server (`ALL /mcp`)

Stateless Streamable HTTP MCP endpoint compatible with Claude Code, Cursor, Codex, and Antigravity (authenticate with `Authorization: Bearer <api-key>`).

### Retrieval & Operations Tools (7)

| Tool                 | Purpose                                                                                         |
| -------------------- | ----------------------------------------------------------------------------------------------- |
| `kb_list_workspaces` | List workspaces accessible with the active API key.                                             |
| `kb_list_kbs`        | List Knowledge Bases in a workspace (`workspaceId?`).                                           |
| `kb_search`          | BM25 + CJK trigram H2 section search across a KB or workspace with optional source-path boosts. |
| `kb_read`            | Read exact Markdown sections by heading anchor with optional OKF `sources` + Claims provenance. |
| `kb_ask`             | Run autonomous Q&A over a Knowledge Base returning grounded answer and citations.               |
| `kb_ingest_source`   | Ingest a new upload, URL, Git repo, Feishu, or Notion source into a KB.                         |
| `kb_compile_status`  | Inspect compile job status (`kbId`, optional `jobId`).                                          |

### Collaborative Authoring Lifecycle Tools (6)

| Tool                     | Purpose                                                                                                                |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `kb_begin`               | Start a DB-persisted collaborative wiki authoring session (`kbId`, `mode?`, `language?`), snapshotting provenance.     |
| `kb_submit_plan`         | Register planned pages (`path`, `title`, `type?`, `description?`, `sourceIds?`) and optional removals for `sessionId`. |
| `kb_next_page`           | Claim the next unauthored page from `sessionId` along with source context.                                             |
| `kb_inspect_page_claims` | Inspect existing Grounded Claims and drift issues for a target page (`kbId`, `page`, `sessionId?`).                    |
| `kb_submit_page`         | Submit authored OKF Markdown and atomic Claim mutations (`add`/`confirm`/`update`/`retract`) for a page.               |
| `kb_finish`              | Finalize `sessionId`: run OKF frontmatter/provenance/index/claims synchronization, commit to Git, and re-index search. |

## `okfkb` CLI Reference

Config is stored in `~/.okfkb/config.json` (override with `OKFKB_CONFIG_DIR`). All network commands support `--timeout <ms>`.

```bash
# Auth & diagnostics
okfkb login --server http://localhost:3100 --api-key okf_dev_local_key [--workspace ws-default]
okfkb status [--json]
okfkb doctor [--json]
okfkb audit [--workspace <wsId>] [--page <n>] [--page-size <n>] [--sort-order asc|desc] [--limit 50] [--json]

# Workspaces & Knowledge Bases
okfkb workspace list [--page <n>] [--page-size <n>] [--sort-order asc|desc] | create <name> [--slug <slug>] [--use] | use <wsId>
okfkb kb list [--page <n>] [--page-size <n>] [--sort-order asc|desc] | create <name> [--mode docs|code|hybrid] | use <kbId> | pages | claims | graph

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

# Retrieval & streaming Q&A
okfkb search "<query>" [--kb <kbId>] [--path <hint>] [--limit 5] [--mode bm25|exact] [--json]
okfkb read <page>#<anchor> [--kb <kbId>] [--provenance] [--json]
okfkb ask "<question>" [--kb <kbId>] [--no-stream]

# MCP setup & stdio bridge
okfkb mcp install <claude|cursor|codex|antigravity> [--dry-run] [--project <path>]
okfkb mcp serve
```
