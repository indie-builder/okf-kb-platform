# OKF Knowledge Base Platform

OKF-KB is a multi-team knowledge platform. Each workspace contains its own members, credentials and knowledge bases. Connect Feishu, Lark, GitLab or GitHub, inspect stored source text, compile Git-backed OKF v0.3 documents, then search and read them from a local agent over MCP or with `okfkb`. The built-in reader and Q&A use the same scoped knowledge.

## Documentation

- [产品定位、工作区、角色与用户动线](PRODUCT.md)
- [Google Knowledge Compiler 对照、已验证的往返结果与差距](docs/knowledge-compiler.md)
- [System architecture](docs/architecture.md) covers PostgreSQL, Git, object storage, retrieval, and worker coordination.
- [从旧 SQLite 库迁移到 PostgreSQL](docs/deployment.md#legacy-import)
- [业务场景与任务评测](docs/business-scenarios.md) covers domain pages, compilation, version checks, the agent workflow and scored tasks.
- [API, Remote MCP & CLI Reference](docs/api-and-mcp.md) — REST `/api/v1/*`, `/health/live`, `/health/ready`, `/openapi.json`, `/docs`, RBAC matrix, all 35 Remote MCP tools, and `okfkb` CLI usage.
- [Deployment & Operations Guide](docs/deployment.md) — local Bun 1.5 mode, Docker Compose default & split production stack, migrations, backup/restore, and security checklist.

## Monorepo Layout

```text
okf-kb-platform/
├── packages/
│   ├── shared/          # @okf-kb/shared — Zod v4 DTOs, audit/health/error envelopes, OKF v0.3 & MCP schemas
│   ├── okf-core/        # @okf-kb/okf-core — OKF v0.3 frontmatter (Bun.YAML fast path + YAML security), provenance, Git storage, epistemic graph, sections, document linter, pattern sanitizer, Claims
│   └── agent-runtime/   # @okf-kb/agent-runtime — @anthropic-ai/claude-agent-sdk Q&A & wiki compiler
├── apps/
│   ├── server/          # @okf-kb/server — Bun 1.5 + Hono API, PostgreSQL via Bun.SQL and Drizzle schema tools, Bun.RedisClient, Bun.S3Client, SQL migrations, audit logs, Remote MCP
│   ├── web/             # @okf-kb/web — React 19 + Vite console, knowledge graph, diff/rollback, Q&A, audit logs
│   └── cli/             # @okf-kb/cli — okfkb CLI & bun compile standalone binary (push, compile, search, read, ask, pull, doctor, audit, mcp)
├── services/
│   └── docreader/       # Python FastAPI + PyMuPDF document parser (PDF, DOCX, XLSX, PPTX, HTML, CSV, Markdown, OCR)
├── docker/              # Non-root multi-stage Bun Dockerfiles, Nginx proxy
├── docs/                # Architecture, API/MCP, and deployment guides
├── bunfig.toml          # Bun 1.5 workspace formatter, linter, and installer config
├── portless.json        # Named .localhost dev routing (okf-kb, api.okf-kb, docreader.okf-kb)
└── Makefile             # Unified dev, portless, fmt/lint/check, migrate, e2e, and Docker Compose workflows
```

## Quickstart

### Local development with PostgreSQL

Install Bun 1.5.0 or later and Git. Use an existing PostgreSQL database or start the bundled PostgreSQL 18 service. The API, worker and migration command require `DATABASE_URL`. Keep the same `DATA_DIR` and secrets when [moving an existing installation](docs/deployment.md#legacy-import).

```bash
cp -n .env.example .env.local
bun install
docker compose up -d --wait postgres
make check
make migrate
make dev
```

The API listens on `http://localhost:3100` and Vite serves the console on `http://localhost:5173`. Edit `.env.local` if your PostgreSQL address differs. The default relative data directory for the server resolves to `apps/server/data`.

`make test-e2e` and `make bench` use `TEST_DATABASE_URL`. The test role needs `CREATEDB`. Each suite creates a temporary database and drops it after the run. The offline retrieval evaluation reads fixtures without a database.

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

### Docker Compose

Compose runs PostgreSQL, Redis, Docreader, the API and Nginx. For a new local stack run `make up`. For a split API and worker, [configure production credentials](docs/deployment.md#3-production-split-api-and-worker) and run `make up-prod`. Compose uses `postgres:5432` on its internal network. Leave `DATABASE_URL` unset in the Compose environment unless the API and worker should use an external PostgreSQL server.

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
okfkb search "authentication" --trust current
okfkb context "session rotation" --trust reviewed --json
okfkb request list --status answered
okfkb source list
okfkb source read "$SOURCE_ID"
okfkb mcp install codex --workspace "$WORKSPACE_ID" --kb "$KB_ID" --profile read --dry-run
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

### Daily use

| Goal                      | Starting point                                                                                                                                                                                                                          |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Find a policy             | Choose a workspace, search across libraries, and follow a result to its source. Choose `current` for active OKF documents or `reviewed` for current documents with a valid human review.                                                |
| Keep a library up to date | Connect a remote source or upload a file. Check the saved original, compile and inspect the resulting OKF pages. Use workspace tasks to recover interrupted syncs, review drafts, renew expired pages and investigate changed evidence. |
| Connect a local agent     | Use MCP or the CLI with the intended workspace or library. The console starts new credentials at read access. Test a query and confirm access with the credential used by the client.                                                   |
| Fill a gap                | Submit a question from an empty search, `okfkb request submit "<question>"` or `kb_request_knowledge`. Maintainers can reply with a current page. Check replies with the original account or key.                                       |

### OKF v0.3 capabilities and operations

- **Retrieval** uses weighted PostgreSQL full-text search and exact matching. Optional ParadeDB adds BM25. Graph expansion uses one-hop relationships and highlights replacements and contradictions. The [Knowledge Compiler comparison](docs/knowledge-compiler.md) describes offline retrieval and format compatibility.
- **Review** records a human check using `okfkb kb verify`. Use `--publish` to release a draft and `--stale-after` to schedule another check. An edit to the body requires another review.
- **Monitoring** exposes `GET /metrics`. See [metrics and observability](docs/deployment.md#5-prometheus-metrics--observability) for token setup.
- **Content transfer** uses `okfkb pull <dir>` and `okfkb kb import <dir> --mode merge`. To recover the full service, [back up PostgreSQL, the data directory and object storage](docs/deployment.md#7-backup-restore--okf-disaster-recovery).

## Common Makefile Workflows

Run `make help` to view all targets:

- `make fmt` / `make fmt-check` / `make lint` / `make typecheck` / `make build` / `make check`
- `make build-cli-bin` — compile standalone `dist/okfkb` executable with `bun compile`
- `make migrate` — run versioned SQL migrations (`bun run db:migrate`)
- `make test-e2e` — run unified end-to-end test suite (`system` + `web`)
- `make up` / `make up-prod` / `make down` / `make logs` / `make clean`
