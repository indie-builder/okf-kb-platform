import * as A from "../args.js";
import { createKbClient } from "../client.js";
const READ_USAGE = `Usage: okfkb read <page>[#<anchor>] [--section <anchor>]... [--kb <kbId>] [--provenance] [--json]
Read a full OKF page or exact H2 sections with optional source & claim provenance.`;
export function printProvenance(
  sources: ReadonlyArray<{ resource: string; label?: string }>,
  claims: ReadonlyArray<{
    id: string;
    statement?: string;
    status?: string;
    issue?: { kind: string; resources?: readonly string[] };
    evidence?: ReadonlyArray<string | { resource: string; version?: string }>;
  }>,
) {
  A.outLines(
    "\n--- Provenance ---",
    ...(sources.length
      ? [
          "Sources:",
          ...sources.map(
            (s) => `  - ${s.resource}${s.label ? ` (${s.label})` : ""}`,
          ),
        ]
      : ["Sources: (none)"]),
    ...(claims.length
      ? [
          "Claims:",
          ...claims.flatMap((c) => {
            const st = c.status ?? c.issue?.kind;
            return [
              `  - [${c.id}] ${c.statement ?? "(statement omitted)"}${st ? ` (${st})` : ""}`,
              ...(c.evidence ?? []).map((e) =>
                typeof e === "string"
                  ? `      evidence: ${e}`
                  : `      evidence: ${e.resource}${e.version ? ` @ ${e.version}` : ""}`,
              ),
            ];
          }),
        ]
      : ["Claims: (none)"]),
  );
}
export async function readCommand(argv: readonly string[]): Promise<void> {
  const p = A.parseOrHelp(
    argv,
    `section:m:s provenance:b:p ${A.KB_OPT_SPEC}`,
    READ_USAGE,
  );
  if (!p) return;
  const raw = A.reqPos(
    p.positionals,
    `Missing <page> argument.\n\n${READ_USAGE}`,
  );
  const hi = raw.indexOf("#");
  const page = (hi === -1 ? raw : raw.slice(0, hi)).trim();
  const anchor = hi === -1 ? "" : raw.slice(hi + 1).trim();
  if (!page) throw new A.CliError(`Invalid page reference: ${raw}`);
  const sections = [
    ...new Set(
      [anchor, ...(p.multiStrings.section ?? []).map((s) => s.trim())].filter(
        Boolean,
      ),
    ),
  ];
  const { client, kbId } = await createKbClient(p.strings.kb);
  if (!sections.length) {
    const full = await client.getPageContent(kbId, page);
    if (p.booleans.json) return A.printJson({ kbId, ...full });
    process.stdout.write(
      full.page.markdown.endsWith("\n")
        ? full.page.markdown
        : `${full.page.markdown}\n`,
    );
    if (p.booleans.provenance) printProvenance(full.page.sources, full.claims);
    return;
  }
  const res = await client.read({
    kbId,
    page,
    sections,
    includeProvenance: p.booleans.provenance || undefined,
  });
  if (p.booleans.json) return A.printJson(res);
  A.out(`# ${res.title ?? res.page} (${res.page}) [kb: ${res.kbId}]`);
  for (const s of res.sections)
    A.out(
      `\n## ${s.heading ?? s.section} [#${s.section}]\n\n${s.content.trim()}`,
    );
  if (res.provenance)
    printProvenance(res.provenance.sources, res.provenance.claims);
}
