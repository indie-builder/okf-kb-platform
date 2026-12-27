import { CliError, maskSecret, parseCliArgs, printJson } from "../args.js";
import {
  OkfKbClient,
  type HealthCheckStatus,
  type HealthReadyResponse,
} from "../client.js";
import {
  DEFAULT_CLI_CONFIG,
  getConfigPath,
  loadConfig,
  readStoredConfig,
  type CliConfig,
} from "../config.js";

const DOCTOR_USAGE = `Usage: okfkb doctor [--json]

Runs end-to-end diagnostics for local CLI config, live /health/ready
(database, redis, docreader, objectStore, retrieval capabilities), API key authentication, and Remote MCP reachability.

Exits non-zero if any critical check fails.`;

type CheckStatus = "pass" | "warn" | "skip" | "fail";

interface DoctorCheck {
  name: string;
  status: CheckStatus;
  critical: boolean;
  detail: string;
  latencyMs?: number;
  requestId?: string;
  traceId?: string;
}

function formatSubsystem(
  name: string,
  check: HealthCheckStatus,
  critical: boolean,
): DoctorCheck {
  if (check.configured === false) {
    const infoParts = [
      ...(check.backend ? [check.backend] : []),
      check.detail ?? "not configured",
    ];
    return {
      name,
      status: "skip",
      critical: false,
      detail: infoParts.join(" — "),
      ...(check.latencyMs !== undefined ? { latencyMs: check.latencyMs } : {}),
    };
  }

  const parts = [
    check.ok ? "ok" : "unavailable",
    ...(check.backend ? [check.backend] : []),
    ...(check.bucket ? [`bucket=${check.bucket}`] : []),
    ...(check.url ? [check.url] : []),
    ...(check.endpoint ? [check.endpoint] : []),
    ...(check.detail ? [check.detail] : []),
  ];

  return {
    name,
    status: check.ok ? "pass" : critical ? "fail" : "warn",
    critical,
    detail: parts.join(" — "),
    ...(check.latencyMs !== undefined ? { latencyMs: check.latencyMs } : {}),
  };
}

function errorMetadata(error: unknown): {
  detail: string;
  requestId?: string;
  traceId?: string;
} {
  if (error instanceof CliError) {
    return {
      detail: error.message,
      ...(error.requestId ? { requestId: error.requestId } : {}),
      ...(error.traceId ? { traceId: error.traceId } : {}),
    };
  }
  return { detail: error instanceof Error ? error.message : String(error) };
}

export async function doctorCommand(argv: readonly string[]): Promise<void> {
  const parsed = parseCliArgs(argv, {
    json: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  });

  if (parsed.booleans.help) {
    process.stdout.write(`${DOCTOR_USAGE}\n`);
    return;
  }

  const configPath = getConfigPath();
  const checks: DoctorCheck[] = [];
  let config: CliConfig = DEFAULT_CLI_CONFIG;
  let configValid = true;

  try {
    const stored = await readStoredConfig();
    config = await loadConfig();
    checks.push({
      name: "config",
      status: stored ? "pass" : "warn",
      critical: true,
      detail: stored
        ? `valid (${configPath}, key ${maskSecret(config.apiKey)})`
        : `using defaults (${configPath} not found)`,
    });
  } catch (error) {
    configValid = false;
    const info = errorMetadata(error);
    checks.push({
      name: "config",
      status: "fail",
      critical: true,
      detail: info.detail,
    });
  }

  const client = new OkfKbClient(config);
  let readyReport: HealthReadyResponse | null = null;

  try {
    const probe = await client.healthReady();
    readyReport = probe.ready;
    const dbOk = probe.ready.checks.database.ok;
    const summaryParts = [
      probe.ready.status,
      ...(probe.ready.version ? [`v${probe.ready.version}`] : []),
      ...(probe.ready.role ? [`role=${probe.ready.role}`] : []),
      ...(probe.ready.storageMode
        ? [`storage=${probe.ready.storageMode}`]
        : []),
    ];

    checks.push({
      name: "health/ready",
      status: dbOk ? (probe.ready.status === "ok" ? "pass" : "warn") : "fail",
      critical: true,
      detail: `HTTP ${probe.statusCode} (${summaryParts.join(", ")})`,
      latencyMs: probe.latencyMs,
      ...(probe.requestId ? { requestId: probe.requestId } : {}),
    });
    checks.push(formatSubsystem("database", probe.ready.checks.database, true));
    checks.push(formatSubsystem("redis", probe.ready.checks.redis, false));
    checks.push(
      formatSubsystem("docreader", probe.ready.checks.docreader, false),
    );
    if (probe.ready.checks.objectStore) {
      checks.push(
        formatSubsystem("objectStore", probe.ready.checks.objectStore, false),
      );
    }
  } catch (error) {
    const info = errorMetadata(error);
    checks.push({
      name: "health/ready",
      status: "fail",
      critical: true,
      detail: info.detail,
      ...(info.requestId ? { requestId: info.requestId } : {}),
      ...(info.traceId ? { traceId: info.traceId } : {}),
    });
  }

  const authStarted = performance.now();
  try {
    const workspaces = await client.listWorkspaces();
    const latencyMs = Math.round(performance.now() - authStarted);
    const activeFound = workspaces.some(
      (ws) => ws.id === config.workspaceId || ws.slug === config.workspaceId,
    );
    checks.push({
      name: "auth",
      status: activeFound ? "pass" : "warn",
      critical: true,
      detail: activeFound
        ? `authenticated (${workspaces.length} workspace(s), active "${config.workspaceId}" verified)`
        : `authenticated (${workspaces.length} workspace(s), configured "${config.workspaceId}" not found)`,
      latencyMs,
    });
  } catch (error) {
    const latencyMs = Math.round(performance.now() - authStarted);
    const info = errorMetadata(error);
    checks.push({
      name: "auth",
      status: "fail",
      critical: true,
      detail: info.detail,
      latencyMs,
      ...(info.requestId ? { requestId: info.requestId } : {}),
      ...(info.traceId ? { traceId: info.traceId } : {}),
    });
  }

  try {
    const mcp = await client.pingMcp();
    const serverLabel = mcp.serverName
      ? `${mcp.serverName}${mcp.serverVersion ? ` v${mcp.serverVersion}` : ""}`
      : `${config.serverUrl}/mcp`;
    checks.push({
      name: "mcp",
      status: "pass",
      critical: true,
      detail: `${serverLabel}${mcp.protocolVersion ? ` (protocol ${mcp.protocolVersion})` : ""}`,
      latencyMs: mcp.latencyMs,
      ...(mcp.requestId ? { requestId: mcp.requestId } : {}),
    });
  } catch (error) {
    const info = errorMetadata(error);
    checks.push({
      name: "mcp",
      status: "fail",
      critical: true,
      detail: info.detail,
      ...(info.requestId ? { requestId: info.requestId } : {}),
      ...(info.traceId ? { traceId: info.traceId } : {}),
    });
  }

  const criticalFailed = checks.some(
    (check) => check.critical && check.status === "fail",
  );
  const ok = configValid && !criticalFailed;

  if (parsed.booleans.json) {
    printJson({
      ok,
      configPath,
      serverUrl: config.serverUrl,
      workspaceId: config.workspaceId,
      checks,
      healthReady: readyReport,
      ...(readyReport?.capabilities
        ? { capabilities: readyReport.capabilities }
        : {}),
    });
    if (!ok) {
      process.exitCode = 1;
    }
    return;
  }

  process.stdout.write(`OKF-KB Doctor (${config.serverUrl})\n\n`);
  for (const check of checks) {
    const badge = `[${check.status.toUpperCase()}]`.padEnd(6);
    const label = check.name.padEnd(13);
    const latency =
      check.latencyMs !== undefined ? ` (${check.latencyMs}ms)` : "";
    process.stdout.write(`  ${badge} ${label} ${check.detail}${latency}\n`);
  }
  if (readyReport?.capabilities) {
    const { hybridSearch, rerank, embeddingModel } = readyReport.capabilities;
    const hybridStatus = hybridSearch
      ? embeddingModel
        ? `enabled (${embeddingModel})`
        : "enabled"
      : "disabled (pure OKF BM25)";
    const rerankStatus = rerank ? "enabled" : "disabled";
    process.stdout.write(
      `\n  Hybrid search: ${hybridStatus} | Rerank: ${rerankStatus}\n`,
    );
  }
  process.stdout.write(
    `\nSummary: ${ok ? "ALL CRITICAL CHECKS PASSED" : "CRITICAL CHECKS FAILED"}\n`,
  );

  if (!ok) {
    process.exitCode = 1;
  }
}
