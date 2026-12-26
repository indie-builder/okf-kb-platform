# API, Remote MCP, and CLI Reference

## Authentication, Request Tracing, and Error Envelope

Every API and MCP endpoint accepts workspace-scoped API keys via either header:

- `Authorization: Bearer <api-key>`
- `X-API-Key: <api-key>`

When `AUTH_REQUIRED=false` (local development default), unauthenticated requests default to the seeded `ws-default` workspace with `owner` privileges (`DEV_API_KEY`, default `okf_dev_local_key`). Set `AUTH_REQUIRED=true` in production to require valid API keys on all `/api/v1/*` and `/mcp` calls.

### Request Tracing & Rate Limiting

- **Request ID**: Every request accepts an optional `X-Request-Id` header (or generates a UUID) and echoes `X-Request-Id` on every response and structured JSON log entry.
- **Rate Limiting**: Sliding-window per-key/IP rate limiting controlled by `RATE_LIMIT_RPM` (default `300`), emitting `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset`. Exceeded limits return HTTP `429` with `Retry-After`.
- **Standard Error Envelope**:

```json
{
  "error": {
    "code": "FORBIDDEN",
    "message": "Requires admin or owner role",
    "requestId": "req_01J..."
  }
}
```

## RBAC Permission Matrix

| Capability                                                                                          | `viewer` | `editor` | `admin` | `owner` |
| --------------------------------------------------------------------------------------------------- | :------: | :------: | :-----: | :-----: |
| Health probes, OpenAPI `/openapi.json`, `/docs`                                                     |   Yes    |   Yes    |   Yes   |   Yes   |
| List/read workspaces, KBs, pages, history, diff, graph, claims, sources, jobs                       |   Yes    |   Yes    |   Yes   |   Yes   |
| Hybrid search (`POST /api/v1/search`), section read (`POST /api/v1/read`), Q&A (`POST /api/v1/ask`) |   Yes    |   Yes    |   Yes   |   Yes   |
| Edit/delete/rollback OKF pages, ingest/sync/delete sources, trigger compiles, MCP authoring         |    No    |   Yes    |   Yes   |   Yes   |
| Create/update/delete Knowledge Bases                                                                |    No    |   Yes    |   Yes   |   Yes   |
| Manage workspace members, API keys, and view Audit Logs                                             |    No    |    No    |   Yes   |   Yes   |
| Create/modify/delete Workspaces and transfer ownership                                              |    No    |    No    |   No    |   Yes   |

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

| Method & Path                                      | Description                                                                   |
| -------------------------------------------------- | ----------------------------------------------------------------------------- |
| `GET /api/v1/workspaces`                           | List workspaces accessible to caller.                                         |
| `POST /api/v1/workspaces`                          | Create workspace (`{ name, slug?, description? }`).                           |
| `GET /api/v1/workspaces/:wsId`                     | Get workspace metadata and member list.                                       |
| `POST /api/v1/workspaces/:wsId/members`            | Add workspace member (`{ email, role, name?, userId? }`).                     |
| `PATCH /api/v1/workspaces/:wsId/members/:memberId` | Update member RBAC role (`{ role }`).                                         |
| `GET /api/v1/workspaces/:wsId/api-keys`            | List workspace API keys (masked prefixes).                                    |
| `POST /api/v1/workspaces/:wsId/api-keys`           | Issue API key (`{ name, role?, scopes?, expiresAt? }`); secret returned once. |
| `DELETE /api/v1/workspaces/:wsId/api-keys/:keyId`  | Revoke API key.                                                               |
| `GET /api/v1/workspaces/:wsId/audit-logs?limit=50` | List workspace governance audit events (`admin`/`owner`).                     |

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

### Hybrid Retrieval & Streaming Q&A

| Method & Path         | Description                                                                                                                                                                                                                                                          |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/search` | Hybrid BM25 + vector H2 section search (`{ query, kbId?, workspaceId?, paths?, limit?, mode?: "hybrid"\|"lexical"\|"semantic" }`; aliases `bm25`/`vector`, `kbIds` accepted).                                                                                        |
| `POST /api/v1/read`   | Exact section reader (`{ kbId, page, sections, includeProvenance? }`).                                                                                                                                                                                               |
| `POST /api/v1/ask`    | Autonomous Q&A agent (`{ kbId, question, maxTurns?, mode?, stream?, conversationHistory? }`). Streams `text/event-stream` `KbAskStreamEvent` (`tool_call`, `tool_result`, `delta`, `citations`, `done`, `error`) when `stream: true` or `Accept: text/event-stream`. |

## Remote Streamable HTTP MCP Server (`ALL /mcp`)

Stateless Streamable HTTP MCP endpoint compatible with Claude Code, Cursor, Codex, and Antigravity (authenticate with `Authorization: Bearer <api-key>`).

### Retrieval & Operations Tools (7)

| Tool                 | Purpose                                                                                         |
| -------------------- | ----------------------------------------------------------------------------------------------- |
| `kb_list_workspaces` | List workspaces accessible with the active API key.                                             |
| `kb_list_kbs`        | List Knowledge Bases in a workspace (`workspaceId?`).                                           |
| `kb_search`          | Hybrid H2 section search across a KB or workspace with optional source-path boosts.             |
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
okfkb audit [--workspace <wsId>] [--limit 50] [--json]

# Workspaces & Knowledge Bases
okfkb workspace list | create <name> [--slug <slug>] [--use] | use <wsId>
okfkb kb list | create <name> [--mode docs|code|hybrid] | use <kbId> | pages | claims | graph

# Ingest, compile, and export
okfkb push <fileOrDir> [--kb <kbId>] [--compile]
okfkb compile [--kb <kbId>] [--mode full|incremental] [--wait]
okfkb pull <outDir> [--kb <kbId>] [--format okf]

# Retrieval & streaming Q&A
okfkb search "<query>" [--kb <kbId>] [--path <hint>] [--limit 5] [--mode hybrid|bm25|vector] [--json]
okfkb read <page>#<anchor> [--kb <kbId>] [--provenance] [--json]
okfkb ask "<question>" [--kb <kbId>] [--no-stream]

# MCP setup & stdio bridge
okfkb mcp install <claude|cursor|codex|antigravity> [--dry-run] [--project <path>]
okfkb mcp serve
```
