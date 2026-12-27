# OKF Knowledge Base Platform

Multi-tenant enterprise Knowledge Base & Wiki platform built natively on **Bun 1.5.0**, **OKF v0.3** (Open Knowledge Format), **Grounded Claims**, **Git-backed revision history**, pure OKF H2 section BM25/trigram retrieval, and **`@anthropic-ai/claude-agent-sdk`** autonomous agents.

## Documentation

- [System Architecture](docs/architecture.md) — package boundaries, Bun 1.5 native runtime (`Bun.serve`, **Drizzle ORM** via `drizzle-orm/bun-sqlite` & `drizzle-orm/bun-sql` over `Bun.SQL`, `Bun.RedisClient`, `Bun.S3Client`, `Bun.YAML`, multi-core `bun check`), pure OKF v0.3 zero-vector indexing & Claude Agent SDK runtime, Grounded Claims drift loop, and API/Worker split topology.
- [API, Remote MCP & CLI Reference](docs/api-and-mcp.md) — REST `/api/v1/*`, `/health/live`, `/health/ready`, `/openapi.json`, `/docs`, RBAC matrix, all 13 Remote MCP tools, and `okfkb` CLI usage.
- [Deployment & Operations Guide](docs/deployment.md) — local Bun 1.5 mode, Docker Compose default & split production stack, migrations, backup/restore, and security checklist.

## Monorepo Layout

```text
okf-kb-platform/
├── packages/
│   ├── shared/          # @okf-kb/shared — Zod v4 DTOs, audit/health/error envelopes, 13 MCP schemas
│   ├── okf-core/        # @okf-kb/okf-core — OKF v0.3 frontmatter (Bun.YAML fast path), provenance, Git storage, graph, sections, Claims
│   └── agent-runtime/   # @okf-kb/agent-runtime — @anthropic-ai/claude-agent-sdk Q&A & wiki compiler
├── apps/
│   ├── server/          # @okf-kb/server — Bun 1.5 + Hono API, Drizzle ORM (bun-sqlite/bun-sql + drizzle-kit), Bun.RedisClient, Bun.S3Client, SQL migrations, audit logs, Remote MCP
│   ├── web/             # @okf-kb/web — React 19 + Vite console, knowledge graph, diff/rollback, Q&A, audit logs
│   └── cli/             # @okf-kb/cli — okfkb CLI & bun compile standalone binary (push, compile, search, read, ask, pull, doctor, audit, mcp)
├── services/
│   └── docreader/       # Python FastAPI + PyMuPDF document parser (PDF, DOCX, XLSX, PPTX, HTML, CSV, Markdown, OCR)
├── docker/              # Non-root multi-stage oven/bun:1.5 Dockerfiles, Nginx proxy, ParadeDB init SQL
├── docs/                # Architecture, API/MCP, and deployment guides
├── bunfig.toml          # Bun 1.5 workspace formatter, linter, and installer config
├── portless.json        # Named .localhost dev routing (okf-kb, api.okf-kb, docreader.okf-kb)
└── Makefile             # Unified dev, portless, fmt/lint/check, migrate, e2e, and Docker Compose workflows
```

## Quickstart

### Local Mode (Bun 1.5 + SQLite, Zero Docker)

Prerequisites: **Bun 1.5.0+** and **Git** (optional: `uv` for Python docreader).

```bash
cp .env.example .env
bun install
make check        # bun fmt --check + bun lint + bun check (multi-core typecheck) + build
make migrate      # apply versioned SQLite migrations
make dev          # start Bun API server (:3100) + Web UI (:5173)
```

Optional local workflows:

```bash
make dev-portless   # Run Web, API & Docreader at named .localhost URLs (okf-kb / api.okf-kb / docreader.okf-kb)
make dev-docreader  # Python FastAPI docreader (:8090)
make dev-worker     # Dedicated background compile worker (SERVER_ROLE=worker)
make build-cli-bin  # Compile standalone dist/okfkb binary via bun compile
```

With **Portless** (`portless.json`), services run at stable `.localhost` URLs without port collisions (use `PORTLESS=0 bun run dev:portless` to bypass the proxy):

```bash
make dev-portless
okfkb login --server "$(portless get api.okf-kb)" --api-key okf_dev_local_key
```

### Docker Compose (ParadeDB + Redis + Docreader + Bun 1.5 + Nginx)

```bash
cp .env.example .env

# Single-process server topology
make up

# Production split API + Worker topology (docker-compose.prod.yml)
make up-prod
```

| Service                                               | Default URL                    |
| ----------------------------------------------------- | ------------------------------ |
| Web UI & Proxy (`/api`, `/mcp`, `/health/*`, `/docs`) | `http://localhost:8080`        |
| API Server & OpenAPI Explorer                         | `http://localhost:3100/docs`   |
| Python Docreader                                      | `http://localhost:8090/health` |

## Common Makefile Workflows

Run `make help` to view all targets:

- `make fmt` / `make fmt-check` / `make lint` / `make typecheck` / `make build` / `make check`
- `make build-cli-bin` — compile standalone `dist/okfkb` executable with `bun compile`
- `make migrate` — run versioned SQL migrations (`bun run db:migrate`)
- `make test-e2e` — run end-to-end test suite (`bun test tests/e2e`)
- `make up` / `make up-prod` / `make down` / `make logs` / `make clean`
