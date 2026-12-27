import type { CompileJob } from "@okf-kb/shared";
import {
  CliError,
  formatPaginationFooter,
  formatTable,
  parseCliArgs,
  parsePositiveInt,
  parseSortOrder,
  printJson,
} from "../args.js";
import {
  OkfKbClient,
  type CompilePayload,
  type ListPaginationParams,
} from "../client.js";
import { loadConfig, resolveKbId } from "../config.js";

const COMPILE_USAGE = `Usage:
  okfkb compile [--kb <kbId>] [--mode init|update] [--compiler-mode auto|claude-agent-sdk|fallback] [--instructions <text>] [--max-pages <n>] [--language <lang>] [--force] [--wait] [--interval <ms>] [--max-wait <ms>] [--json]
  okfkb compile status <jobId> [--wait] [--interval <ms>] [--max-wait <ms>] [--json]
  okfkb compile jobs [--kb <kbId>] [--page <n>] [--page-size <n>] [--sort-order asc|desc] [--all] [--json]

Triggers OKF wiki compilation or inspects compile jobs for a knowledge base.

Options:
  --kb <kbId>             Target knowledge base ID (defaults to config defaultKbId)
  --mode <mode>           Compile mode: init | update (also accepts full | incremental)
  --compiler-mode <mode>  Compiler backend: auto | claude-agent-sdk | fallback
  --instructions <text>   Custom compiler instructions (max 4000 chars)
  --max-pages <n>         Maximum concept pages to generate (1-100)
  --language <lang>       Target language (e.g. en, zh-CN)
  --force                 Force full recompile
  --wait                  Poll job progress until complete or failed
  --interval <ms>         Poll interval in ms when waiting (default: 1000)
  --max-wait <ms>         Maximum total wait time in ms before timing out
  --page <n>              Page number for compile jobs (1-based)
  --page-size <n>         Items per page for compile jobs (default: 100)
  --sort-order asc|desc   Sort direction for compile jobs
  --all                   Fetch all compile job pages
  --json                  Output raw JSON`;

export const VALID_COMPILE_MODES = new Set([
  "init",
  "update",
  "full",
  "incremental",
]);

export const VALID_COMPILER_MODES = new Set([
  "auto",
  "claude-agent-sdk",
  "fallback",
]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientPollError(error: unknown): boolean {
  if (error instanceof CliError) {
    if (error.status === undefined) return true;
    return error.status === 408 || error.status === 429 || error.status >= 500;
  }
  return true;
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
  options: {
    intervalMs?: number;
    maxWaitMs?: number;
    maxRetries?: number;
    quiet?: boolean;
  } = {},
): Promise<CompileJob> {
  const intervalMs = options.intervalMs ?? 1000;
  const maxRetries = options.maxRetries ?? 5;
  const startedAt = Date.now();
  let lastRendered = "";
  let consecutiveErrors = 0;

  while (true) {
    if (
      options.maxWaitMs !== undefined &&
      Date.now() - startedAt >= options.maxWaitMs
    ) {
      throw new CliError(
        `Timed out waiting for compile job ${jobId} after ${options.maxWaitMs}ms.`,
      );
    }

    let job: CompileJob;
    try {
      job = await client.getJob(jobId);
      consecutiveErrors = 0;
    } catch (error) {
      if (!isTransientPollError(error) || consecutiveErrors >= maxRetries) {
        throw error;
      }
      consecutiveErrors += 1;
      const backoffMs = Math.min(
        intervalMs * 2 ** (consecutiveErrors - 1),
        10000,
      );
      if (!options.quiet) {
        const msg = error instanceof Error ? error.message : String(error);
        process.stderr.write(
          `[poll retry ${consecutiveErrors}/${maxRetries}] ${msg} — retrying in ${backoffMs}ms\n`,
        );
      }
      await sleep(backoffMs);
      continue;
    }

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
  const sub = argv[0];

  if (sub === "status") {
    const parsed = parseCliArgs(argv.slice(1), {
      wait: { type: "boolean", short: "w" },
      interval: { type: "string" },
      "max-wait": { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${COMPILE_USAGE}\n`);
      return;
    }

    const jobId = parsed.positionals[0]?.trim();
    if (!jobId) {
      throw new CliError(`Job ID is required.\n\n${COMPILE_USAGE}`);
    }

    const intervalMs = parsed.strings.interval
      ? parsePositiveInt(parsed.strings.interval, "interval")
      : 1000;
    const maxWaitMs = parsed.strings["max-wait"]
      ? parsePositiveInt(parsed.strings["max-wait"], "max-wait")
      : undefined;

    const config = await loadConfig();
    const client = new OkfKbClient(config);

    if (parsed.booleans.wait) {
      const finalJob = await waitForCompileJob(client, jobId, {
        intervalMs,
        ...(maxWaitMs !== undefined ? { maxWaitMs } : {}),
        quiet: Boolean(parsed.booleans.json),
      });
      if (parsed.booleans.json) {
        printJson({ job: finalJob });
        return;
      }
      process.stdout.write(
        `Compile job ${finalJob.id} completed${finalJob.completedPages !== undefined ? ` (${finalJob.completedPages} pages)` : ""}.\n`,
      );
      return;
    }

    const job = await client.getJob(jobId);
    if (parsed.booleans.json) {
      printJson({ job });
      return;
    }

    process.stdout.write(
      [
        `Compile job ${job.id} (KB ${job.kbId})`,
        `  Type:     ${job.type}`,
        `  Progress: ${formatJobProgress(job)}`,
        `  Created:  ${job.createdAt}`,
        `  Updated:  ${job.updatedAt}`,
        ...(job.finishedAt ? [`  Finished: ${job.finishedAt}`] : []),
        ...(job.error ? [`  Error:    ${job.error}`] : []),
      ].join("\n") + "\n",
    );
    return;
  }

  if (sub === "jobs") {
    const parsed = parseCliArgs(argv.slice(1), {
      kb: { type: "string" },
      page: { type: "string" },
      "page-size": { type: "string" },
      "sort-order": { type: "string" },
      all: { type: "boolean" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${COMPILE_USAGE}\n`);
      return;
    }

    const paginationParams: ListPaginationParams = {
      ...(parsed.strings.page
        ? { page: parsePositiveInt(parsed.strings.page, "page") }
        : {}),
      pageSize: parsed.strings["page-size"]
        ? parsePositiveInt(parsed.strings["page-size"], "page-size")
        : 100,
      ...(parsed.strings["sort-order"]
        ? { sortOrder: parseSortOrder(parsed.strings["sort-order"]) }
        : {}),
    };

    const config = await loadConfig();
    const kbId = resolveKbId(parsed.strings.kb, config);
    const client = new OkfKbClient(config);
    const { jobs, pagination } = parsed.booleans.all
      ? { jobs: await client.listJobs(kbId), pagination: undefined }
      : await client.listJobsPage(kbId, paginationParams);

    if (parsed.booleans.json) {
      printJson({ kbId, jobs, ...(pagination ? { pagination } : {}) });
      return;
    }

    if (jobs.length === 0) {
      process.stdout.write(`No compile jobs found for KB ${kbId}.\n`);
      if (pagination) {
        process.stdout.write(`${formatPaginationFooter(pagination)}\n`);
      }
      return;
    }

    const rows = jobs.map((job) => [
      job.id,
      job.type,
      job.status,
      `${Math.round(job.progress)}%`,
      job.totalPages !== undefined
        ? `${job.completedPages ?? 0}/${job.totalPages}`
        : "-",
      job.updatedAt,
      job.error || job.currentStep || job.message || "",
    ]);
    process.stdout.write(
      `${formatTable(["JOB ID", "TYPE", "STATUS", "PROGRESS", "PAGES", "UPDATED", "DETAIL"], rows)}\n`,
    );
    if (pagination) {
      process.stdout.write(`${formatPaginationFooter(pagination)}\n`);
    }
    return;
  }

  const parsed = parseCliArgs(argv, {
    kb: { type: "string" },
    mode: { type: "string", short: "m" },
    "compiler-mode": { type: "string" },
    instructions: { type: "string" },
    "max-pages": { type: "string" },
    language: { type: "string", short: "l" },
    force: { type: "boolean" },
    wait: { type: "boolean", short: "w" },
    interval: { type: "string" },
    "max-wait": { type: "string" },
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

  const rawCompilerMode = parsed.strings["compiler-mode"];
  if (rawCompilerMode && !VALID_COMPILER_MODES.has(rawCompilerMode)) {
    throw new CliError(
      `Invalid --compiler-mode "${rawCompilerMode}". Expected auto, claude-agent-sdk, or fallback.`,
    );
  }

  const maxPages = parsed.strings["max-pages"]
    ? parsePositiveInt(parsed.strings["max-pages"], "max-pages")
    : undefined;
  if (maxPages !== undefined && maxPages > 100) {
    throw new CliError("Option --max-pages must be between 1 and 100.");
  }

  const intervalMs = parsed.strings.interval
    ? parsePositiveInt(parsed.strings.interval, "interval")
    : 1000;
  const maxWaitMs = parsed.strings["max-wait"]
    ? parsePositiveInt(parsed.strings["max-wait"], "max-wait")
    : undefined;

  const config = await loadConfig();
  const kbId = resolveKbId(parsed.strings.kb, config);
  const client = new OkfKbClient(config);

  const payload: CompilePayload = {
    ...(rawMode ? { mode: rawMode as CompilePayload["mode"] } : {}),
    ...(rawCompilerMode
      ? { compilerMode: rawCompilerMode as CompilePayload["compilerMode"] }
      : {}),
    ...(parsed.strings.instructions !== undefined
      ? { instructions: parsed.strings.instructions }
      : {}),
    ...(maxPages !== undefined ? { maxPages } : {}),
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
    ...(maxWaitMs !== undefined ? { maxWaitMs } : {}),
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
