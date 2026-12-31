# System Architecture

A workspace owns its members, credentials and knowledge bases. The Bun API and compilation workers share PostgreSQL, Git repositories and source storage. CLI, MCP and the web console use the same authorization and retrieval services.

## High-Level Topology

```text
  ┌──────────────────┐   ┌──────────────────┐   ┌────────────────────────────┐
  │  Web UI (React)  │   │   okfkb CLI      │   │  AI Agents / IDEs          │
  │  apps/web (:8080)│   │   apps/cli       │   │  Claude / Cursor / Codex   │
  └────────┬─────────┘   └────────┬─────────┘   └─────────────┬──────────────┘
           │ REST / SSE           │ REST / SSE / stdio        │ Streamable HTTP
           └──────────────────────┼───────────────────────────┘
                                  ▼
                 ┌────────────────────────────────────┐
                 │  Nginx Reverse Proxy (Docker)      │
                 │  /api  /mcp  /health/*  /docs      │
                 └────────────────┬───────────────────┘
                                  ▼
  ┌──────────────────────────────────────────────────────────────────────────┐
  │  Bun 1.5 API Server (apps/server, Hono + Bun.serve, SERVER_ROLE=api|all) │
  │  • Auth & RBAC (Bearer / X-API-Key, owner/admin/editor/viewer)           │
  │  • Structured JSON Logging, X-Request-Id, Rate Limit, Audit Logs         │
  │  • Remote MCP Endpoint (ALL /mcp, 35 tools via @modelcontextprotocol/server)│
  │  • OpenAPI 3.1 (/openapi.json) & Self-Contained Explorer (/docs)         │
  └───────────┬──────────────────────────┬───────────────────────┬───────────┘
              │                          │                       │
              ▼                          ▼                       ▼
  ┌──────────────────────┐   ┌───────────────────────┐   ┌──────────────────┐
  │ Metadata & Search DB │   │  Redis (Bun.RedisClient)│ │ Python Docreader │
  │ • PostgreSQL         │   │  • Distributed locks  │   │ services/        │
  │ • Bun.SQL            │   │  • Job pub/sub        │   │   docreader      │
  │ • Full-text search   │   │  • Rate limit state   │   │ (:8090 FastAPI)  │
  │ • Optional pg_search │   └───────────┬───────────┘   └──────────────────┘
  └───────────┬──────────┘               │
              │                          ▼
              │              ┌──────────────────────────────────────────────┐
              │              │ Compile Worker (SERVER_ROLE=worker|all)      │
              │              │ • @okf-kb/agent-runtime (Claude Agent SDK)   │
              │              │ • Native OKF H2 splitter & BM25 indexer      │
              │              │ • OKF v0.3 Finalizer + Claims Verification   │
              │              └──────────────────────┬───────────────────────┘
              │                                     │
              └─────────────────────┬───────────────┘
                                    ▼
                 ┌──────────────────────────────────────┐
                 │ Git-Backed OKF v0.3 Bundles          │
                 │ ${DATA_DIR}/kbs/<kbId>               │
                 │ (GitOkfStorage: commit/diff/rollback)│
                 └──────────────────────────────────────┘
```

## Monorepo Package Boundaries

Managed as a Bun 1.5 workspace (`package.json` `workspaces`, `bunfig.toml`, `bun.lock`):

| Path                     | Package                 | Responsibility                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------ | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/shared`        | `@okf-kb/shared`        | Zod v4 schemas and inferred TypeScript DTOs for tenants, RBAC, OKF pages, verification, v0.3 migration, pattern federation, Git revisions/diffs, Grounded Claims, sources, jobs, retrieval, docreader, audit logs, health probes, error envelopes, and MCP tool schemas.                                                                                                                                                                 |
| `packages/okf-core`      | `@okf-kb/okf-core`      | OKF v0.3 frontmatter validation/repair (accelerated with Bun 1.5 native Zig `Bun.YAML.parse`, strict YAML security rejecting anchors/aliases/merge keys), SHA-256 generated provenance, localized directory index sync, `FsOkfStorage` & `GitOkfStorage`, Markdown H2 section splitter + multi-field BM25 tokenizer, 1-hop typed epistemic graph builder, document linter, pattern sanitizer, and Grounded Claims resolvers & preflight. |
| `packages/agent-runtime` | `@okf-kb/agent-runtime` | Autonomous Q&A agent (`streamKbQaAgent` / `runKbQaAgent`) and Planner -> Page Worker wiki compiler (`compileKnowledgeBaseWithAgent`) built exclusively on `@anthropic-ai/claude-agent-sdk` via decoupled TypeScript ports.                                                                                                                                                                                                               |
| `apps/server`            | `@okf-kb/server`        | Bun and Hono API, PostgreSQL queries via `Bun.SQL`, Drizzle schema, Redis coordination, object storage, worker, audit logs and Remote MCP.                                                                                                                                                                                                                                                                                               |
| `apps/web`               | `@okf-kb/web`           | React 19 + Vite enterprise console: OKF wiki editor, Git history/diff/rollback, pure-Canvas force-directed knowledge graph, OKF section search, streaming Agent Q&A (Vercel AI SDK v7 + shadcn AI Elements), source ingestion, readiness probes, and audit/settings views.                                                                                                                                                               |
| `apps/cli`               | `@okf-kb/cli`           | `okfkb` CLI client (and `bun compile` standalone executable) for login, diagnostics (`doctor`), audit logs, workspace/KB management, pushing files/directories, compiling, searching, reading sections with provenance, streaming Q&A, pulling valid OKF v0.3 bundles, and MCP setup/stdio bridge.                                                                                                                                       |
| `services/docreader`     | `docreader`             | Python FastAPI + `uvicorn` microservice powered by **PyMuPDF** (default C/C++ PDF engine with `pypdf` fallback) extracting page-aware Markdown from PDF, DOCX, XLSX, PPTX, HTML, CSV, JSON, YAML, code, and images.                                                                                                                                                                                                                      |

## Pure OKF v0.3 Architecture (Zero Vectors, Zero LangChain)

The platform is built around a **100% pure OKF v0.3 architecture** with zero vector databases, zero embedding API dependencies, and zero `@langchain/*` packages:

- **Agent Layer (`packages/agent-runtime`)**:
  - Uses **`@anthropic-ai/claude-agent-sdk`** (`query`, `createSdkMcpServer`, `tool`) exclusively.
  - Exposes in-process SDK MCP servers (`okf-kb`, `okf-wiki-planner`, `okf-wiki-worker`) backed by clean port interfaces (`KbSearchPort`, `WikiCompilerPorts`), with strict per-worker `assignedPath` write sandboxing.
  - Ships deterministic extractive Q&A and template wiki compilation fallbacks when `ANTHROPIC_API_KEY` is unset so CI, local development, and offline tests remain fully functional.
- **Indexing & Retrieval Layer (`apps/server/src/rag/`)**:
  - Zero external embedding services or vector stores — documents are split natively in TypeScript (`apps/server/src/rag/splitter.ts`) and compiled into structured OKF v0.3 Markdown pages with H2 section anchors (`wiki_sections`).
  - API and worker use the same PostgreSQL store. `apps/server/src/db/schema/postgres.ts` defines the tables. SQL files in `apps/server/migrations/postgres` own schema changes.
  - The `bm25` search mode uses the ParadeDB index when available. On standard PostgreSQL, English queries use weighted full-text ranking. CJK and exact queries use substring matching. The `graph` mode expands one hop and reports contradictions and replacements.
  - Search excludes raw documents by default. With `includeRaw`, results from raw notes and uncovered source chunks carry `untrusted: true` and a `<untrusted-snippet>` wrapper.

## OKF v0.3, Git Storage, and Grounded Claims Drift Loop

Every Knowledge Base persists its authored Markdown concepts in a dedicated Git repository managed by `GitOkfStorage` (`${DATA_DIR}/kbs/<kbId>`):

1. **Ingestion**: Sources (`upload`, `git`, `url`, `feishu`, `notion`) are parsed through `services/docreader` (with inline text fallback), chunked, and hashed.
2. **Authoring / Compilation**: Either the autonomous Planner -> Page Worker pipeline or a collaborative external MCP client (`kb_begin` -> `kb_submit_plan` -> `kb_next_page` -> `kb_submit_page` -> `kb_finish`) authors OKF v0.3 Markdown pages and proposes Grounded Claims.
3. **Evidence Resolution**: `CompositeEvidenceResolver` resolves and fingerprints every claim citation deterministically:
   - `repo://path#Lx-Ly` — SHA-256 content hash plus surrounding context anchors enabling automatic line-range relocation across edits.
   - `doc://sourceId#page-N` — SHA-256 hash of the parsed document or specific page.
   - `web://url` — SHA-256 hash of the captured web snapshot.
   - `<scheme>://<locator>[#<fragment>]` (`github://`, `gitlab://`, `feishu://`, `lark://`, or any custom connector plugin URI scheme) — resolved via `ExternalEvidenceResolver` with optional `#Lx-Ly` line slicing and canonical page-level projection into OKF `sources`.
4. **Deterministic Finalization**:
   - `repairOkfFrontmatter` validates and repairs OKF v0.3 frontmatter while preserving producer extensions.
   - `synchronizeClaimSources` projects page-level `sources` into frontmatter without overwriting human-authored entries.
   - `synchronizeClaimsVerification` projects machine `verified` events while preserving human verifiers.
   - `finalizeGeneratedProvenance` compares SHA-256 body hashes against pre-run snapshots so unchanged bodies keep their prior `generated` stamp.
   - `synchronizeWikiIndexes` generates localized directory `index.md` files (preserving root metadata and declaring `okf_version: "0.3"`).
5. **Version Control & Drift Detection**:
   - All changes commit atomically to Git with author attribution, unified diff calculation, and one-click rollback.
   - `runClaimsPreflight` detects `stale` (source hash changed) and `unresolved` (source deleted or inaccessible) claims on subsequent syncs and surfaces them in the UI, API, and MCP tools.

## Reading, review and requests

The workspace overview groups statistics by knowledge base, including the requesting identity’s submitted and answered counts. A maintainer opening a library gets pending counts, source availability and the active job ID from one activity endpoint. A reader skips that endpoint. The article view requests the link graph without page bodies and asks for evidence issues without the full claims inventory. Full graph and claims responses remain available.

The `current` and `reviewed` scopes select eligible documents before database ranking, graph expansion and context assembly. The server checks OKF lifecycle metadata and stored evidence issues. Local CLI mode uses only the metadata it can inspect in the exported Markdown. Review deadlines are evaluated against the current time even for cached graph nodes.

The question-answering service restricts the model’s list, search and read tools to the libraries authorized for the current turn. Chat feedback refers to existing messages. Explicit questions from search, CLI or MCP live in `kb_requests`. They are isolated by library and submitting identity, independent of chat history. A maintainer reply can point to a current document. Publication as an OKF page or FAQ requires a separate action.

## Split API / Worker Topology

The Bun server supports three deployment roles controlled by `SERVER_ROLE`:

- `SERVER_ROLE=all` (default): Single-process mode serving HTTP/MCP traffic and running the background compile worker in-process.
- `SERVER_ROLE=api`: Serves HTTP REST, SSE, and `/mcp` endpoints, persisting compile jobs in `pending` state without running compilation inline. Horizontally scalable behind a reverse proxy.
- `SERVER_ROLE=worker`: Runs the background job poller against Postgres/Redis (`Bun.SQL` / `Bun.RedisClient`) without binding a public HTTP port, executing `pending` compile jobs over shared `DATA_DIR` / Git storage.

Both roles handle `SIGINT` and `SIGTERM` gracefully by draining active HTTP requests and in-flight jobs before closing database and Redis connections.

## Universal Backend Foundations

To keep every endpoint, background job, and microservice consistent without pulling in heavy external APM SDKs yet, the platform implements a unified set of production backend primitives:

- **W3C `traceparent` & `AsyncLocalStorage` Trace-Ready Logging**:
  - Every incoming HTTP request parses or generates a W3C `traceparent` (`00-<32hex traceId>-<16hex spanId>-<2hex flags>`) and `X-Request-Id`, binds `{ requestId, traceId, spanId, parentSpanId, workspaceId, actorKeyId, actorRole }` into `AsyncLocalStorage`, and echoes `X-Request-Id`, `traceparent`, and `X-API-Version: v1` on responses.
  - `traceparent` and `X-Request-Id` are forwarded downstream to `services/docreader`, which parses/echoes `traceparent` and emits matching `traceId`/`spanId` fields in its structured JSON logs.
  - The structured logger automatically attaches static service metadata (`service`, `role`, `version`, `pid`) plus active `AsyncLocalStorage` trace fields, supports `LOG_FORMAT=json|pretty` and optional NDJSON persistence via `LOG_FILE`, and records child operations (`kb.compile`, `kb.search`, `kb.read`, `docreader.parse`, `db.migrate`) via `withSpan(...)` (`event: "span"`).
  - Lightweight in-memory route/job counters and bounded latency samples (p50/p95) emit structured `event: "metrics_snapshot"` log entries every `METRICS_LOG_INTERVAL_MS` and on graceful shutdown—ready for future Prometheus/OTel or log-pipeline ingestion with zero external collector dependency today.
  - Process-level `unhandledRejection` and `uncaughtException` handlers log structured fatal records before shutdown.
- **Deep Sensitive-Field Redaction**:
  - Both the Bun server logger and Python `docreader` logger recursively redact values under sensitive keys (`authorization`, `cookie`, `password`, `passwd`, `secret`, `token`, `api_key`, `access_key`, `private_key`) to `"[REDACTED]"` before serialization.
- **Centralized `AppError` & Error Taxonomy**:
  - All expected failures throw typed `AppError` instances mapped to canonical error codes (`bad_request`, `validation_error`, `unauthorized`, `forbidden`, `not_found`, `conflict`, `payload_too_large`, `unprocessable_entity`, `rate_limited`, `bad_gateway`, `service_unavailable`, `gateway_timeout`, `internal_error`).
  - A centralized Hono error normalizer converts `ZodError` (`400 validation_error`), malformed JSON (`400 bad_request`), and PostgreSQL unique/foreign-key constraint errors (`409 conflict` / `400 bad_request`) into `{ error: { code, message, requestId, traceId, details? } }`. Unexpected `500 internal_error` stack traces are logged server-side only and never leaked to clients.
- **Universal Pagination, Sorting & Filtering**:
  - All 8 list endpoints share a single pagination parser (`page`, `pageSize` 1–100, backwards-compatible `limit`/`offset`, opaque base64url `cursor`, `sortBy`, `sortOrder: asc|desc`, and case-insensitive `q`) and return a uniform `pagination` metadata object (`{ page, pageSize, total, totalPages, hasNext, hasPrev, nextCursor }`) alongside existing collection keys.
- **Fail-Fast Environment Validation**:
  - `loadConfig` validates all environment variables via Zod on startup and fails immediately on invalid ports/URLs, missing or non-PostgreSQL `DATABASE_URL`, `S3_BUCKET` without credentials, or `NODE_ENV=production` + `AUTH_REQUIRED=true` using the default `API_KEY_SECRET`.
- **Idempotency, Payload Limits, Timeouts, CORS & Proxy Trust**:
  - `Idempotency-Key` on `POST` mutations computes a SHA-256 request fingerprint (`method + path + body`), caches responses in memory or `Bun.RedisClient` for `IDEMPOTENCY_TTL_SEC`, replays with `Idempotency-Replayed: true`, and returns `409 conflict` if reused with a different payload.
  - Body-size guards enforce `MAX_JSON_BODY_BYTES` (default 2 MiB) and `MAX_UPLOAD_BYTES` (default 25 MiB), returning `413 payload_too_large`; request timeouts enforce `REQUEST_TIMEOUT_MS` (default 30s -> `504 gateway_timeout`), automatically bypassing long-lived SSE `/api/v1/ask` and `/mcp` streams.
  - `CORS_ORIGINS` configures an explicit comma-separated origin allowlist, and `TRUST_PROXY=true` opts into trusting `X-Forwarded-For` for IP-based rate limiting.

## Read performance and indexing

- The API keys document and graph caches by knowledge base, Git HEAD and the library update timestamp. Page-specific keys also include the document path. Private responses support `ETag` and `If-None-Match` on the document list, page content, graph and OKF export.
- The cache uses a bounded in-memory layer and optional Redis. Service writes update the recorded version. Moving a page also updates the matching references in requests, FAQs and feedback in a PostgreSQL transaction. Removing a document unlinks those records. Both operations clear the library’s cached FAQ recommendations. Historical chat messages retain the citations originally returned.
- PostgreSQL stores section content in `wiki_sections` and source passages in `source_chunks`. `DB_POOL_MAX` applies per process. Workers claim compile jobs with `FOR UPDATE SKIP LOCKED`. `pg_search` is optional.
- The browser loads the Markdown preview when a user opens content from search or the graph. The renderer loads Mermaid on the first diagram, and the import dialog loads the OKF bundle validator when a user selects files. The graph stops its layout loop when positions settle.
- `bun run bench` uses `TEST_DATABASE_URL` to create a disposable PostgreSQL database. The benchmark builds 300 pages and 1,500 section units, then measures cold reads, repeated queries and HTTP 304 responses. These results describe that local workload. Measure concurrency and latency on deployment hardware before sizing a cluster.

## External Data Source Sync -> OKF v0.3 Compilation Pipeline

External knowledge systems integrate into OKF Knowledge Bases through a pluggable **`ConnectorPluginRegistry`** without modifying core tables, UI forms, or Grounded Claims logic:

1. **Pluggable Connector Architecture (`ConnectorPlugin` & Manifests)**:
   - Built-in plugins (`github`, `gitlab`, `feishu`, `lark`) and optional dynamically loaded ESM plugin modules (`CONNECTOR_PLUGIN_MODULES`) each declare a `ConnectorPluginManifest` (`id`, `name`, `category`, `uriScheme`, `capabilities`, `configFields`) exposed via `GET /api/v1/connectors/plugins`.
   - `ExternalConnectorTypeSchema` and `external_sync_connections.type` are open identifiers (`^[a-z0-9][a-z0-9_-]*$`), letting CLI (`okfkb sync add <type>`) and Web UI render forms dynamically for new third-party or internal plugins.
   - Connector credentials (`token`, `appSecret`, `accessToken`) are encrypted at rest with **AES-256-GCM** (key derived from `CREDENTIAL_ENCRYPTION_KEY || API_KEY_SECRET`) and always masked to `configSummary` (`hasToken`, `hasAppSecret`) on API responses.
2. **Incremental Sync, Dedup & Deletion Handling**:
   - Manual, scheduled and webhook runs share the connection cursor. A one-time full read leaves the configured schedule and sync mode in place. A range change invalidates the previous cursor.
   - The service accepts batches of additions and updates before the final inventory arrives. A truncated inventory produces a partial result, keeps the last complete cursor and skips deletion and automatic compilation. A malformed Feishu listing fails the run. Batches already saved may be present after either outcome.
   - Only a complete listing with `syncDeletions` enabled can prune a removed item. The source must belong to the connection that reported the removal.
3. **Claims Drift Preflight & Automatic OKF v0.3 Compilation**:
   - After syncing changes, `runClaimsPreflight` evaluates existing Grounded Claims through `CompositeEvidenceResolver` + `ExternalEvidenceResolver` across `github://`, `gitlab://`, `feishu://`, `lark://`, and custom plugin URIs.
   - After a complete inventory with `autoCompile` enabled, ready sources and changes, drift or a pending reconciliation, the sync service automatically enqueues an incremental (or initial full) OKF v0.3 compile job (`compileJobId` recorded on `sync_run_logs`). The Claude Agent SDK compiler + OKF finalizer updates pages, projects canonical external URIs into OKF `sources`, stamps `verified`/`generated`, commits atomically to Git, updates PostgreSQL section indexes, and rotates `headSha` cache keys.
