import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildGraphFromStorage,
  checkDuplicateSafety,
  computeOkfDocumentMultiplier,
  type DuplicateCreateSafety,
  type EpistemicRelation,
  expandHitsWithEpistemicGraph,
  FsOkfStorage,
  listWikiConceptPaths,
  OKF_FIELD_WEIGHTS,
  prepareDuplicateEntry,
  splitH2Sections,
  tokenizeOkfBm25,
  type WikiSearchUnit,
} from "../packages/okf-core/dist/index.js";
import { RETRIEVAL_LIMITS } from "../packages/shared/dist/index.js";

interface RankedPageHit {
  page: string;
  score: number;
  bm25Score?: number;
  status?: string;
  graphBoost?: number;
  graphExpanded?: boolean;
  discoveredVia?: EpistemicRelation;
}

type ArmName = "bm25-flat" | "okf-bm25" | "okf-graph-1hop";

const buildMd = (
  type: string,
  title: string,
  desc: string,
  tagsCsv: string,
  aliasesCsv: string,
  sectionsStr: string,
  extraCsv = "",
) => {
  const extra = extraCsv
    ? `\n${extraCsv
        .split(",")
        .map((kv) => kv.replace("=", ": "))
        .join("\n")}`
    : "";
  const tags = tagsCsv
    .split(",")
    .map((t) => `  - ${t.trim()}`)
    .join("\n");
  const aliases = aliasesCsv
    .split(",")
    .map((a) => `  - "${a.trim()}"`)
    .join("\n");
  const body = sectionsStr
    .split("~~")
    .map((s) => {
      const [h, p] = s.split("::");
      return `## ${h}\n\n${p}`;
    })
    .join("\n\n");
  return `---\ntype: ${type}\ntitle: "${title}"\ndescription: "${desc}"${extra}\naliases:\n${aliases}\ntags:\n${tags}\n---\n\n# ${title}\n\n${body}\n`;
};

const SYNTHETIC_PAGES = [
  "auth/legacy-session-cookies.md|Reference|Legacy Session Cookie Authentication|Deprecated session cookie authentication login flow stored in server memory.|auth,session,cookie,legacy|Session Cookie Auth,Sticky Session Login,传统 Cookie 会话认证,服务端会话登录|status=deprecated,superseded_by=auth/oauth-token-rotation.md|Session Cookie Login Flow::Legacy session cookie authentication login flow validates browser credentials and stores an opaque session cookie identifier inside a sticky backend session table. Session cookie authentication login flow requires sticky load balancer affinity and manual cookie invalidation on sign-out.~~Legacy Session Cookie Troubleshooting::When session cookie authentication login fails across multiple gateway replicas, inspect session cookie expiration headers and server-side cookie store replication.",
  "auth/oauth-token-rotation.md|Architecture|OAuth2 PKCE & Refresh Token Rotation|Modern stateless authentication using OAuth2 PKCE, short-lived JWT access tokens, and rotating refresh tokens.|auth,oauth,token,session|OAuth2 PKCE,Refresh Token Rotation,用户认证鉴权,令牌会话轮换,无状态登录认证|status=stable,supersedes=auth/legacy-session-cookies.md,corroborates=security/jwt-replay-mitigation.md|Modern Authentication Login Flow::OAuth2 PKCE with rotating refresh tokens replaces legacy session cookie authentication login flows across web and CLI clients. During authentication login, clients exchange an authorization code and PKCE verifier for a short-lived signed JWT access token and a single-use refresh token.~~Refresh Token Rotation Lifecycle::Every refresh call issues a fresh token pair and immediately revokes the predecessor token family. Stateless JWT verification eliminates sticky session affinity while preserving instant revocation on reuse detection.",
  "security/jwt-replay-mitigation.md|Runbook|Cryptographic Nonce & Replay Attack Audit|Security proof showing single-use JTI denylist windows eliminate credential replay exploits.|security,cryptography,audit|JWT Replay Defense,JTI Denylist,令牌重放攻击防护,防重放审计|status=stable,corroborates=auth/oauth-token-rotation.md|Replay Containment Proof::Penetration testing confirmed that monotonic family counters combined with a bounded JTI revocation bloom filter detect stolen credential replay within 150ms across edge regions.~~Incident Containment Checklist::When a revoked JTI identifier reappears from an unfamiliar autonomous system number, invalidate the entire credential lineage and emit a high-severity SOC alert.",
  "caching/redis-cluster-ttl.md|Architecture|Redis Cluster Caching & TTL Eviction|Distributed Redis cache sharding, hash slots, volatile-lfu eviction, and TTL jitter.|cache,redis,ttl|Redis Cluster Cache,TTL Eviction Policy,分布式缓存过期策略,缓存键驱逐,volatile-lfu 淘汰|status=stable|Hash Slot Sharding & Memory Policy::Redis cluster distributes hot application cache keys across 16384 hash slots with replica read-offload and volatile-lfu memory eviction. Every cached entry carries an explicit TTL window to bound stale reads.~~TTL Expiration Strategy::Apply bounded random TTL jitter between 5% and 15% on cache writes so synchronized expiration waves do not saturate primary database shards.",
  "caching/stampede-circuit-breaker.md|ADR|Thundering Herd Singleflight Coalescing|Postmortem demonstrating that jitter alone fails during cold-start failover and recommending singleflight request coalescing.|reliability,singleflight,postmortem|Cache Stampede,Singleflight Coalescing,缓存击穿防护,惊群效应熔断|status=stable,contradicts=caching/redis-cluster-ttl.md|Failover Postmortem Finding::Production outage #418 proved that probabilistic expiration jitter cannot protect origin storage after a cold node restart because thousands of concurrent misses arrive simultaneously for the same hot key.~~Singleflight Coalescing Mandate::Wrap origin loaders in an in-process singleflight flight-group with a soft stale-while-revalidate circuit breaker so at most one backend fetch executes per hot key per replica.",
  "database/legacy-offline-migrations.md|Runbook|Legacy Offline DDL Maintenance Migrations|Deprecated database schema migration maintenance window runbook with exclusive table locks.|database,migration,ddl,legacy|Offline DDL Migration,Maintenance Window DDL,停机表结构变更,离线数据库迁移|status=deprecated,superseded_by=database/postgres-zero-downtime.md|Maintenance Window Schema Migration::Legacy database schema migration maintenance DDL pauses application traffic during a scheduled downtime window, acquires an ACCESS EXCLUSIVE lock, and runs blocking ALTER TABLE statements directly on production tables.~~Rollback Procedure::If the database schema migration maintenance DDL fails mid-flight, restore the pre-maintenance snapshot and replay write-ahead logs manually.",
  "database/postgres-zero-downtime.md|Architecture|PostgreSQL Zero-Downtime Expand-Contract Migrations|Online PostgreSQL database schema migration strategy using dual writes, concurrent indexes, and non-blocking constraints.|postgres,database,migration,schema|Expand-Contract Migration,Online Schema Evolution,在线表结构迁移,零停机 DDL 回滚策略,PostgreSQL 线上迁移|status=stable,supersedes=database/legacy-offline-migrations.md|Expand-Contract Schema Evolution::PostgreSQL online database schema migration avoids maintenance DDL downtime by splitting changes into four safe steps: add nullable columns, deploy dual-write code, backfill in throttled batches, and validate constraints NOT VALID before flipping reads.~~Concurrent Index & Lock Safety::Always configure lock_timeout = '2s' and statement_timeout = '15s' and build secondary indexes with CREATE INDEX CONCURRENTLY so production queries never stall behind DDL queues.",
  "database/pgbouncer-transaction-pooling.md|Guide|PgBouncer Transaction Pooling Caveats|Connection multiplexing rules for advisory locks, server-side prepared statements, and session parameters.|pgbouncer,pooling,operations|PgBouncer Pooling,Transaction Mode Multiplexing,数据库连接池复用,事务级连接池注意事项|status=stable,extends=database/postgres-zero-downtime.md|Multiplexed Connection Constraints::Under transaction pooling mode, backend connections return to the shared pool immediately after COMMIT. Avoid session-scoped SET parameters, LISTEN/NOTIFY channels, and session-level advisory locks on pooled endpoints.~~Direct Admin Socket Requirement::Route long-running backfill workers and lock-sensitive administrative operations through a dedicated direct session pooler port isolated from latency-sensitive API traffic.",
  "gateway/rate-limit-backoff.md|Reference|API Rate Limit Backoff & Quota Enforcement|Token-bucket HTTP endpoint throttling, per-tenant quota budgets, and client retry backoff.|api,ratelimit,quota,backoff,retry|API Rate Limiting,Token Bucket Quota,接口限流配额,重试超时控制,指数退避策略|status=stable|Token Bucket Quota Control::The API gateway enforces per-tenant request rate limits and burst quotas using an atomic sliding token-bucket counter. Responses include X-RateLimit-Remaining and Retry-After headers when a route exceeds its quota budget.~~Exponential Backoff & Timeout Jitter::Clients encountering HTTP 429 or transient timeout errors must retry with full-jitter exponential backoff capped at 30 seconds while respecting idempotency keys on mutating endpoints.",
  "governance/proposal-approval-workflow.md|Guide|Knowledge Proposal Approval & Drift Governance|Review workflow for OKF page proposals, base version conflict checks, claim drift validation, and approval merges.|proposal,review,approve,drift|Proposal Review Gate,Drift Governance,知识提案审批,漂移治理流程,变更审核合并|status=stable|Proposal Review Lifecycle::Changes to protected stable OKF pages enter as review proposals carrying a unified diff, baseVersionHash optimistic lock, and automated lint and claim drift reports. Editors review proposals and either approve to commit atomically or reject with feedback.~~Conflict Resolution Gate::If the underlying page changed after the proposal was opened, approval rejects stale merges with HTTP 409 version_conflict unless a reviewer explicitly reconciles and re-verifies the updated claims.",
  "governance/dlp-secret-hygiene.md|Runbook|Pre-Merge Secret Redaction & Unicode Hygiene|Automated redaction rules for credential tokens, workstation paths, and hidden bidirectional characters.|dlp,secrets,hygiene|Secret Redaction,DLP Hygiene,敏感凭据脱敏,密钥泄露扫描|status=stable,complements=governance/proposal-approval-workflow.md|NFKC & Invisible Character Normalization::Before scanning incoming markdown payloads, strip HTML comments and zero-width or bidirectional control characters and apply NFKC normalization so obfuscated credentials cannot evade detection.~~Blocked Credential Patterns::Flag GitHub PATs, AWS access keys, Anthropic/OpenAI keys, and absolute local workstation paths before publication to shared engineering wikis.",
  "sync/legacy-cron-polling.md|Reference|Legacy Cron Full-Scan Connector Polling|Superseded external connector cron polling full sync job fetching every upstream record hourly.|sync,cron,polling,legacy|Cron Full-Scan Polling,Hourly Sync Loop,定时全量轮询同步,旧版连接器拉取|status=superseded,superseded_by=sync/incremental-webhook-sync.md|Hourly Full-Scan Polling Loop::Legacy external connector cron polling full sync iterates over every upstream repository and document on an hourly cron schedule. External connector cron polling full sync exhausts upstream API budgets and introduces up to 60 minutes of replication lag.~~Known Bottlenecks::Cron polling full sync cannot detect deleted documents cleanly without comparing the full remote manifest on every sweep.",
  "sync/incremental-webhook-sync.md|Architecture|Incremental Webhook Delta Sync|Cursor-based external connector sync triggered by signed webhooks with idempotent delta checkpoints.|sync,webhook,cursor|Webhook Delta Sync,Cursor Checkpoint Sync,增量 Webhook 同步,游标断点续传|status=stable,supersedes=sync/legacy-cron-polling.md|Event-Driven Delta Ingestion::Incremental webhook delta sync replaces legacy external connector cron polling full sync with signed push webhooks and opaque cursor checkpoints. Each delivery fetches only modified documents since the last committed cursor.~~Idempotent Checkpoint Recovery::Workers persist monotonically advancing cursors and deduplicate redelivered webhook events using delivery IDs so retries never double-ingest source chunks.",
  "retrieval/okf-graph-bm25-search.md|Concept|OKF v0.3 Multi-Field BM25 & Epistemic Graph Retrieval|Zero-vector retrieval combining weighted title/alias/tag BM25 scoring with 1-hop typed epistemic graph expansion.|search,bm25,epistemic,graph,okf|Multi-Field BM25,Epistemic Graph Search,多字段 BM25 检索,一跳认知图谱扩展,零向量知识检索|status=stable,corroborates=caching/redis-cluster-ttl.md|Weighted Multi-Field BM25 Scoring::OKF v0.3 search indexes page titles, compile-time bilingual aliases, tags, H2 headings, and prose with deterministic field weights and lifecycle multipliers so active concepts rank ahead of deprecated pages without dense vectors.~~One-Hop Epistemic Graph Expansion::Top lexical seeds expand one hop across typed supersedes, contradicts, corroborates, extends, and complements edges with degree damping and epistemic conflict alerts.",
].map((row) => {
  const [p, type, title, desc, tags, aliases, extra, sections] = row.split("|");
  return {
    path: p!,
    markdown: buildMd(type!, title!, desc!, tags!, aliases!, sections!, extra!),
  };
});

const EVAL_QUERIES = [
  "dep-auth|session cookie authentication login flow|auth/oauth-token-rotation.md|deprecation|auth/legacy-session-cookies.md||",
  "dep-db|database schema migration maintenance ddl|database/postgres-zero-downtime.md|deprecation|database/legacy-offline-migrations.md||",
  "dep-sync|external connector cron polling full sync|sync/incremental-webhook-sync.md|deprecation|sync/legacy-cron-polling.md||",
  "std-redis-contradict|redis cluster ttl eviction sharding|caching/redis-cluster-ttl.md|standard||caching/stampede-circuit-breaker.md|contradicts",
  "std-oauth-corroborate|oauth2 pkce refresh token rotation|auth/oauth-token-rotation.md|standard||security/jwt-replay-mitigation.md|corroborates",
  "std-pg-extends|postgres expand contract online migration|database/postgres-zero-downtime.md|standard||database/pgbouncer-transaction-pooling.md|extends",
  "std-proposal-complements|proposal review merge version conflict gate|governance/proposal-approval-workflow.md|standard||governance/dlp-secret-hygiene.md|complements",
  "std-okf-search|okf multi field bm25 epistemic graph retrieval|retrieval/okf-graph-bm25-search.md|standard|||",
  "std-rate-limit|token bucket api rate limit quota jitter|gateway/rate-limit-backoff.md|standard|||",
  "std-webhook-sync|webhook cursor idempotency delta ingestion|sync/incremental-webhook-sync.md|standard|||",
  "zh-redis-cache|分布式缓存过期策略与键驱逐|caching/redis-cluster-ttl.md|cross_lingual|||",
  "zh-oauth-token|用户认证鉴权与令牌会话轮换|auth/oauth-token-rotation.md|cross_lingual|||",
  "zh-postgres-migration|在线表结构迁移回滚策略|database/postgres-zero-downtime.md|cross_lingual|||",
  "zh-rate-limit|接口限流配额与重试超时控制|gateway/rate-limit-backoff.md|cross_lingual|||",
  "zh-proposal-approval|知识提案审批与漂移治理流程|governance/proposal-approval-workflow.md|cross_lingual|||",
].map((row) => {
  const [id, query, expectedPage, category, dep, epi, rel] = row.split("|");
  return {
    id: id!,
    query: query!,
    expectedPage: expectedPage!,
    category: category as "deprecation" | "standard" | "cross_lingual",
    ...(dep ? { deprecatedPage: dep } : {}),
    ...(epi ? { expectedEpistemicPage: epi } : {}),
    ...(rel ? { epistemicRelation: rel as EpistemicRelation } : {}),
  };
});

const DUPLICATE_TEST_CASES = [
  "dup-pos-oauth|auth/oauth-token-rotation.md|auth/oauth-pkce-guide.md|Architecture|OAuth2 PKCE Refresh Token Rotation Guide|Stateless OAuth2 PKCE authentication using short-lived JWT access tokens and rotating refresh tokens.|auth,oauth,token,session|OAuth2 PKCE,令牌会话轮换|Modern Authentication Login Flow::OAuth2 PKCE with rotating refresh tokens replaces legacy session cookie authentication login flows across web and CLI clients.~~Refresh Token Rotation Lifecycle::Every refresh call issues a fresh token pair and revokes the predecessor token family immediately.",
  "dup-pos-redis|caching/redis-cluster-ttl.md|caching/redis-ttl-sharding.md|Architecture|Redis Cluster Caching & Eviction Notes|Distributed Redis cache sharding across hash slots with volatile-lfu eviction and TTL jitter.|cache,redis,ttl|Redis Sharding Guide|Hash Slot Sharding & Memory Policy::Redis cluster distributes hot application cache keys across 16384 hash slots with replica read-offload and volatile-lfu eviction.~~TTL Expiration Strategy::Apply bounded random TTL jitter between 5% and 15% on cache writes to prevent synchronized expiration waves.",
  "dup-pos-postgres|database/postgres-zero-downtime.md|database/online-pg-migrations.md|Architecture|PostgreSQL Zero-Downtime Expand-Contract Migrations|Online PostgreSQL database schema migration strategy using dual writes and concurrent indexes.|postgres,database,migration,schema|Expand-Contract Migration,在线表结构迁移|Expand-Contract Schema Evolution::Split PostgreSQL database schema migration changes into nullable column additions, dual-write code, throttled backfills, and NOT VALID constraints.~~Concurrent Index & Lock Safety::Always configure lock_timeout and build secondary indexes with CREATE INDEX CONCURRENTLY.",
  "dup-pos-ratelimit|gateway/rate-limit-backoff.md|gateway/throttling-backoff.md|Reference|API Rate Limit & Quota Backoff Guide|Token-bucket HTTP endpoint throttling, per-tenant quota budgets, and client retry backoff.|api,ratelimit,quota,backoff|HTTP Backoff Policy|Token Bucket Quota Control::The API gateway enforces per-tenant request rate limits and burst quotas using an atomic sliding token-bucket counter with Retry-After headers.~~Exponential Backoff & Timeout Jitter::Clients encountering HTTP 429 errors retry with full-jitter exponential backoff capped at 30 seconds.",
  "dup-neg-otel||observability/opentelemetry-tracing.md|Architecture|OpenTelemetry Span Sampling & Jaeger Collector|Tail-based distributed tracing pipeline exporting OTLP gRPC spans to Jaeger storage.|observability,tracing,opentelemetry|OTLP Tracing,链路追踪采样|Tail Sampling Rules::Collector gateways retain 100% of error spans and slow traces above 750ms while sampling nominal telemetry at 5%.",
  "dup-neg-billing||billing/usage-metering-invoices.md|Reference|Metered Usage Billing & Invoice Reconciliation|Hourly usage ledger aggregation and monthly Stripe invoice line-item reconciliation.|billing,invoices,finance|Usage Metering,账单对账|Usage Ledger Aggregation::Billing workers aggregate seat counts and storage gigabyte-hours into immutable daily ledger snapshots for monthly invoicing.",
  "dup-neg-design||frontend/design-tokens-typography.md|Guide|Design System Color Palette & Typography Scale|CSS custom properties for light and dark surfaces, contrast ratios, and modular font scaling.|frontend,css,design|Design Tokens,设计系统规范|Semantic Surface Tokens::Define foreground, muted, border, and accent variables in root stylesheets enforcing WCAG AA 4.5:1 text contrast.",
  "dup-neg-terraform||infra/terraform-vpc-peering.md|Runbook|Terraform VPC Peering & CIDR Routing|Multi-region AWS VPC peering connections, private subnet route tables, and remote state locking.|infra,terraform,networking|VPC Peering,云网络路由|Non-Overlapping Subnet Allocation::Allocate dedicated /16 CIDR blocks per environment before provisioning peering attachments and NAT gateway route entries.",
].map((row) => {
  const [id, matchPath, candPath, type, title, desc, tags, aliases, sections] =
    row.split("|");
  return {
    id: id!,
    expectedDuplicate: Boolean(matchPath),
    expectedMatchPath: matchPath || undefined,
    candidate: {
      path: candPath!,
      title: title!,
      markdown: buildMd(type!, title!, desc!, tags!, aliases!, sections!),
    },
  };
});

const nodeIdToPage = (id: string) => `${id.replace(/^\/+/u, "")}.md`;
const sortHits = (hits: Iterable<RankedPageHit>) =>
  Array.from(hits).sort(
    (a, b) => b.score - a.score || a.page.localeCompare(b.page),
  );

type IndexedUnit = {
  unit: WikiSearchUnit;
  tf: Map<string, number>;
  len: number;
};

function buildBm25Index(units: readonly WikiSearchUnit[], multiField: boolean) {
  const df = new Map<string, number>();
  const docs: IndexedUnit[] = units.map((unit) => {
    const tf = new Map<string, number>();
    let len = 0;
    const fields: ReadonlyArray<[string, number]> = multiField
      ? [
          [unit.title, OKF_FIELD_WEIGHTS.title],
          [unit.aliases.join(" "), OKF_FIELD_WEIGHTS.aliases],
          [unit.tags.join(" "), OKF_FIELD_WEIGHTS.tags],
          [
            [unit.heading, unit.description].filter(Boolean).join(" "),
            OKF_FIELD_WEIGHTS.headings,
          ],
          [unit.prose, OKF_FIELD_WEIGHTS.body],
        ]
      : [
          [
            [unit.title, unit.heading, unit.description, unit.prose]
              .filter(Boolean)
              .join(" "),
            1,
          ],
        ];
    for (const [text, weight] of fields) {
      for (const tok of tokenizeOkfBm25(text)) {
        tf.set(tok, (tf.get(tok) ?? 0) + weight);
        len += weight;
      }
    }
    for (const tok of tf.keys()) df.set(tok, (df.get(tok) ?? 0) + 1);
    return { unit, tf, len };
  });
  const avgLen =
    docs.reduce((sum, d) => sum + d.len, 0) / Math.max(1, docs.length) || 1;
  return { docs, df, avgLen };
}

function searchBm25(
  index: ReturnType<typeof buildBm25Index>,
  query: string,
  applyOkfMultipliers: boolean,
): RankedPageHit[] {
  const terms = [...new Set(tokenizeOkfBm25(query))];
  if (!terms.length) return [];
  const bestByPage = new Map<string, RankedPageHit>();
  const nDocs = index.docs.length;
  for (const { unit, tf, len } of index.docs) {
    let score = 0;
    for (const term of terms) {
      const freq = tf.get(term) ?? 0;
      const docFreq = index.df.get(term) ?? 0;
      if (!freq) continue;
      const idf = Math.log(1 + (nDocs - docFreq + 0.5) / (docFreq + 0.5));
      score +=
        idf *
        ((freq * 2.2) / (freq + 1.2 * (0.25 + 0.75 * (len / index.avgLen))));
    }
    if (score <= 0) continue;
    if (applyOkfMultipliers) {
      score *= computeOkfDocumentMultiplier(
        unit.page,
        unit.noteType,
        unit.status,
        false,
      );
    }
    const prev = bestByPage.get(unit.page);
    if (!prev || score > prev.score) {
      bestByPage.set(unit.page, {
        page: unit.page,
        score,
        bm25Score: score,
        ...(unit.status ? { status: unit.status } : {}),
      });
    }
  }
  return sortHits(bestByPage.values()).slice(0, 12);
}

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const jsonOutput = process.argv.includes("--json");
const tmpDir = await mkdtemp(path.join(os.tmpdir(), "okf-eval-retrieval-"));
const wikiDir = path.join(tmpDir, "wiki");

try {
  const storage = new FsOkfStorage(wikiDir);
  for (const p of SYNTHETIC_PAGES) await storage.write(p.path, p.markdown);
  const conceptPaths = await listWikiConceptPaths(storage, "/");
  const units: WikiSearchUnit[] = [];
  for (const fullPath of conceptPaths) {
    const raw = await storage.read(fullPath);
    units.push(
      ...splitH2Sections(raw, fullPath.replace(/^\/+/u, ""), {
        maxExcerptCharacters: RETRIEVAL_LIMITS.excerptCharacters,
        includeNonCurrent: true,
      }),
    );
  }
  const graph = await buildGraphFromStorage(storage, {
    rootName: "eval-kb",
    rootPath: "/",
  });
  const flatIndex = buildBm25Index(units, false);
  const okfIndex = buildBm25Index(units, true);

  const armNames: readonly ArmName[] = [
    "bm25-flat",
    "okf-bm25",
    "okf-graph-1hop",
  ];
  const perArm = new Map<ArmName, Map<string, RankedPageHit[]>>(
    armNames.map((a) => [a, new Map()]),
  );

  for (const q of EVAL_QUERIES) {
    const flatHits = searchBm25(flatIndex, q.query, false);
    const okfBm25Hits = searchBm25(okfIndex, q.query, true);
    const expanded = expandHitsWithEpistemicGraph(okfBm25Hits, graph, {
      seedK: 3,
      limit: 12,
    });
    const graphHits: RankedPageHit[] = expanded.hits.map((h) => ({
      page: h.page,
      score: h.score,
      bm25Score: h.bm25Score,
      graphBoost: h.graphBoost,
      graphExpanded: h.graphExpanded,
      ...(h.status ? { status: h.status } : {}),
      ...(h.viaEdges[0] ? { discoveredVia: h.viaEdges[0].type } : {}),
    }));
    perArm.get("bm25-flat")!.set(q.id, flatHits);
    perArm.get("okf-bm25")!.set(q.id, okfBm25Hits);
    perArm.get("okf-graph-1hop")!.set(q.id, graphHits);
  }

  const depQ = EVAL_QUERIES.filter((q) => Boolean(q.deprecatedPage));
  const epiQ = EVAL_QUERIES.filter((q) => Boolean(q.expectedEpistemicPage));
  const zhQ = EVAL_QUERIES.filter((q) => q.category === "cross_lingual");
  const rate = (n: number, d: number) => (d > 0 ? n / d : 0);

  const arms = armNames.map((arm) => {
    const byQ = perArm.get(arm)!;
    const ranks = EVAL_QUERIES.map((q) =>
      (byQ.get(q.id) ?? []).findIndex((h) => h.page === q.expectedPage),
    );
    return {
      arm,
      recallAt1: ranks.filter((r) => r === 0).length / EVAL_QUERIES.length,
      mrr:
        ranks.reduce((s, r) => s + (r >= 0 ? 1 / (r + 1) : 0), 0) /
        EVAL_QUERIES.length,
      deprecationWin: rate(
        depQ.filter((q) => {
          const hits = byQ.get(q.id) ?? [];
          const e = hits.findIndex((h) => h.page === q.expectedPage);
          const d = hits.findIndex((h) => h.page === q.deprecatedPage);
          return e >= 0 && (d === -1 || e < d);
        }).length,
        depQ.length,
      ),
      epistemicDiscovery: rate(
        epiQ.filter((q) =>
          (byQ.get(q.id) ?? [])
            .slice(0, 5)
            .some((h) => h.page === q.expectedEpistemicPage),
        ).length,
        epiQ.length,
      ),
      crossLingualRecallAt3: rate(
        zhQ.filter((q) =>
          (byQ.get(q.id) ?? [])
            .slice(0, 3)
            .some((h) => h.page === q.expectedPage),
        ).length,
        zhQ.length,
      ),
    };
  });

  const preparedPages = graph.nodes.map((n) =>
    prepareDuplicateEntry({
      path: nodeIdToPage(n.id),
      title: n.title,
      description: n.description,
      tags: n.tags,
      aliases: n.aliases,
      body: n.body,
    }),
  );
  let tp = 0;
  let fp = 0;
  let fn = 0;
  let tn = 0;
  const safetyCounts: Record<DuplicateCreateSafety, number> = {
    exists: 0,
    probable: 0,
    unknown: 0,
  };
  const duplicateCases = DUPLICATE_TEST_CASES.map((tc) => {
    const safety = checkDuplicateSafety(tc.candidate, preparedPages, {
      threshold: 0.42,
      limit: 3,
    });
    safetyCounts[safety.createSafety] += 1;
    const predicted = safety.createSafety !== "unknown";
    const topMatchPath = safety.matches[0]?.path ?? null;
    if (tc.expectedDuplicate && predicted) {
      if (!tc.expectedMatchPath || topMatchPath === tc.expectedMatchPath)
        tp += 1;
      else {
        fp += 1;
        fn += 1;
      }
    } else if (!tc.expectedDuplicate && predicted) fp += 1;
    else if (tc.expectedDuplicate && !predicted) fn += 1;
    else tn += 1;
    return {
      id: tc.id,
      expectedDuplicate: tc.expectedDuplicate,
      predictedDuplicate: predicted,
      createSafety: safety.createSafety,
      topMatchPath,
      topScore: safety.matches[0]?.score ?? 0,
    };
  });

  const precision = tp + fp > 0 ? tp / (tp + fp) : 1;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 1;
  const duplicateGuard = {
    totalCases: DUPLICATE_TEST_CASES.length,
    tp,
    fp,
    fn,
    tn,
    precision,
    recall,
    f1:
      precision + recall > 0
        ? (2 * precision * recall) / (precision + recall)
        : 0,
    safetyCounts,
  };
  const corpus = {
    pageCount: conceptPaths.length,
    sectionCount: units.length,
    queryCount: EVAL_QUERIES.length,
    edgeCount: graph.edges.length,
  };
  const best = arms[arms.length - 1]!;
  const healthy =
    best.recallAt1 >= 0.8 &&
    best.mrr >= 0.85 &&
    best.deprecationWin >= 0.95 &&
    best.epistemicDiscovery >= 0.9 &&
    best.crossLingualRecallAt3 >= 0.8 &&
    duplicateGuard.f1 >= 0.9;

  if (jsonOutput) {
    process.stdout.write(
      `${JSON.stringify({ healthy, corpus, arms, duplicateGuard, duplicateCases }, null, 2)}\n`,
    );
  } else {
    process.stdout.write(
      [
        "# OKF v0.3 Zero-Vector Retrieval & Duplicate-Guard Benchmark",
        "",
        `Corpus: **${corpus.pageCount} OKF v0.3 pages** (${corpus.sectionCount} H2 sections, ${corpus.edgeCount} graph edges) | Queries: **${corpus.queryCount}** | Engine: \`pure OKF v0.3 BM25 + 1-hop epistemic graph\` (0 vectors, 0 API keys, deterministic)`,
        "",
        "| Arm | Recall@1 | MRR | Deprecation Win | Epistemic Discovery | Cross-Lingual Recall@3 |",
        "| --- | ---: | ---: | ---: | ---: | ---: |",
        ...arms.map(
          (r) =>
            `| \`${r.arm}\` | ${pct(r.recallAt1)} | ${r.mrr.toFixed(3)} | ${pct(r.deprecationWin)} | ${pct(r.epistemicDiscovery)} | ${pct(r.crossLingualRecallAt3)} |`,
        ),
        "",
        "## Pre-Write Duplicate Guard (`checkDuplicateSafety`)",
        "",
        `Safety distribution: \`exists=${safetyCounts.exists}\`, \`probable=${safetyCounts.probable}\`, \`unknown=${safetyCounts.unknown}\``,
        "",
        "| Cases | TP | FP | FN | TN | Precision | Recall | F1 |",
        "| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
        `| ${duplicateGuard.totalCases} | ${tp} | ${fp} | ${fn} | ${tn} | ${pct(precision)} | ${pct(recall)} | ${pct(duplicateGuard.f1)} |`,
        "",
      ].join("\n"),
    );
  }
  if (!healthy) process.exitCode = 1;
} finally {
  await rm(tmpDir, { recursive: true, force: true });
}
