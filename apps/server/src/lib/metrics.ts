import type { Logger } from "./logger.js";

const MAX_SAMPLES = 256;
const PROM_SPECS = [
  "process_uptime_seconds|gauge|Process uptime in seconds.",
  "http_requests_total|counter|Total HTTP requests by method, route, and status class.",
  "http_route_count|gauge|Observed HTTP request count per route.",
  "http_route_latency_p50_ms|gauge|P50 HTTP request latency in milliseconds per route.",
  "http_route_latency_p95_ms|gauge|P95 HTTP request latency in milliseconds per route.",
  "compile_jobs_total|counter|Total compile jobs by lifecycle status.",
  "compile_job_latency_p50_ms|gauge|P50 compile job duration in milliseconds.",
  "compile_job_latency_p95_ms|gauge|P95 compile job duration in milliseconds.",
  "search_requests_total|counter|Total search requests by mode.",
  "search_hybrid_used_total|counter|Total search requests that used hybrid retrieval.",
  "search_reranked_total|counter|Total search requests that ran reranking.",
  "usage_tokens_total|counter|Total metered tokens by kind.",
] as const;

type RouteCounts = {
  count: number;
  status2xx: number;
  status4xx: number;
  status5xx: number;
};
type RouteBucket = RouteCounts & { latencies: number[] };
type RouteMetricSummary = RouteCounts & { p50Ms: number; p95Ms: number };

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
  private readonly jobs = {
    queued: 0,
    completed: 0,
    failed: 0,
    latencies: [] as number[],
  };
  private readonly search = {
    byMode: { bm25: 0, exact: 0, hybrid: 0 } as Record<
      SearchMetricMode,
      number
    >,
    hybridUsed: 0,
    reranked: 0,
  };
  private readonly tokensByKind = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | null = null;

  recordHttpRequest(
    method: string,
    routePath: string,
    status: number,
    durationMs: number,
  ) {
    const key = `${method.toUpperCase()} ${normalizeRoutePath(routePath)}`;
    const b = this.routes.get(key) ?? {
      count: 0,
      status2xx: 0,
      status4xx: 0,
      status5xx: 0,
      latencies: [],
    };
    this.routes.set(key, b);
    b.count += 1;
    b[
      status >= 500 ? "status5xx" : status >= 400 ? "status4xx" : "status2xx"
    ] += 1;
    pushBounded(b.latencies, durationMs);
  }

  recordJobQueued() {
    this.jobs.queued += 1;
  }

  recordJobOutcome(status: "complete" | "failed", durationMs: number) {
    this.jobs[status === "complete" ? "completed" : "failed"] += 1;
    pushBounded(this.jobs.latencies, durationMs);
  }

  recordSearch(mode: SearchMetricMode, hybridUsed: boolean, reranked: boolean) {
    this.search.byMode[mode] += 1;
    if (hybridUsed) this.search.hybridUsed += 1;
    if (reranked) this.search.reranked += 1;
  }

  recordTokens(kind: string, tokens: number) {
    if (!Number.isFinite(tokens) || tokens <= 0) return;
    const k = kind.trim().toLowerCase() || "unknown";
    this.tokensByKind.set(
      k,
      (this.tokensByKind.get(k) ?? 0) + Math.floor(tokens),
    );
  }

  snapshot(): MetricsSnapshot {
    const { latencies, ...jobCounts } = this.jobs;
    return {
      event: "metrics_snapshot",
      uptimeSeconds: Math.floor(process.uptime()),
      routes: Object.fromEntries(
        [...this.routes].map(([k, { latencies: ls, ...c }]) => [
          k,
          { ...c, p50Ms: pct(ls, 0.5), p95Ms: pct(ls, 0.95) },
        ]),
      ),
      jobs: {
        ...jobCounts,
        p50Ms: pct(latencies, 0.5),
        p95Ms: pct(latencies, 0.95),
      },
      search: { ...this.search, byMode: { ...this.search.byMode } },
      tokens: Object.fromEntries(this.tokensByKind),
    };
  }

  toPrometheusText(): string {
    const s = this.snapshot();
    const rs = Object.entries(s.routes).map(([k, v]) => {
      const i = k.indexOf(" ");
      return {
        l: `method="${esc(i > 0 ? k.slice(0, i) : "UNKNOWN")}",route="${esc(i > 0 ? k.slice(i + 1) : k)}"`,
        v,
      };
    });
    const byKey = (n: string, lbl: string, rec: Record<string, number>) =>
      Object.entries(rec).map(([k, val]) => `${n}{${lbl}="${esc(k)}"} ${val}`);
    const values: Array<number | string[]> = [
      s.uptimeSeconds,
      rs.flatMap(({ l, v }) =>
        (["2xx", "4xx", "5xx"] as const).map(
          (c) =>
            `okf_http_requests_total{${l},status_class="${c}"} ${v[`status${c}`]}`,
        ),
      ),
      rs.map(({ l, v }) => `okf_http_route_count{${l}} ${v.count}`),
      rs.map(({ l, v }) => `okf_http_route_latency_p50_ms{${l}} ${v.p50Ms}`),
      rs.map(({ l, v }) => `okf_http_route_latency_p95_ms{${l}} ${v.p95Ms}`),
      byKey("okf_compile_jobs_total", "status", {
        queued: s.jobs.queued,
        completed: s.jobs.completed,
        failed: s.jobs.failed,
      }),
      s.jobs.p50Ms,
      s.jobs.p95Ms,
      byKey("okf_search_requests_total", "mode", s.search.byMode),
      s.search.hybridUsed,
      s.search.reranked,
      byKey("okf_usage_tokens_total", "kind", s.tokens),
    ];
    const lines = PROM_SPECS.flatMap((spec, i) => {
      const [id, type, help] = spec.split("|");
      const name = `okf_${id}`;
      const val = values[i]!;
      return [
        `# HELP ${name} ${help}`,
        `# TYPE ${name} ${type}`,
        ...(typeof val === "number" ? [`${name} ${val}`] : val),
      ];
    });
    return `${lines.join("\n")}\n`;
  }

  startPeriodicFlush(logger: Logger, intervalMs: number) {
    if (intervalMs <= 0 || this.timer) return;
    this.timer = setInterval(
      () => logger.info("metrics_snapshot", { ...this.snapshot() }),
      intervalMs,
    );
    this.timer.unref();
  }

  flushAndStop(logger: Logger) {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    logger.info("metrics_snapshot", { ...this.snapshot() });
  }
}

const pushBounded = (samples: number[], value: number) => {
  if (samples.length >= MAX_SAMPLES) samples.shift();
  samples.push(value);
};

function pct(samples: readonly number[], ratio: number): number {
  if (!samples.length) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(sorted.length * ratio) - 1),
  );
  return Math.round(sorted[idx] * 100) / 100;
}

const esc = (v: string) =>
  v.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\n");

const ROUTE_IDS: Record<string, string> = {
  ws: ":wsId",
  kb: ":kbId",
  src: ":sourceId",
  job: ":jobId",
  key: ":keyId",
  mem: ":memberId",
};
const normalizeRoutePath = (p: string) =>
  p
    .replace(/\/ws-default/gu, "/:wsId")
    .replace(
      /\/(ws|kb|src|job|key|mem)_[A-Za-z0-9_-]+/gu,
      (_, k: string) => `/${ROUTE_IDS[k]}`,
    );
