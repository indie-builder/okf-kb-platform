import { mkdir } from "node:fs/promises";
import path from "node:path";
import * as C from "@okf-kb/okf-core";
import * as A from "../args.js";
import { createKbClient } from "../client.js";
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
  const bundle = await client.exportOkfBundle(kbId);
  const outDir = path.resolve(rawOutDir);
  await mkdir(outDir, { recursive: true });
  const storage = new C.FsOkfStorage(outDir);
  for (const f of bundle.files) {
    const relPath = C.validateRawBundlePath(f.path);
    if (f.encoding === "base64")
      await storage.writeBytes(relPath, C.decodeStrictBase64(f.content));
    else await storage.write(relPath, f.content);
  }
  const conceptPaths: string[] = [];
  const failures: Array<{ path: string; issues: C.FrontmatterIssue[] }> = [];
  for (const cp of await C.listWikiConceptPaths(storage)) {
    const rawBytes = await storage.readBytes(cp);
    if (!C.isLosslessUtf8(rawBytes)) continue;
    const content = Buffer.from(rawBytes).toString("utf8");
    if (!C.isOkfConceptDocument(cp, content)) continue;
    conceptPaths.push(cp);
    const val = C.validateOkfFrontmatter(content);
    if (!val.valid) failures.push({ path: cp, issues: val.issues });
  }
  if (p.booleans.json) {
    A.printJson({
      kbId: bundle.kbId,
      okfVersion: bundle.okfVersion,
      expectedOkfVersion: C.OKF_VERSION,
      headSha: bundle.headSha,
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
    `Pulled OKF v${bundle.okfVersion} bundle for KB ${bundle.kbId} into ${outDir}\n  Head SHA:                ${bundle.headSha}\n  Files written:           ${bundle.files.length}\n  Concept pages validated: ${conceptPaths.length} (OKF v${C.OKF_VERSION})`,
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
