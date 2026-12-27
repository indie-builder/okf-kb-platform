import { CliError, parseCliArgs, printJson } from "../args.js";
import { OkfKbClient } from "../client.js";
import { loadConfig, resolveKbId } from "../config.js";

const READ_USAGE = `Usage:
  okfkb read <page> [--kb <kbId>] [--provenance] [--json]
  okfkb read <page> --section <anchor> [--section <anchor2>] [--kb <kbId>] [--provenance] [--json]
  okfkb read <page>#<anchor> [--kb <kbId>] [--provenance] [--json]

Reads a full OKF page (when no section is specified) or exact H2 sections,
with optional OKF source & claim provenance.

Options:
  --section <anchor>   Section anchor to read (repeatable; omit to read full page)
  --kb <kbId>          Target knowledge base ID (defaults to config defaultKbId)
  --provenance         Include OKF sources and grounded claims for the page
  --json               Output raw JSON`;

function parsePageAndAnchor(raw: string): { page: string; anchor?: string } {
  const hashIndex = raw.indexOf("#");
  if (hashIndex === -1) {
    return { page: raw.trim() };
  }
  const page = raw.slice(0, hashIndex).trim();
  const anchor = raw.slice(hashIndex + 1).trim();
  return { page, ...(anchor ? { anchor } : {}) };
}

export async function readCommand(argv: readonly string[]): Promise<void> {
  const parsed = parseCliArgs(argv, {
    section: { type: "string", multiple: true, short: "s" },
    kb: { type: "string" },
    provenance: { type: "boolean", short: "p" },
    json: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  });

  if (parsed.booleans.help) {
    process.stdout.write(`${READ_USAGE}\n`);
    return;
  }

  const rawPage = parsed.positionals[0];
  if (!rawPage) {
    throw new CliError(`Missing <page> argument.\n\n${READ_USAGE}`);
  }

  const { page, anchor } = parsePageAndAnchor(rawPage);
  if (!page) {
    throw new CliError(`Invalid page reference: ${rawPage}`);
  }

  const sectionSet = new Set<string>();
  if (anchor) sectionSet.add(anchor);
  for (const item of parsed.multiStrings.section ?? []) {
    const trimmed = item.trim();
    if (trimmed) sectionSet.add(trimmed);
  }

  const sections = [...sectionSet];
  const config = await loadConfig();
  const kbId = resolveKbId(parsed.strings.kb, config);
  const client = new OkfKbClient(config);

  if (sections.length === 0) {
    const full = await client.getPageContent(kbId, page);
    if (parsed.booleans.json) {
      printJson({ kbId, ...full });
      return;
    }

    const markdown = full.page.markdown.endsWith("\n")
      ? full.page.markdown
      : `${full.page.markdown}\n`;
    process.stdout.write(markdown);

    if (parsed.booleans.provenance) {
      process.stdout.write("\n--- Provenance ---\n");
      if (full.page.sources.length > 0) {
        process.stdout.write("Sources:\n");
        for (const source of full.page.sources) {
          process.stdout.write(
            `  - ${source.resource}${source.label ? ` (${source.label})` : ""}\n`,
          );
        }
      } else {
        process.stdout.write("Sources: (none)\n");
      }

      if (full.claims.length > 0) {
        process.stdout.write("Claims:\n");
        for (const claim of full.claims) {
          process.stdout.write(
            `  - [${claim.id}] ${claim.statement ?? "(statement omitted)"}${claim.status ? ` (${claim.status})` : ""}\n`,
          );
          for (const evidence of claim.evidence ?? []) {
            process.stdout.write(
              `      evidence: ${evidence.resource}${evidence.version ? ` @ ${evidence.version}` : ""}\n`,
            );
          }
        }
      } else {
        process.stdout.write("Claims: (none)\n");
      }
    }
    return;
  }

  const response = await client.read({
    kbId,
    page,
    sections,
    ...(parsed.booleans.provenance ? { includeProvenance: true } : {}),
  });

  if (parsed.booleans.json) {
    printJson(response);
    return;
  }

  process.stdout.write(
    `# ${response.title ?? response.page} (${response.page}) [kb: ${response.kbId}]\n`,
  );

  for (const section of response.sections) {
    process.stdout.write(
      `\n## ${section.heading ?? section.section} [#${section.section}]\n\n${section.content.trim()}\n`,
    );
  }

  if (response.provenance) {
    process.stdout.write("\n--- Provenance ---\n");
    if (response.provenance.sources.length > 0) {
      process.stdout.write("Sources:\n");
      for (const source of response.provenance.sources) {
        process.stdout.write(
          `  - ${source.resource}${source.label ? ` (${source.label})` : ""}\n`,
        );
      }
    } else {
      process.stdout.write("Sources: (none)\n");
    }

    if (response.provenance.claims.length > 0) {
      process.stdout.write("Claims:\n");
      for (const claim of response.provenance.claims) {
        process.stdout.write(
          `  - [${claim.id}] ${claim.statement ?? "(statement omitted)"}\n`,
        );
        for (const evidence of claim.evidence) {
          process.stdout.write(
            `      evidence: ${evidence.resource} @ ${evidence.version}\n`,
          );
        }
      }
    } else {
      process.stdout.write("Claims: (none)\n");
    }
  }
}
