import { errMsg } from "@okf-kb/okf-core";
import * as A from "../args.js";
import {
  OkfKbClient,
  type HealthCheckStatus,
  type HealthReadyResponse,
} from "../client.js";
import * as CFG from "../config.js";
const DOCTOR_USAGE = `Usage: okfkb doctor [--json]
Run diagnostics for CLI config, /health/ready (database, redis, docreader, objectStore), auth, and /mcp reachability.`;
type Check = {
  name: string;
  status: "pass" | "warn" | "skip" | "fail";
  critical: boolean;
  detail: string;
  latencyMs?: number;
  requestId?: string;
  traceId?: string;
};
const fmtSub = (
  name: string,
  c: HealthCheckStatus,
  critical: boolean,
): Check => ({
  name,
  status:
    c.configured === false
      ? "skip"
      : c.ok
        ? "pass"
        : critical
          ? "fail"
          : "warn",
  critical: c.configured === false ? false : critical,
  detail: (c.configured === false
    ? [c.backend, c.detail ?? "not configured"]
    : [
        c.ok ? "ok" : "unavailable",
        c.backend,
        c.bucket && `bucket=${c.bucket}`,
        c.url,
        c.endpoint,
        c.detail,
      ]
  )
    .filter(Boolean)
    .join(" — "),
  latencyMs: c.latencyMs,
});
export async function doctorCommand(argv: readonly string[]): Promise<void> {
  const p = A.parseOrHelp(argv, "json:b help:b:h", DOCTOR_USAGE);
  if (!p) return;
  const configPath = CFG.getConfigPath();
  const checks: Check[] = [];
  const push = (
    name: string,
    status: Check["status"],
    detail: string,
    extra?: Partial<Check>,
  ) => checks.push({ name, status, critical: true, detail, ...extra });
  const run = async (name: string, fn: () => Promise<void>, timed = false) => {
    const t0 = performance.now();
    try {
      await fn();
    } catch (e) {
      const m =
        e instanceof A.CliError
          ? { detail: e.message, requestId: e.requestId, traceId: e.traceId }
          : { detail: errMsg(e) };
      push(name, "fail", m.detail, {
        ...m,
        ...(timed ? { latencyMs: Math.round(performance.now() - t0) } : {}),
      });
      return false;
    }
    return true;
  };
  let config: CFG.CliConfig = CFG.DEFAULT_CLI_CONFIG;
  const configValid = await run("config", async () => {
    const stored = await CFG.readStoredConfig();
    config = await CFG.loadConfig();
    push(
      "config",
      stored ? "pass" : "warn",
      stored
        ? `valid (${configPath}, key ${A.maskSecret(config.apiKey)})`
        : `using defaults (${configPath} not found)`,
    );
  });
  const client = new OkfKbClient(config);
  let readyReport = null as HealthReadyResponse | null;
  await run("health/ready", async () => {
    const { ready, statusCode, latencyMs, requestId } =
      await client.healthReady();
    readyReport = ready;
    const sum = [
      ready.status,
      ready.version && `v${ready.version}`,
      ready.role && `role=${ready.role}`,
      ready.storageMode && `storage=${ready.storageMode}`,
    ]
      .filter(Boolean)
      .join(", ");
    push(
      "health/ready",
      ready.checks.database.ok
        ? ready.status === "ok"
          ? "pass"
          : "warn"
        : "fail",
      `HTTP ${statusCode} (${sum})`,
      { latencyMs, requestId },
    );
    checks.push(
      fmtSub("database", ready.checks.database, true),
      fmtSub("redis", ready.checks.redis, false),
      fmtSub("docreader", ready.checks.docreader, false),
      ...(ready.checks.objectStore
        ? [fmtSub("objectStore", ready.checks.objectStore, false)]
        : []),
    );
  });
  await run(
    "auth",
    async () => {
      const t0 = performance.now();
      const wss = await client.listWorkspaces();
      const okWs = wss.some(
        (w) => w.id === config.workspaceId || w.slug === config.workspaceId,
      );
      push(
        "auth",
        okWs ? "pass" : "warn",
        `authenticated (${wss.length} workspace(s), ${okWs ? `active "${config.workspaceId}" verified` : `configured "${config.workspaceId}" not found`})`,
        {
          latencyMs: Math.round(performance.now() - t0),
        },
      );
    },
    true,
  );
  await run("mcp", async () => {
    const mcp = await client.pingMcp();
    const lbl = mcp.serverName
      ? `${mcp.serverName}${mcp.serverVersion ? ` v${mcp.serverVersion}` : ""}`
      : `${config.serverUrl}/mcp`;
    push(
      "mcp",
      "pass",
      `${lbl}${mcp.protocolVersion ? ` (protocol ${mcp.protocolVersion})` : ""}`,
      { latencyMs: mcp.latencyMs, requestId: mcp.requestId },
    );
  });
  const ok =
    configValid && !checks.some((c) => c.critical && c.status === "fail");
  if (p.booleans.json) {
    A.printJson({
      ok,
      configPath,
      serverUrl: config.serverUrl,
      workspaceId: config.workspaceId,
      checks,
      healthReady: readyReport,
      capabilities: readyReport?.capabilities,
    });
  } else {
    const caps = readyReport?.capabilities;
    const hyb = caps
      ? caps.hybridSearch
        ? caps.embeddingModel
          ? `enabled (${caps.embeddingModel})`
          : "enabled"
        : "disabled (pure OKF BM25)"
      : "";
    A.outLines(
      `OKF-KB Doctor (${config.serverUrl})`,
      "",
      ...checks.map(
        (c) =>
          `  ${`[${c.status.toUpperCase()}]`.padEnd(6)} ${c.name.padEnd(13)} ${c.detail}${c.latencyMs !== undefined ? ` (${c.latencyMs}ms)` : ""}`,
      ),
      caps && "",
      caps &&
        `  Hybrid search: ${hyb} | Rerank: ${caps.rerank ? "enabled" : "disabled"}`,
      "",
      `Summary: ${ok ? "ALL CRITICAL CHECKS PASSED" : "CRITICAL CHECKS FAILED"}`,
    );
  }
  if (!ok) process.exitCode = 1;
}
