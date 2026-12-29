# OKF Knowledge Base Platform

Multi-tenant enterprise Knowledge Base & Wiki platform built natively on **Bun 1.5.0**, **OKF v0.3** (Open Knowledge Format) Knowledge Compiler foundation, **Grounded Claims**, **Git-backed revision history**, zero-vector multi-field BM25 + 1-hop typed epistemic graph retrieval, and **`@anthropic-ai/claude-agent-sdk`** autonomous agents.

## Documentation

- [System Architecture](docs/architecture.md) — package boundaries, Bun 1.5 native runtime (`Bun.serve`, **Drizzle ORM** via `drizzle-orm/bun-sqlite` & `drizzle-orm/bun-sql` over `Bun.SQL`, `Bun.RedisClient`, `Bun.S3Client`, `Bun.YAML`, multi-core `bun check`), pure zero-vector OKF v0.3 Knowledge Compiler architecture (multi-field BM25 + 1-hop epistemic graph, `<untrusted-snippet>` fencing, YAML security, 10-code linter, sanitized pattern federation), Grounded Claims drift loop, and API/Worker split topology.
- [API, Remote MCP & CLI Reference](docs/api-and-mcp.md) — REST `/api/v1/*`, `/health/live`, `/health/ready`, `/openapi.json`, `/docs`, RBAC matrix, all 25 Remote MCP tools, and `okfkb` CLI usage.
- [Deployment & Operations Guide](docs/deployment.md) — local Bun 1.5 mode, Docker Compose default & split production stack, migrations, backup/restore, and security checklist.

## Monorepo Layout

```text
okf-kb-platform/
├── packages/
│   ├── shared/          # @okf-kb/shared — Zod v4 DTOs, audit/health/error envelopes, OKF v0.3 & MCP schemas
│   ├── okf-core/        # @okf-kb/okf-core — OKF v0.3 frontmatter (Bun.YAML fast path + YAML security), provenance, Git storage, epistemic graph, sections, 10-code linter, pattern sanitizer, Claims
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

Deploy a production-ready stack in 5 minutes:

```bash
cp .env.example .env

# 1. Configure secrets & first-run admin bootstrap in .env:
#    AUTH_REQUIRED=true
#    API_KEY_SECRET=$(openssl rand -hex 32)
#    DOCREADER_AUTH_TOKEN=$(openssl rand -hex 24)
#    METRICS_TOKEN=$(openssl rand -hex 24)
#    BOOTSTRAP_ADMIN_EMAIL=admin@company.com
#    BOOTSTRAP_ADMIN_PASSWORD='ChangeMe-StrongPassword123!'
#    ANTHROPIC_API_KEY=sk-ant-...

# 2. Boot single-process stack OR production split API + Worker topology
make up        # single-process server
make up-prod   # split api + worker (docker-compose.prod.yml)
```

| Service                                               | Default URL                     |
| ----------------------------------------------------- | ------------------------------- |
| Web UI & Proxy (`/api`, `/mcp`, `/health/*`, `/docs`) | `http://localhost:8080`         |
| API Server & OpenAPI Explorer                         | `http://localhost:3100/docs`    |
| Prometheus Metrics (`Bearer` / `X-Metrics-Token`)     | `http://localhost:3100/metrics` |
| Python Docreader                                      | `http://localhost:8090/health`  |

### `okfkb` CLI Quickstart

```bash
# Authenticate (password session or API key)
okfkb login --server http://localhost:8080 --email admin@company.com

# Create a KB, ingest docs, compile wiki, search (1-hop epistemic graph + BM25) & ask
okfkb kb create "Engineering Wiki" --mode hybrid --use
okfkb push ./docs --compile
okfkb search "authentication" --mode graph
okfkb ask "How does session rotation work?"

# Human verification, OKF v0.3 migration, sanitized pattern federation & backup/restore
okfkb kb verify <kbId> guides/auth.md --note "Reviewed for release"
okfkb kb migrate-v03 <kbId> --portable-links
okfkb kb share-pattern <kbId> patterns/auth-pattern.md --target-kb <sharedKbId>
okfkb kb pull-patterns <targetKbId> --from <sharedKbId>
okfkb page move guides/old.md guides/new.md
okfkb pull ./okf-backup
okfkb kb import ./okf-backup --mode merge

# Bootstrap coding-agent rules, MCP config & CI drift gates in a repo
okfkb init --profile agent --ci github
```

### Pure Zero-Vector OKF v0.3 Capabilities & Production Add-Ons

- **Zero-Vector Multi-Field BM25 + 1-Hop Epistemic Graph**: No external embedding APIs or vector databases required. Search combines bilingual `aliases`/title/heading/body BM25 + CJK trigram matching with 1-hop typed epistemic graph expansion (`SUPERSEDES` replacement promotion, `CONTRADICTS` `epistemicAlerts`, `viaEdges`, `graphBoost`, `trustTier`) and `<untrusted-snippet>` fencing for raw source fallback.
- **Human Verification, OKF v0.3 Migration & Pattern Federation**: Stamp `human-reviewed` trust tiers with newest-first `log.md` entries (`verify`), upgrade bundles with RFC-3986 portable relative `.md` links (`migrate-v03`), and exchange DLP-checked, entity-anonymized, link-defanged patterns across KBs (`patterns/share` and `patterns/pull`).
- **Prometheus Monitoring**: Scrape `GET /metrics` with `Authorization: Bearer $METRICS_TOKEN` (see [Deployment Guide](docs/deployment.md#5-prometheus-metrics--observability)).
- **OKF Disaster Recovery**: Export via `okfkb pull <dir>` or `GET /api/v1/kbs/:kbId/export/okf` and restore with `okfkb kb import <bundleJsonOrDir> --mode replace` (see [Deployment Guide](docs/deployment.md#7-backup-restore--okf-disaster-recovery)).

## Common Makefile Workflows

Run `make help` to view all targets:

- `make fmt` / `make fmt-check` / `make lint` / `make typecheck` / `make build` / `make check`
- `make build-cli-bin` — compile standalone `dist/okfkb` executable with `bun compile`
- `make migrate` — run versioned SQL migrations (`bun run db:migrate`)
- `make test-e2e` — run end-to-end test suite (`bun test tests/e2e`)
- `make up` / `make up-prod` / `make down` / `make logs` / `make clean`
