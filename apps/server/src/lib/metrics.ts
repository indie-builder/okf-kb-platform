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
}

export class MetricsRegistry {
  private readonly routes = new Map<string, RouteBucket>();
  private jobsQueued = 0;
  private jobsCompleted = 0;
  private jobsFailed = 0;
  private readonly jobLatencies: number[] = [];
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
    };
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
