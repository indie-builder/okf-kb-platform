import { isRecord } from "@okf-kb/okf-core";
import * as S from "@okf-kb/shared";
import * as A from "../args.js";
import { C, createClient, createKbClient } from "../client.js";
import { waitForCompileJob } from "./compile.js";
const USAGE = `Usage: okfkb sync <subcommand> [options]
Subcommands:
  plugins [--json]  |  list [--kb <kbId>] [--page <n>] [--page-size <n>] [--sort-order asc|desc] [--json]
  add <type> --name <name> [--space-id <id> [--wiki-node <nodeToken>]...] [options]  |  update <connId> [options]  |  pause|resume|delete <connId> [--kb <kbId>] [--json]
  browse|test [<connId> | --type <type> ...] [--parent <id>] [--kb <kbId>] [--json]
  run <connId> [--kb <kbId>] [--mode incremental|full] [--wait] [--interval <ms>] [--max-wait <ms>] [--json]
  logs <connId> [--kb <kbId>] [--page <n>] [--page-size <n>] [--sort-order asc|desc] [--json]`;
const CONN =
  "repo-url:s base-url:s owner:s repo:s project-id:s branch:s:b path:m:p ext:m space-id:s wiki-node:m folder-token:s document-id:m token:s app-id:s app-secret:s access-token:s config-json:s set:m";
const SMAP =
  "repo-url:repoUrl base-url:baseUrl owner:owner repo:repo project-id:projectId branch:branch space-id:spaceId folder-token:folderToken token:token app-id:appId app-secret:appSecret access-token:accessToken"
    .split(" ")
    .map((x) => x.split(":") as [string, string]);
const MMAP = [
  ["path", "pathPrefixes"],
  ["ext", "includeExtensions"],
  ["document-id", "documentIds"],
  ["wiki-node", "wikiNodeTokens"],
] as const;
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
    list: A.KB_PAGE_OPT_SPEC,
    add: `${CONN} name:s:n kb:s mode:s:m schedule:s no-auto-compile:b sync-deletions:b json:b help:b:h`,
    update: `${CONN} name:s:n kb:s mode:s:m status:s schedule:s clear-schedule:b auto-compile:b no-auto-compile:b sync-deletions:b no-sync-deletions:b json:b help:b:h`,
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
    ).client.g(
      "/api/v1/connectors/plugins",
      S.ConnectorPluginListResponseSchema,
    );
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
  const { client, kbId } = await createKbClient(s.kb);
  if (sub === "list") {
    const { connections, pagination } = await client.g(
      C(kbId),
      S.SyncConnectionListResponseSchema,
      A.parsePagination(s),
    );
    if (b.json) return A.printJson({ kbId, connections, pagination });
    return A.printTable(
      "ID|NAME|TYPE|STATUS|MODE|SCHEDULE|AUTO-COMPILE|LAST SYNC",
      connections.map((c) => [
        c.id,
        c.name,
        c.type,
        c.status,
        c.syncMode,
        c.syncSchedule ?? "-",
        c.autoCompile ? "yes" : "no",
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
    const c = await client.u(
      "POST",
      C(kbId),
      "connection",
      S.ExternalSyncConnectionSchema,
      {
        name,
        type,
        config: buildCfg(s, ms),
        syncMode: parseMode(s.mode),
        syncSchedule: s.schedule?.trim() || undefined,
        autoCompile: !b["no-auto-compile"],
        syncDeletions: b["sync-deletions"] || undefined,
      },
    );
    return done(
      { connection: c },
      `Created sync connection ${c.name} (${c.id})\n  KB:           ${c.kbId}\n  Type:         ${c.type}\n  Mode:         ${c.syncMode}\n  Schedule:     ${c.syncSchedule ?? "(manual)"}\n  Auto-compile: ${c.autoCompile ? "enabled" : "disabled"}\n  Credentials:  token=${c.configSummary.hasToken ? "set" : "unset"}, appSecret=${c.configSummary.hasAppSecret ? "set" : "unset"}`,
    );
  }
  if (sub === "update") {
    const connId = reqId();
    const status = A.parseOptEnum(
      s.status,
      ["active", "paused", "error"] as const,
      "--status",
    );
    const chk = (a: unknown, z: unknown, f1: string, f2: string) => {
      if (a && z) throw new A.CliError(`Cannot specify both ${f1} and ${f2}.`);
    };
    chk(
      b["auto-compile"],
      b["no-auto-compile"],
      "--auto-compile",
      "--no-auto-compile",
    );
    chk(
      b["sync-deletions"],
      b["no-sync-deletions"],
      "--sync-deletions",
      "--no-sync-deletions",
    );
    chk(s.schedule, b["clear-schedule"], "--schedule", "--clear-schedule");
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
    const c = await client.u(
      "PATCH",
      C(kbId, connId),
      "connection",
      S.ExternalSyncConnectionSchema,
      patch,
    );
    return done(
      { connection: c },
      `Updated sync connection ${c.name} (${c.id}) [status: ${c.status}, mode: ${c.syncMode}, schedule: ${c.syncSchedule ?? "(manual)"}]`,
    );
  }
  if (sub === "pause" || sub === "resume") {
    const c = await client.u(
      "PATCH",
      C(kbId, reqId()),
      "connection",
      S.ExternalSyncConnectionSchema,
      { status: sub === "pause" ? "paused" : "active" },
    );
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
    const ep = C(kbId, connId ?? "", `/${sub}`);
    const parentId =
      sub === "browse" ? s.parent?.trim() || undefined : undefined;
    const body = type
      ? { type, config: buildCfg(s, ms), parentId }
      : parentId
        ? { parentId }
        : {};
    if (sub === "browse") {
      const { items } = await client.p(
        ep,
        S.BrowseSyncResourcesResponseSchema,
        body,
      );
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
    const res = await client.p(ep, S.TestSyncConnectionResponseSchema, body);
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
    const { syncRun, compileJob } = await client.p<{
      syncRun: S.SyncRunLog;
      compileJob?: S.CompileJob | null;
    }>(C(kbId, connId, "/run"), undefined, {
      trigger: "manual",
      syncMode: parseMode(s.mode),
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
    const { logs, pagination } = await client.g(
      C(kbId, connId, "/logs"),
      S.SyncRunLogListResponseSchema,
      A.parsePagination(s),
    );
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
    { kbId, connectionId: connId, ...(await client.d(C(kbId, connId))) },
    `Deleted sync connection ${connId} from KB ${kbId}.`,
  );
}
