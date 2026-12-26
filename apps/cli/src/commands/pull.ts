import { mkdir } from "node:fs/promises";
import path from "node:path";
import {
  FsOkfStorage,
  listWikiConceptPaths,
  OKF_VERSION,
  validatePersistedFile,
  type FrontmatterIssue,
} from "@okf-kb/okf-core";
import { CliError, parseCliArgs, printJson } from "../args.js";
import { OkfKbClient } from "../client.js";
import { loadConfig, resolveKbId } from "../config.js";

const PULL_USAGE = `Usage: okfkb pull <outDir> [--kb <kbId>] [--format okf] [--json]

Downloads an OKF v0.3 export bundle from the server, writes it to <outDir>,
and validates every written concept page via @okf-kb/okf-core.

Options:
  --kb <kbId>          Target knowledge base ID (defaults to config defaultKbId)
  --format <fmt>       Export format (currently: okf)
  --json               Output raw JSON`;

interface PageValidationFailure {
  path: string;
  issues: FrontmatterIssue[];
}

export async function pullCommand(argv: readonly string[]): Promise<void> {
  const parsed = parseCliArgs(argv, {
    kb: { type: "string" },
    format: { type: "string", short: "f" },
    json: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  });

  if (parsed.booleans.help) {
    process.stdout.write(`${PULL_USAGE}\n`);
    return;
  }

  const rawOutDir = parsed.positionals[0];
  if (!rawOutDir) {
    throw new CliError(`Missing <outDir> argument.\n\n${PULL_USAGE}`);
  }

  const format = (parsed.strings.format ?? "okf").toLowerCase();
  if (format !== "okf") {
    throw new CliError(`Unsupported --format "${format}". Expected "okf".`);
  }

  const config = await loadConfig();
  const kbId = resolveKbId(parsed.strings.kb, config);
  const client = new OkfKbClient(config);

  const bundle = await client.exportOkf(kbId);
  const outDir = path.resolve(rawOutDir);
  await mkdir(outDir, { recursive: true });

  const storage = new FsOkfStorage(outDir);
  for (const file of bundle.files) {
    await storage.write(file.path, file.content);
  }

  const conceptPaths = await listWikiConceptPaths(storage);
  const failures: PageValidationFailure[] = [];

  for (const conceptPath of conceptPaths) {
    const validation = await validatePersistedFile(storage, conceptPath);
    if (!validation.valid) {
      failures.push({ path: conceptPath, issues: validation.issues });
    }
  }

  const summary = {
    kbId: bundle.kbId,
    okfVersion: bundle.okfVersion,
    expectedOkfVersion: OKF_VERSION,
    outDir,
    filesWritten: bundle.files.length,
    conceptPagesValidated: conceptPaths.length,
    valid: failures.length === 0,
    failures,
  };

  if (parsed.booleans.json) {
    printJson(summary);
    if (failures.length > 0) {
      process.exitCode = 1;
    }
    return;
  }

  process.stdout.write(
    `Pulled OKF v${bundle.okfVersion} bundle for KB ${bundle.kbId} into ${outDir}\n` +
      `  Files written:           ${bundle.files.length}\n` +
      `  Concept pages validated: ${conceptPaths.length} (OKF v${OKF_VERSION})\n`,
  );

  if (failures.length > 0) {
    const details = failures
      .map(
        (failure) =>
          `  - ${failure.path}:\n${failure.issues
            .map(
              (issue) =>
                `      * [${issue.code}]${issue.line ? ` line ${issue.line}:` : ""} ${issue.message}`,
            )
            .join("\n")}`,
      )
      .join("\n");
    throw new CliError(
      `OKF v${OKF_VERSION} validation failed for ${failures.length} concept page(s):\n${details}`,
    );
  }

  process.stdout.write("  Validation:              PASS\n");
}
