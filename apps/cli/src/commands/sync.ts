import { errMsg, isRecord } from "@okf-kb/okf-core";
import * as S from "@okf-kb/shared";
import * as A from "../args.js";
import {
  createClient,
  createKbClient,
  toContractPaginationQuery,
  type OkfKbClient,
} from "../client.js";
import { waitForCompileJob } from "./compile.js";
const USAGE = `Usage: okfkb sync <subcommand> [options]
Subcommands:
  plugins [--json]  |  list [--kb <kbId>] [--page <n>] [--page-size <n>] [--sort-order asc|desc] [--json]
  provision <type> [--workspace <wsId>] [--kb <kbId>] [--name <name>] [--description <text>] [--language <lang>] [--mode incremental|full] [--schedule <expr>] [--no-auto-compile] [--no-auto-scenarios] [--auto-eval-suite <suiteId>] [--sync-deletions] [--compile-mode init|update|full|incremental] [--wait] [--interval <ms>] [--max-wait <ms>] [--json] [connector opts]
  operations [--workspace <wsId>] [--kb <kbId>] [--connection <connId>] [--op <opId>] [--page <n>] [--page-size <n>] [--sort-order asc|desc] [--json]
  add <type> --name <name> [--auto-scenarios|--no-auto-scenarios] [--auto-eval-suite <suiteId>] [--space-id <id> [--wiki-node <nodeToken>]...] [options]  |  update <connId> [--auto-scenarios|--no-auto-scenarios] [--auto-eval-suite <suiteId>|--clear-auto-eval-suite] [options]  |  pause|resume|delete <connId> [--kb <kbId>] [--json]
  browse|test [<connId> | --type <type> ...] [--parent <id>] [--kb <kbId>] [--json]
  run <connId> [--kb <kbId>] [--mode incremental|full] [--wait] [--interval <ms>] [--max-wait <ms>] [--json]
  logs <connId> [--kb <kbId>] [--page <n>] [--page-size <n>] [--sort-order asc|desc] [--json]
Web Crawl Options (provision|add|update|test|browse):
  --seed-url <url>... [--allowed-host <host>...] [--path-prefix <prefix>...] [--deny-path <substring>...]
  [--max-depth <0-5>] [--max-pages <1-200>] [--max-page-bytes <4096-2097152>] [--timeout-ms <1000-30000>]
Example (web-crawl):
  okfkb sync provision web-crawl --seed-url https://docs.example.com/guide --path-prefix /guide --max-depth 2 --max-pages 30 --wait`;
const CONN =
  "repo-url:s base-url:s owner:s repo:s project-id:s branch:s:b path:m:p ext:m space-id:s wiki-node:m folder-token:s document-id:m seed-url:m allowed-host:m path-prefix:m deny-path:m max-depth:s max-pages:s max-page-bytes:s timeout-ms:s token:s app-id:s app-secret:s access-token:s config-json:s set:m";
const SMAP =
  "repo-url:repoUrl base-url:baseUrl owner:owner repo:repo project-id:projectId branch:branch space-id:spaceId folder-token:folderToken token:token app-id:appId app-secret:appSecret access-token:accessToken"
    .split(" ")
    .map((x) => x.split(":") as [string, string]);
const MMAP = [
  ["path", "pathPrefixes"],
  ["ext", "includeExtensions"],
  ["document-id", "documentIds"],
  ["wiki-node", "wikiNodeTokens"],
  ["seed-url", "seedUrls"],
  ["allowed-host", "allowedHosts"],
  ["path-prefix", "allowedPathPrefixes"],
  ["deny-path", "deniedPathSubstrings"],
] as const;
const NMAP = [
  ["max-depth", "maxDepth", 0, 5],
  ["max-pages", "maxPages", 1, 200],
  ["max-page-bytes", "maxPageBytes", 4096, 2097152],
  ["timeout-ms", "timeoutMs", 1000, 30000],
] as const;
const parseBoundedInt = (
  raw: string,
  flag: string,
  min: number,
  max: number,
) => {
  const t = raw.trim();
  const v = Number.parseInt(t, 10);
  if (!Number.isSafeInteger(v) || String(v) !== t || v < min || v > max)
    throw new A.CliError(
      `Option --${flag} must be an integer between ${min} and ${max}.`,
    );
  return v;
};
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const remainingMs = (deadline: number | undefined) =>
  deadline !== undefined ? deadline - Date.now() : undefined;
const provisionTimeoutErr = (maxWaitMs: number | undefined, opId?: string) =>
  new A.CliError(
    `Timed out waiting for provisioning operation${opId ? ` ${opId}` : ""}${maxWaitMs !== undefined ? ` after ${maxWaitMs}ms` : ""}.`,
  );
const isTimeoutErr = (e: unknown) =>
  (e instanceof A.CliError && e.status === undefined && e.code === "TIMEOUT") ||
  (e instanceof Error &&
    (e.name === "TimeoutError" || e.name === "AbortError"));
const isDeadlineTimeout = (e: unknown, boundMs: number | undefined) =>
  boundMs !== undefined &&
  ((e instanceof A.CliError &&
    e.status === undefined &&
    e.code === "TIMEOUT" &&
    e.message.endsWith(`after ${boundMs}ms`)) ||
    (e instanceof Error &&
      (e.name === "TimeoutError" || e.name === "AbortError")));
const isTransient = (e: unknown) =>
  !(e instanceof A.CliError) ||
  e.status === undefined ||
  e.status === 408 ||
  e.status === 429 ||
  e.status >= 500;
const isTerminalOp = (status: S.ProvisionRunStatus) =>
  status === "completed" || status === "partial" || status === "failed";
const fmtStage = (st: S.ProvisionStage) =>
  st.error
    ? `${st.status} (${st.error})`
    : st.detail
      ? `${st.status} (${st.detail})`
      : st.status;
const fmtOpProgress = (op: S.ProvisioningOperation) =>
  `[${op.status}] sync=${fmtStage(op.stages.sync)} | compile=${fmtStage(op.stages.compile)} | scenarios=${fmtStage(op.stages.scenarios)}${op.stages.eval ? ` | eval=${fmtStage(op.stages.eval)}` : ""}`;
const printOpDetails = (
  op: S.ProvisioningOperation,
  extra?: {
    kbName?: string;
    deduplicated?: boolean;
    autoEvalSuiteId?: string | null;
  },
) =>
  A.outLines(
    `Provisioning operation ${op.id} [${op.status}] (${op.connectorType})`,
    `  Workspace:    ${op.workspaceId}`,
    `  KB:           ${extra?.kbName ? `${extra.kbName} (${op.kbId})` : op.kbId}${op.reusedKb ? " [reused]" : ""}`,
    `  Connection:   ${op.connectionId}${op.reusedConnection ? " [reused]" : ""}`,
    extra?.autoEvalSuiteId && `  Auto-eval:    ${extra.autoEvalSuiteId}`,
    extra?.deduplicated !== undefined &&
      `  Deduplicated: ${extra.deduplicated ? "yes" : "no"}`,
    `  Stages:       sync=${fmtStage(op.stages.sync)}, compile=${fmtStage(op.stages.compile)}, scenarios=${fmtStage(op.stages.scenarios)}${op.stages.eval ? `, eval=${fmtStage(op.stages.eval)}` : ""}`,
    `  Generated:    ${op.generatedDomainCount} domain(s), ${op.generatedScenarioCount} scenario(s), ${op.proposalCount} proposal(s)`,
    op.syncRunId && `  Sync run:     ${op.syncRunId}`,
    op.compileJobId && `  Compile job:  ${op.compileJobId}`,
    op.evaluatedRevisionSha && `  Eval rev:     ${op.evaluatedRevisionSha}`,
    op.evalEvaluationRunId && `  Eval routing: ${op.evalEvaluationRunId}`,
    op.evalBenchmarkRunId && `  Eval bench:   ${op.evalBenchmarkRunId}`,
    op.traceId && `  Trace ID:     ${op.traceId}`,
    op.errorMessage && `  Error:        ${op.errorMessage}`,
    `  Created:      ${op.createdAt}`,
    op.finishedAt && `  Finished:     ${op.finishedAt}`,
  );
const chkExclusive = (a: unknown, z: unknown, f1: string, f2: string) => {
  if (a && z) throw new A.CliError(`Cannot specify both ${f1} and ${f2}.`);
};
const parseOptNonEmpty = (raw: string | undefined, flag: string) => {
  if (raw === undefined) return undefined;
  const v = raw.trim();
  if (!v) throw new A.CliError(`Option ${flag} must not be empty.`);
  return v;
};
async function resolveWorkspaceClient(explicit?: string) {
  const { config, client } = await createClient();
  const wsId = explicit?.trim() || config.workspaceId?.trim();
  if (!wsId)
    throw new A.CliError(
      "No workspace specified. Pass --workspace <wsId> or run `okfkb workspace use <wsId>`.",
    );
  return { client, wsId };
}
async function waitForProvisionOp(
  client: OkfKbClient,
  wsId: string,
  initial: S.ProvisioningOperation,
  opts: {
    intervalMs: number;
    deadline?: number;
    maxWaitMs?: number;
    quiet: boolean;
  },
): Promise<S.ProvisioningOperation> {
  let op = initial;
  let last = fmtOpProgress(op);
  let errs = 0;
  let nextDelayMs = opts.intervalMs;
  if (!opts.quiet) A.out(last);
  while (!isTerminalOp(op.status)) {
    const beforeSleep = remainingMs(opts.deadline);
    if (beforeSleep !== undefined && beforeSleep <= 0)
      throw provisionTimeoutErr(opts.maxWaitMs, op.id);
    await sleep(
      beforeSleep !== undefined
        ? Math.min(nextDelayMs, beforeSleep)
        : nextDelayMs,
    );
    const remaining = remainingMs(opts.deadline);
    if (remaining !== undefined && remaining <= 0)
      throw provisionTimeoutErr(opts.maxWaitMs, op.id);
    const next = await client.rpc.sync
      .getProvisioningOperation(
        { params: { wsId, opId: op.id } },
        remaining !== undefined
          ? { context: { timeoutMs: remaining } }
          : undefined,
      )
      .then(
        (r) => ({ ok: true as const, op: r.operation }),
        (e: unknown) => ({ ok: false as const, error: e }),
      );
    if (!next.ok) {
      if (!isTransient(next.error)) throw next.error;
      const remAfterErr = remainingMs(opts.deadline);
      if (
        opts.deadline !== undefined &&
        ((remAfterErr !== undefined && remAfterErr <= 0) ||
          isDeadlineTimeout(next.error, remaining))
      )
        throw provisionTimeoutErr(opts.maxWaitMs, op.id);
      if (errs >= 5) throw next.error;
      const backoff = Math.min(opts.intervalMs * 2 ** errs++, 10000);
      nextDelayMs =
        remAfterErr !== undefined ? Math.min(backoff, remAfterErr) : backoff;
      if (!opts.quiet)
        A.err(
          `[poll retry ${errs}/5] ${errMsg(next.error)} — retrying in ${nextDelayMs}ms`,
        );
      continue;
    }
    errs = 0;
    nextDelayMs = opts.intervalMs;
    op = next.op;
    const line = fmtOpProgress(op);
    if (!opts.quiet && line !== last) {
      A.out(line);
      last = line;
    }
  }
  return op;
}
function buildCfg(s: Record<string, string>, ms: Record<string, string[]>) {
  const cfg: Record<string, unknown> = {};
  if (s["config-json"]) {
    const dec = A.parseJson(
      s["config-json"],
      "Option --config-json must contain valid JSON.",
    );
    if (!isRecord(dec))
      throw new A.CliError("Option --config-json must be a JSON object.");
    Object.assign(cfg, dec);
  }
  for (const pair of ms.set ?? []) {
    const eq = pair.indexOf("=");
    const k = eq > 0 ? pair.slice(0, eq).trim() : "";
    if (!k)
      throw new A.CliError(
        `Invalid --set "${pair}". Expected key=value format.`,
      );
    const raw = pair.slice(eq + 1);
    const t = raw.trim();
    const j =
      (t[0] === "[" && t.endsWith("]")) || (t[0] === "{" && t.endsWith("}"))
        ? A.tryJson(t)
        : null;
    cfg[k] = t === "true" || t === "false" ? t === "true" : j?.ok ? j.val : raw;
  }
  for (const [f, k] of SMAP) if (s[f]) cfg[k] = s[f];
  for (const [f, k] of MMAP) if (ms[f]?.length) cfg[k] = ms[f];
  for (const [f, k, min, max] of NMAP)
    if (s[f] !== undefined) cfg[k] = parseBoundedInt(s[f], f, min, max);
  return cfg;
}
const parseType = (raw?: string) => {
  const v = raw?.trim().toLowerCase();
  if (!v)
    throw new A.CliError(`Connector plugin <type> is required.\n\n${USAGE}`);
  const r = S.ExternalConnectorTypeSchema.safeParse(v);
  if (!r.success)
    throw new A.CliError(
      `Invalid connector type "${v}". Must match ^[a-z0-9][a-z0-9_-]*$.`,
    );
  return r.data;
};
const parseMode = (raw?: string) =>
  A.parseOptEnum(raw, ["incremental", "full"] as const, "--mode");
export async function syncCommand(argv: readonly string[]): Promise<void> {
  const m = A.matchSub(argv, USAGE, "sync", {
    plugins: "json:b help:b:h",
    provision: `${CONN} workspace:s kb:s name:s:n description:s:d language:s:l mode:s:m schedule:s auto-compile:b no-auto-compile:b auto-scenarios:b no-auto-scenarios:b auto-eval-suite:s sync-deletions:b compile-mode:s wait:b:w interval:s max-wait:s json:b help:b:h`,
    operations: `workspace:s:w kb:s connection:s op:s ${A.PAGE_OPT_SPEC}`,
    list: A.KB_PAGE_OPT_SPEC,
    add: `${CONN} name:s:n kb:s mode:s:m schedule:s auto-compile:b no-auto-compile:b auto-scenarios:b no-auto-scenarios:b auto-eval-suite:s sync-deletions:b json:b help:b:h`,
    update: `${CONN} name:s:n kb:s mode:s:m status:s schedule:s clear-schedule:b auto-compile:b no-auto-compile:b auto-scenarios:b no-auto-scenarios:b auto-eval-suite:s clear-auto-eval-suite:b sync-deletions:b no-sync-deletions:b json:b help:b:h`,
    pause: A.KB_OPT_SPEC,
    resume: A.KB_OPT_SPEC,
    browse: `${CONN} kb:s type:s:t parent:s json:b help:b:h`,
    test: `${CONN} kb:s type:s:t json:b help:b:h`,
    run: "kb:s mode:s:m wait:b:w interval:s max-wait:s json:b help:b:h",
    logs: A.KB_PAGE_OPT_SPEC,
    delete: A.KB_OPT_SPEC,
  });
  if (!m) return;
  const { sub, s, b, pos, ms } = m;
  const reqId = (msg = `Connection ID is required.\n\n${USAGE}`) =>
    A.reqPos(pos, msg);
  const done = (v: unknown, msg: string) =>
    b.json ? A.printJson(v) : A.out(msg);
  if (sub === "plugins") {
    const { plugins } = await (
      await createClient()
    ).client.rpc.sync.listPlugins();
    if (b.json) return A.printJson({ plugins });
    return A.printTable(
      "ID|NAME|CATEGORY|SCHEME|CAPABILITIES|REQUIRED FIELDS",
      plugins.map((pl) => [
        pl.id,
        pl.name,
        pl.category,
        pl.uriScheme,
        (["incremental", "browse", "deletions", "webhook"] as const)
          .filter((k) => pl.capabilities[k])
          .join(",") || "-",
        pl.configFields
          .filter((f) => f.required)
          .map((f) => f.key)
          .join(", ") || "(none)",
      ]),
      "No connector plugins registered.",
    );
  }
  if (sub === "provision") {
    const type = parseType(pos[0]);
    chkExclusive(
      b["auto-compile"],
      b["no-auto-compile"],
      "--auto-compile",
      "--no-auto-compile",
    );
    chkExclusive(
      b["auto-scenarios"],
      b["no-auto-scenarios"],
      "--auto-scenarios",
      "--no-auto-scenarios",
    );
    const syncMode = parseMode(s.mode);
    const compileMode = A.parseOptEnum(
      s["compile-mode"],
      S.PROVISION_COMPILE_MODES,
      "--compile-mode",
    );
    const intervalMs = A.parseOptInt(s.interval, "interval") ?? 1000;
    const maxWaitMs = A.parseOptInt(s["max-wait"], "max-wait");
    const { client, wsId } = await resolveWorkspaceClient(s.workspace);
    const body: S.ProvisionExternalKbInput = {
      type,
      config: buildCfg(s, ms),
      name: s.name?.trim() || undefined,
      description: s.description?.trim() || undefined,
      language: s.language?.trim() || undefined,
      kbId: s.kb?.trim() || undefined,
      syncMode,
      syncSchedule: s.schedule?.trim() || undefined,
      autoCompile: b["no-auto-compile"]
        ? false
        : b["auto-compile"]
          ? true
          : undefined,
      autoGenerateScenarios: b["no-auto-scenarios"]
        ? false
        : b["auto-scenarios"]
          ? true
          : undefined,
      autoEvalSuiteId: parseOptNonEmpty(
        s["auto-eval-suite"],
        "--auto-eval-suite",
      ),
      syncDeletions: b["sync-deletions"] || undefined,
      compileMode,
    };
    const deadline =
      maxWaitMs !== undefined ? Date.now() + maxWaitMs : undefined;
    const postRem = remainingMs(deadline);
    if (postRem !== undefined && postRem <= 0)
      throw provisionTimeoutErr(maxWaitMs);
    const res = await client.rpc.sync
      .provisionExternalKb(
        { params: { wsId }, body },
        postRem !== undefined ? { context: { timeoutMs: postRem } } : undefined,
      )
      .then((r) => r.body)
      .catch((e: unknown) => {
        if (
          deadline !== undefined &&
          isTimeoutErr(e) &&
          ((remainingMs(deadline) ?? 1) <= 0 || isDeadlineTimeout(e, postRem))
        )
          throw provisionTimeoutErr(maxWaitMs);
        throw e;
      });
    let finalOp = res.operation;
    if (b.wait && !isTerminalOp(finalOp.status)) {
      if (!b.json)
        A.out(
          `Waiting for provisioning operation ${finalOp.id} (KB ${res.kb.name} / ${res.kb.id})...`,
        );
      finalOp = await waitForProvisionOp(client, wsId, finalOp, {
        intervalMs,
        deadline,
        maxWaitMs,
        quiet: Boolean(b.json),
      });
    }
    if (b.json) A.printJson({ ...res, operation: finalOp });
    else
      printOpDetails(finalOp, {
        kbName: res.kb.name,
        deduplicated: res.deduplicated,
        autoEvalSuiteId: res.connection.autoEvalSuiteId,
      });
    if (finalOp.status === "failed" || finalOp.status === "partial")
      process.exitCode = 1;
    return;
  }
  if (sub === "operations") {
    const { client, wsId } = await resolveWorkspaceClient(s.workspace);
    const opId = s.op?.trim() || pos[0]?.trim();
    if (opId) {
      const { operation } = await client.rpc.sync.getProvisioningOperation({
        params: { wsId, opId },
      });
      if (b.json) return A.printJson({ operation });
      return printOpDetails(operation);
    }
    const pgQuery = toContractPaginationQuery(A.parsePagination(s));
    const kbFilter = s.kb?.trim() || undefined;
    const connFilter = s.connection?.trim() || undefined;
    const { operations, pagination } =
      await client.rpc.sync.listProvisioningOperations({
        params: { wsId },
        query:
          pgQuery || kbFilter || connFilter
            ? {
                ...pgQuery,
                ...(kbFilter ? { kbId: kbFilter } : {}),
                ...(connFilter ? { connectionId: connFilter } : {}),
              }
            : undefined,
      });
    if (b.json)
      return A.printJson({ workspaceId: wsId, operations, pagination });
    return A.printTable(
      "OP ID|KB|TYPE|STATUS|SYNC|COMPILE|SCENARIOS|EVAL|DOMAINS/SCENARIOS/PROPOSALS|STARTED",
      operations.map((op) => [
        op.id,
        op.kbId,
        op.connectorType,
        op.status,
        op.stages.sync.status,
        op.stages.compile.status,
        op.stages.scenarios.status,
        op.stages.eval?.status ?? "-",
        `${op.generatedDomainCount}/${op.generatedScenarioCount}/${op.proposalCount}`,
        op.createdAt,
      ]),
      `No provisioning operations found for workspace ${wsId}.`,
      pagination,
    );
  }
  const { client, kbId } = await createKbClient(s.kb);
  if (sub === "list") {
    const { connections, pagination } = await client.rpc.sync.listConnections({
      params: { kbId },
      query: toContractPaginationQuery(A.parsePagination(s)),
    });
    if (b.json) return A.printJson({ kbId, connections, pagination });
    return A.printTable(
      "ID|NAME|TYPE|STATUS|MODE|SCHEDULE|AUTO-COMPILE|AUTO-EVAL|LAST SYNC",
      connections.map((c) => [
        c.id,
        c.name,
        c.type,
        c.status,
        c.syncMode,
        c.syncSchedule ?? "-",
        c.autoCompile ? "yes" : "no",
        c.autoEvalSuiteId ?? "-",
        c.lastSyncStatus
          ? `${c.lastSyncStatus}${c.lastSyncAt ? ` (${c.lastSyncAt})` : ""}`
          : "-",
      ]),
      `No sync connections found for KB ${kbId}.`,
      pagination,
    );
  }
  if (sub === "add") {
    const type = parseType(pos[0]);
    const name = s.name?.trim();
    if (!name)
      throw new A.CliError(`Missing required option --name.\n\n${USAGE}`);
    chkExclusive(
      b["auto-compile"],
      b["no-auto-compile"],
      "--auto-compile",
      "--no-auto-compile",
    );
    chkExclusive(
      b["auto-scenarios"],
      b["no-auto-scenarios"],
      "--auto-scenarios",
      "--no-auto-scenarios",
    );
    const { connection: c } = await client.rpc.sync.createConnection({
      params: { kbId },
      body: {
        name,
        type,
        config: buildCfg(s, ms),
        syncMode: parseMode(s.mode),
        syncSchedule: s.schedule?.trim() || undefined,
        autoCompile: !b["no-auto-compile"],
        autoGenerateScenarios: b["auto-scenarios"]
          ? true
          : b["no-auto-scenarios"]
            ? false
            : undefined,
        autoEvalSuiteId: parseOptNonEmpty(
          s["auto-eval-suite"],
          "--auto-eval-suite",
        ),
        syncDeletions: b["sync-deletions"] || undefined,
      },
    });
    return done(
      { connection: c },
      `Created sync connection ${c.name} (${c.id})\n  KB:             ${c.kbId}\n  Type:           ${c.type}\n  Mode:           ${c.syncMode}\n  Schedule:       ${c.syncSchedule ?? "(manual)"}\n  Auto-compile:   ${c.autoCompile ? "enabled" : "disabled"}\n  Auto-scenarios: ${c.autoGenerateScenarios ? "enabled" : "disabled"}\n  Auto-eval:      ${c.autoEvalSuiteId ?? "(none)"}\n  Credentials:    token=${c.configSummary.hasToken ? "set" : "unset"}, appSecret=${c.configSummary.hasAppSecret ? "set" : "unset"}`,
    );
  }
  if (sub === "update") {
    const connId = reqId();
    const status = A.parseOptEnum(
      s.status,
      ["active", "paused"] as const,
      "--status",
    );
    chkExclusive(
      b["auto-compile"],
      b["no-auto-compile"],
      "--auto-compile",
      "--no-auto-compile",
    );
    chkExclusive(
      b["auto-scenarios"],
      b["no-auto-scenarios"],
      "--auto-scenarios",
      "--no-auto-scenarios",
    );
    chkExclusive(
      b["sync-deletions"],
      b["no-sync-deletions"],
      "--sync-deletions",
      "--no-sync-deletions",
    );
    chkExclusive(
      s.schedule,
      b["clear-schedule"],
      "--schedule",
      "--clear-schedule",
    );
    chkExclusive(
      s["auto-eval-suite"] !== undefined,
      b["clear-auto-eval-suite"],
      "--auto-eval-suite",
      "--clear-auto-eval-suite",
    );
    const cfg = buildCfg(s, ms);
    const patch: S.UpdateSyncConnectionInput = {
      ...(s.name?.trim() ? { name: s.name.trim() } : {}),
      ...(Object.keys(cfg).length ? { config: cfg } : {}),
      ...(status ? { status } : {}),
      ...(s.mode ? { syncMode: parseMode(s.mode) } : {}),
      ...(b["clear-schedule"]
        ? { syncSchedule: null }
        : s.schedule
          ? { syncSchedule: s.schedule.trim() }
          : {}),
      ...(b["auto-compile"]
        ? { autoCompile: true }
        : b["no-auto-compile"]
          ? { autoCompile: false }
          : {}),
      ...(b["auto-scenarios"]
        ? { autoGenerateScenarios: true }
        : b["no-auto-scenarios"]
          ? { autoGenerateScenarios: false }
          : {}),
      ...(b["clear-auto-eval-suite"]
        ? { autoEvalSuiteId: null }
        : s["auto-eval-suite"] !== undefined
          ? {
              autoEvalSuiteId: parseOptNonEmpty(
                s["auto-eval-suite"],
                "--auto-eval-suite",
              ),
            }
          : {}),
      ...(b["sync-deletions"]
        ? { syncDeletions: true }
        : b["no-sync-deletions"]
          ? { syncDeletions: false }
          : {}),
    };
    if (!Object.keys(patch).length)
      throw new A.CliError(
        "Provide at least one field to update on the sync connection.",
      );
    const { connection: c } = await client.rpc.sync.updateConnection({
      params: { kbId, connId },
      body: patch,
    });
    return done(
      { connection: c },
      `Updated sync connection ${c.name} (${c.id}) [status: ${c.status}, mode: ${c.syncMode}, schedule: ${c.syncSchedule ?? "(manual)"}, auto-eval: ${c.autoEvalSuiteId ?? "(none)"}]`,
    );
  }
  if (sub === "pause" || sub === "resume") {
    const { connection: c } = await client.rpc.sync.updateConnection({
      params: { kbId, connId: reqId() },
      body: { status: sub === "pause" ? "paused" : "active" },
    });
    return done(
      { connection: c },
      `${sub === "pause" ? "Paused" : "Resumed"} sync connection ${c.name} (${c.id}) [status: ${c.status}]`,
    );
  }
  if (sub === "browse" || sub === "test") {
    const type = s.type?.trim() ? parseType(s.type) : undefined;
    const connId = type
      ? undefined
      : reqId(
          `Pass a connection ID or --type <plugin> for ad-hoc ${sub}.\n\n${USAGE}`,
        );
    const parentId =
      sub === "browse" ? s.parent?.trim() || undefined : undefined;
    if (sub === "browse") {
      const { items } = type
        ? await client.rpc.sync.browseResourcesAdHoc({
            params: { kbId },
            body: { type, config: buildCfg(s, ms), parentId },
          })
        : await client.rpc.sync.browseResources({
            params: { kbId, connId: connId! },
            body: parentId ? { parentId } : {},
          });
      if (b.json) return A.printJson({ kbId, items });
      return A.printTable(
        "ID|KIND|NAME|PATH|UPDATED",
        items.map((i) => [
          i.id,
          i.kind,
          i.name,
          i.path || "-",
          i.updatedAt ?? "-",
        ]),
        `No upstream resources found for ${type ? `${type} (ad-hoc)` : connId}.`,
      );
    }
    const res = type
      ? await client.rpc.sync.testConnectionAdHoc({
          params: { kbId },
          body: { type, config: buildCfg(s, ms) },
        })
      : await client.rpc.sync.testConnection({
          params: { kbId, connId: connId! },
        });
    if (b.json)
      A.printJson({
        kbId,
        ...(type ? { type } : { connectionId: connId }),
        ...res,
      });
    else {
      A.out(
        `[${res.ok ? "OK" : "FAILED"}] ${type ? `Ad-hoc ${type}` : `Connection ${connId}`}${res.message ? `: ${res.message}` : ""}`,
      );
      if (res.details && Object.keys(res.details).length)
        A.out(`  Details: ${JSON.stringify(res.details)}`);
    }
    if (!res.ok) process.exitCode = 1;
    return;
  }
  if (sub === "run") {
    const connId = reqId();
    const { syncRun, compileJob } = await client.rpc.sync.runSync({
      params: { kbId, connId },
      body: {
        trigger: "manual",
        syncMode: parseMode(s.mode),
      },
    });
    const jobId = compileJob?.id ?? syncRun.compileJobId ?? undefined;
    let finalJob: S.CompileJob | null | undefined = compileJob;
    if (!b.json)
      A.outLines(
        `Sync run ${syncRun.id} [${syncRun.status}] (mode: ${syncRun.syncMode})`,
        `  Changes:     +${syncRun.itemsAdded} added, ~${syncRun.itemsUpdated} updated, -${syncRun.itemsDeleted} deleted, =${syncRun.itemsSkipped} skipped`,
        syncRun.status === "partial" &&
          "  Partial inventory. Local deletions and automatic compilation skipped. Run sync again to reconcile.",
        `  Drift:       ${syncRun.driftIssueCount} issue(s)`,
        `  Compile job: ${jobId ?? "(none)"}`,
        syncRun.traceId && `  Trace ID:    ${syncRun.traceId}`,
        syncRun.errorMessage && `  Error:       ${syncRun.errorMessage}`,
      );
    if (b.wait && jobId) {
      if (!b.json) A.out(`\nWaiting for compile job ${jobId}...`);
      finalJob = await waitForCompileJob(client, jobId, {
        intervalMs: A.parseOptInt(s.interval, "interval") ?? 1000,
        maxWaitMs: A.parseOptInt(s["max-wait"], "max-wait"),
        quiet: Boolean(b.json),
      });
      if (!b.json)
        A.out(
          `Compile job ${finalJob.id} completed${finalJob.completedPages !== undefined ? ` (${finalJob.completedPages} pages)` : ""}.`,
        );
    }
    if (b.json) A.printJson({ syncRun, compileJob: finalJob ?? null });
    if (syncRun.status === "failed" || syncRun.status === "partial")
      process.exitCode = 1;
    return;
  }
  if (sub === "logs") {
    const connId = reqId();
    const { logs, pagination } = await client.rpc.sync.listRunLogs({
      params: { kbId, connId },
      query: toContractPaginationQuery(A.parsePagination(s)),
    });
    if (b.json)
      return A.printJson({ kbId, connectionId: connId, logs, pagination });
    return A.printTable(
      "RUN ID|STATUS|TRIGGER|MODE|CHANGES|DRIFT|COMPILE JOB|STARTED",
      logs.map((l) => [
        l.id,
        l.status,
        l.trigger,
        l.syncMode,
        `+${l.itemsAdded}/~${l.itemsUpdated}/-${l.itemsDeleted}/=${l.itemsSkipped}`,
        String(l.driftIssueCount),
        l.compileJobId ?? "-",
        l.startedAt,
      ]),
      `No sync run logs found for connection ${connId}.`,
      pagination,
    );
  }
  const connId = reqId();
  return done(
    {
      kbId,
      connectionId: connId,
      ...(await client.rpc.sync.deleteConnection({ params: { kbId, connId } })),
    },
    `Deleted sync connection ${connId} from KB ${kbId}.`,
  );
}
