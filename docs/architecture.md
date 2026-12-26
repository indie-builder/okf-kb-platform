# System Architecture

The OKF Knowledge Base Platform is a multi-tenant knowledge base and collaborative wiki platform engineered natively on **Bun 1.5.0** (`Bun.serve`, `bun:sqlite`, `Bun.SQL`, `Bun.RedisClient`, `Bun.S3Client`, `Bun.YAML`, `Bun.file`, `Bun.CryptoHasher`, `bun fmt`, `bun lint`, `bun check`, `bun compile`, `bun test`), **OKF v0.3**, **Grounded Claims**, **Git-backed revision history**, and **`@anthropic-ai/claude-agent-sdk`** autonomous agents.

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
  │  • Remote MCP Endpoint (ALL /mcp, 13 tools via @modelcontextprotocol/sdk)│
  │  • OpenAPI 3.1 (/openapi.json) & Self-Contained Explorer (/docs)         │
  └───────────┬──────────────────────────┬───────────────────────┬───────────┘
              │                          │                       │
              ▼                          ▼                       ▼
  ┌──────────────────────┐   ┌───────────────────────┐   ┌──────────────────┐
  │ Metadata & Search DB │   │  Redis (Bun.RedisClient)│ │ Python Docreader │
  │ • Drizzle ORM        │   │  • Distributed locks  │   │ services/        │
  │   (bun-sqlite/FTS5)  │   │  • Job pub/sub        │   │   docreader      │
  │ • Drizzle ORM        │   │  • Rate limit state   │   │ (:8090 FastAPI)  │
  │   (bun-sql/ParadeDB) │   └───────────┬───────────┘   └──────────────────┘
  └───────────┬──────────┘               │
              │                          ▼
              │              ┌──────────────────────────────────────────────┐
              │              │ Compile Worker (SERVER_ROLE=worker|all)      │
              │              │ • @okf-kb/agent-runtime (Claude Agent SDK)   │
              │              │ • LangChain text splitters + embeddings      │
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

| Path                     | Package                 | Responsibility                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------ | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/shared`        | `@okf-kb/shared`        | Zod v4 schemas and inferred TypeScript DTOs for tenants, RBAC, OKF pages, Git revisions/diffs, Grounded Claims, sources, jobs, retrieval, docreader, audit logs, health probes, error envelopes, and all 13 MCP tool schemas.                                                                                                                                                                                                           |
| `packages/okf-core`      | `@okf-kb/okf-core`      | OKF v0.3 frontmatter validation/repair (accelerated with Bun 1.5 native Zig `Bun.YAML.parse` and strict `yaml` fallback), SHA-256 generated provenance, localized directory index sync, `FsOkfStorage` & `GitOkfStorage`, Markdown H2 section splitter + GitHub-compatible heading slugger, graph builder, and Grounded Claims resolvers & preflight.                                                                                   |
| `packages/agent-runtime` | `@okf-kb/agent-runtime` | Autonomous Q&A agent (`streamKbQaAgent` / `runKbQaAgent`) and Planner -> Page Worker wiki compiler (`compileKnowledgeBaseWithAgent`) built exclusively on `@anthropic-ai/claude-agent-sdk` via decoupled TypeScript ports.                                                                                                                                                                                                              |
| `apps/server`            | `@okf-kb/server`        | Bun 1.5 + Hono multi-tenant API using **Drizzle ORM** (`drizzle-orm/bun-sqlite` + `drizzle-orm/bun-sql` wrapping native `Bun.SQL`, plus `drizzle-kit`), `Bun.serve`, `Bun.RedisClient`, `Bun.S3Client` (AWS S3 / MinIO / Cloudflare R2 object storage), `Bun.CryptoHasher`, versioned SQL migrations, hybrid search, LangChain RAG indexing, connectors, async compile worker, audit logging, and stateless Streamable HTTP MCP server. |
| `apps/web`               | `@okf-kb/web`           | React 19 + Vite enterprise console: OKF wiki editor, Git history/diff/rollback, pure-Canvas force-directed knowledge graph, hybrid search, streaming Agent Q&A, source ingestion, readiness probes, and audit/settings views.                                                                                                                                                                                                           |
| `apps/cli`               | `@okf-kb/cli`           | `okfkb` CLI client (and `bun compile` standalone executable) for login, diagnostics (`doctor`), audit logs, workspace/KB management, pushing files/directories, compiling, searching, reading sections with provenance, streaming Q&A, pulling valid OKF v0.3 bundles, and MCP setup/stdio bridge.                                                                                                                                      |
| `services/docreader`     | `docreader`             | Python FastAPI + `uvicorn` microservice powered by **PyMuPDF** (default C/C++ PDF engine with `pypdf` fallback) extracting page-aware Markdown from PDF, DOCX, XLSX, PPTX, HTML, CSV, JSON, YAML, code, and images.                                                                                                                                                                                                                     |

## Strict Agent vs. RAG Boundary

The platform enforces a hard architectural boundary between **autonomous agents** and **RAG plumbing**:

- **Agent Layer (`packages/agent-runtime`)**:
  - Uses **`@anthropic-ai/claude-agent-sdk`** (`query`, `createSdkMcpServer`, `tool`) exclusively.
  - Zero `@langchain/*` and zero `deepagents` dependencies.
  - Exposes in-process SDK MCP servers (`okf-kb`, `okf-wiki-planner`, `okf-wiki-worker`) backed by clean port interfaces (`KbSearchPort`, `WikiCompilerPorts`), with strict per-worker `assignedPath` write sandboxing.
  - Ships deterministic extractive Q&A and template wiki compilation fallbacks when `ANTHROPIC_API_KEY` is unset so CI, local development, and offline tests remain fully functional.
- **RAG / Indexing Layer (`apps/server/src/rag/`)**:
  - Uses LangChain solely for document chunking (`@langchain/textsplitters`) and embeddings (`@langchain/openai`, gracefully falling back to BM25-only when `OPENAI_API_KEY` is absent).
  - Never uses LangChain agent loops (`createAgent`, `createReactAgent`, `DynamicStructuredTool`).
  - Relational CRUD uses **Drizzle ORM** (`drizzle-orm/bun-sqlite` in SQLite mode and `drizzle-orm/bun-sql` over Bun 1.5 native `Bun.SQL` in Postgres mode, with typed schemas under `apps/server/src/db/schema/` and `drizzle-kit` tooling).
  - Retrieval combines weighted BM25 (`bun:sqlite` FTS5 or ParadeDB `pg_search` via `Bun.SQL`) with optional vector similarity via Reciprocal Rank Fusion (RRF) and source-path hint boosting.

## OKF v0.3, Git Storage, and Grounded Claims Drift Loop

Every Knowledge Base persists its authored Markdown concepts in a dedicated Git repository managed by `GitOkfStorage` (`${DATA_DIR}/kbs/<kbId>`):

1. **Ingestion**: Sources (`upload`, `git`, `url`, `feishu`, `notion`) are parsed through `services/docreader` (with inline text fallback), chunked, and hashed.
2. **Authoring / Compilation**: Either the autonomous Planner -> Page Worker pipeline or a collaborative external MCP client (`kb_begin` -> `kb_submit_plan` -> `kb_next_page` -> `kb_submit_page` -> `kb_finish`) authors OKF v0.3 Markdown pages and proposes Grounded Claims.
3. **Evidence Resolution**: `CompositeEvidenceResolver` resolves and fingerprints every claim citation deterministically:
   - `repo://path#Lx-Ly` — SHA-256 content hash plus surrounding context anchors enabling automatic line-range relocation across edits.
   - `doc://sourceId#page-N` — SHA-256 hash of the parsed document or specific page.
   - `web://url` — SHA-256 hash of the captured web snapshot.
4. **Deterministic Finalization**:
   - `repairOkfFrontmatter` validates and repairs OKF v0.3 frontmatter while preserving producer extensions.
   - `synchronizeClaimSources` projects page-level `sources` into frontmatter without overwriting human-authored entries.
   - `synchronizeClaimsVerification` projects machine `verified` events while preserving human verifiers.
   - `finalizeGeneratedProvenance` compares SHA-256 body hashes against pre-run snapshots so unchanged bodies keep their prior `generated` stamp.
   - `synchronizeWikiIndexes` generates localized directory `index.md` files (preserving root metadata and declaring `okf_version: "0.3"`).
5. **Version Control & Drift Detection**:
   - All changes commit atomically to Git with author attribution, unified diff calculation, and one-click rollback.
   - `runClaimsPreflight` detects `stale` (source hash changed) and `unresolved` (source deleted or inaccessible) claims on subsequent syncs and surfaces them in the UI, API, and MCP tools.

## Split API / Worker Topology

The Bun server supports three deployment roles controlled by `SERVER_ROLE`:

- `SERVER_ROLE=all` (default): Single-process mode serving HTTP/MCP traffic and running the background compile worker in-process.
- `SERVER_ROLE=api`: Serves HTTP REST, SSE, and `/mcp` endpoints, persisting compile jobs in `pending` state without running compilation inline. Horizontally scalable behind a reverse proxy.
- `SERVER_ROLE=worker`: Runs the background job poller against Postgres/Redis (`Bun.SQL` / `Bun.RedisClient`) without binding a public HTTP port, executing `pending` compile jobs over shared `DATA_DIR` / Git storage.

Both roles handle `SIGINT` and `SIGTERM` gracefully by draining active HTTP requests and in-flight jobs before closing database and Redis connections.
