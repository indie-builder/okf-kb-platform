import type { CompileJob } from "@okf-kb/shared";
import {
  CliError,
  parseCliArgs,
  parsePositiveInt,
  printJson,
} from "../args.js";
import { OkfKbClient, type CompilePayload } from "../client.js";
import { loadConfig, resolveKbId } from "../config.js";

const COMPILE_USAGE = `Usage: okfkb compile [--kb <kbId>] [--mode init|update] [--language <lang>] [--force] [--wait] [--json]

Triggers OKF wiki compilation for a knowledge base.

Options:
  --kb <kbId>          Target knowledge base ID (defaults to config defaultKbId)
  --mode <mode>        Compile mode: init | update (also accepts full | incremental)
  --language <lang>    Target language (e.g. en, zh-CN)
  --force              Force full recompile
  --wait               Poll job progress until complete or failed
  --interval <ms>      Poll interval in ms when waiting (default: 1000)
  --json               Output raw JSON`;

const VALID_COMPILE_MODES = new Set(["init", "update", "full", "incremental"]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatJobProgress(job: CompileJob): string {
  const pct = Math.round(job.progress);
  const pages =
    job.totalPages !== undefined && job.totalPages > 0
      ? ` (${job.completedPages ?? 0}/${job.totalPages} pages)`
      : "";
  const detail = job.currentStep || job.message;
  return `[${job.status}] ${pct}%${pages}${detail ? ` - ${detail}` : ""}`;
}

export async function waitForCompileJob(
  client: OkfKbClient,
  jobId: string,
  options: { intervalMs?: number; quiet?: boolean } = {},
): Promise<CompileJob> {
  const intervalMs = options.intervalMs ?? 1000;
  let lastRendered = "";

  while (true) {
    const job = await client.getJob(jobId);
    const line = formatJobProgress(job);
    if (!options.quiet && line !== lastRendered) {
      process.stdout.write(`${line}\n`);
      lastRendered = line;
    }

    if (job.status === "complete") {
      return job;
    }
    if (job.status === "failed") {
      throw new CliError(
        `Compile job ${job.id} failed: ${job.error || job.message || "unknown error"}`,
      );
    }

    await sleep(intervalMs);
  }
}

export async function compileCommand(argv: readonly string[]): Promise<void> {
  const parsed = parseCliArgs(argv, {
    kb: { type: "string" },
    mode: { type: "string", short: "m" },
    language: { type: "string", short: "l" },
    force: { type: "boolean" },
    wait: { type: "boolean", short: "w" },
    interval: { type: "string" },
    json: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  });

  if (parsed.booleans.help) {
    process.stdout.write(`${COMPILE_USAGE}\n`);
    return;
  }

  const rawMode = parsed.strings.mode;
  if (rawMode && !VALID_COMPILE_MODES.has(rawMode)) {
    throw new CliError(`Invalid --mode "${rawMode}". Expected init or update.`);
  }

  const intervalMs = parsed.strings.interval
    ? parsePositiveInt(parsed.strings.interval, "interval")
    : 1000;

  const config = await loadConfig();
  const kbId = resolveKbId(parsed.strings.kb, config);
  const client = new OkfKbClient(config);

  const payload: CompilePayload = {
    ...(rawMode ? { mode: rawMode as CompilePayload["mode"] } : {}),
    ...(parsed.booleans.force ? { force: true } : {}),
    ...(parsed.strings.language ? { language: parsed.strings.language } : {}),
  };

  const initialJob = await client.compileKb(kbId, payload);

  if (!parsed.booleans.wait) {
    if (parsed.booleans.json) {
      printJson({ job: initialJob });
      return;
    }
    process.stdout.write(
      `Queued compile job ${initialJob.id} for KB ${kbId} (status: ${initialJob.status})\n`,
    );
    return;
  }

  if (!parsed.booleans.json) {
    process.stdout.write(
      `Compile job ${initialJob.id} started for KB ${kbId}\n`,
    );
  }

  const finalJob = await waitForCompileJob(client, initialJob.id, {
    intervalMs,
    quiet: Boolean(parsed.booleans.json),
  });

  if (parsed.booleans.json) {
    printJson({ job: finalJob });
    return;
  }

  process.stdout.write(
    `Compile job ${finalJob.id} completed${finalJob.completedPages !== undefined ? ` (${finalJob.completedPages} pages)` : ""}.\n`,
  );
}
