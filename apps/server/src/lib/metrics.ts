import type { Logger } from "./logger.js";

const MAX_SAMPLES = 256;

interface RouteBucket {
  count: number;
  status2xx: number;
  status4xx: number;
  status5xx: number;
  latencies: number[];
}

interface RouteMetricSummary {
  count: number;
  status2xx: number;
  status4xx: number;
  status5xx: number;
  p50Ms: number;
  p95Ms: number;
}

export type SearchMetricMode = "bm25" | "exact" | "hybrid";

export interface MetricsSnapshot {
  event: "metrics_snapshot";
  uptimeSeconds: number;
  routes: Record<string, RouteMetricSummary>;
  jobs: {
    queued: number;
    completed: number;
    failed: number;
    p50Ms: number;
    p95Ms: number;
  };
  search: {
    byMode: Record<SearchMetricMode, number>;
    hybridUsed: number;
    reranked: number;
  };
  tokens: Record<string, number>;
}

export class MetricsRegistry {
  private readonly routes = new Map<string, RouteBucket>();
  private jobsQueued = 0;
  private jobsCompleted = 0;
  private jobsFailed = 0;
  private readonly jobLatencies: number[] = [];
  private readonly searchModes: Record<SearchMetricMode, number> = {
    bm25: 0,
    exact: 0,
    hybrid: 0,
  };
  private searchHybridUsed = 0;
  private searchReranked = 0;
  private readonly tokensByKind = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | null = null;

  recordHttpRequest(
    method: string,
    routePath: string,
    status: number,
    durationMs: number,
  ): void {
    const key = `${method.toUpperCase()} ${normalizeRoutePath(routePath)}`;
    let bucket = this.routes.get(key);
    if (!bucket) {
      bucket = {
        count: 0,
        status2xx: 0,
        status4xx: 0,
        status5xx: 0,
        latencies: [],
      };
      this.routes.set(key, bucket);
    }
    bucket.count += 1;
    if (status >= 500) {
      bucket.status5xx += 1;
    } else if (status >= 400) {
      bucket.status4xx += 1;
    } else {
      bucket.status2xx += 1;
    }
    pushBounded(bucket.latencies, durationMs);
  }

  recordJobQueued(): void {
    this.jobsQueued += 1;
  }

  recordJobOutcome(status: "complete" | "failed", durationMs: number): void {
    if (status === "complete") {
      this.jobsCompleted += 1;
    } else {
      this.jobsFailed += 1;
    }
    pushBounded(this.jobLatencies, durationMs);
  }

  recordSearch(
    mode: SearchMetricMode,
    hybridUsed: boolean,
    reranked: boolean,
  ): void {
    this.searchModes[mode] += 1;
    if (hybridUsed) {
      this.searchHybridUsed += 1;
    }
    if (reranked) {
      this.searchReranked += 1;
    }
  }

  recordTokens(kind: string, tokens: number): void {
    if (!Number.isFinite(tokens) || tokens <= 0) return;
    const normalized = kind.trim().toLowerCase() || "unknown";
    this.tokensByKind.set(
      normalized,
      (this.tokensByKind.get(normalized) ?? 0) + Math.floor(tokens),
    );
  }

  snapshot(): MetricsSnapshot {
    const routes: Record<string, RouteMetricSummary> = {};
    for (const [key, bucket] of this.routes) {
      routes[key] = {
        count: bucket.count,
        status2xx: bucket.status2xx,
        status4xx: bucket.status4xx,
        status5xx: bucket.status5xx,
        p50Ms: percentile(bucket.latencies, 0.5),
        p95Ms: percentile(bucket.latencies, 0.95),
      };
    }

    const tokens: Record<string, number> = {};
    for (const [kind, total] of this.tokensByKind) {
      tokens[kind] = total;
    }

    return {
      event: "metrics_snapshot",
      uptimeSeconds: Math.floor(process.uptime()),
      routes,
      jobs: {
        queued: this.jobsQueued,
        completed: this.jobsCompleted,
        failed: this.jobsFailed,
        p50Ms: percentile(this.jobLatencies, 0.5),
        p95Ms: percentile(this.jobLatencies, 0.95),
      },
      search: {
        byMode: { ...this.searchModes },
        hybridUsed: this.searchHybridUsed,
        reranked: this.searchReranked,
      },
      tokens,
    };
  }

  toPrometheusText(): string {
    const snap = this.snapshot();
    const lines: string[] = [];

    lines.push(
      "# HELP okf_process_uptime_seconds Process uptime in seconds.",
      "# TYPE okf_process_uptime_seconds gauge",
      `okf_process_uptime_seconds ${snap.uptimeSeconds}`,
    );

    const routeEntries = Object.entries(snap.routes).map(([key, summary]) => {
      const spaceIdx = key.indexOf(" ");
      const method = spaceIdx > 0 ? key.slice(0, spaceIdx) : "UNKNOWN";
      const route = spaceIdx > 0 ? key.slice(spaceIdx + 1) : key;
      return {
        method: escapePromLabel(method),
        route: escapePromLabel(route),
        summary,
      };
    });

    lines.push(
      "# HELP okf_http_requests_total Total HTTP requests by method, route, and status class.",
      "# TYPE okf_http_requests_total counter",
    );
    for (const { method, route, summary } of routeEntries) {
      lines.push(
        `okf_http_requests_total{method="${method}",route="${route}",status_class="2xx"} ${summary.status2xx}`,
        `okf_http_requests_total{method="${method}",route="${route}",status_class="4xx"} ${summary.status4xx}`,
        `okf_http_requests_total{method="${method}",route="${route}",status_class="5xx"} ${summary.status5xx}`,
      );
    }

    lines.push(
      "# HELP okf_http_route_count Observed HTTP request count per route.",
      "# TYPE okf_http_route_count gauge",
    );
    for (const { method, route, summary } of routeEntries) {
      lines.push(
        `okf_http_route_count{method="${method}",route="${route}"} ${summary.count}`,
      );
    }

    lines.push(
      "# HELP okf_http_route_latency_p50_ms P50 HTTP request latency in milliseconds per route.",
      "# TYPE okf_http_route_latency_p50_ms gauge",
    );
    for (const { method, route, summary } of routeEntries) {
      lines.push(
        `okf_http_route_latency_p50_ms{method="${method}",route="${route}"} ${summary.p50Ms}`,
      );
    }

    lines.push(
      "# HELP okf_http_route_latency_p95_ms P95 HTTP request latency in milliseconds per route.",
      "# TYPE okf_http_route_latency_p95_ms gauge",
    );
    for (const { method, route, summary } of routeEntries) {
      lines.push(
        `okf_http_route_latency_p95_ms{method="${method}",route="${route}"} ${summary.p95Ms}`,
      );
    }

    lines.push(
      "# HELP okf_compile_jobs_total Total compile jobs by lifecycle status.",
      "# TYPE okf_compile_jobs_total counter",
      `okf_compile_jobs_total{status="queued"} ${snap.jobs.queued}`,
      `okf_compile_jobs_total{status="completed"} ${snap.jobs.completed}`,
      `okf_compile_jobs_total{status="failed"} ${snap.jobs.failed}`,
      "# HELP okf_compile_job_latency_p50_ms P50 compile job duration in milliseconds.",
      "# TYPE okf_compile_job_latency_p50_ms gauge",
      `okf_compile_job_latency_p50_ms ${snap.jobs.p50Ms}`,
      "# HELP okf_compile_job_latency_p95_ms P95 compile job duration in milliseconds.",
      "# TYPE okf_compile_job_latency_p95_ms gauge",
      `okf_compile_job_latency_p95_ms ${snap.jobs.p95Ms}`,
    );

    lines.push(
      "# HELP okf_search_requests_total Total search requests by mode.",
      "# TYPE okf_search_requests_total counter",
      `okf_search_requests_total{mode="bm25"} ${snap.search.byMode.bm25}`,
      `okf_search_requests_total{mode="exact"} ${snap.search.byMode.exact}`,
      `okf_search_requests_total{mode="hybrid"} ${snap.search.byMode.hybrid}`,
      "# HELP okf_search_hybrid_used_total Total search requests that used hybrid retrieval.",
      "# TYPE okf_search_hybrid_used_total counter",
      `okf_search_hybrid_used_total ${snap.search.hybridUsed}`,
      "# HELP okf_search_reranked_total Total search requests that ran reranking.",
      "# TYPE okf_search_reranked_total counter",
      `okf_search_reranked_total ${snap.search.reranked}`,
    );

    lines.push(
      "# HELP okf_usage_tokens_total Total metered tokens by kind.",
      "# TYPE okf_usage_tokens_total counter",
    );
    for (const [kind, total] of Object.entries(snap.tokens)) {
      lines.push(
        `okf_usage_tokens_total{kind="${escapePromLabel(kind)}"} ${total}`,
      );
    }

    return `${lines.join("\n")}\n`;
  }

  startPeriodicFlush(logger: Logger, intervalMs: number): void {
    if (intervalMs <= 0 || this.timer) return;
    this.timer = setInterval(() => {
      logger.info("metrics_snapshot", { ...this.snapshot() });
    }, intervalMs);
    this.timer.unref();
  }

  flushAndStop(logger: Logger): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    logger.info("metrics_snapshot", { ...this.snapshot() });
  }
}

function pushBounded(samples: number[], value: number): void {
  if (samples.length >= MAX_SAMPLES) {
    samples.shift();
  }
  samples.push(value);
}

function percentile(samples: readonly number[], ratio: number): number {
  if (samples.length === 0) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(sorted.length * ratio) - 1),
  );
  return Math.round(sorted[index] * 100) / 100;
}

function escapePromLabel(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\n", "\\n");
}

function normalizeRoutePath(pathname: string): string {
  return pathname
    .replace(/\/ws_[A-Za-z0-9_-]+/gu, "/:wsId")
    .replace(/\/ws-default/gu, "/:wsId")
    .replace(/\/kb_[A-Za-z0-9_-]+/gu, "/:kbId")
    .replace(/\/src_[A-Za-z0-9_-]+/gu, "/:sourceId")
    .replace(/\/job_[A-Za-z0-9_-]+/gu, "/:jobId")
    .replace(/\/key_[A-Za-z0-9_-]+/gu, "/:keyId")
    .replace(/\/mem_[A-Za-z0-9_-]+/gu, "/:memberId");
}
