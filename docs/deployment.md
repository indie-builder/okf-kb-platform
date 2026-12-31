# Deployment & Operations Guide

## 1. Local development with Bun and PostgreSQL

Use Bun 1.5.0 or later and Git. Install `uv` for the optional Python document parser. If you have an existing installation, [import its data before starting the API](#legacy-import).

```bash
cp -n .env.example .env.local
bun install
docker compose up -d --wait postgres
make check
make migrate
make dev
```

For an existing PostgreSQL service, set `DATABASE_URL` in the repository root `.env.local` and skip the Compose command. Use a `postgres://` or `postgresql://` URL. Shell variables take precedence. `make dev` runs the API on port 3100 and Vite on 5173. Open `http://localhost:3100/docs` for the interactive API reference.

Set `TEST_DATABASE_URL` to a dedicated PostgreSQL test server where the test role has `CREATEDB`. The example uses the local PostgreSQL service. Run `make test-e2e` or `make bench` after building. Each run uses separate temporary databases. The split API and worker test shares one of them between its two processes. The scripts never fall back to `DATABASE_URL`.

Run `make dev-docreader` with `DOCREADER_URL=http://localhost:8090` to parse binary files locally. The Docreader uses Python 3.14 and installs dependencies from `services/docreader/uv.lock` in development, CI, and Docker. Run `make build-cli-bin` to generate `dist/okfkb`.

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

## 2. Docker Compose with a single server

Compose starts PostgreSQL 18.7, Redis 7.4.12, Docreader, the Bun server and Nginx. Keep local Bun settings in `.env.local`. Compose reads `.env`. Leave `DATABASE_URL` out of the Compose environment to use `postgres:5432`. The bundled database also listens on `127.0.0.1:5432` on the host. Set `POSTGRES_PORT` to change the host port.

If you already have a ParadeDB volume, keep `POSTGRES_IMAGE` set to the matching original image and PostgreSQL major version. To switch images, back up the database and restore it into a fresh compatible cluster. Loading a volume from another major version or a server with different extensions can prevent startup.

```bash
make up
make logs
```

Exposed endpoints:

- Web UI + reverse-proxied API/MCP/Docs/Health: `http://localhost:8080`
- Direct API Server: `http://localhost:3100`
- Docreader Service: `http://localhost:8090`

## 3. Production split API and worker

The API serves HTTP and MCP requests. The worker processes compile jobs. Both need the same PostgreSQL database, `kb_data` volume, Redis instance, object storage and credential secrets. Set these variables in the Compose `.env`. Use a URL-safe password for the bundled PostgreSQL service.

```dotenv
POSTGRES_PASSWORD=<random database password>
AUTH_REQUIRED=true
API_KEY_SECRET=<32+ byte random hex>
DOCREADER_AUTH_TOKEN=<shared internal token>
METRICS_ENABLED=true
METRICS_TOKEN=<prometheus scrape token>
BOOTSTRAP_ADMIN_EMAIL=admin@company.com
BOOTSTRAP_ADMIN_PASSWORD=<initial password>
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

### Verify knowledge retrieval

Check `GET /health/ready` for `storageMode=postgres` and `checks.database.ok=true`. The `bm25` API mode uses ParadeDB when the corresponding index is installed. Standard PostgreSQL uses weighted full-text search and supports CJK substring matching. The graph mode expands one hop. See [Knowledge Compiler compatibility](knowledge-compiler.md) for the OKF import, export and verification steps.

### `okfkb` CLI Quickstart

```bash
okfkb login --server http://localhost:8080 --email admin@company.com
okfkb doctor
okfkb kb create "Platform Docs" --mode hybrid --use
okfkb push ./docs --compile
okfkb search "deployment" --mode graph
okfkb ask "How do we rotate API keys?"
okfkb kb verify <kbId> guides/new-path.md --note "Approved by SRE"
okfkb kb migrate-v03 <kbId> --portable-links
okfkb kb share-pattern <kbId> patterns/deploy-runbook.md --target-kb <sharedKbId>
okfkb kb pull-patterns <targetKbId> --from <sharedKbId>
okfkb page move old/path.md guides/new-path.md
okfkb init --profile agent --ci github
```

## 4. Environment Variable Reference

| Variable                        | Default                        | Description                                                                                                                                                                         |
| ------------------------------- | ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                          | `3100`                         | HTTP port bound by `apps/server` (`SERVER_ROLE=all\|api`).                                                                                                                          |
| `SERVER_ROLE`                   | `all`                          | Process role: `all` (HTTP + worker), `api` (HTTP/MCP only), `worker` (compile poller only).                                                                                         |
| `LOG_LEVEL`                     | `info`                         | Structured log verbosity: `debug`, `info`, `warn`, `error`.                                                                                                                         |
| `LOG_FORMAT`                    | `json`                         | Log output format: `json` (NDJSON, recommended for production) or `pretty` (human-readable local dev).                                                                              |
| `LOG_FILE`                      | —                              | Optional file path to append NDJSON log lines alongside stdout.                                                                                                                     |
| `METRICS_LOG_INTERVAL_MS`       | `60000`                        | Interval in ms for flushing structured `metrics_snapshot` log entries (`0` disables periodic flush; shutdown snapshot still logs).                                                  |
| `METRICS_ENABLED`               | `true`                         | Exposes Prometheus text format metrics at `GET /metrics`.                                                                                                                           |
| `METRICS_TOKEN`                 | —                              | Optional shared token protecting `GET /metrics` via `Authorization: Bearer <token>` or `X-Metrics-Token`.                                                                           |
| `DATA_DIR`                      | `./data`                       | Local Git repositories, source objects and repository checkouts. The Bun server resolves relative paths under `apps/server`. Use an absolute path when changing launch directories. |
| `S3_BUCKET`                     | —                              | Optional S3 bucket name activating Bun 1.5 native `Bun.S3Client` (AWS S3, MinIO, Cloudflare R2) for raw source object storage.                                                      |
| `S3_ENDPOINT`                   | —                              | Optional S3-compatible endpoint URL (for MinIO or Cloudflare R2; optional when using standard AWS S3).                                                                              |
| `S3_REGION`                     | `us-east-1`                    | Region passed to `Bun.S3Client`.                                                                                                                                                    |
| `S3_ACCESS_KEY_ID`              | —                              | Access key ID for `Bun.S3Client`.                                                                                                                                                   |
| `S3_SECRET_ACCESS_KEY`          | —                              | Secret access key for `Bun.S3Client`.                                                                                                                                               |
| `DATABASE_URL`                  | Required                       | PostgreSQL URL shared by the API, worker and migrations.                                                                                                                            |
| `TEST_DATABASE_URL`             | Required for E2E and benchmark | Test instance and role allowed to create and drop its own temporary databases.                                                                                                      |
| `DB_POOL_MAX`                   | `20`                           | Maximum PostgreSQL connections per process. Budget for each API and worker separately.                                                                                              |
| `CACHE_MAX_ENTRIES`             | `2000`                         | Maximum bounded L1 in-memory LRU entries in `TieredCache`.                                                                                                                          |
| `CACHE_TTL_SEC`                 | `300`                          | TTL in seconds for L1/L2 versioned cache entries.                                                                                                                                   |
| `REDIS_URL`                     | —                              | Optional Redis URL for `Bun.RedisClient` distributed compile locks, `headSha` cluster sync, pub/sub progress, and shared rate limits.                                               |
| `DOCREADER_URL`                 | —                              | Python FastAPI + PyMuPDF docreader endpoint for high-speed PDF/DOCX/XLSX/PPTX/OCR parsing.                                                                                          |
| `DOCREADER_AUTH_TOKEN`          | —                              | Optional shared bearer token required on `docreader` parse requests (set identically on `docreader`, `api`/`server`, and `worker`).                                                 |
| `DOCREADER_TIMEOUT_MS`          | `120000`                       | HTTP timeout in ms when `server`/`worker` calls `docreader` (`5000`–`600000`).                                                                                                      |
| `DOCREADER_WORKERS`             | `1`                            | Number of `uvicorn` worker processes inside `services/docreader` (default `2` in `docker-compose.prod.yml`).                                                                        |
| `DOCREADER_MAX_UPLOAD_BYTES`    | `26214400`                     | Maximum upload payload accepted by `docreader` (25 MiB; larger files return `413`).                                                                                                 |
| `COMPILE_JOB_STALE_SEC`         | `900`                          | Seconds before an orphaned `running` compile job is automatically recovered to `failed` (`60`–`86400`).                                                                             |
| `WORKSPACE_MONTHLY_TOKEN_QUOTA` | `0`                            | Per-workspace monthly token quota across compile/Q&A (`0` disables quota enforcement; exceeded returns `429`).                                                                      |
| `KB_MAX_PAGES`                  | `0`                            | Maximum OKF pages allowed per knowledge base (`0` disables limit; exceeded returns `422`).                                                                                          |
| `MAX_GIT_FILES`                 | `2000`                         | Maximum text/code files indexed per ingested Git repository (`50`–`10000`).                                                                                                         |
| `ANTHROPIC_API_KEY`             | —                              | Enables live `@anthropic-ai/claude-agent-sdk` Q&A and compilation agents (falls back deterministically when unset).                                                                 |
| `AUTH_REQUIRED`                 | `false`                        | When `true`, rejects unauthenticated `/api/v1/*` and `/mcp` requests with `401`.                                                                                                    |
| `BOOTSTRAP_ADMIN_EMAIL`         | —                              | Optional initial admin email provisioned automatically on first boot (must be paired with `BOOTSTRAP_ADMIN_PASSWORD`).                                                              |
| `BOOTSTRAP_ADMIN_PASSWORD`      | —                              | Optional initial admin password (`10`–`128` chars) paired with `BOOTSTRAP_ADMIN_EMAIL`.                                                                                             |
| `DEV_API_KEY`                   | `okf_dev_local_key`            | Seeded local development owner key (disable/rotate in production).                                                                                                                  |
| `API_KEY_SECRET`                | `change-me-in-production`      | HMAC-SHA256 secret (`Bun.CryptoHasher`) for hashing workspace API keys (must be changed when `NODE_ENV=production` and `AUTH_REQUIRED=true`).                                       |
| `CORS_ORIGINS`                  | `*`                            | Comma-separated CORS origin allowlist (or `*` for local development).                                                                                                               |
| `TRUST_PROXY`                   | `false`                        | When `true`, trusts `X-Forwarded-For` for IP-based rate limiting behind a reverse proxy.                                                                                            |
| `MAX_JSON_BODY_BYTES`           | `2097152`                      | Maximum JSON request body size in bytes (default 2 MiB; larger payloads return `413 payload_too_large`).                                                                            |
| `MAX_UPLOAD_BYTES`              | `26214400`                     | Maximum multipart upload body size in bytes (default 25 MiB; larger payloads return `413 payload_too_large`).                                                                       |
| `REQUEST_TIMEOUT_MS`            | `30000`                        | Request timeout in ms returning `504 gateway_timeout` (bypassed for SSE `/api/v1/ask` and `/mcp` streams).                                                                          |
| `IDEMPOTENCY_TTL_SEC`           | `86400`                        | Cache TTL in seconds for `Idempotency-Key` responses on `POST` mutations.                                                                                                           |
| `RATE_LIMIT_RPM`                | `300`                          | Sliding-window requests per minute per API key or client IP.                                                                                                                        |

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

## 6. PostgreSQL schema and migrations

`apps/server/src/db/schema/postgres.ts` models the tables. The API and worker use `Bun.SQL`. On startup they take a PostgreSQL advisory lock and apply SQL files under `apps/server/migrations/postgres` in order, inside one transaction. The default workspace, users and memberships are initialized in that same transaction. The `schema_migrations` table records committed versions. Run `bun run db:migrate` to apply pending versions before deploying. Migration `0014` unwraps JSON objects and arrays previously written as JSONB strings. Migration `0015` adds `kb_requests` for explicitly submitted knowledge requests and their replies. Deploy the migrated API before serving the new console. Include this table in PostgreSQL backups. It is outside the Markdown export.

Use `bun --cwd apps/server run db:generate` to generate SQL or `bun --cwd apps/server run db:studio` to inspect the configured database.

### Legacy import

旧 SQLite 仅用于一次性导入。旧库的 23 张业务表按原始数据导入，PostgreSQL 新增的 `kb_requests` 初始为空。服务和测试只连接 PostgreSQL。`db:migrate` 只管理 PG 表结构，切换连接地址不会自动复制旧数据。

1. 停止旧服务和 Worker，备份 SQLite 文件、同名的 `-wal`、`-shm` 文件和整个 `DATA_DIR`。原文保存在 `objects/` 或外部对象存储，OKF 文档和 Git 历史在 `kbs/`，本地 Git 检出在 `repos/`。保留原目录路径、对象存储配置、`API_KEY_SECRET` 和 `CREDENTIAL_ENCRYPTION_KEY`。
2. 从仓库根目录预检一份旧库。命令以只读方式检查版本、业务表列、外键和行数。支持 `0011_faq_usage` 和 `0012_drop_embeddings`。如果存在多份数据库，分别预检，按工作区、知识库和资料数量辨认要迁移的那份。

```bash
bun run db:import-sqlite --source apps/server/data/okf-kb.sqlite
```

3. 为选中的源库准备一个空的 PostgreSQL 数据库。将 `DATABASE_URL` 指向该库。先导入再启动 API 或 Worker，首次启动会创建默认工作区。多份旧库应使用不同的目标库，工具不合并同名工作区。
4. 加上 `--apply` 执行导入。工具在同一事务中创建或更新表结构，拒绝写入已有业务数据的库，按依赖顺序复制 23 张业务表并核对行数。章节编号由 PG 生成。旧的全文索引、向量缓存和迁移记录不会复制。任一步失败，事务回滚，源库保持只读。

```bash
bun run db:import-sqlite --source apps/server/data/okf-kb.sqlite --apply
```

5. 使用原有 `DATA_DIR` 和密钥启动应用，核对成员、知识库和原文。用旧会话或 API 密钥执行 `okfkb doctor`，再用 `okfkb search` 和 `okfkb read` 检查一篇带来源的文档。验收前保留旧库及其备份。

## 7. Backup, Restore & OKF Disaster Recovery

Back up PostgreSQL, the entire `DATA_DIR`, and any external object store. Keep encryption keys and authentication secrets available to the restored service.

### Transfer OKF content

Use a Markdown directory or JSON bundle to copy documents to another library. Export includes the Markdown files in the knowledge package, including any imported `raw/` files. A bundle omits separate source objects, connector credentials and schedules, members, chat history, knowledge requests, review queues and the Git revision history. Links to platform-managed sources may require the original storage.

Prefer `merge` to keep pages outside the bundle. `replace` removes existing document pages missing from the incoming package, which also clears their links from knowledge requests, FAQs and feedback. Other raw files and directory indexes may remain. Use a separate empty library to verify a restore.

```bash
# Export validated OKF directory tree
okfkb pull ./backups/kb-engineering --kb <kbId>

# Or export raw OKF JSON bundle directly via REST
curl -fsS -H "Authorization: Bearer ${OKF_API_KEY}" \
  "http://localhost:8080/api/v1/kbs/${KB_ID}/export/okf" > kb-backup.json

okfkb kb import ./backups/kb-engineering --kb <targetKbId> --mode merge
okfkb kb import ./kb-backup.json --kb <targetKbId> --mode replace --message "Replace documents from the verified bundle"
```

### Full infrastructure backup

Stop writes to the API and worker. Use an absolute `DATA_DIR` and a backup directory outside it. Snapshot the object bucket separately if you use S3.

```bash
pg_dump "$DATABASE_URL" --format=custom -f "/backups/okf-kb-$(date +%F).dump"
tar -czf "/backups/okf-data-$(date +%F).tar.gz" -C "${DATA_DIR}" .
```

### Full infrastructure restore

1. Stop the API and worker.
2. Restore the PostgreSQL dump to an empty database with `pg_restore -d "$DATABASE_URL" <dump>`.
3. Restore `DATA_DIR`, the object bucket and the original secrets.
4. Run `make migrate`. Restart the services. Check `/health/ready` and read a document with its original source.

### Move the bundled MinIO bucket to a maintained S3 backend

If you deploy with the `s3` profile, prepare a private bucket on a maintained S3-compatible service and give the API and worker credentials for that bucket. The [MinIO community repository](https://github.com/minio/minio) has been archived.

1. Stop writes from the API and worker. Keep a PostgreSQL backup and a snapshot of the original bucket.
2. Copy the bucket to the destination, preserving object keys and content types. Compare the inventories and verify object contents before cutover.
3. Set `S3_BUCKET`, `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, and `S3_SECRET_ACCESS_KEY` for the API and worker. Start the application with the `s3` profile disabled and keep traffic paused.
4. Check `/health/ready`, then retrieve an existing source and exercise ingest and compile on a test knowledge base. Resume traffic after those checks pass.
5. Stop the old MinIO service and keep its bucket and volume through the rollback window. To roll back after accepting writes, pause writes again and synchronize the destination back before restoring the previous S3 settings.

## 8. Production Security Checklist

- [ ] Set `AUTH_REQUIRED=true` and replace `API_KEY_SECRET` with a 32+ byte random secret.
- [ ] Set `DOCREADER_AUTH_TOKEN` on `docreader`, `api`/`server`, and `worker`, and set `METRICS_TOKEN` when exposing `/metrics`.
- [ ] Configure `BOOTSTRAP_ADMIN_EMAIL` / `BOOTSTRAP_ADMIN_PASSWORD` (or complete `/setup`) and revoke or avoid seeding `DEV_API_KEY` in production environments; issue least-privilege scoped keys (`viewer` / `editor` / `admin`).
- [ ] Terminate TLS in front of Nginx/API and restrict direct container ports (`postgres`, `redis`, `docreader`) to the internal Docker network.
- [ ] Keep `docker/server.Dockerfile` and `services/docreader/Dockerfile` running as non-root users (`bun` / `docreader`).
- [ ] Configure `RATE_LIMIT_RPM`, `WORKSPACE_MONTHLY_TOKEN_QUOTA`, `KB_MAX_PAGES`, and `REDIS_URL` so limits apply consistently across horizontally scaled API replicas.
- [ ] Enforce `DOCREADER_MAX_UPLOAD_BYTES` appropriate for expected document sizes.
- [ ] Monitor `GET /health/live`, `GET /health/ready`, `GET /metrics`, structured JSON logs, and `/api/v1/workspaces/:wsId/audit-logs`.
