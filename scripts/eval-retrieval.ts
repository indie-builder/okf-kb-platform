import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildGraphFromStorage,
  detectDuplicatePages,
  EPISTEMIC_EDGE_WEIGHTS,
  type EpistemicRelation,
  FsOkfStorage,
  isDemotedOkfStatus,
  LIFECYCLE_DEMOTION_MULTIPLIER,
  listWikiConceptPaths,
  normalizeSearchText,
  splitH2Sections,
  type WikiGraph,
  type WikiNode,
} from "../packages/okf-core/dist/index.js";
import {
  type KbSearchResult,
  type KnowledgeBase,
  RETRIEVAL_LIMITS,
  type Workspace,
} from "../packages/shared/dist/index.js";
import { SqliteDatabaseStore } from "../apps/server/src/db/sqlite-store.js";
import type {
  KbEmbeddingRecord,
  SectionIndexEntry,
} from "../apps/server/src/db/types.js";
import {
  EmbeddingService,
  encodeVector,
} from "../apps/server/src/rag/embeddings.js";
import {
  hashSectionContent,
  SectionIndexer,
} from "../apps/server/src/rag/indexer.js";

interface RankedPageHit {
  page: string;
  score: number;
  status?: string;
  discoveredVia?: EpistemicRelation;
}

type ArmName =
  "bm25-raw" | "bm25-lifecycle" | "hybrid-rrf" | "hybrid-epistemic";

const buildMd = (
  type: string,
  title: string,
  desc: string,
  tagsCsv: string,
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
    .map((t) => `  - ${t}`)
    .join("\n");
  const body = sectionsStr
    .split("||")
    .map((s) => {
      const [h, p] = s.split("::");
      return `## ${h}\n\n${p}`;
    })
    .join("\n\n");
  return `---\ntype: ${type}\ntitle: "${title}"\ndescription: "${desc}"${extra}\ntags:\n${tags}\n---\n\n# ${title}\n\n${body}\n`;
};

const SYNTHETIC_PAGES = [
  "auth/legacy-session-cookies.md|Reference|Legacy Session Cookie Authentication|Deprecated session cookie authentication login flow stored in server memory.|auth,session,cookie,legacy|status=deprecated,superseded_by=auth/oauth-token-rotation.md|Session Cookie Login Flow::Legacy session cookie authentication login flow validates browser credentials and stores an opaque session cookie identifier inside a sticky backend session table. Session cookie authentication login flow requires sticky load balancer affinity and manual cookie invalidation on sign-out.||Legacy Session Cookie Troubleshooting::When session cookie authentication login fails across multiple gateway replicas, inspect session cookie expiration headers and server-side cookie store replication.",
  "auth/oauth-token-rotation.md|Architecture|OAuth2 PKCE & Refresh Token Rotation|Modern stateless authentication using OAuth2 PKCE, short-lived JWT access tokens, and rotating refresh tokens.|auth,oauth,token,session|status=stable,supersedes=auth/legacy-session-cookies.md,corroborates=security/jwt-replay-mitigation.md|Modern Authentication Login Flow::OAuth2 PKCE with rotating refresh tokens replaces legacy session cookie authentication login flows across web and CLI clients. During authentication login, clients exchange an authorization code and PKCE verifier for a short-lived signed JWT access token and a single-use refresh token.||Refresh Token Rotation Lifecycle::Every refresh call issues a fresh token pair and immediately revokes the predecessor token family. Stateless JWT verification eliminates sticky session affinity while preserving instant revocation on reuse detection.",
  "security/jwt-replay-mitigation.md|Runbook|Cryptographic Nonce & Replay Attack Audit|Security proof showing single-use JTI denylist windows eliminate credential replay exploits.|security,cryptography,audit|status=stable,corroborates=auth/oauth-token-rotation.md|Replay Containment Proof::Penetration testing confirmed that monotonic family counters combined with a bounded JTI revocation bloom filter detect stolen credential replay within 150ms across edge regions.||Incident Containment Checklist::When a revoked JTI identifier reappears from an unfamiliar autonomous system number, invalidate the entire credential lineage and emit a high-severity SOC alert.",
  "caching/redis-cluster-ttl.md|Architecture|Redis Cluster Caching & TTL Eviction|Distributed Redis cache sharding, hash slots, volatile-lfu eviction, and TTL jitter.|cache,redis,ttl|status=stable|Hash Slot Sharding & Memory Policy::Redis cluster distributes hot application cache keys across 16384 hash slots with replica read-offload and volatile-lfu memory eviction. Every cached entry carries an explicit TTL window to bound stale reads.||TTL Expiration Strategy::Apply bounded random TTL jitter between 5% and 15% on cache writes so synchronized expiration waves do not saturate primary database shards.",
  "caching/stampede-circuit-breaker.md|ADR|Thundering Herd Singleflight Coalescing|Postmortem demonstrating that jitter alone fails during cold-start failover and recommending singleflight request coalescing.|reliability,singleflight,postmortem|status=stable,contradicts=caching/redis-cluster-ttl.md|Failover Postmortem Finding::Production outage #418 proved that probabilistic expiration jitter cannot protect origin storage after a cold node restart because thousands of concurrent misses arrive simultaneously for the same hot key.||Singleflight Coalescing Mandate::Wrap origin loaders in an in-process singleflight flight-group with a soft stale-while-revalidate circuit breaker so at most one backend fetch executes per hot key per replica.",
  "database/legacy-offline-migrations.md|Runbook|Legacy Offline DDL Maintenance Migrations|Deprecated database schema migration maintenance window runbook with exclusive table locks.|database,migration,ddl,legacy|status=deprecated,superseded_by=database/postgres-zero-downtime.md|Maintenance Window Schema Migration::Legacy database schema migration maintenance DDL pauses application traffic during a scheduled downtime window, acquires an ACCESS EXCLUSIVE lock, and runs blocking ALTER TABLE statements directly on production tables.||Rollback Procedure::If the database schema migration maintenance DDL fails mid-flight, restore the pre-maintenance snapshot and replay write-ahead logs manually.",
  "database/postgres-zero-downtime.md|Architecture|PostgreSQL Zero-Downtime Expand-Contract Migrations|Online PostgreSQL database schema migration strategy using dual writes, concurrent indexes, and non-blocking constraints.|postgres,database,migration,schema|status=stable,supersedes=database/legacy-offline-migrations.md|Expand-Contract Schema Evolution::PostgreSQL online database schema migration avoids maintenance DDL downtime by splitting changes into four safe steps: add nullable columns, deploy dual-write code, backfill in throttled batches, and validate constraints NOT VALID before flipping reads.||Concurrent Index & Lock Safety::Always configure lock_timeout = '2s' and statement_timeout = '15s' and build secondary indexes with CREATE INDEX CONCURRENTLY so production queries never stall behind DDL queues.",
  "database/pgbouncer-transaction-pooling.md|Guide|PgBouncer Transaction Pooling Caveats|Connection multiplexing rules for advisory locks, server-side prepared statements, and session parameters.|pgbouncer,pooling,operations|status=stable,extends=database/postgres-zero-downtime.md|Multiplexed Connection Constraints::Under transaction pooling mode, backend connections return to the shared pool immediately after COMMIT. Avoid session-scoped SET parameters, LISTEN/NOTIFY channels, and session-level advisory locks on pooled endpoints.||Direct Admin Socket Requirement::Route long-running backfill workers and lock-sensitive administrative operations through a dedicated direct session pooler port isolated from latency-sensitive API traffic.",
  "gateway/rate-limit-backoff.md|Reference|API Rate Limit Backoff & Quota Enforcement|Token-bucket HTTP endpoint throttling, per-tenant quota budgets, and client retry backoff.|api,ratelimit,quota,backoff,retry|status=stable|Token Bucket Quota Control::The API gateway enforces per-tenant request rate limits and burst quotas using an atomic sliding token-bucket counter. Responses include X-RateLimit-Remaining and Retry-After headers when a route exceeds its quota budget.||Exponential Backoff & Timeout Jitter::Clients encountering HTTP 429 or transient timeout errors must retry with full-jitter exponential backoff capped at 30 seconds while respecting idempotency keys on mutating endpoints.",
  "governance/proposal-approval-workflow.md|Guide|Knowledge Proposal Approval & Drift Governance|Review workflow for OKF page proposals, base version conflict checks, claim drift validation, and approval merges.|proposal,review,approve,drift|status=stable|Proposal Review Lifecycle::Changes to protected stable OKF pages enter as review proposals carrying a unified diff, baseVersionHash optimistic lock, and automated lint and claim drift reports. Editors review proposals and either approve to commit atomically or reject with feedback.||Conflict Resolution Gate::If the underlying page changed after the proposal was opened, approval rejects stale merges with HTTP 409 version_conflict unless a reviewer explicitly reconciles and re-verifies the updated claims.",
  "governance/dlp-secret-hygiene.md|Runbook|Pre-Merge Secret Redaction & Unicode Hygiene|Automated redaction rules for credential tokens, workstation paths, and hidden bidirectional characters.|dlp,secrets,hygiene|status=stable,complements=governance/proposal-approval-workflow.md|NFKC & Invisible Character Normalization::Before scanning incoming markdown payloads, strip HTML comments and zero-width or bidirectional control characters and apply NFKC normalization so obfuscated credentials cannot evade detection.||Blocked Credential Patterns::Flag GitHub PATs, AWS access keys, Anthropic/OpenAI keys, and absolute local workstation paths before publication to shared engineering wikis.",
  "sync/legacy-cron-polling.md|Reference|Legacy Cron Full-Scan Connector Polling|Superseded external connector cron polling full sync job fetching every upstream record hourly.|sync,cron,polling,legacy|status=superseded,superseded_by=sync/incremental-webhook-sync.md|Hourly Full-Scan Polling Loop::Legacy external connector cron polling full sync iterates over every upstream repository and document on an hourly cron schedule. External connector cron polling full sync exhausts upstream API budgets and introduces up to 60 minutes of replication lag.||Known Bottlenecks::Cron polling full sync cannot detect deleted documents cleanly without comparing the full remote manifest on every sweep.",
  "sync/incremental-webhook-sync.md|Architecture|Incremental Webhook Delta Sync|Cursor-based external connector sync triggered by signed webhooks with idempotent delta checkpoints.|sync,webhook,cursor|status=stable,supersedes=sync/legacy-cron-polling.md|Event-Driven Delta Ingestion::Incremental webhook delta sync replaces legacy external connector cron polling full sync with signed push webhooks and opaque cursor checkpoints. Each delivery fetches only modified documents since the last committed cursor.||Idempotent Checkpoint Recovery::Workers persist monotonically advancing cursors and deduplicate redelivered webhook events using delivery IDs so retries never double-ingest source chunks.",
  "retrieval/hybrid-search-architecture.md|Architecture|Hybrid BM25 & Vector RRF Retrieval|Two-stage section search combining SQLite FTS5 BM25, cosine vector similarity, and Reciprocal Rank Fusion.|search,hybrid,bm25,vector|status=stable,corroborates=caching/redis-cluster-ttl.md|Lexical & Dense Candidate Fusion::Hybrid retrieval queries SQLite FTS5 BM25 lexical indexes alongside dense section vector embeddings and merges both rankings using Reciprocal Rank Fusion (RRF, k=60) for resilient relevance.||Incremental Section Content Hashing::Each H2 section stores a SHA-256 contentHash so reindexing only recomputes embeddings for sections whose prose, heading, or source provenance actually changed.",
].map((row) => {
  const [p, type, title, desc, tags, extra, sections] = row.split("|");
  return {
    path: p!,
    markdown: buildMd(type!, title!, desc!, tags!, sections!, extra!),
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
  "std-hybrid-search|bm25 fts5 vector rrf hybrid retrieval|retrieval/hybrid-search-architecture.md|standard|||",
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
  "dup-pos-oauth|auth/oauth-token-rotation.md|auth/oauth-pkce-guide.md|Architecture|OAuth2 PKCE Refresh Token Rotation Guide|Stateless OAuth2 PKCE authentication using short-lived JWT access tokens and rotating refresh tokens.|auth,oauth,token,session|Modern Authentication Login Flow::OAuth2 PKCE with rotating refresh tokens replaces legacy session cookie authentication login flows across web and CLI clients.||Refresh Token Rotation Lifecycle::Every refresh call issues a fresh token pair and revokes the predecessor token family immediately.",
  "dup-pos-redis|caching/redis-cluster-ttl.md|caching/redis-ttl-sharding.md|Architecture|Redis Cluster Caching TTL Eviction|Distributed Redis cache sharding across hash slots with volatile-lfu eviction and TTL jitter.|cache,redis,ttl|Hash Slot Sharding & Memory Policy::Redis cluster distributes hot application cache keys across 16384 hash slots with replica read-offload and volatile-lfu eviction.||TTL Expiration Strategy::Apply bounded random TTL jitter between 5% and 15% on cache writes to prevent synchronized expiration waves.",
  "dup-pos-postgres|database/postgres-zero-downtime.md|database/online-pg-migrations.md|Architecture|PostgreSQL Zero-Downtime Expand-Contract Migrations|Online PostgreSQL database schema migration strategy using dual writes and concurrent indexes.|postgres,database,migration,schema|Expand-Contract Schema Evolution::Split PostgreSQL database schema migration changes into nullable column additions, dual-write code, throttled backfills, and NOT VALID constraints.||Concurrent Index & Lock Safety::Always configure lock_timeout and build secondary indexes with CREATE INDEX CONCURRENTLY.",
  "dup-pos-ratelimit|gateway/rate-limit-backoff.md|gateway/throttling-backoff.md|Reference|API Rate Limit Backoff & Quota Enforcement|Token-bucket HTTP endpoint throttling, per-tenant quota budgets, and client retry backoff.|api,ratelimit,quota,backoff|Token Bucket Quota Control::The API gateway enforces per-tenant request rate limits and burst quotas using an atomic sliding token-bucket counter with Retry-After headers.||Exponential Backoff & Timeout Jitter::Clients encountering HTTP 429 errors retry with full-jitter exponential backoff capped at 30 seconds.",
  "dup-neg-otel||observability/opentelemetry-tracing.md|Architecture|OpenTelemetry Span Sampling & Jaeger Collector|Tail-based distributed tracing pipeline exporting OTLP gRPC spans to Jaeger storage.|observability,tracing,opentelemetry|Tail Sampling Rules::Collector gateways retain 100% of error spans and slow traces above 750ms while sampling nominal telemetry at 5%.",
  "dup-neg-billing||billing/usage-metering-invoices.md|Reference|Metered Usage Billing & Invoice Reconciliation|Hourly usage ledger aggregation and monthly Stripe invoice line-item reconciliation.|billing,invoices,finance|Usage Ledger Aggregation::Billing workers aggregate seat counts and storage gigabyte-hours into immutable daily ledger snapshots for monthly invoicing.",
  "dup-neg-design||frontend/design-tokens-typography.md|Guide|Design System Color Palette & Typography Scale|CSS custom properties for light and dark surfaces, contrast ratios, and modular font scaling.|frontend,css,design|Semantic Surface Tokens::Define foreground, muted, border, and accent variables in root stylesheets enforcing WCAG AA 4.5:1 text contrast.",
  "dup-neg-terraform||infra/terraform-vpc-peering.md|Runbook|Terraform VPC Peering & CIDR Routing|Multi-region AWS VPC peering connections, private subnet route tables, and remote state locking.|infra,terraform,networking|Non-Overlapping Subnet Allocation::Allocate dedicated /16 CIDR blocks per environment before provisioning peering attachments and NAT gateway route entries.",
].map((row) => {
  const [id, matchPath, candPath, type, title, desc, tags, sections] =
    row.split("|");
  return {
    id: id!,
    expectedDuplicate: Boolean(matchPath),
    expectedMatchPath: matchPath || undefined,
    candidate: {
      path: candPath!,
      title: title!,
      markdown: buildMd(type!, title!, desc!, tags!, sections!),
    },
  };
});

const pageToNodeId = (p: string) =>
  p.replace(/^\/+/u, "").replace(/\.md$/iu, "");
const nodeIdToPage = (id: string) => `${id.replace(/^\/+/u, "")}.md`;
const sortHits = (hits: Iterable<RankedPageHit>) =>
  Array.from(hits).sort(
    (a, b) => b.score - a.score || a.page.localeCompare(b.page),
  );

function collapseToPageHits(
  results: readonly KbSearchResult[],
  nodeById: ReadonlyMap<string, WikiNode>,
  applyDemotion: boolean,
): RankedPageHit[] {
  const best = new Map<string, RankedPageHit>();
  for (const hit of results) {
    const status = nodeById.get(pageToNodeId(hit.page))?.status;
    const score =
      hit.score *
      (applyDemotion && isDemotedOkfStatus(status)
        ? LIFECYCLE_DEMOTION_MULTIPLIER
        : 1);
    const prev = best.get(hit.page);
    if (!prev || score > prev.score) {
      best.set(hit.page, {
        page: hit.page,
        score,
        ...(status ? { status } : {}),
      });
    }
  }
  return sortHits(best.values());
}

function expandWithEpistemicGraph(
  baseHits: readonly RankedPageHit[],
  graph: WikiGraph,
  nodeById: ReadonlyMap<string, WikiNode>,
): RankedPageHit[] {
  const byPage = new Map(baseHits.map((h) => [h.page, { ...h }]));
  const floor = baseHits.length
    ? baseHits[baseHits.length - 1]!.score * 0.9
    : 0;
  for (const seed of baseHits.slice(0, 2)) {
    const seedId = pageToNodeId(seed.page);
    const seedDemoted = isDemotedOkfStatus(seed.status);
    for (const edge of graph.edges) {
      const relation: EpistemicRelation = edge.relation ?? "links_to";
      if (relation === "links_to") continue;
      const nId =
        edge.source === seedId
          ? edge.target
          : edge.target === seedId
            ? edge.source
            : null;
      const nNode = nId ? nodeById.get(nId) : undefined;
      if (!nId || !nNode) continue;
      const nPage = nodeIdToPage(nId);
      const nDemoted = isDemotedOkfStatus(nNode.status);
      const existing = byPage.get(nPage);
      const raw =
        ((existing ? existing.score : floor) +
          seed.score * EPISTEMIC_EDGE_WEIGHTS[relation]) *
        (nDemoted ? LIFECYCLE_DEMOTION_MULTIPLIER : 1);
      const expanded =
        relation === "supersedes" && seedDemoted && !nDemoted
          ? Math.max(raw, seed.score / LIFECYCLE_DEMOTION_MULTIPLIER)
          : Math.min(raw, seed.score * 0.95);
      if (!existing) {
        byPage.set(nPage, {
          page: nPage,
          score: expanded,
          ...(nNode.status ? { status: nNode.status } : {}),
          discoveredVia: relation,
        });
      } else if (expanded > existing.score) {
        existing.score = expanded;
        existing.discoveredVia = relation;
      }
    }
  }
  return sortHits(byPage.values());
}

async function indexAllPagesWithNonCurrent(
  db: SqliteDatabaseStore,
  kb: KnowledgeBase,
  storage: FsOkfStorage,
  embedder: EmbeddingService,
) {
  const conceptPaths = await listWikiConceptPaths(storage, "/");
  const entries: SectionIndexEntry[] = [];
  for (const fullPath of conceptPaths) {
    const units = splitH2Sections(
      await storage.read(fullPath),
      fullPath.replace(/^\/+/u, ""),
      {
        maxExcerptCharacters: RETRIEVAL_LIMITS.excerptCharacters,
        includeNonCurrent: true,
      },
    );
    for (const u of units) {
      const identifiers = normalizeSearchText(u.identifiers);
      entries.push({
        kbId: kb.id,
        workspaceId: kb.workspaceId,
        page: u.page,
        section: u.section,
        ref: u.ref,
        title: u.title,
        heading: u.heading,
        description: u.description,
        identifiers,
        prose: u.prose,
        sourcePaths: u.sourcePaths,
        excerpt: u.excerpt,
        contentHash: hashSectionContent({
          title: u.title,
          heading: u.heading,
          description: u.description,
          prose: u.prose,
          identifiers,
          sourcePaths: u.sourcePaths,
        }),
      });
    }
  }
  await db.replaceKbSectionsBatch(kb.id, entries);
  const model = embedder.getModelId();
  const vectors = await embedder.embedTexts(
    entries.map((e) =>
      [
        e.title,
        e.heading && e.heading !== e.title ? e.heading : "",
        e.description,
        e.prose,
      ]
        .filter(Boolean)
        .join("\n\n")
        .slice(0, 8000),
    ),
  );
  const records: KbEmbeddingRecord[] = entries.flatMap((e, i) => {
    const vec = vectors[i];
    if (!vec?.length) return [];
    const digest = new Bun.CryptoHasher("sha256")
      .update(`${kb.id}\0section\0${e.page}\0${e.section}\0${model}`)
      .digest("hex")
      .slice(0, 32);
    return [
      {
        id: `emb_${digest}`,
        kbId: kb.id,
        targetKind: "section",
        targetId: `${e.page}#${e.section}`,
        pagePath: e.page,
        sectionAnchor: e.section,
        model,
        dimensions: vec.length,
        contentHash: e.contentHash ?? "",
        vectorBlob: encodeVector(vec),
        updatedAt: "2026-12-27T00:00:00.000Z",
      },
    ];
  });
  await db.upsertKbEmbeddingsBatch(records);
  return { pageCount: conceptPaths.length, sectionCount: entries.length };
}

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const jsonOutput = process.argv.includes("--json");
const tmpDir = await mkdtemp(path.join(os.tmpdir(), "okf-eval-retrieval-"));
const wikiDir = path.join(tmpDir, "wiki");
let db: SqliteDatabaseStore | null = null;

try {
  const storage = new FsOkfStorage(wikiDir);
  for (const p of SYNTHETIC_PAGES) await storage.write(p.path, p.markdown);
  const now = "2026-12-27T00:00:00.000Z";
  const workspace: Workspace = {
    id: "ws-eval",
    slug: "eval",
    name: "Evaluation Workspace",
    createdAt: now,
    updatedAt: now,
  };
  const kb: KnowledgeBase = {
    id: "kb-eval",
    workspaceId: workspace.id,
    slug: "eval-kb",
    name: "Evaluation KB",
    mode: "hybrid",
    language: "en",
    storagePath: wikiDir,
    gitBranch: "main",
    pageCount: SYNTHETIC_PAGES.length,
    createdAt: now,
    updatedAt: now,
  };
  db = new SqliteDatabaseStore(path.join(tmpDir, "eval.sqlite"));
  await db.init();
  await db.createWorkspace(workspace);
  await db.createKnowledgeBase(kb);

  const embedder = new EmbeddingService({ embeddingProvider: "local-hash" });
  const indexer = new SectionIndexer(db, { embeddingService: embedder });
  const reindex = await indexAllPagesWithNonCurrent(db, kb, storage, embedder);
  const graph = await buildGraphFromStorage(storage, {
    rootName: "eval-kb",
    rootPath: "/",
  });
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  const kbNameById = new Map([[kb.id, kb.name]]);
  const armNames: readonly ArmName[] = [
    "bm25-raw",
    "bm25-lifecycle",
    "hybrid-rrf",
    "hybrid-epistemic",
  ];
  const perArm = new Map<ArmName, Map<string, RankedPageHit[]>>(
    armNames.map((a) => [a, new Map()]),
  );

  for (const q of EVAL_QUERIES) {
    const [bm25, hybrid] = await Promise.all([
      indexer.search({
        workspaceId: workspace.id,
        kbIds: [kb.id],
        query: q.query,
        limit: 12,
        mode: "bm25",
        kbNameById,
      }),
      indexer.search({
        workspaceId: workspace.id,
        kbIds: [kb.id],
        query: q.query,
        limit: 12,
        mode: "hybrid",
        kbNameById,
      }),
    ]);
    const rrf = collapseToPageHits(hybrid.results, nodeById, true);
    perArm
      .get("bm25-raw")!
      .set(q.id, collapseToPageHits(bm25.results, nodeById, false));
    perArm
      .get("bm25-lifecycle")!
      .set(q.id, collapseToPageHits(bm25.results, nodeById, true));
    perArm.get("hybrid-rrf")!.set(q.id, rrf);
    perArm
      .get("hybrid-epistemic")!
      .set(q.id, expandWithEpistemicGraph(rrf, graph, nodeById));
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

  const existingPages = graph.nodes.map((n) => ({
    path: nodeIdToPage(n.id),
    title: n.title,
    description: n.description,
    tags: n.tags,
    body: n.body,
  }));
  let tp = 0,
    fp = 0,
    fn = 0,
    tn = 0;
  const duplicateCases = DUPLICATE_TEST_CASES.map((tc) => {
    const matches = detectDuplicatePages(tc.candidate, existingPages, {
      threshold: 0.42,
      limit: 3,
    });
    const predicted = matches.length > 0;
    const topMatchPath = matches[0]?.path ?? null;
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
      topMatchPath,
      topScore: matches[0]?.score ?? 0,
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
  };
  const corpus = {
    pageCount: reindex.pageCount,
    sectionCount: reindex.sectionCount,
    queryCount: EVAL_QUERIES.length,
    edgeCount: graph.edges.length,
  };
  const best = arms[arms.length - 1]!;
  const healthy =
    best.recallAt1 >= 0.7 &&
    best.mrr >= 0.8 &&
    best.deprecationWin >= 0.9 &&
    best.epistemicDiscovery >= 0.75 &&
    best.crossLingualRecallAt3 >= 0.8 &&
    duplicateGuard.f1 >= 0.9;

  if (jsonOutput) {
    process.stdout.write(
      `${JSON.stringify({ healthy, corpus, arms, duplicateGuard, duplicateCases }, null, 2)}\n`,
    );
  } else {
    process.stdout.write(
      [
        "# OKF-KB Offline Retrieval & Duplicate-Guard Benchmark",
        "",
        `Corpus: **${corpus.pageCount} OKF v0.3 pages** (${corpus.sectionCount} H2 sections, ${corpus.edgeCount} graph edges) | Queries: **${corpus.queryCount}** | Provider: \`local-hash\` (0 API keys, deterministic)`,
        "",
        "| Arm | Recall@1 | MRR | Deprecation Win | Epistemic Discovery | Cross-Lingual Recall@3 |",
        "| --- | ---: | ---: | ---: | ---: | ---: |",
        ...arms.map(
          (r) =>
            `| \`${r.arm}\` | ${pct(r.recallAt1)} | ${r.mrr.toFixed(3)} | ${pct(r.deprecationWin)} | ${pct(r.epistemicDiscovery)} | ${pct(r.crossLingualRecallAt3)} |`,
        ),
        "",
        "## Pre-Write Duplicate Guard (`detectDuplicatePages`)",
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
  if (db) await db.close().catch(() => undefined);
  await rm(tmpDir, { recursive: true, force: true });
}
