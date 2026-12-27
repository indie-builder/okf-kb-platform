import { chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { isMissing } from "@okf-kb/okf-core";
import * as A from "../args.js";
import { loadConfig } from "../config.js";
import {
  installMcpConfig,
  MCP_INSTALL_TARGETS,
  MCP_PROFILES,
  type McpProfile,
} from "../mcp-install.js";
const CI_PROVIDERS = ["github", "gitlab"] as const;
const GIT_HOOKS = ["pre-push"] as const;
type ManagedFileResult = {
  path: string;
  existed: boolean;
  changed: boolean;
  written: boolean;
};
const INIT_USAGE = `Usage: okfkb init [--kb <kbId>] [--workspace <wsId>] [--targets <csv>] [--profile <agent|read|full>] [--ci <github|gitlab>] [--hook <pre-push>] [--dir <path>] [--no-mcp] [--dry-run] [--json]
Bootstrap coding-agent harness instructions, skills, project MCP configs (${MCP_INSTALL_TARGETS.join(",")}), CI drift gates, and local Git hooks.`;
const readOpt = (fp: string) =>
  readFile(fp, "utf8").catch((e: unknown) => {
    if (isMissing(e)) return null;
    throw e;
  });
function mergeBlock(
  existing: string | null,
  body: string,
  prefix = "",
  begin = "<!-- okf-kb:begin -->",
  end = "<!-- okf-kb:end -->",
) {
  const fenced = `${begin}\n${body.trim()}\n${end}`;
  if (!existing?.trim())
    return prefix ? `${prefix.trimEnd()}\n\n${fenced}\n` : `${fenced}\n`;
  const bi = existing.indexOf(begin);
  const ei = bi === -1 ? -1 : existing.indexOf(end, bi + begin.length);
  if (bi !== -1 && ei !== -1) {
    const m = `${existing.slice(0, bi)}${fenced}${existing.slice(ei + end.length)}`;
    return m.endsWith("\n") ? m : `${m}\n`;
  }
  return `${existing.replace(/\s+$/u, "")}\n\n${fenced}\n`;
}
function parseList<T extends string>(
  raw: readonly string[] | undefined,
  allowed: readonly T[],
  label: string,
  fallback: readonly T[],
): T[] {
  const toks = [
    ...new Set((raw ?? []).flatMap(A.splitCsv).map((s) => s.toLowerCase())),
  ];
  return toks.length
    ? toks.map((t) => {
        if (!allowed.includes(t as T))
          throw new A.CliError(
            `Invalid ${label} "${t}". Allowed: ${allowed.join(", ")}.`,
          );
        return t as T;
      })
    : [...fallback];
}
async function upsertFile(
  fp: string,
  next: string,
  dryRun: boolean,
  exec = false,
): Promise<ManagedFileResult> {
  const existing = await readOpt(fp);
  const changed = existing !== next;
  const written = !dryRun && changed;
  if (written) {
    await mkdir(path.dirname(fp), { recursive: true });
    await writeFile(fp, next, "utf8");
  }
  if (exec && !dryRun && (written || existing !== null)) await chmod(fp, 0o755);
  return { path: fp, existed: existing !== null, changed, written };
}
function prePushBody(kbId?: string): string {
  const kbArg = kbId ? ` --kb '${kbId.replaceAll("'", "'\\''")}'` : "";
  return `if command -v okfkb >/dev/null 2>&1; then
  okf_base=""
  if okf_upstream=$(git rev-parse --abbrev-ref --symbolic-full-name "@{u}" 2>/dev/null); then
    okf_base="$okf_upstream"
  elif git rev-parse --verify origin/main >/dev/null 2>&1; then
    okf_base=$(git merge-base origin/main HEAD 2>/dev/null || true)
  elif git rev-parse --verify origin/master >/dev/null 2>&1; then
    okf_base=$(git merge-base origin/master HEAD 2>/dev/null || true)
  fi
  if [ "\${OKF_HOOK_STRICT:-0}" = "1" ]; then
    okf_status=0
    if [ -n "$okf_base" ]; then
      okfkb verify --diff "\${okf_base}..HEAD"${kbArg} --fail-on-drift || okf_status=$?
    else
      okfkb verify --diff${kbArg} --fail-on-drift || okf_status=$?
    fi
    if [ "$okf_status" -ne 0 ]; then
      echo "[okf-kb] Pre-push drift gate failed (OKF_HOOK_STRICT=1)." >&2
      exit "$okf_status"
    fi
  else
    if [ -n "$okf_base" ]; then
      okfkb verify --diff "\${okf_base}..HEAD"${kbArg} || echo "[okf-kb] Pre-push drift check warning (set OKF_HOOK_STRICT=1 to block push)." >&2
    else
      okfkb verify --diff${kbArg} || echo "[okf-kb] Pre-push drift check warning (set OKF_HOOK_STRICT=1 to block push)." >&2
    fi
  fi
fi`;
}
const GITHUB_CI = `name: OKF-KB Drift Gate

on:
  pull_request:
    types: [opened, synchronize, reopened]

jobs:
  okf-kb-drift:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: "24"

      - name: Install OKF-KB CLI
        run: npm install -g @okf-kb/cli

      - name: Verify OKF-KB drift
        env:
          OKFKB_SERVER_URL: \${{ secrets.OKF_SERVER_URL }}
          OKFKB_API_KEY: \${{ secrets.OKF_API_KEY }}
          OKFKB_KB_ID: \${{ secrets.OKF_KB_ID }}
        run: okfkb verify --diff origin/\${{ github.base_ref }}...HEAD --fail-on-drift
`;
const GITLAB_CI = `okf-kb-drift:
  stage: test
  image: node:24-alpine
  rules:
    - if: '$CI_PIPELINE_SOURCE == "merge_request_event"'
  variables:
    GIT_DEPTH: "0"
    OKFKB_SERVER_URL: $OKF_SERVER_URL
    OKFKB_API_KEY: $OKF_API_KEY
    OKFKB_KB_ID: $OKF_KB_ID
  before_script:
    - apk add --no-cache git
    - npm install -g @okf-kb/cli
  script:
    - okfkb verify --diff $CI_MERGE_REQUEST_DIFF_BASE_SHA..HEAD --fail-on-drift
`;
const harnessBody = (
  wsId: string,
  kbId?: string,
) => `## OKF Knowledge Base Workflow

${kbId ? `- Knowledge Base: \`${kbId}\`\n` : ""}- Workspace: \`${wsId}\`

Before editing unfamiliar modules or reviewing changes, orient with the OKF knowledge base:

1. **Token-budgeted context**: Call MCP tool \`kb_context\` with \`activeFiles\`, \`gitDiff\`, or \`query\` (or pipe \`okfkb context --diff${kbId ? ` --kb ${kbId}` : ""}\` into your prompt).
2. **Targeted section reads**: Use \`kb_read_batch\` to read multiple OKF pages/H2 anchors within one token budget, or \`kb_search\` for BM25/exact lookup.
3. **Browse structure via MCP Resources**: Read \`okf://kbs/{kbId}/index\`, \`okf://kbs/{kbId}/pages/{path}\`, \`okf://kbs/{kbId}/graph\`, and \`okf://kbs/{kbId}/claims/{path}\`.
4. **Safe documentation updates**: Inspect grounded claims and provenance before modifying KB pages; check \`stale\`/\`unresolved\` drift warnings and avoid blindly overwriting verified pages.
5. **Session distillation (\`distill-session\`)**: After solving a non-trivial bug, architecture review, or design decision, distill durable lessons into an OKF proposal via \`kb_propose_page\` / \`okfkb proposal create\` (or invoke MCP prompt \`okf_distill_session\`).
6. **Duplicate guard & DLP hygiene**: Check \`kb_check_duplicate\` / \`kb_search\` before proposing a new page; never embed local workstation paths (\`/Users/...\`, \`/home/...\`), API keys/tokens, or unverified secrets; use \`status: deprecated\` + \`superseded_by\` instead of deleting historical context.
7. See \`.agents/skills/okf-kb/SKILL.md\` for detailed tool parameters and workflows.`;
const skillBody = (wsId: string, kbId?: string) => {
  const kbLbl = kbId ?? "<kbId>";
  const kbFlag = kbId ? ` --kb ${kbId}` : "";
  return `# OKF Knowledge Base Skill

Workspace: \`${wsId}\`${kbId ? ` | Default KB: \`${kbId}\`` : ""}

## Core Retrieval Workflow

1. **Start with \`kb_context\` (preferred)**
   - Pass \`activeFiles\`, \`gitDiff\`, and/or \`query\` with \`maxTokens\` (default \`6000\`).
   - Returns progressive Markdown (index summary -> matched H2 sections -> 1-hop graph neighbors -> provenance/drift warnings).
2. **Deep-dive with \`kb_read_batch\`**
   - Batch multiple \`{ kbId, page, sections, includeProvenance }\` items in one call with a shared \`maxTokens\` cap.
3. **Targeted lookup with \`kb_search\`**
   - Use \`mode: "bm25"\` (default, supports CJK trigram) or \`mode: "exact"\` with \`paths\` hints to boost pages citing touched files.

## MCP Resources & Prompts

- \`okf://kbs/${kbLbl}/index\` — KB table of contents / overview
- \`okf://kbs/${kbLbl}/pages/{path}\` — Full OKF Markdown page
- \`okf://kbs/${kbLbl}/graph\` — Page link graph (\`nodes\` and \`edges\`)
- \`okf://kbs/${kbLbl}/claims/{path}\` — Grounded claims and drift summary
- Prompts: \`kb-orient-task\`, \`kb-review-diff\`, \`kb-debug-trace\`, \`kb-update-docs\`, \`okf_distill_session\`

## Local CLI Context Piping

\`\`\`bash
okfkb context --diff${kbFlag}
okfkb context "auth middleware" --files src/auth.ts${kbFlag}
\`\`\`

- Stdout outputs pure \`packedMarkdown\` ready to pipe into agent prompts; stderr prints token budget and drift warnings.

## Session Distillation (\`distill-session\`)

After solving a non-trivial bug, architecture review, or design decision, distill durable lessons into an OKF proposal:

1. **Pre-Write Duplicate Guard**: Always run \`kb_check_duplicate\` or \`kb_search\` before proposing a brand-new OKF page; update or extend existing pages instead of creating overlapping notes.
2. **Propose durable knowledge**: Invoke MCP prompt \`okf_distill_session\` or submit a proposal with \`kb_propose_page\` / CLI:

\`\`\`bash
okfkb proposal create <pagePath> --file <mdPath> --summary "<concise lesson>"${kbFlag}
\`\`\`

3. **Preserve history via lifecycle & epistemic links**: Mark replaced docs with \`status: deprecated\` + \`superseded_by\` (and link \`supersedes\` / \`extends\` / \`corroborates\` / \`contradicts\` in frontmatter) instead of deleting historical context.

## Safe Documentation Updates & DLP Hygiene

- Inspect \`okf://kbs/${kbLbl}/claims/{path}\` or \`kb_read_batch\` with \`includeProvenance: true\` before updating existing docs.
- Treat \`verified\` / \`stable\` pages carefully: preserve grounded claim IDs and evidence references, and resolve \`stale\` or \`unresolved\` drift warnings explicitly.
- **DLP & Hygiene Rule**: Never embed local workstation paths (\`/Users/...\`, \`/home/...\`), API keys, tokens, or unverified secrets in OKF proposals; preserve \`status: deprecated\` + \`superseded_by\` links instead of deleting historical context.`;
};
const statusLbl = (r: { changed: boolean; existed: boolean }, dry: boolean) =>
  !r.changed
    ? "unchanged"
    : dry
      ? r.existed
        ? "would update"
        : "would create"
      : r.existed
        ? "updated"
        : "created";
export async function initCommand(argv: readonly string[]): Promise<void> {
  const p = A.parseOrHelp(
    argv,
    "kb:s workspace:s:w targets:m:t profile:s ci:m hook:m dir:s:d no-mcp:b dry-run:b json:b help:b:h",
    INIT_USAGE,
  );
  if (!p) return;
  const config = await loadConfig();
  const dir = path.resolve(p.strings.dir?.trim() || ".");
  const kbId = p.strings.kb?.trim() || config.defaultKbId || undefined;
  const workspaceId = p.strings.workspace?.trim() || config.workspaceId;
  const targets = parseList(
    p.multiStrings.targets,
    MCP_INSTALL_TARGETS,
    "target",
    MCP_INSTALL_TARGETS,
  );
  const profile: McpProfile =
    A.parseOptEnum(p.strings.profile, MCP_PROFILES, "--profile") ?? "agent";
  const ciProviders = parseList(
    p.multiStrings.ci,
    CI_PROVIDERS,
    "--ci value",
    [],
  );
  const gitHooks = parseList(
    p.multiStrings.hook,
    GIT_HOOKS,
    "--hook value",
    [],
  );
  const noMcp = Boolean(p.booleans["no-mcp"]);
  const dryRun = Boolean(p.booleans["dry-run"]);
  const body = harnessBody(workspaceId, kbId);
  const plans: Array<[string, string, string]> = [
    [path.join(dir, "AGENTS.md"), body, ""],
    [path.join(dir, "CLAUDE.md"), body, ""],
    ...(targets.includes("cursor")
      ? [
          [
            path.join(dir, ".cursor", "rules", "okf-kb.mdc"),
            body,
            "---\ndescription: OKF Knowledge Base coding-agent context and update workflow\nalwaysApply: true\n---",
          ] as [string, string, string],
        ]
      : []),
    [
      path.join(dir, ".agents", "skills", "okf-kb", "SKILL.md"),
      skillBody(workspaceId, kbId),
      "---\nname: okf-kb\ndescription: Query token-budgeted OKF knowledge base context (kb_context, kb_read_batch, kb_search, okf:// resources, okfkb context --diff), distill session lessons, and safely update documentation.\n---",
    ],
  ];
  const files = await Promise.all(
    plans.map(async ([fp, b, pre]) =>
      upsertFile(fp, mergeBlock(await readOpt(fp), b, pre), dryRun),
    ),
  );
  const mcp = noMcp
    ? []
    : await Promise.all(
        targets.map((t) =>
          installMcpConfig(t, config, { dryRun, project: dir, kbId, profile }),
        ),
      );
  const ci = await Promise.all(
    ciProviders.map(async (provider) => {
      const gh = provider === "github";
      const fp = gh
        ? path.join(dir, ".github", "workflows", "okf-kb-drift.yml")
        : path.join(dir, ".okf-kb-gitlab-ci.yml");
      return {
        ...(await upsertFile(fp, gh ? GITHUB_CI : GITLAB_CI, dryRun)),
        provider,
        note: gh
          ? undefined
          : 'Add `include: [{ local: ".okf-kb-gitlab-ci.yml" }]` to .gitlab-ci.yml and configure OKF_SERVER_URL, OKF_API_KEY, OKF_KB_ID CI/CD variables.',
      };
    }),
  );
  const inGit = gitHooks.length
    ? await stat(path.join(dir, ".git")).then(
        (s) => s.isDirectory(),
        (e: unknown) => {
          if (isMissing(e)) return false;
          throw e;
        },
      )
    : false;
  const hooks = await Promise.all(
    gitHooks.map(async (hook) => {
      const fp = inGit
        ? path.join(dir, ".git", "hooks", hook)
        : path.join(dir, ".okf-kb", `${hook}.sh`);
      return {
        ...(await upsertFile(
          fp,
          mergeBlock(
            await readOpt(fp),
            prePushBody(kbId),
            "#!/usr/bin/env sh",
            "# okf-kb:begin",
            "# okf-kb:end",
          ),
          dryRun,
          true,
        )),
        hook,
        note: inGit
          ? undefined
          : "No .git directory found; copy or link this script to .git/hooks/pre-push once initialized.",
      };
    }),
  );
  if (p.booleans.json)
    return A.printJson({
      dryRun,
      dir,
      kbId,
      workspaceId,
      targets,
      mcpEnabled: !noMcp,
      mcpProfile: noMcp ? undefined : profile,
      files,
      mcp: mcp.map(({ content: _, ...rest }) => rest),
      ci: ci.length ? ci : undefined,
      hooks: hooks.length ? hooks : undefined,
    });
  const sec = (
    title: string,
    rows: Array<
      { lbl: string; path: string; note?: string } & ManagedFileResult
    >,
  ) =>
    rows.length
      ? [
          "",
          title,
          ...rows.flatMap((r) => [
            `  - [${statusLbl(r, dryRun)}] (${r.lbl}) ${r.path}`,
            ...(r.note ? [`    ${r.note}`] : []),
          ]),
        ]
      : [];
  A.outLines(
    dryRun
      ? `[dry-run] OKF-KB harness bootstrap preview (${dir})`
      : `OKF-KB harness bootstrap complete (${dir})`,
    kbId && `  KB Scope:    ${kbId}`,
    `  Workspace:   ${workspaceId}`,
    `  Targets:     ${targets.join(", ")}`,
    !noMcp && `  MCP Profile: ${profile}`,
    "",
    "Harness files:",
    ...files.map((r) => `  - [${statusLbl(r, dryRun)}] ${r.path}`),
    "",
    ...(noMcp
      ? ["MCP configs: skipped (--no-mcp)"]
      : [
          "MCP configs:",
          ...mcp.map(
            (r) =>
              `  - [${statusLbl(r, dryRun)}] ${r.displayName}: ${r.configPath}`,
          ),
        ]),
    ...sec(
      "CI/CD drift gate:",
      ci.map((r) => ({ ...r, lbl: r.provider })),
    ),
    ...sec(
      "Git hooks:",
      hooks.map((r) => ({ ...r, lbl: r.hook })),
    ),
  );
}
