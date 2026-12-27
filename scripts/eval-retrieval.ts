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

interface SyntheticPage {
  path: string;
  markdown: string;
}

interface EvalQuery {
  id: string;
  query: string;
  expectedPage: string;
  category: "deprecation" | "standard" | "cross_lingual";
  deprecatedPage?: string;
  expectedEpistemicPage?: string;
  epistemicRelation?: EpistemicRelation;
}

interface DuplicateTestCase {
  id: string;
  expectedDuplicate: boolean;
  expectedMatchPath?: string;
  candidate: {
    path?: string;
    title: string;
    markdown: string;
  };
}

interface RankedPageHit {
  page: string;
  score: number;
  status?: string;
  discoveredVia?: EpistemicRelation;
}

type ArmName =
  "bm25-raw" | "bm25-lifecycle" | "hybrid-rrf" | "hybrid-epistemic";

interface ArmMetrics {
  arm: ArmName;
  recallAt1: number;
  mrr: number;
  deprecationWin: number;
  epistemicDiscovery: number;
  crossLingualRecallAt3: number;
}

interface DuplicateGuardMetrics {
  totalCases: number;
  tp: number;
  fp: number;
  fn: number;
  tn: number;
  precision: number;
  recall: number;
  f1: number;
}

const SYNTHETIC_PAGES: readonly SyntheticPage[] = [
  {
    path: "auth/legacy-session-cookies.md",
    markdown: `---
type: Reference
title: "Legacy Session Cookie Authentication"
description: "Deprecated session cookie authentication login flow stored in server memory."
status: deprecated
superseded_by: auth/oauth-token-rotation.md
tags:
  - auth
  - session
  - cookie
  - legacy
---

# Legacy Session Cookie Authentication

## Session Cookie Login Flow

Legacy session cookie authentication login flow validates browser credentials and stores an opaque session cookie identifier inside a sticky backend session table. Session cookie authentication login flow requires sticky load balancer affinity and manual cookie invalidation on sign-out.

## Legacy Session Cookie Troubleshooting

When session cookie authentication login fails across multiple gateway replicas, inspect session cookie expiration headers and server-side cookie store replication.
`,
  },
  {
    path: "auth/oauth-token-rotation.md",
    markdown: `---
type: Architecture
title: "OAuth2 PKCE & Refresh Token Rotation"
description: "Modern stateless authentication using OAuth2 PKCE, short-lived JWT access tokens, and rotating refresh tokens."
status: stable
supersedes: auth/legacy-session-cookies.md
corroborates: security/jwt-replay-mitigation.md
tags:
  - auth
  - oauth
  - token
  - session
---

# OAuth2 PKCE & Refresh Token Rotation

## Modern Authentication Login Flow

OAuth2 PKCE with rotating refresh tokens replaces legacy session cookie authentication login flows across web and CLI clients. During authentication login, clients exchange an authorization code and PKCE verifier for a short-lived signed JWT access token and a single-use refresh token.

## Refresh Token Rotation Lifecycle

Every refresh call issues a fresh token pair and immediately revokes the predecessor token family. Stateless JWT verification eliminates sticky session affinity while preserving instant revocation on reuse detection.
`,
  },
  {
    path: "security/jwt-replay-mitigation.md",
    markdown: `---
type: Runbook
title: "Cryptographic Nonce & Replay Attack Audit"
description: "Security proof showing single-use JTI denylist windows eliminate credential replay exploits."
status: stable
corroborates: auth/oauth-token-rotation.md
tags:
  - security
  - cryptography
  - audit
---

# Cryptographic Nonce & Replay Attack Audit

## Replay Containment Proof

Penetration testing confirmed that monotonic family counters combined with a bounded JTI revocation bloom filter detect stolen credential replay within 150ms across edge regions.

## Incident Containment Checklist

When a revoked JTI identifier reappears from an unfamiliar autonomous system number, invalidate the entire credential lineage and emit a high-severity SOC alert.
`,
  },
  {
    path: "caching/redis-cluster-ttl.md",
    markdown: `---
type: Architecture
title: "Redis Cluster Caching & TTL Eviction"
description: "Distributed Redis cache sharding, hash slots, volatile-lfu eviction, and TTL jitter."
status: stable
tags:
  - cache
  - redis
  - ttl
---

# Redis Cluster Caching & TTL Eviction

## Hash Slot Sharding & Memory Policy

Redis cluster distributes hot application cache keys across 16384 hash slots with replica read-offload and volatile-lfu memory eviction. Every cached entry carries an explicit TTL window to bound stale reads.

## TTL Expiration Strategy

Apply bounded random TTL jitter between 5% and 15% on cache writes so synchronized expiration waves do not saturate primary database shards.
`,
  },
  {
    path: "caching/stampede-circuit-breaker.md",
    markdown: `---
type: ADR
title: "Thundering Herd Singleflight Coalescing"
description: "Postmortem demonstrating that jitter alone fails during cold-start failover and recommending singleflight request coalescing."
status: stable
contradicts: caching/redis-cluster-ttl.md
tags:
  - reliability
  - singleflight
  - postmortem
---

# Thundering Herd Singleflight Coalescing

## Failover Postmortem Finding

Production outage #418 proved that probabilistic expiration jitter cannot protect origin storage after a cold node restart because thousands of concurrent misses arrive simultaneously for the same hot key.

## Singleflight Coalescing Mandate

Wrap origin loaders in an in-process singleflight flight-group with a soft stale-while-revalidate circuit breaker so at most one backend fetch executes per hot key per replica.
`,
  },
  {
    path: "database/legacy-offline-migrations.md",
    markdown: `---
type: Runbook
title: "Legacy Offline DDL Maintenance Migrations"
description: "Deprecated database schema migration maintenance window runbook with exclusive table locks."
status: deprecated
superseded_by: database/postgres-zero-downtime.md
tags:
  - database
  - migration
  - ddl
  - legacy
---

# Legacy Offline DDL Maintenance Migrations

## Maintenance Window Schema Migration

Legacy database schema migration maintenance DDL pauses application traffic during a scheduled downtime window, acquires an ACCESS EXCLUSIVE lock, and runs blocking ALTER TABLE statements directly on production tables.

## Rollback Procedure

If the database schema migration maintenance DDL fails mid-flight, restore the pre-maintenance snapshot and replay write-ahead logs manually.
`,
  },
  {
    path: "database/postgres-zero-downtime.md",
    markdown: `---
type: Architecture
title: "PostgreSQL Zero-Downtime Expand-Contract Migrations"
description: "Online PostgreSQL database schema migration strategy using dual writes, concurrent indexes, and non-blocking constraints."
status: stable
supersedes: database/legacy-offline-migrations.md
tags:
  - postgres
  - database
  - migration
  - schema
---

# PostgreSQL Zero-Downtime Expand-Contract Migrations

## Expand-Contract Schema Evolution

PostgreSQL online database schema migration avoids maintenance DDL downtime by splitting changes into four safe steps: add nullable columns, deploy dual-write code, backfill in throttled batches, and validate constraints NOT VALID before flipping reads.

## Concurrent Index & Lock Safety

Always configure lock_timeout = '2s' and statement_timeout = '15s' and build secondary indexes with CREATE INDEX CONCURRENTLY so production queries never stall behind DDL queues.
`,
  },
  {
    path: "database/pgbouncer-transaction-pooling.md",
    markdown: `---
type: Guide
title: "PgBouncer Transaction Pooling Caveats"
description: "Connection multiplexing rules for advisory locks, server-side prepared statements, and session parameters."
status: stable
extends: database/postgres-zero-downtime.md
tags:
  - pgbouncer
  - pooling
  - operations
---

# PgBouncer Transaction Pooling Caveats

## Multiplexed Connection Constraints

Under transaction pooling mode, backend connections return to the shared pool immediately after COMMIT. Avoid session-scoped SET parameters, LISTEN/NOTIFY channels, and session-level advisory locks on pooled endpoints.

## Direct Admin Socket Requirement

Route long-running backfill workers and lock-sensitive administrative operations through a dedicated direct session pooler port isolated from latency-sensitive API traffic.
`,
  },
  {
    path: "gateway/rate-limit-backoff.md",
    markdown: `---
type: Reference
title: "API Rate Limit Backoff & Quota Enforcement"
description: "Token-bucket HTTP endpoint throttling, per-tenant quota budgets, and client retry backoff."
status: stable
tags:
  - api
  - ratelimit
  - quota
  - backoff
  - retry
---

# API Rate Limit Backoff & Quota Enforcement

## Token Bucket Quota Control

The API gateway enforces per-tenant request rate limits and burst quotas using an atomic sliding token-bucket counter. Responses include X-RateLimit-Remaining and Retry-After headers when a route exceeds its quota budget.

## Exponential Backoff & Timeout Jitter

Clients encountering HTTP 429 or transient timeout errors must retry with full-jitter exponential backoff capped at 30 seconds while respecting idempotency keys on mutating endpoints.
`,
  },
  {
    path: "governance/proposal-approval-workflow.md",
    markdown: `---
type: Guide
title: "Knowledge Proposal Approval & Drift Governance"
description: "Review workflow for OKF page proposals, base version conflict checks, claim drift validation, and approval merges."
status: stable
tags:
  - proposal
  - review
  - approve
  - drift
---

# Knowledge Proposal Approval & Drift Governance

## Proposal Review Lifecycle

Changes to protected stable OKF pages enter as review proposals carrying a unified diff, baseVersionHash optimistic lock, and automated lint and claim drift reports. Editors review proposals and either approve to commit atomically or reject with feedback.

## Conflict Resolution Gate

If the underlying page changed after the proposal was opened, approval rejects stale merges with HTTP 409 version_conflict unless a reviewer explicitly reconciles and re-verifies the updated claims.
`,
  },
  {
    path: "governance/dlp-secret-hygiene.md",
    markdown: `---
type: Runbook
title: "Pre-Merge Secret Redaction & Unicode Hygiene"
description: "Automated redaction rules for credential tokens, workstation paths, and hidden bidirectional characters."
status: stable
complements: governance/proposal-approval-workflow.md
tags:
  - dlp
  - secrets
  - hygiene
---

# Pre-Merge Secret Redaction & Unicode Hygiene

## NFKC & Invisible Character Normalization

Before scanning incoming markdown payloads, strip HTML comments and zero-width or bidirectional control characters and apply NFKC normalization so obfuscated credentials cannot evade detection.

## Blocked Credential Patterns

Flag GitHub PATs, AWS access keys, Anthropic/OpenAI keys, and absolute local workstation paths before publication to shared engineering wikis.
`,
  },
  {
    path: "sync/legacy-cron-polling.md",
    markdown: `---
type: Reference
title: "Legacy Cron Full-Scan Connector Polling"
description: "Superseded external connector cron polling full sync job fetching every upstream record hourly."
status: superseded
superseded_by: sync/incremental-webhook-sync.md
tags:
  - sync
  - cron
  - polling
  - legacy
---

# Legacy Cron Full-Scan Connector Polling

## Hourly Full-Scan Polling Loop

Legacy external connector cron polling full sync iterates over every upstream repository and document on an hourly cron schedule. External connector cron polling full sync exhausts upstream API budgets and introduces up to 60 minutes of replication lag.

## Known Bottlenecks

Cron polling full sync cannot detect deleted documents cleanly without comparing the full remote manifest on every sweep.
`,
  },
  {
    path: "sync/incremental-webhook-sync.md",
    markdown: `---
type: Architecture
title: "Incremental Webhook Delta Sync"
description: "Cursor-based external connector sync triggered by signed webhooks with idempotent delta checkpoints."
status: stable
supersedes: sync/legacy-cron-polling.md
tags:
  - sync
  - webhook
  - cursor
---

# Incremental Webhook Delta Sync

## Event-Driven Delta Ingestion

Incremental webhook delta sync replaces legacy external connector cron polling full sync with signed push webhooks and opaque cursor checkpoints. Each delivery fetches only modified documents since the last committed cursor.

## Idempotent Checkpoint Recovery

Workers persist monotonically advancing cursors and deduplicate redelivered webhook events using delivery IDs so retries never double-ingest source chunks.
`,
  },
  {
    path: "retrieval/hybrid-search-architecture.md",
    markdown: `---
type: Architecture
title: "Hybrid BM25 & Vector RRF Retrieval"
description: "Two-stage section search combining SQLite FTS5 BM25, cosine vector similarity, and Reciprocal Rank Fusion."
status: stable
corroborates: caching/redis-cluster-ttl.md
tags:
  - search
  - hybrid
  - bm25
  - vector
---

# Hybrid BM25 & Vector RRF Retrieval

## Lexical & Dense Candidate Fusion

Hybrid retrieval queries SQLite FTS5 BM25 lexical indexes alongside dense section vector embeddings and merges both rankings using Reciprocal Rank Fusion (RRF, k=60) for resilient relevance.

## Incremental Section Content Hashing

Each H2 section stores a SHA-256 contentHash so reindexing only recomputes embeddings for sections whose prose, heading, or source provenance actually changed.
`,
  },
];

const EVAL_QUERIES: readonly EvalQuery[] = [
  {
    id: "dep-auth",
    query: "session cookie authentication login flow",
    expectedPage: "auth/oauth-token-rotation.md",
    deprecatedPage: "auth/legacy-session-cookies.md",
    category: "deprecation",
  },
  {
    id: "dep-db",
    query: "database schema migration maintenance ddl",
    expectedPage: "database/postgres-zero-downtime.md",
    deprecatedPage: "database/legacy-offline-migrations.md",
    category: "deprecation",
  },
  {
    id: "dep-sync",
    query: "external connector cron polling full sync",
    expectedPage: "sync/incremental-webhook-sync.md",
    deprecatedPage: "sync/legacy-cron-polling.md",
    category: "deprecation",
  },
  {
    id: "std-redis-contradict",
    query: "redis cluster ttl eviction sharding",
    expectedPage: "caching/redis-cluster-ttl.md",
    expectedEpistemicPage: "caching/stampede-circuit-breaker.md",
    epistemicRelation: "contradicts",
    category: "standard",
  },
  {
    id: "std-oauth-corroborate",
    query: "oauth2 pkce refresh token rotation",
    expectedPage: "auth/oauth-token-rotation.md",
    expectedEpistemicPage: "security/jwt-replay-mitigation.md",
    epistemicRelation: "corroborates",
    category: "standard",
  },
  {
    id: "std-pg-extends",
    query: "postgres expand contract online migration",
    expectedPage: "database/postgres-zero-downtime.md",
    expectedEpistemicPage: "database/pgbouncer-transaction-pooling.md",
    epistemicRelation: "extends",
    category: "standard",
  },
  {
    id: "std-proposal-complements",
    query: "proposal review merge version conflict gate",
    expectedPage: "governance/proposal-approval-workflow.md",
    expectedEpistemicPage: "governance/dlp-secret-hygiene.md",
    epistemicRelation: "complements",
    category: "standard",
  },
  {
    id: "std-hybrid-search",
    query: "bm25 fts5 vector rrf hybrid retrieval",
    expectedPage: "retrieval/hybrid-search-architecture.md",
    category: "standard",
  },
  {
    id: "std-rate-limit",
    query: "token bucket api rate limit quota jitter",
    expectedPage: "gateway/rate-limit-backoff.md",
    category: "standard",
  },
  {
    id: "std-webhook-sync",
    query: "webhook cursor idempotency delta ingestion",
    expectedPage: "sync/incremental-webhook-sync.md",
    category: "standard",
  },
  {
    id: "zh-redis-cache",
    query: "分布式缓存过期策略与键驱逐",
    expectedPage: "caching/redis-cluster-ttl.md",
    category: "cross_lingual",
  },
  {
    id: "zh-oauth-token",
    query: "用户认证鉴权与令牌会话轮换",
    expectedPage: "auth/oauth-token-rotation.md",
    category: "cross_lingual",
  },
  {
    id: "zh-postgres-migration",
    query: "在线表结构迁移回滚策略",
    expectedPage: "database/postgres-zero-downtime.md",
    category: "cross_lingual",
  },
  {
    id: "zh-rate-limit",
    query: "接口限流配额与重试超时控制",
    expectedPage: "gateway/rate-limit-backoff.md",
    category: "cross_lingual",
  },
  {
    id: "zh-proposal-approval",
    query: "知识提案审批与漂移治理流程",
    expectedPage: "governance/proposal-approval-workflow.md",
    category: "cross_lingual",
  },
];

const DUPLICATE_TEST_CASES: readonly DuplicateTestCase[] = [
  {
    id: "dup-pos-oauth",
    expectedDuplicate: true,
    expectedMatchPath: "auth/oauth-token-rotation.md",
    candidate: {
      path: "auth/oauth-pkce-guide.md",
      title: "OAuth2 PKCE Refresh Token Rotation Guide",
      markdown: `---
type: Architecture
title: "OAuth2 PKCE Refresh Token Rotation Guide"
description: "Stateless OAuth2 PKCE authentication using short-lived JWT access tokens and rotating refresh tokens."
tags:
  - auth
  - oauth
  - token
  - session
---

# OAuth2 PKCE Refresh Token Rotation Guide

## Modern Authentication Login Flow

OAuth2 PKCE with rotating refresh tokens replaces legacy session cookie authentication login flows across web and CLI clients.

## Refresh Token Rotation Lifecycle

Every refresh call issues a fresh token pair and revokes the predecessor token family immediately.
`,
    },
  },
  {
    id: "dup-pos-redis",
    expectedDuplicate: true,
    expectedMatchPath: "caching/redis-cluster-ttl.md",
    candidate: {
      path: "caching/redis-ttl-sharding.md",
      title: "Redis Cluster Caching TTL Eviction",
      markdown: `---
type: Architecture
title: "Redis Cluster Caching TTL Eviction"
description: "Distributed Redis cache sharding across hash slots with volatile-lfu eviction and TTL jitter."
tags:
  - cache
  - redis
  - ttl
---

# Redis Cluster Caching TTL Eviction

## Hash Slot Sharding & Memory Policy

Redis cluster distributes hot application cache keys across 16384 hash slots with replica read-offload and volatile-lfu eviction.

## TTL Expiration Strategy

Apply bounded random TTL jitter between 5% and 15% on cache writes to prevent synchronized expiration waves.
`,
    },
  },
  {
    id: "dup-pos-postgres",
    expectedDuplicate: true,
    expectedMatchPath: "database/postgres-zero-downtime.md",
    candidate: {
      path: "database/online-pg-migrations.md",
      title: "PostgreSQL Zero-Downtime Expand-Contract Migrations",
      markdown: `---
type: Architecture
title: "PostgreSQL Zero-Downtime Expand-Contract Migrations"
description: "Online PostgreSQL database schema migration strategy using dual writes and concurrent indexes."
tags:
  - postgres
  - database
  - migration
  - schema
---

# PostgreSQL Zero-Downtime Expand-Contract Migrations

## Expand-Contract Schema Evolution

Split PostgreSQL database schema migration changes into nullable column additions, dual-write code, throttled backfills, and NOT VALID constraints.

## Concurrent Index & Lock Safety

Always configure lock_timeout and build secondary indexes with CREATE INDEX CONCURRENTLY.
`,
    },
  },
  {
    id: "dup-pos-ratelimit",
    expectedDuplicate: true,
    expectedMatchPath: "gateway/rate-limit-backoff.md",
    candidate: {
      path: "gateway/throttling-backoff.md",
      title: "API Rate Limit Backoff & Quota Enforcement",
      markdown: `---
type: Reference
title: "API Rate Limit Backoff & Quota Enforcement"
description: "Token-bucket HTTP endpoint throttling, per-tenant quota budgets, and client retry backoff."
tags:
  - api
  - ratelimit
  - quota
  - backoff
---

# API Rate Limit Backoff & Quota Enforcement

## Token Bucket Quota Control

The API gateway enforces per-tenant request rate limits and burst quotas using an atomic sliding token-bucket counter with Retry-After headers.

## Exponential Backoff & Timeout Jitter

Clients encountering HTTP 429 errors retry with full-jitter exponential backoff capped at 30 seconds.
`,
    },
  },
  {
    id: "dup-neg-otel",
    expectedDuplicate: false,
    candidate: {
      path: "observability/opentelemetry-tracing.md",
      title: "OpenTelemetry Span Sampling & Jaeger Collector",
      markdown: `---
type: Architecture
title: "OpenTelemetry Span Sampling & Jaeger Collector"
description: "Tail-based distributed tracing pipeline exporting OTLP gRPC spans to Jaeger storage."
tags:
  - observability
  - tracing
  - opentelemetry
---

# OpenTelemetry Span Sampling & Jaeger Collector

## Tail Sampling Rules

Collector gateways retain 100% of error spans and slow traces above 750ms while sampling nominal telemetry at 5%.
`,
    },
  },
  {
    id: "dup-neg-billing",
    expectedDuplicate: false,
    candidate: {
      path: "billing/usage-metering-invoices.md",
      title: "Metered Usage Billing & Invoice Reconciliation",
      markdown: `---
type: Reference
title: "Metered Usage Billing & Invoice Reconciliation"
description: "Hourly usage ledger aggregation and monthly Stripe invoice line-item reconciliation."
tags:
  - billing
  - invoices
  - finance
---

# Metered Usage Billing & Invoice Reconciliation

## Usage Ledger Aggregation

Billing workers aggregate seat counts and storage gigabyte-hours into immutable daily ledger snapshots for monthly invoicing.
`,
    },
  },
  {
    id: "dup-neg-design",
    expectedDuplicate: false,
    candidate: {
      path: "frontend/design-tokens-typography.md",
      title: "Design System Color Palette & Typography Scale",
      markdown: `---
type: Guide
title: "Design System Color Palette & Typography Scale"
description: "CSS custom properties for light and dark surfaces, contrast ratios, and modular font scaling."
tags:
  - frontend
  - css
  - design
---

# Design System Color Palette & Typography Scale

## Semantic Surface Tokens

Define foreground, muted, border, and accent variables in root stylesheets enforcing WCAG AA 4.5:1 text contrast.
`,
    },
  },
  {
    id: "dup-neg-terraform",
    expectedDuplicate: false,
    candidate: {
      path: "infra/terraform-vpc-peering.md",
      title: "Terraform VPC Peering & CIDR Routing",
      markdown: `---
type: Runbook
title: "Terraform VPC Peering & CIDR Routing"
description: "Multi-region AWS VPC peering connections, private subnet route tables, and remote state locking."
tags:
  - infra
  - terraform
  - networking
---

# Terraform VPC Peering & CIDR Routing

## Non-Overlapping Subnet Allocation

Allocate dedicated /16 CIDR blocks per environment before provisioning peering attachments and NAT gateway route entries.
`,
    },
  },
];

function pageToNodeId(pagePath: string): string {
  return pagePath.replace(/^\/+/u, "").replace(/\.md$/iu, "");
}

function nodeIdToPage(nodeId: string): string {
  return `${nodeId.replace(/^\/+/u, "")}.md`;
}

function collapseToPageHits(
  results: readonly KbSearchResult[],
  nodeById: ReadonlyMap<string, WikiNode>,
  applyLifecycleDemotion: boolean,
): RankedPageHit[] {
  const bestByPage = new Map<string, RankedPageHit>();

  for (const hit of results) {
    const node = nodeById.get(pageToNodeId(hit.page));
    const status = node?.status;
    const multiplier =
      applyLifecycleDemotion && isDemotedOkfStatus(status)
        ? LIFECYCLE_DEMOTION_MULTIPLIER
        : 1;
    const adjustedScore = hit.score * multiplier;
    const existing = bestByPage.get(hit.page);
    if (!existing || adjustedScore > existing.score) {
      bestByPage.set(hit.page, {
        page: hit.page,
        score: adjustedScore,
        ...(status ? { status } : {}),
      });
    }
  }

  return Array.from(bestByPage.values()).sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score;
    return left.page.localeCompare(right.page);
  });
}

function expandWithEpistemicGraph(
  baseHits: readonly RankedPageHit[],
  graph: WikiGraph,
  nodeById: ReadonlyMap<string, WikiNode>,
): RankedPageHit[] {
  const byPage = new Map<string, RankedPageHit>(
    baseHits.map((hit) => [hit.page, { ...hit }]),
  );
  const poolFloor =
    baseHits.length > 0 ? baseHits[baseHits.length - 1]!.score * 0.9 : 0;

  const seedHits = baseHits.slice(0, 2);
  for (const seed of seedHits) {
    const seedId = pageToNodeId(seed.page);
    const seedDemoted = isDemotedOkfStatus(seed.status);
    for (const edge of graph.edges) {
      const relation: EpistemicRelation = edge.relation ?? "links_to";
      if (relation === "links_to") continue;

      let neighborId: string | null = null;
      if (edge.source === seedId) {
        neighborId = edge.target;
      } else if (edge.target === seedId) {
        neighborId = edge.source;
      }
      if (!neighborId) continue;

      const neighborNode = nodeById.get(neighborId);
      if (!neighborNode) continue;

      const neighborPage = nodeIdToPage(neighborId);
      const weight = EPISTEMIC_EDGE_WEIGHTS[relation];
      const neighborDemoted = isDemotedOkfStatus(neighborNode.status);
      const demotion = neighborDemoted ? LIFECYCLE_DEMOTION_MULTIPLIER : 1;
      const existing = byPage.get(neighborPage);
      const baseScore = existing ? existing.score : poolFloor;
      const rawExpanded = (baseScore + seed.score * weight) * demotion;
      const isSupersedingReplacement =
        relation === "supersedes" && seedDemoted && !neighborDemoted;
      const expandedScore = isSupersedingReplacement
        ? Math.max(rawExpanded, seed.score / LIFECYCLE_DEMOTION_MULTIPLIER)
        : Math.min(rawExpanded, seed.score * 0.95);

      if (!existing) {
        byPage.set(neighborPage, {
          page: neighborPage,
          score: expandedScore,
          ...(neighborNode.status ? { status: neighborNode.status } : {}),
          discoveredVia: relation,
        });
      } else if (expandedScore > existing.score) {
        existing.score = expandedScore;
        existing.discoveredVia = relation;
      }
    }
  }

  return Array.from(byPage.values()).sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score;
    return left.page.localeCompare(right.page);
  });
}

async function indexAllPagesWithNonCurrent(
  db: SqliteDatabaseStore,
  kb: KnowledgeBase,
  storage: FsOkfStorage,
  embedder: EmbeddingService,
): Promise<{ pageCount: number; sectionCount: number }> {
  const conceptPaths = await listWikiConceptPaths(storage, "/");
  const entries: SectionIndexEntry[] = [];

  for (const fullPath of conceptPaths) {
    const normalizedPage = fullPath.replace(/^\/+/u, "");
    const markdown = await storage.read(fullPath);
    const units = splitH2Sections(markdown, normalizedPage, {
      maxExcerptCharacters: RETRIEVAL_LIMITS.excerptCharacters,
      includeNonCurrent: true,
    });
    for (const unit of units) {
      const identifiers = normalizeSearchText(unit.identifiers);
      entries.push({
        kbId: kb.id,
        workspaceId: kb.workspaceId,
        page: unit.page,
        section: unit.section,
        ref: unit.ref,
        title: unit.title,
        heading: unit.heading,
        description: unit.description,
        identifiers,
        prose: unit.prose,
        sourcePaths: unit.sourcePaths,
        excerpt: unit.excerpt,
        contentHash: hashSectionContent({
          title: unit.title,
          heading: unit.heading,
          description: unit.description,
          prose: unit.prose,
          identifiers,
          sourcePaths: unit.sourcePaths,
        }),
      });
    }
  }

  await db.replaceKbSectionsBatch(kb.id, entries);

  const model = embedder.getModelId();
  const texts = entries.map((entry) =>
    [
      entry.title,
      entry.heading && entry.heading !== entry.title ? entry.heading : "",
      entry.description,
      entry.prose,
    ]
      .filter(Boolean)
      .join("\n\n")
      .slice(0, 8000),
  );
  const vectors = await embedder.embedTexts(texts);
  const updatedAt = "2026-12-27T00:00:00.000Z";
  const embeddingRecords: KbEmbeddingRecord[] = entries.flatMap(
    (entry, idx): KbEmbeddingRecord[] => {
      const vec = vectors[idx];
      if (!vec || vec.length === 0) return [];
      const idDigest = new Bun.CryptoHasher("sha256")
        .update(`${kb.id}\0section\0${entry.page}\0${entry.section}\0${model}`)
        .digest("hex")
        .slice(0, 32);
      return [
        {
          id: `emb_${idDigest}`,
          kbId: kb.id,
          targetKind: "section",
          targetId: `${entry.page}#${entry.section}`,
          pagePath: entry.page,
          sectionAnchor: entry.section,
          model,
          dimensions: vec.length,
          contentHash: entry.contentHash ?? "",
          vectorBlob: encodeVector(vec),
          updatedAt,
        },
      ];
    },
  );
  await db.upsertKbEmbeddingsBatch(embeddingRecords);

  return { pageCount: conceptPaths.length, sectionCount: entries.length };
}

function formatPct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function formatFloat(value: number): string {
  return value.toFixed(3);
}

function renderMarkdownReport(
  arms: readonly ArmMetrics[],
  duplicateGuard: DuplicateGuardMetrics,
  corpusStats: {
    pageCount: number;
    sectionCount: number;
    queryCount: number;
    edgeCount: number;
  },
): string {
  const lines: string[] = [
    `# OKF-KB Offline Retrieval & Duplicate-Guard Benchmark`,
    "",
    `Corpus: **${corpusStats.pageCount} OKF v0.3 pages** (${corpusStats.sectionCount} H2 sections, ${corpusStats.edgeCount} graph edges) | Queries: **${corpusStats.queryCount}** | Provider: \`local-hash\` (0 API keys, deterministic)`,
    "",
    "| Arm | Recall@1 | MRR | Deprecation Win | Epistemic Discovery | Cross-Lingual Recall@3 |",
    "| --- | ---: | ---: | ---: | ---: | ---: |",
    ...arms.map(
      (row) =>
        `| \`${row.arm}\` | ${formatPct(row.recallAt1)} | ${formatFloat(row.mrr)} | ${formatPct(row.deprecationWin)} | ${formatPct(row.epistemicDiscovery)} | ${formatPct(row.crossLingualRecallAt3)} |`,
    ),
    "",
    "## Pre-Write Duplicate Guard (`detectDuplicatePages`)",
    "",
    "| Cases | TP | FP | FN | TN | Precision | Recall | F1 |",
    "| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    `| ${duplicateGuard.totalCases} | ${duplicateGuard.tp} | ${duplicateGuard.fp} | ${duplicateGuard.fn} | ${duplicateGuard.tn} | ${formatPct(duplicateGuard.precision)} | ${formatPct(duplicateGuard.recall)} | ${formatPct(duplicateGuard.f1)} |`,
    "",
  ];
  return lines.join("\n");
}

async function main(): Promise<void> {
  const jsonOutput = process.argv.includes("--json");
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "okf-eval-retrieval-"));
  const wikiDir = path.join(tmpDir, "wiki");
  const dbPath = path.join(tmpDir, "eval.sqlite");
  let db: SqliteDatabaseStore | null = null;

  try {
    const storage = new FsOkfStorage(wikiDir);
    for (const page of SYNTHETIC_PAGES) {
      await storage.write(page.path, page.markdown);
    }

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

    db = new SqliteDatabaseStore(dbPath);
    await db.init();
    await db.createWorkspace(workspace);
    await db.createKnowledgeBase(kb);

    const embedder = new EmbeddingService({
      embeddingProvider: "local-hash",
    });
    const indexer = new SectionIndexer(db, { embeddingService: embedder });
    const reindexResult = await indexAllPagesWithNonCurrent(
      db,
      kb,
      storage,
      embedder,
    );
    const graph = await buildGraphFromStorage(storage, {
      rootName: "eval-kb",
      rootPath: "/",
    });
    const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
    const kbNameById = new Map([[kb.id, kb.name]]);

    const armNames: readonly ArmName[] = [
      "bm25-raw",
      "bm25-lifecycle",
      "hybrid-rrf",
      "hybrid-epistemic",
    ];

    const perArmHits = new Map<ArmName, Map<string, RankedPageHit[]>>(
      armNames.map((arm) => [arm, new Map()]),
    );

    for (const q of EVAL_QUERIES) {
      const bm25Resp = await indexer.search({
        workspaceId: workspace.id,
        kbIds: [kb.id],
        query: q.query,
        limit: 12,
        mode: "bm25",
        kbNameById,
      });
      const hybridResp = await indexer.search({
        workspaceId: workspace.id,
        kbIds: [kb.id],
        query: q.query,
        limit: 12,
        mode: "hybrid",
        kbNameById,
      });

      const bm25Raw = collapseToPageHits(bm25Resp.results, nodeById, false);
      const bm25Lifecycle = collapseToPageHits(
        bm25Resp.results,
        nodeById,
        true,
      );
      const hybridRrf = collapseToPageHits(hybridResp.results, nodeById, true);
      const hybridEpistemic = expandWithEpistemicGraph(
        hybridRrf,
        graph,
        nodeById,
      );

      perArmHits.get("bm25-raw")?.set(q.id, bm25Raw);
      perArmHits.get("bm25-lifecycle")?.set(q.id, bm25Lifecycle);
      perArmHits.get("hybrid-rrf")?.set(q.id, hybridRrf);
      perArmHits.get("hybrid-epistemic")?.set(q.id, hybridEpistemic);
    }

    const deprecationQueries = EVAL_QUERIES.filter((q) =>
      Boolean(q.deprecatedPage),
    );
    const epistemicQueries = EVAL_QUERIES.filter((q) =>
      Boolean(q.expectedEpistemicPage),
    );
    const crossLingualQueries = EVAL_QUERIES.filter(
      (q) => q.category === "cross_lingual",
    );

    const armMetrics: ArmMetrics[] = armNames.map((arm) => {
      const hitsByQuery = perArmHits.get(arm)!;

      let recallAt1Sum = 0;
      let mrrSum = 0;
      for (const q of EVAL_QUERIES) {
        const hits = hitsByQuery.get(q.id) ?? [];
        const rankIdx = hits.findIndex((hit) => hit.page === q.expectedPage);
        if (rankIdx === 0) recallAt1Sum += 1;
        if (rankIdx >= 0) mrrSum += 1 / (rankIdx + 1);
      }

      let deprecationWins = 0;
      for (const q of deprecationQueries) {
        const hits = hitsByQuery.get(q.id) ?? [];
        const expectedIdx = hits.findIndex(
          (hit) => hit.page === q.expectedPage,
        );
        const deprecatedIdx = hits.findIndex(
          (hit) => hit.page === q.deprecatedPage,
        );
        if (
          expectedIdx >= 0 &&
          (deprecatedIdx === -1 || expectedIdx < deprecatedIdx)
        ) {
          deprecationWins += 1;
        }
      }

      let epistemicDiscoveries = 0;
      for (const q of epistemicQueries) {
        const hits = (hitsByQuery.get(q.id) ?? []).slice(0, 5);
        if (hits.some((hit) => hit.page === q.expectedEpistemicPage)) {
          epistemicDiscoveries += 1;
        }
      }

      let crossLingualHits = 0;
      for (const q of crossLingualQueries) {
        const hits = (hitsByQuery.get(q.id) ?? []).slice(0, 3);
        if (hits.some((hit) => hit.page === q.expectedPage)) {
          crossLingualHits += 1;
        }
      }

      return {
        arm,
        recallAt1: recallAt1Sum / EVAL_QUERIES.length,
        mrr: mrrSum / EVAL_QUERIES.length,
        deprecationWin:
          deprecationQueries.length > 0
            ? deprecationWins / deprecationQueries.length
            : 0,
        epistemicDiscovery:
          epistemicQueries.length > 0
            ? epistemicDiscoveries / epistemicQueries.length
            : 0,
        crossLingualRecallAt3:
          crossLingualQueries.length > 0
            ? crossLingualHits / crossLingualQueries.length
            : 0,
      };
    });

    const existingPagesForDup = graph.nodes.map((node) => ({
      path: nodeIdToPage(node.id),
      title: node.title,
      description: node.description,
      tags: node.tags,
      body: node.body,
    }));

    let tp = 0;
    let fp = 0;
    let fn = 0;
    let tn = 0;

    const duplicateCaseResults = DUPLICATE_TEST_CASES.map((tc) => {
      const matches = detectDuplicatePages(tc.candidate, existingPagesForDup, {
        threshold: 0.42,
        limit: 3,
      });
      const predictedDuplicate = matches.length > 0;
      const topMatchPath = matches[0]?.path ?? null;

      if (tc.expectedDuplicate && predictedDuplicate) {
        if (!tc.expectedMatchPath || topMatchPath === tc.expectedMatchPath) {
          tp += 1;
        } else {
          fp += 1;
          fn += 1;
        }
      } else if (!tc.expectedDuplicate && predictedDuplicate) {
        fp += 1;
      } else if (tc.expectedDuplicate && !predictedDuplicate) {
        fn += 1;
      } else {
        tn += 1;
      }

      return {
        id: tc.id,
        expectedDuplicate: tc.expectedDuplicate,
        predictedDuplicate,
        topMatchPath,
        topScore: matches[0]?.score ?? 0,
      };
    });

    const precision = tp + fp > 0 ? tp / (tp + fp) : 1;
    const recall = tp + fn > 0 ? tp / (tp + fn) : 1;
    const f1 =
      precision + recall > 0
        ? (2 * precision * recall) / (precision + recall)
        : 0;

    const duplicateGuard: DuplicateGuardMetrics = {
      totalCases: DUPLICATE_TEST_CASES.length,
      tp,
      fp,
      fn,
      tn,
      precision,
      recall,
      f1,
    };

    const corpusStats = {
      pageCount: reindexResult.pageCount,
      sectionCount: reindexResult.sectionCount,
      queryCount: EVAL_QUERIES.length,
      edgeCount: graph.edges.length,
    };

    const bestArm = armMetrics[armMetrics.length - 1]!;
    const healthy =
      bestArm.recallAt1 >= 0.7 &&
      bestArm.mrr >= 0.8 &&
      bestArm.deprecationWin >= 0.9 &&
      bestArm.epistemicDiscovery >= 0.75 &&
      bestArm.crossLingualRecallAt3 >= 0.8 &&
      duplicateGuard.f1 >= 0.9;

    if (jsonOutput) {
      process.stdout.write(
        `${JSON.stringify(
          {
            healthy,
            corpus: corpusStats,
            arms: armMetrics,
            duplicateGuard,
            duplicateCases: duplicateCaseResults,
          },
          null,
          2,
        )}\n`,
      );
    } else {
      process.stdout.write(
        renderMarkdownReport(armMetrics, duplicateGuard, corpusStats),
      );
    }

    if (!healthy) {
      process.exitCode = 1;
    }
  } finally {
    if (db) {
      await db.close().catch(() => undefined);
    }
    await rm(tmpDir, { recursive: true, force: true });
  }
}

await main();
