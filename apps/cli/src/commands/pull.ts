import { mkdir } from "node:fs/promises";
import path from "node:path";
import * as C from "@okf-kb/okf-core";
import * as A from "../args.js";
import { createKbClient, K } from "../client.js";
const PULL_USAGE = `Usage: okfkb pull <outDir> [--kb <kbId>] [--format okf] [--json]
Export an OKF v0.3 bundle into <outDir> and validate concept pages via @okf-kb/okf-core.`;
export async function pullCommand(argv: readonly string[]): Promise<void> {
  const p = A.parseOrHelp(argv, `format:s:f ${A.KB_OPT_SPEC}`, PULL_USAGE);
  if (!p) return;
  const rawOutDir = A.reqPos(
    p.positionals,
    `Missing <outDir> argument.\n\n${PULL_USAGE}`,
  );
  const fmt = (p.strings.format ?? "okf").toLowerCase();
  if (fmt !== "okf")
    throw new A.CliError(`Unsupported --format "${fmt}". Expected "okf".`);
  const { client, kbId } = await createKbClient(p.strings.kb);
  const bundle = await client.g<{
    okfVersion: string;
    kbId: string;
    files: Array<{ path: string; content: string }>;
  }>(K(kbId, "/export/okf"));
  const outDir = path.resolve(rawOutDir);
  await mkdir(outDir, { recursive: true });
  const storage = new C.FsOkfStorage(outDir);
  for (const f of bundle.files) await storage.write(f.path, f.content);
  const conceptPaths = await C.listWikiConceptPaths(storage);
  const failures: Array<{ path: string; issues: C.FrontmatterIssue[] }> = [];
  for (const cp of conceptPaths) {
    const val = await C.validatePersistedFile(storage, cp);
    if (!val.valid) failures.push({ path: cp, issues: val.issues });
  }
  if (p.booleans.json) {
    A.printJson({
      kbId: bundle.kbId,
      okfVersion: bundle.okfVersion,
      expectedOkfVersion: C.OKF_VERSION,
      outDir,
      filesWritten: bundle.files.length,
      conceptPagesValidated: conceptPaths.length,
      valid: !failures.length,
      failures,
    });
    if (failures.length) process.exitCode = 1;
    return;
  }
  A.out(
    `Pulled OKF v${bundle.okfVersion} bundle for KB ${bundle.kbId} into ${outDir}\n  Files written:           ${bundle.files.length}\n  Concept pages validated: ${conceptPaths.length} (OKF v${C.OKF_VERSION})`,
  );
  if (failures.length) {
    const details = failures
      .map(
        (f) =>
          `  - ${f.path}:\n${f.issues.map((i) => `      * [${i.code}]${i.line ? ` line ${i.line}:` : ""} ${i.message}`).join("\n")}`,
      )
      .join("\n");
    throw new A.CliError(
      `OKF v${C.OKF_VERSION} validation failed for ${failures.length} concept page(s):\n${details}`,
    );
  }
  A.out("  Validation:              PASS");
}
