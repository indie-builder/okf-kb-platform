# Deployment & Operations Guide

## 1. Local Development Mode (Bun 1.5 + SQLite, Zero Docker)

Prerequisites: **Bun 1.5.0+**, **Git**, and optionally **uv** (for the local Python docreader service).

```bash
cp .env.example .env
bun install
make check        # bun fmt --check + bun lint + typecheck + build

# Apply versioned SQLite migrations (also auto-applied on server startup)
make migrate

# Run Bun API server (:3100) and Vite Web UI (:5173) together
make dev

# Optional: run Python FastAPI docreader (:8090) in another terminal
make dev-docreader

# Optional: compile standalone okfkb native binary via bun compile
make build-cli-bin

# Verify readiness, auth, and Remote MCP end-to-end
bun --cwd apps/cli run start -- doctor
```

Interactive OpenAPI documentation is available at `http://localhost:3100/docs` (spec at `/openapi.json`).

### Portless Named `.localhost` Dev Workflow

The repository ships a root `portless.json` mapping stable `.localhost` hostnames via `portless` (`0.19.0+`):

| Service          | Portless Name      | Example URL (`portless get <name>`)                 |
| ---------------- | ------------------ | --------------------------------------------------- |
| Web UI           | `okf-kb`           | `https://okf-kb.localhost` (or `:1355` in HTTP)     |
| Bun API & MCP    | `api.okf-kb`       | `https://api.okf-kb.localhost` (or `:1355` in HTTP) |
| Python Docreader | `docreader.okf-kb` | `https://docreader.okf-kb.localhost` (or `:1355`)   |

Start all three services together (automatically wiring `DOCREADER_URL`, `OKF_API_URL`, and `NODE_EXTRA_CA_CERTS` from `portless env`):

```bash
# Single command booting docreader.okf-kb, api.okf-kb, and okf-kb
make dev-portless
# or individually:
bun run dev:portless:docreader
bun run dev:portless:server
bun run dev:portless:web

# Point okfkb CLI at the portless API route
okfkb login --server "$(portless get api.okf-kb)" --api-key okf_dev_local_key

# Inspect routes & proxy health, or run Docker Compose behind portless
make portless-list
make portless-doctor
make up-portless

# Bypass portless proxy and run directly on localhost ports (5173 / 3100 / 8090)
PORTLESS=0 bun run dev:portless
```

## 2. Docker Compose — Default Single-Process Stack

Both `docker/server.Dockerfile` and `docker/web.Dockerfile` (builder stage) use **`oven/bun:1.5`**. The default compose stack launches ParadeDB (`paradedb/paradedb:latest` with `pg_search` BM25 + `pg_trgm`), Redis 7, Python `docreader`, Bun `server` (`SERVER_ROLE=all`, non-root `bun` user), and Nginx-served Web UI (`:8080`):

```bash
cp .env.example .env
make up
make logs
```

Exposed endpoints:

- Web UI + reverse-proxied API/MCP/Docs/Health: `http://localhost:8080`
- Direct API Server: `http://localhost:3100`
- Docreader Service: `http://localhost:8090`

## 3. Production Split API / Worker Topology (5-Minute Deploy)

For horizontal scalability and workload isolation, deploy with the production override (`docker-compose.prod.yml`), which separates stateless HTTP/MCP serving (`api`, `SERVER_ROLE=api`) from heavy background wiki compilation (`worker`, `SERVER_ROLE=worker`) over shared `kb_data`, ParadeDB Postgres (`Bun.SQL`), and Redis (`Bun.RedisClient`):

```bash
cp .env.example .env
```

Edit `.env` with production secrets and first-run admin bootstrap:

```dotenv
AUTH_REQUIRED=true
API_KEY_SECRET=<32+ byte random hex>
DOCREADER_AUTH_TOKEN=<shared internal token>
METRICS_ENABLED=true
METRICS_TOKEN=<prometheus scrape token>
BOOTSTRAP_ADMIN_EMAIL=admin@company.com
BOOTSTRAP_ADMIN_PASSWORD=ChangeMe-StrongPassword123!
ANTHROPIC_API_KEY=sk-ant-...
```

> If `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PASSWORD` (10–128 chars) are set before first boot, the server idempotently creates the initial admin user and default workspace on startup. Otherwise, open `http://<host>:8080` to complete the interactive first-run `/setup` flow.

Boot the split stack and verify readiness:

```bash
make up-prod
curl -fsS http://localhost:8080/health/ready
```

Validate compose manifests without starting containers:

```bash
docker compose config --quiet
docker compose -f docker-compose.yml -f docker-compose.prod.yml config --quiet
```

To scale API replicas behind a reverse proxy/load balancer while keeping dedicated worker instances:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --scale api=2 --scale worker=2
```

### Opt-In Hybrid Semantic Search & Rerank

By default, OKF-KB runs zero-vector OKF H2 section BM25 + CJK trigram search with zero external embedding dependencies. To enable hybrid dense+BM25 retrieval and optional cross-encoder reranking, add to `.env` and restart `api` + `worker`:

```dotenv
EMBEDDING_PROVIDER=openai-compatible
EMBEDDING_API_URL=https://api.openai.com/v1/embeddings
EMBEDDING_API_KEY=sk-...
EMBEDDING_MODEL=text-embedding-3-small
EMBEDDING_DIMENSIONS=1536

RERANK_API_URL=https://api.cohere.com/v2/rerank
RERANK_API_KEY=...
RERANK_MODEL=rerank-v3.5
```

Then backfill embeddings for existing knowledge bases:

```bash
okfkb kb reindex --kb <kbId>
```

Check `GET /health/ready` (`capabilities.hybridSearch` / `capabilities.rerank`) to confirm active providers.

### `okfkb` CLI Quickstart

```bash
okfkb login --server http://localhost:8080 --email admin@company.com
okfkb doctor
okfkb kb create "Platform Docs" --mode hybrid --use
okfkb push ./docs --compile
okfkb search "deployment" --mode hybrid
okfkb ask "How do we rotate API keys?"
okfkb page move old/path.md guides/new-path.md
okfkb init --profile agent --ci github
```

## 4. Environment Variable Reference

| Variable                        | Default                   | Description                                                                                                                                                                         |
| ------------------------------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                          | `3100`                    | HTTP port bound by `apps/server` (`SERVER_ROLE=all\|api`).                                                                                                                          |
| `SERVER_ROLE`                   | `all`                     | Process role: `all` (HTTP + worker), `api` (HTTP/MCP only), `worker` (compile poller only).                                                                                         |
| `LOG_LEVEL`                     | `info`                    | Structured log verbosity: `debug`, `info`, `warn`, `error`.                                                                                                                         |
| `LOG_FORMAT`                    | `json`                    | Log output format: `json` (NDJSON, recommended for production) or `pretty` (human-readable local dev).                                                                              |
| `LOG_FILE`                      | —                         | Optional file path to append NDJSON log lines alongside stdout.                                                                                                                     |
| `METRICS_LOG_INTERVAL_MS`       | `60000`                   | Interval in ms for flushing structured `metrics_snapshot` log entries (`0` disables periodic flush; shutdown snapshot still logs).                                                  |
| `METRICS_ENABLED`               | `true`                    | Exposes Prometheus text format metrics at `GET /metrics`.                                                                                                                           |
| `METRICS_TOKEN`                 | —                         | Optional shared token protecting `GET /metrics` via `Authorization: Bearer <token>` or `X-Metrics-Token`.                                                                           |
| `STORAGE_MODE`                  | `sqlite`                  | Persistence backend: `sqlite` (Drizzle ORM `drizzle-orm/bun-sqlite` + FTS5/trigram) or `postgres` (Drizzle ORM `drizzle-orm/bun-sql` over native `Bun.SQL` + ParadeDB `pg_search`). |
| `DATA_DIR`                      | `./data`                  | Root directory for SQLite DB (`okf-kb.sqlite`), local object storage (`objects/`), and Git-backed OKF bundles (`kbs/<kbId>`).                                                       |
| `S3_BUCKET`                     | —                         | Optional S3 bucket name activating Bun 1.5 native `Bun.S3Client` (AWS S3, MinIO, Cloudflare R2) for raw source object storage.                                                      |
| `S3_ENDPOINT`                   | —                         | Optional S3-compatible endpoint URL (for MinIO or Cloudflare R2; optional when using standard AWS S3).                                                                              |
| `S3_REGION`                     | `us-east-1`               | Region passed to `Bun.S3Client`.                                                                                                                                                    |
| `S3_ACCESS_KEY_ID`              | —                         | Access key ID for `Bun.S3Client`.                                                                                                                                                   |
| `S3_SECRET_ACCESS_KEY`          | —                         | Secret access key for `Bun.S3Client`.                                                                                                                                               |
| `DATABASE_URL`                  | —                         | PostgreSQL/ParadeDB connection string (required when `STORAGE_MODE=postgres`).                                                                                                      |
| `DB_POOL_MAX`                   | `20`                      | Maximum connection pool size passed to `Bun.SQL` in PostgreSQL mode.                                                                                                                |
| `CACHE_MAX_ENTRIES`             | `2000`                    | Maximum bounded L1 in-memory LRU entries in `TieredCache`.                                                                                                                          |
| `CACHE_TTL_SEC`                 | `300`                     | TTL in seconds for L1/L2 versioned cache entries.                                                                                                                                   |
| `REDIS_URL`                     | —                         | Optional Redis URL for `Bun.RedisClient` distributed compile locks, `headSha` cluster sync, pub/sub progress, and shared rate limits.                                               |
| `DOCREADER_URL`                 | `http://localhost:8090`   | Python FastAPI + PyMuPDF docreader endpoint for high-speed PDF/DOCX/XLSX/PPTX/OCR parsing.                                                                                          |
| `DOCREADER_AUTH_TOKEN`          | —                         | Optional shared bearer token required on `docreader` parse requests (set identically on `docreader`, `api`/`server`, and `worker`).                                                 |
| `DOCREADER_TIMEOUT_MS`          | `120000`                  | HTTP timeout in ms when `server`/`worker` calls `docreader` (`5000`–`600000`).                                                                                                      |
| `DOCREADER_WORKERS`             | `1`                       | Number of `uvicorn` worker processes inside `services/docreader` (default `2` in `docker-compose.prod.yml`).                                                                        |
| `DOCREADER_MAX_UPLOAD_BYTES`    | `26214400`                | Maximum upload payload accepted by `docreader` (25 MiB; larger files return `413`).                                                                                                 |
| `COMPILE_JOB_STALE_SEC`         | `900`                     | Seconds before an orphaned `running` compile job is automatically recovered to `failed` (`60`–`86400`).                                                                             |
| `EMBEDDING_PROVIDER`            | —                         | Opt-in hybrid vector provider: `openai-compatible` or `local-hash` (unset keeps pure BM25 + trigram search).                                                                        |
| `EMBEDDING_API_URL`             | —                         | OpenAI-compatible embeddings endpoint URL (e.g. `https://api.openai.com/v1/embeddings`).                                                                                            |
| `EMBEDDING_API_KEY`             | —                         | API key for `EMBEDDING_API_URL`.                                                                                                                                                    |
| `EMBEDDING_MODEL`               | `text-embedding-3-small`  | Embedding model identifier (defaults to `local-hash` when `EMBEDDING_PROVIDER=local-hash`).                                                                                         |
| `EMBEDDING_DIMENSIONS`          | `1536`                    | Vector dimension (`32`–`4096`; defaults to `256` for `local-hash`).                                                                                                                 |
| `RERANK_API_URL`                | —                         | Optional reranker endpoint URL (Cohere/Jina/OpenAI-compatible `/rerank`).                                                                                                           |
| `RERANK_API_KEY`                | —                         | API key for `RERANK_API_URL`.                                                                                                                                                       |
| `RERANK_MODEL`                  | —                         | Reranker model name.                                                                                                                                                                |
| `WORKSPACE_MONTHLY_TOKEN_QUOTA` | `0`                       | Per-workspace monthly token quota across compile/Q&A/embedding (`0` disables quota enforcement; exceeded returns `429`).                                                            |
| `KB_MAX_PAGES`                  | `0`                       | Maximum OKF pages allowed per knowledge base (`0` disables limit; exceeded returns `422`).                                                                                          |
| `MAX_GIT_FILES`                 | `2000`                    | Maximum text/code files indexed per ingested Git repository (`50`–`10000`).                                                                                                         |
| `ANTHROPIC_API_KEY`             | —                         | Enables live `@anthropic-ai/claude-agent-sdk` Q&A and compilation agents (falls back deterministically when unset).                                                                 |
| `AUTH_REQUIRED`                 | `false`                   | When `true`, rejects unauthenticated `/api/v1/*` and `/mcp` requests with `401`.                                                                                                    |
| `BOOTSTRAP_ADMIN_EMAIL`         | —                         | Optional initial admin email provisioned automatically on first boot (must be paired with `BOOTSTRAP_ADMIN_PASSWORD`).                                                              |
| `BOOTSTRAP_ADMIN_PASSWORD`      | —                         | Optional initial admin password (`10`–`128` chars) paired with `BOOTSTRAP_ADMIN_EMAIL`.                                                                                             |
| `DEV_API_KEY`                   | `okf_dev_local_key`       | Seeded local development owner key (disable/rotate in production).                                                                                                                  |
| `API_KEY_SECRET`                | `change-me-in-production` | HMAC-SHA256 secret (`Bun.CryptoHasher`) for hashing workspace API keys (must be changed when `NODE_ENV=production` and `AUTH_REQUIRED=true`).                                       |
| `CORS_ORIGINS`                  | `*`                       | Comma-separated CORS origin allowlist (or `*` for local development).                                                                                                               |
| `TRUST_PROXY`                   | `false`                   | When `true`, trusts `X-Forwarded-For` for IP-based rate limiting behind a reverse proxy.                                                                                            |
| `MAX_JSON_BODY_BYTES`           | `2097152`                 | Maximum JSON request body size in bytes (default 2 MiB; larger payloads return `413 payload_too_large`).                                                                            |
| `MAX_UPLOAD_BYTES`              | `26214400`                | Maximum multipart upload body size in bytes (default 25 MiB; larger payloads return `413 payload_too_large`).                                                                       |
| `REQUEST_TIMEOUT_MS`            | `30000`                   | Request timeout in ms returning `504 gateway_timeout` (bypassed for SSE `/api/v1/ask` and `/mcp` streams).                                                                          |
| `IDEMPOTENCY_TTL_SEC`           | `86400`                   | Cache TTL in seconds for `Idempotency-Key` responses on `POST` mutations.                                                                                                           |
| `RATE_LIMIT_RPM`                | `300`                     | Sliding-window requests per minute per API key or client IP.                                                                                                                        |

## 5. Prometheus `/metrics` & Observability

When `METRICS_ENABLED=true` (default), `apps/server` serves Prometheus text exposition (`text/plain; version=0.0.4`) at `GET /metrics` covering HTTP requests/latency (`okf_http_requests_total`), search requests (`okf_search_requests_total`), compile jobs, and metered token consumption.

Example `prometheus.yml` scrape job:

```yaml
scrape_configs:
  - job_name: okf-kb-api
    metrics_path: /metrics
    scrape_interval: 15s
    authorization:
      type: Bearer
      credentials: "<METRICS_TOKEN>"
    static_configs:
      - targets: ["api:3100"]
```

Verify manually:

```bash
curl -fsS -H "Authorization: Bearer ${METRICS_TOKEN}" http://localhost:3100/metrics | head -n 20
```

## 6. Database Schemas & Migrations (Drizzle ORM + `drizzle-kit`)

Relational tables are modeled with **Drizzle ORM** (`apps/server/src/db/schema/sqlite.ts` via `drizzle-orm/bun-sqlite` and `apps/server/src/db/schema/postgres.ts` via `drizzle-orm/bun-sql` wrapping Bun 1.5's native `Bun.SQL`), paired with `drizzle-kit` (`apps/server/drizzle.config.ts`) for schema generation and inspection. Versioned SQL migrations live under `apps/server/migrations/sqlite/` and `apps/server/migrations/postgres/` and are tracked in the `schema_migrations` table.

- **Automatic**: Pending migrations run idempotently on server startup.
- **Explicit CLI (recommended in CI/CD pre-deploy step)**:

```bash
bun run db:migrate
# or
make migrate

# Drizzle Kit schema utilities (in apps/server)
bun --cwd apps/server run db:generate
bun --cwd apps/server run db:studio
```

## 7. Backup, Restore & OKF Disaster Recovery

State lives in two places: the relational database (metadata, search indexes, claims, FAQs, audit logs) and `${DATA_DIR}/kbs/` (authoritative Git-backed OKF v0.3 repositories).

### Logical OKF Export / Import (Portable Disaster Recovery)

Export any knowledge base as a self-contained OKF v0.3 JSON bundle or validated local directory, and restore into any instance:

```bash
# Export validated OKF directory tree
okfkb pull ./backups/kb-engineering --kb <kbId>

# Or export raw OKF JSON bundle directly via REST
curl -fsS -H "Authorization: Bearer ${OKF_API_KEY}" \
  "http://localhost:8080/api/v1/kbs/${KB_ID}/export/okf" > kb-backup.json

# Restore into a target KB (merge keeps existing pages; replace mirrors the bundle)
okfkb kb import ./backups/kb-engineering --kb <targetKbId> --mode merge
okfkb kb import ./kb-backup.json --kb <targetKbId> --mode replace --message "DR restore"
```

### Full Infrastructure Backup

- **SQLite mode**:
  ```bash
  sqlite3 "${DATA_DIR}/okf-kb.sqlite" ".backup /backups/okf-kb-$(date +%F).sqlite"
  tar -czf "/backups/kbs-$(date +%F).tar.gz" -C "${DATA_DIR}" kbs
  ```
- **Postgres / ParadeDB mode**:
  ```bash
  pg_dump "$DATABASE_URL" --format=custom -f "/backups/okf-kb-$(date +%F).dump"
  tar -czf "/backups/kbs-$(date +%F).tar.gz" -C "${DATA_DIR}" kbs
  ```

### Full Infrastructure Restore

1. Stop `api` and `worker` instances (`make down`).
2. Restore the database (`cp` SQLite backup or `pg_restore --clean --if-exists -d "$DATABASE_URL" ...`).
3. Extract the `kbs/` archive into `${DATA_DIR}/kbs`.
4. Run `make migrate`, restart services, and verify `/health/ready` returns HTTP `200` with `"status": "ok"`.

## 8. Production Security Checklist

- [ ] Set `AUTH_REQUIRED=true` and replace `API_KEY_SECRET` with a 32+ byte random secret.
- [ ] Set `DOCREADER_AUTH_TOKEN` on `docreader`, `api`/`server`, and `worker`, and set `METRICS_TOKEN` when exposing `/metrics`.
- [ ] Configure `BOOTSTRAP_ADMIN_EMAIL` / `BOOTSTRAP_ADMIN_PASSWORD` (or complete `/setup`) and revoke or avoid seeding `DEV_API_KEY` in production environments; issue least-privilege scoped keys (`viewer` / `editor` / `admin`).
- [ ] Terminate TLS in front of Nginx/API and restrict direct container ports (`postgres`, `redis`, `docreader`) to the internal Docker network.
- [ ] Keep `docker/server.Dockerfile` (`oven/bun:1.5`) and `services/docreader/Dockerfile` running as non-root users (`bun` / `docreader`).
- [ ] Configure `RATE_LIMIT_RPM`, `WORKSPACE_MONTHLY_TOKEN_QUOTA`, `KB_MAX_PAGES`, and `REDIS_URL` so limits apply consistently across horizontally scaled API replicas.
- [ ] Enforce `DOCREADER_MAX_UPLOAD_BYTES` appropriate for expected document sizes.
- [ ] Monitor `GET /health/live`, `GET /health/ready`, `GET /metrics`, structured JSON logs, and `/api/v1/workspaces/:wsId/audit-logs`.
