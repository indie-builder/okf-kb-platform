import { errMsg } from "@okf-kb/okf-core";
import type * as S from "@okf-kb/shared";
import * as A from "../args.js";
import { createClient, createKbClient, type OkfKbClient } from "../client.js";
const COMPILE_USAGE = `Usage:
  okfkb compile [--kb <kbId>] [--mode init|update] [--compiler-mode auto|claude-agent-sdk|fallback] [--instructions <text>] [--max-pages <n>] [--language <lang>] [--force] [--wait] [--interval <ms>] [--max-wait <ms>] [--json]
  okfkb compile status <jobId> [--wait] [--interval <ms>] [--max-wait <ms>] [--json]
  okfkb compile jobs [--kb <kbId>] [--page <n>] [--page-size <n>] [--sort-order asc|desc] [--all] [--json]`;
export const COMPILE_MODES = ["init", "update", "full", "incremental"] as const;
export const COMPILER_MODES = ["auto", "claude-agent-sdk", "fallback"] as const;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const isTransient = (e: unknown) =>
  !(e instanceof A.CliError) ||
  e.status === undefined ||
  e.status === 408 ||
  e.status === 429 ||
  e.status >= 500;
const fmtProgress = (j: S.CompileJob) =>
  `[${j.status}] ${Math.round(j.progress)}%${j.totalPages ? ` (${j.completedPages ?? 0}/${j.totalPages} pages)` : ""}${j.currentStep || j.message ? ` - ${j.currentStep || j.message}` : ""}`;
export async function waitForCompileJob(
  client: OkfKbClient,
  jobId: string,
  opts: {
    intervalMs?: number;
    maxWaitMs?: number;
    maxRetries?: number;
    quiet?: boolean;
  } = {},
): Promise<S.CompileJob> {
  const intervalMs = opts.intervalMs ?? 1000;
  const maxRetries = opts.maxRetries ?? 5;
  const t0 = Date.now();
  let last = "";
  let errs = 0;
  for (;;) {
    if (opts.maxWaitMs !== undefined && Date.now() - t0 >= opts.maxWaitMs)
      throw new A.CliError(
        `Timed out waiting for compile job ${jobId} after ${opts.maxWaitMs}ms.`,
      );
    let job: S.CompileJob;
    try {
      job = await client.getJob(jobId);
      errs = 0;
    } catch (e) {
      if (!isTransient(e) || errs >= maxRetries) throw e;
      const backoff = Math.min(intervalMs * 2 ** errs++, 10000);
      if (!opts.quiet)
        A.err(
          `[poll retry ${errs}/${maxRetries}] ${errMsg(e)} — retrying in ${backoff}ms`,
        );
      await sleep(backoff);
      continue;
    }
    const line = fmtProgress(job);
    if (!opts.quiet && line !== last) {
      A.out(line);
      last = line;
    }
    if (job.status === "complete") return job;
    if (job.status === "failed")
      throw new A.CliError(
        `Compile job ${job.id} failed: ${job.error || job.message || "unknown error"}`,
      );
    await sleep(intervalMs);
  }
}
async function finishWait(client: OkfKbClient, jobId: string, p: A.ParsedArgs) {
  const job = await waitForCompileJob(client, jobId, {
    intervalMs: A.parseOptInt(p.strings.interval, "interval") ?? 1000,
    maxWaitMs: A.parseOptInt(p.strings["max-wait"], "max-wait"),
    quiet: Boolean(p.booleans.json),
  });
  return p.booleans.json
    ? A.printJson({ job })
    : A.out(
        `Compile job ${job.id} completed${job.completedPages !== undefined ? ` (${job.completedPages} pages)` : ""}.`,
      );
}
export async function compileCommand(argv: readonly string[]): Promise<void> {
  const [sub, ...rest] = argv;
  if (sub === "status") {
    const p = A.parseOrHelp(
      rest,
      "wait:b:w interval:s max-wait:s json:b help:b:h",
      COMPILE_USAGE,
    );
    if (!p) return;
    const jobId = A.reqPos(
      p.positionals,
      `Job ID is required.\n\n${COMPILE_USAGE}`,
    );
    const { client } = await createClient();
    if (p.booleans.wait) return finishWait(client, jobId, p);
    const job = await client.getJob(jobId);
    if (p.booleans.json) return A.printJson({ job });
    return A.outLines(
      `Compile job ${job.id} (KB ${job.kbId})`,
      `  Type:     ${job.type}`,
      `  Progress: ${fmtProgress(job)}`,
      `  Created:  ${job.createdAt}`,
      `  Updated:  ${job.updatedAt}`,
      job.finishedAt && `  Finished: ${job.finishedAt}`,
      job.error && `  Error:    ${job.error}`,
    );
  }
  if (sub === "jobs") {
    const p = A.parseOrHelp(rest, `all:b ${A.KB_PAGE_OPT_SPEC}`, COMPILE_USAGE);
    if (!p) return;
    const { client, kbId } = await createKbClient(p.strings.kb);
    const { items: jobs, pagination } = await client.pageOrAllRpc(
      async (query) => {
        const d = await client.rpc.kbs.listJobs({ params: { kbId }, query });
        return { items: d.jobs, pagination: d.pagination };
      },
      p,
    );
    if (p.booleans.json) return A.printJson({ kbId, jobs, pagination });
    return A.printTable(
      "JOB ID|TYPE|STATUS|PROGRESS|PAGES|UPDATED|DETAIL",
      jobs.map((j) => [
        j.id,
        j.type,
        j.status,
        `${Math.round(j.progress)}%`,
        j.totalPages !== undefined
          ? `${j.completedPages ?? 0}/${j.totalPages}`
          : "-",
        j.updatedAt,
        j.error || j.currentStep || j.message || "",
      ]),
      `No compile jobs found for KB ${kbId}.`,
      pagination,
    );
  }
  const p = A.parseOrHelp(
    argv,
    "kb:s mode:s:m compiler-mode:s instructions:s max-pages:s language:s:l force:b wait:b:w interval:s max-wait:s json:b help:b:h",
    COMPILE_USAGE,
  );
  if (!p) return;
  const { strings: s, booleans: b } = p;
  const mode = A.parseOptEnum(s.mode, COMPILE_MODES, "--mode");
  const compilerMode = A.parseOptEnum(
    s["compiler-mode"],
    COMPILER_MODES,
    "--compiler-mode",
  );
  const maxPages = A.parseOptInt(s["max-pages"], "max-pages");
  if (maxPages !== undefined && maxPages > 100)
    throw new A.CliError("Option --max-pages must be between 1 and 100.");
  const { client, kbId } = await createKbClient(s.kb);
  const job = await client.compileKb(kbId, {
    mode,
    compilerMode,
    instructions: s.instructions,
    maxPages,
    force: b.force || undefined,
    language: s.language,
  });
  if (!b.wait)
    return b.json
      ? A.printJson({ job })
      : A.out(
          `Queued compile job ${job.id} for KB ${kbId} (status: ${job.status})`,
        );
  if (!b.json) A.out(`Compile job ${job.id} started for KB ${kbId}`);
  await finishWait(client, job.id, p);
}
