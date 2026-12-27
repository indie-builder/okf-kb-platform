import { chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { CliError, parseCliArgs, printJson } from "../args.js";
import { loadConfig } from "../config.js";
import {
  installMcpConfig,
  isMcpInstallTarget,
  isMcpProfile,
  MCP_INSTALL_TARGETS,
  MCP_PROFILES,
  type McpInstallResult,
  type McpInstallTarget,
  type McpProfile,
} from "../mcp-install.js";

const MARKER_BEGIN = "<!-- okf-kb:begin -->";
const MARKER_END = "<!-- okf-kb:end -->";
const HOOK_MARKER_BEGIN = "# okf-kb:begin";
const HOOK_MARKER_END = "# okf-kb:end";
const CI_PROVIDERS = ["github", "gitlab"] as const;
type CiProvider = (typeof CI_PROVIDERS)[number];
const GIT_HOOK_TYPES = ["pre-push"] as const;
type GitHookType = (typeof GIT_HOOK_TYPES)[number];

const INIT_USAGE = `Usage: okfkb init [--kb <kbId>] [--workspace <wsId>] [--targets <csv>] [--profile <agent|read|full>] [--ci <github|gitlab>] [--hook <pre-push>] [--dir <path>] [--no-mcp] [--dry-run] [--json]

Bootstraps coding-agent harness instructions, skills, project-scoped MCP configs, optional CI drift gates, and local Git hooks idempotently.

Options:
  --kb <kbId>          Default knowledge base ID to bind in instructions and MCP configs
  --workspace <wsId>   Workspace ID to record in harness instructions (defaults to config workspaceId)
  --targets <csv>      Comma-separated targets: ${MCP_INSTALL_TARGETS.join(",")} (default: all)
  --profile <profile>  MCP toolset profile: ${MCP_PROFILES.join(" | ")} (default: agent)
  --ci <provider>      Generate CI drift gate workflow: github | gitlab (repeatable or comma-separated)
  --hook <name>        Install local Git hook: pre-push (repeatable or comma-separated)
  --dir <path>         Target repository directory (default: .)
  --no-mcp             Skip generating/updating MCP client configuration files
  --dry-run            Preview changes without writing files
  --json               Output structured JSON summary`;

interface ManagedFileResult {
  path: string;
  existed: boolean;
  changed: boolean;
  written: boolean;
}

interface CiWorkflowResult extends ManagedFileResult {
  provider: CiProvider;
  note?: string;
}

interface GitHookResult extends ManagedFileResult {
  hook: GitHookType;
  note?: string;
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

async function readOptionalFile(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if (isEnoent(error)) return null;
    throw error;
  }
}

function mergeMarkerBlock(
  existing: string | null,
  blockBody: string,
  defaultPrefix = "",
  markerBegin = MARKER_BEGIN,
  markerEnd = MARKER_END,
): string {
  const fenced = `${markerBegin}\n${blockBody.trim()}\n${markerEnd}`;

  if (existing === null || existing.trim().length === 0) {
    return defaultPrefix
      ? `${defaultPrefix.trimEnd()}\n\n${fenced}\n`
      : `${fenced}\n`;
  }

  const beginIndex = existing.indexOf(markerBegin);
  const endIndex =
    beginIndex === -1
      ? -1
      : existing.indexOf(markerEnd, beginIndex + markerBegin.length);

  if (beginIndex !== -1 && endIndex !== -1) {
    const before = existing.slice(0, beginIndex);
    const after = existing.slice(endIndex + markerEnd.length);
    const merged = `${before}${fenced}${after}`;
    return merged.endsWith("\n") ? merged : `${merged}\n`;
  }

  const trimmed = existing.replace(/\s+$/u, "");
  return `${trimmed}\n\n${fenced}\n`;
}

function parseTargets(
  rawValues: readonly string[] | undefined,
): McpInstallTarget[] {
  if (!rawValues || rawValues.length === 0) {
    return [...MCP_INSTALL_TARGETS];
  }

  const tokens = rawValues.flatMap((value) =>
    value
      .split(",")
      .map((item) => item.trim().toLowerCase())
      .filter((item) => item.length > 0),
  );

  if (tokens.length === 0) {
    return [...MCP_INSTALL_TARGETS];
  }

  const targets: McpInstallTarget[] = [];
  for (const token of tokens) {
    if (!isMcpInstallTarget(token)) {
      throw new CliError(
        `Invalid target "${token}". Allowed targets: ${MCP_INSTALL_TARGETS.join(", ")}.`,
      );
    }
    if (!targets.includes(token)) {
      targets.push(token);
    }
  }
  return targets;
}

function isCiProvider(value: string): value is CiProvider {
  return (CI_PROVIDERS as readonly string[]).includes(value);
}

function parseCiProviders(
  rawValues: readonly string[] | undefined,
): CiProvider[] {
  if (!rawValues || rawValues.length === 0) return [];

  const tokens = rawValues.flatMap((value) =>
    value
      .split(",")
      .map((item) => item.trim().toLowerCase())
      .filter((item) => item.length > 0),
  );

  const providers: CiProvider[] = [];
  for (const token of tokens) {
    if (!isCiProvider(token)) {
      throw new CliError(
        `Invalid --ci value "${token}". Allowed providers: ${CI_PROVIDERS.join(", ")}.`,
      );
    }
    if (!providers.includes(token)) {
      providers.push(token);
    }
  }
  return providers;
}

function isGitHookType(value: string): value is GitHookType {
  return (GIT_HOOK_TYPES as readonly string[]).includes(value);
}

function parseGitHooks(
  rawValues: readonly string[] | undefined,
): GitHookType[] {
  if (!rawValues || rawValues.length === 0) return [];

  const tokens = rawValues.flatMap((value) =>
    value
      .split(",")
      .map((item) => item.trim().toLowerCase())
      .filter((item) => item.length > 0),
  );

  const hooks: GitHookType[] = [];
  for (const token of tokens) {
    if (!isGitHookType(token)) {
      throw new CliError(
        `Invalid --hook value "${token}". Allowed hooks: ${GIT_HOOK_TYPES.join(", ")}.`,
      );
    }
    if (!hooks.includes(token)) {
      hooks.push(token);
    }
  }
  return hooks;
}

function escapeShellSingleQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function buildPrePushHookBody(kbId?: string): string {
  const kbArg = kbId ? ` --kb ${escapeShellSingleQuote(kbId)}` : "";
  return [
    "if command -v okfkb >/dev/null 2>&1; then",
    '  okf_base=""',
    '  if okf_upstream=$(git rev-parse --abbrev-ref --symbolic-full-name "@{u}" 2>/dev/null); then',
    '    okf_base="$okf_upstream"',
    "  elif git rev-parse --verify origin/main >/dev/null 2>&1; then",
    "    okf_base=$(git merge-base origin/main HEAD 2>/dev/null || true)",
    "  elif git rev-parse --verify origin/master >/dev/null 2>&1; then",
    "    okf_base=$(git merge-base origin/master HEAD 2>/dev/null || true)",
    "  fi",
    '  if [ "${OKF_HOOK_STRICT:-0}" = "1" ]; then',
    "    okf_status=0",
    '    if [ -n "$okf_base" ]; then',
    `      okfkb verify --diff "\${okf_base}..HEAD"${kbArg} --fail-on-drift || okf_status=$?`,
    "    else",
    `      okfkb verify --diff${kbArg} --fail-on-drift || okf_status=$?`,
    "    fi",
    '    if [ "$okf_status" -ne 0 ]; then',
    '      echo "[okf-kb] Pre-push drift gate failed (OKF_HOOK_STRICT=1)." >&2',
    '      exit "$okf_status"',
    "    fi",
    "  else",
    '    if [ -n "$okf_base" ]; then',
    `      okfkb verify --diff "\${okf_base}..HEAD"${kbArg} || echo "[okf-kb] Pre-push drift check warning (set OKF_HOOK_STRICT=1 to block push)." >&2`,
    "    else",
    `      okfkb verify --diff${kbArg} || echo "[okf-kb] Pre-push drift check warning (set OKF_HOOK_STRICT=1 to block push)." >&2`,
    "    fi",
    "  fi",
    "fi",
  ].join("\n");
}

async function hasGitDirectory(targetDir: string): Promise<boolean> {
  try {
    const info = await stat(path.join(targetDir, ".git"));
    return info.isDirectory();
  } catch (error) {
    if (isEnoent(error)) return false;
    throw error;
  }
}

async function upsertExecutableHookFile(
  filePath: string,
  blockBody: string,
  dryRun: boolean,
): Promise<ManagedFileResult> {
  const existing = await readOptionalFile(filePath);
  const nextContent = mergeMarkerBlock(
    existing,
    blockBody,
    "#!/usr/bin/env sh",
    HOOK_MARKER_BEGIN,
    HOOK_MARKER_END,
  );
  const changed = existing !== nextContent;
  const written = !dryRun && changed;

  if (written) {
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, nextContent, "utf8");
    await chmod(filePath, 0o755);
  } else if (!dryRun && existing !== null) {
    await chmod(filePath, 0o755);
  }

  return {
    path: filePath,
    existed: existing !== null,
    changed,
    written,
  };
}

function parseProfileOption(raw?: string): McpProfile {
  if (raw === undefined) return "agent";
  const normalized = raw.trim().toLowerCase();
  if (!isMcpProfile(normalized)) {
    throw new CliError(
      `Invalid --profile "${raw}". Allowed profiles: ${MCP_PROFILES.join(", ")}.`,
    );
  }
  return normalized;
}

function buildGithubDriftWorkflow(): string {
  return `${[
    "name: OKF-KB Drift Gate",
    "",
    "on:",
    "  pull_request:",
    "    types: [opened, synchronize, reopened]",
    "",
    "jobs:",
    "  okf-kb-drift:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - name: Checkout repository",
    "        uses: actions/checkout@v4",
    "        with:",
    "          fetch-depth: 0",
    "",
    "      - name: Setup Node.js",
    "        uses: actions/setup-node@v4",
    "        with:",
    '          node-version: "24"',
    "",
    "      - name: Install OKF-KB CLI",
    "        run: npm install -g @okf-kb/cli",
    "",
    "      - name: Verify OKF-KB drift",
    "        env:",
    "          OKFKB_SERVER_URL: ${{ secrets.OKF_SERVER_URL }}",
    "          OKFKB_API_KEY: ${{ secrets.OKF_API_KEY }}",
    "          OKFKB_KB_ID: ${{ secrets.OKF_KB_ID }}",
    "        run: okfkb verify --diff origin/${{ github.base_ref }}...HEAD --fail-on-drift",
  ].join("\n")}\n`;
}

function buildGitlabDriftTemplate(): string {
  return `${[
    "okf-kb-drift:",
    "  stage: test",
    "  image: node:24-alpine",
    "  rules:",
    "    - if: '$CI_PIPELINE_SOURCE == \"merge_request_event\"'",
    "  variables:",
    '    GIT_DEPTH: "0"',
    "    OKFKB_SERVER_URL: $OKF_SERVER_URL",
    "    OKFKB_API_KEY: $OKF_API_KEY",
    "    OKFKB_KB_ID: $OKF_KB_ID",
    "  before_script:",
    "    - apk add --no-cache git",
    "    - npm install -g @okf-kb/cli",
    "  script:",
    "    - okfkb verify --diff $CI_MERGE_REQUEST_DIFF_BASE_SHA..HEAD --fail-on-drift",
  ].join("\n")}\n`;
}

async function upsertExactFile(
  filePath: string,
  nextContent: string,
  dryRun: boolean,
): Promise<ManagedFileResult> {
  const existing = await readOptionalFile(filePath);
  const changed = existing !== nextContent;
  const written = !dryRun && changed;

  if (written) {
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, nextContent, "utf8");
  }

  return {
    path: filePath,
    existed: existing !== null,
    changed,
    written,
  };
}

function buildHarnessInstructions(options: {
  kbId?: string;
  workspaceId: string;
}): string {
  const scopeLines = [
    ...(options.kbId ? [`- Knowledge Base: \`${options.kbId}\``] : []),
    `- Workspace: \`${options.workspaceId}\``,
  ];
  const kbFlag = options.kbId ? ` --kb ${options.kbId}` : "";

  return [
    "## OKF Knowledge Base Workflow",
    "",
    ...scopeLines,
    "",
    "Before editing unfamiliar modules or reviewing changes, orient with the OKF knowledge base:",
    "",
    "1. **Token-budgeted context**: Call MCP tool `kb_context` with `activeFiles`, `gitDiff`, or `query` (or pipe `okfkb context --diff" +
      kbFlag +
      "` into your prompt).",
    "2. **Targeted section reads**: Use `kb_read_batch` to read multiple OKF pages/H2 anchors within one token budget, or `kb_search` for BM25/exact lookup.",
    "3. **Browse structure via MCP Resources**: Read `okf://kbs/{kbId}/index`, `okf://kbs/{kbId}/pages/{path}`, `okf://kbs/{kbId}/graph`, and `okf://kbs/{kbId}/claims/{path}`.",
    "4. **Safe documentation updates**: Inspect grounded claims and provenance before modifying KB pages; check `stale`/`unresolved` drift warnings and avoid blindly overwriting verified pages.",
    "5. **Session distillation (`distill-session`)**: After solving a non-trivial bug, architecture review, or design decision, distill durable lessons into an OKF proposal via `kb_propose_page` / `okfkb proposal create` (or invoke MCP prompt `okf_distill_session`).",
    "6. **Duplicate guard & DLP hygiene**: Check `kb_check_duplicate` / `kb_search` before proposing a new page; never embed local workstation paths (`/Users/...`, `/home/...`), API keys/tokens, or unverified secrets; use `status: deprecated` + `superseded_by` instead of deleting historical context.",
    "7. See `.agents/skills/okf-kb/SKILL.md` for detailed tool parameters and workflows.",
  ].join("\n");
}

function buildCursorRuleBody(options: {
  kbId?: string;
  workspaceId: string;
}): string {
  return buildHarnessInstructions(options);
}

function buildSkillBody(options: {
  kbId?: string;
  workspaceId: string;
}): string {
  const kbIdLabel = options.kbId ?? "<kbId>";
  const kbFlag = options.kbId ? ` --kb ${options.kbId}` : "";

  return [
    "# OKF Knowledge Base Skill",
    "",
    `Workspace: \`${options.workspaceId}\`${options.kbId ? ` | Default KB: \`${options.kbId}\`` : ""}`,
    "",
    "## Core Retrieval Workflow",
    "",
    "1. **Start with `kb_context` (preferred)**",
    "   - Pass `activeFiles`, `gitDiff`, and/or `query` with `maxTokens` (default `6000`).",
    "   - Returns progressive Markdown (index summary -> matched H2 sections -> 1-hop graph neighbors -> provenance/drift warnings).",
    "2. **Deep-dive with `kb_read_batch`**",
    "   - Batch multiple `{ kbId, page, sections, includeProvenance }` items in one call with a shared `maxTokens` cap.",
    "3. **Targeted lookup with `kb_search`**",
    '   - Use `mode: "bm25"` (default, supports CJK trigram) or `mode: "exact"` with `paths` hints to boost pages citing touched files.',
    "",
    "## MCP Resources & Prompts",
    "",
    `- \`okf://kbs/${kbIdLabel}/index\` — KB table of contents / overview`,
    `- \`okf://kbs/${kbIdLabel}/pages/{path}\` — Full OKF Markdown page`,
    `- \`okf://kbs/${kbIdLabel}/graph\` — Page link graph (\`nodes\` and \`edges\`)`,
    `- \`okf://kbs/${kbIdLabel}/claims/{path}\` — Grounded claims and drift summary`,
    "- Prompts: `kb-orient-task`, `kb-review-diff`, `kb-debug-trace`, `kb-update-docs`, `okf_distill_session`",
    "",
    "## Local CLI Context Piping",
    "",
    "```bash",
    `okfkb context --diff${kbFlag}`,
    `okfkb context "auth middleware" --files src/auth.ts${kbFlag}`,
    "```",
    "",
    "- Stdout outputs pure `packedMarkdown` ready to pipe into agent prompts; stderr prints token budget and drift warnings.",
    "",
    "## Session Distillation (`distill-session`)",
    "",
    "After solving a non-trivial bug, architecture review, or design decision, distill durable lessons into an OKF proposal:",
    "",
    "1. **Pre-Write Duplicate Guard**: Always run `kb_check_duplicate` or `kb_search` before proposing a brand-new OKF page; update or extend existing pages instead of creating overlapping notes.",
    "2. **Propose durable knowledge**: Invoke MCP prompt `okf_distill_session` or submit a proposal with `kb_propose_page` / CLI:",
    "",
    "```bash",
    `okfkb proposal create <pagePath> --file <mdPath> --summary "<concise lesson>"${kbFlag}`,
    "```",
    "",
    "3. **Preserve history via lifecycle & epistemic links**: Mark replaced docs with `status: deprecated` + `superseded_by` (and link `supersedes` / `extends` / `corroborates` / `contradicts` in frontmatter) instead of deleting historical context.",
    "",
    "## Safe Documentation Updates & DLP Hygiene",
    "",
    "- Inspect `okf://kbs/{kbId}/claims/{path}` or `kb_read_batch` with `includeProvenance: true` before updating existing docs.",
    "- Treat `verified` / `stable` pages carefully: preserve grounded claim IDs and evidence references, and resolve `stale` or `unresolved` drift warnings explicitly.",
    "- **DLP & Hygiene Rule**: Never embed local workstation paths (`/Users/...`, `/home/...`), API keys, tokens, or unverified secrets in OKF proposals; preserve `status: deprecated` + `superseded_by` links instead of deleting historical context.",
  ].join("\n");
}

async function upsertManagedFile(
  filePath: string,
  blockBody: string,
  dryRun: boolean,
  defaultPrefix = "",
): Promise<ManagedFileResult> {
  const existing = await readOptionalFile(filePath);
  const nextContent = mergeMarkerBlock(existing, blockBody, defaultPrefix);
  const changed = existing !== nextContent;
  const written = !dryRun && changed;

  if (written) {
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, nextContent, "utf8");
  }

  return {
    path: filePath,
    existed: existing !== null,
    changed,
    written,
  };
}

function formatFileStatus(result: ManagedFileResult, dryRun: boolean): string {
  if (!result.changed) return "unchanged";
  if (dryRun) return result.existed ? "would update" : "would create";
  return result.existed ? "updated" : "created";
}

function formatMcpStatus(result: McpInstallResult, dryRun: boolean): string {
  if (!result.changed) return "unchanged";
  if (dryRun) return result.existed ? "would update" : "would create";
  return result.existed ? "updated" : "created";
}

export async function initCommand(argv: readonly string[]): Promise<void> {
  const parsed = parseCliArgs(argv, {
    kb: { type: "string" },
    workspace: { type: "string", short: "w" },
    targets: { type: "string", multiple: true, short: "t" },
    profile: { type: "string" },
    ci: { type: "string", multiple: true },
    hook: { type: "string", multiple: true },
    dir: { type: "string", short: "d" },
    "no-mcp": { type: "boolean" },
    "dry-run": { type: "boolean" },
    json: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  });

  if (parsed.booleans.help) {
    process.stdout.write(`${INIT_USAGE}\n`);
    return;
  }

  const config = await loadConfig();
  const targetDir = path.resolve(parsed.strings.dir?.trim() || ".");
  const kbId = parsed.strings.kb?.trim() || config.defaultKbId || undefined;
  const workspaceId = parsed.strings.workspace?.trim() || config.workspaceId;
  const targets = parseTargets(parsed.multiStrings.targets);
  const profile = parseProfileOption(parsed.strings.profile);
  const ciProviders = parseCiProviders(parsed.multiStrings.ci);
  const gitHooks = parseGitHooks(parsed.multiStrings.hook);
  const noMcp = Boolean(parsed.booleans["no-mcp"]);
  const dryRun = Boolean(parsed.booleans["dry-run"]);

  const instructionsBody = buildHarnessInstructions({
    ...(kbId ? { kbId } : {}),
    workspaceId,
  });

  const filePlans: Array<{
    filePath: string;
    body: string;
    prefix?: string;
  }> = [
    {
      filePath: path.join(targetDir, "AGENTS.md"),
      body: instructionsBody,
    },
    {
      filePath: path.join(targetDir, "CLAUDE.md"),
      body: instructionsBody,
    },
    ...(targets.includes("cursor")
      ? [
          {
            filePath: path.join(targetDir, ".cursor", "rules", "okf-kb.mdc"),
            body: buildCursorRuleBody({
              ...(kbId ? { kbId } : {}),
              workspaceId,
            }),
            prefix: [
              "---",
              "description: OKF Knowledge Base coding-agent context and update workflow",
              "alwaysApply: true",
              "---",
            ].join("\n"),
          },
        ]
      : []),
    {
      filePath: path.join(targetDir, ".agents", "skills", "okf-kb", "SKILL.md"),
      body: buildSkillBody({
        ...(kbId ? { kbId } : {}),
        workspaceId,
      }),
      prefix: [
        "---",
        "name: okf-kb",
        "description: Query token-budgeted OKF knowledge base context (kb_context, kb_read_batch, kb_search, okf:// resources, okfkb context --diff), distill session lessons, and safely update documentation.",
        "---",
      ].join("\n"),
    },
  ];

  const fileResults: ManagedFileResult[] = [];
  for (const plan of filePlans) {
    fileResults.push(
      await upsertManagedFile(
        plan.filePath,
        plan.body,
        dryRun,
        plan.prefix ?? "",
      ),
    );
  }

  const mcpResults: McpInstallResult[] = [];
  if (!noMcp) {
    for (const target of targets) {
      mcpResults.push(
        await installMcpConfig(
          target,
          { serverUrl: config.serverUrl, apiKey: config.apiKey },
          {
            dryRun,
            project: targetDir,
            ...(kbId ? { kbId } : {}),
            profile,
          },
        ),
      );
    }
  }

  const ciResults: CiWorkflowResult[] = [];
  for (const provider of ciProviders) {
    if (provider === "github") {
      const filePath = path.join(
        targetDir,
        ".github",
        "workflows",
        "okf-kb-drift.yml",
      );
      const res = await upsertExactFile(
        filePath,
        buildGithubDriftWorkflow(),
        dryRun,
      );
      ciResults.push({ ...res, provider });
    } else {
      const filePath = path.join(targetDir, ".okf-kb-gitlab-ci.yml");
      const res = await upsertExactFile(
        filePath,
        buildGitlabDriftTemplate(),
        dryRun,
      );
      ciResults.push({
        ...res,
        provider,
        note: 'Add `include: [{ local: ".okf-kb-gitlab-ci.yml" }]` to .gitlab-ci.yml and configure OKF_SERVER_URL, OKF_API_KEY, OKF_KB_ID CI/CD variables.',
      });
    }
  }

  const hookResults: GitHookResult[] = [];
  if (gitHooks.length > 0) {
    const inGitRepo = await hasGitDirectory(targetDir);
    for (const hook of gitHooks) {
      const hookPath = inGitRepo
        ? path.join(targetDir, ".git", "hooks", hook)
        : path.join(targetDir, ".okf-kb", `${hook}.sh`);
      const res = await upsertExecutableHookFile(
        hookPath,
        buildPrePushHookBody(kbId),
        dryRun,
      );
      hookResults.push({
        ...res,
        hook,
        ...(!inGitRepo
          ? {
              note: "No .git directory found; copy or link this script to .git/hooks/pre-push once initialized.",
            }
          : {}),
      });
    }
  }

  if (parsed.booleans.json) {
    printJson({
      dryRun,
      dir: targetDir,
      ...(kbId ? { kbId } : {}),
      workspaceId,
      targets,
      mcpEnabled: !noMcp,
      ...(!noMcp ? { mcpProfile: profile } : {}),
      files: fileResults,
      mcp: mcpResults.map((item) => ({
        target: item.target,
        displayName: item.displayName,
        format: item.format,
        configPath: item.configPath,
        endpointUrl: item.endpointUrl,
        serverName: item.serverName,
        ...(item.kbId ? { kbId: item.kbId } : {}),
        ...(item.profile ? { profile: item.profile } : {}),
        existed: item.existed,
        changed: item.changed,
        written: item.written,
      })),
      ...(ciResults.length > 0 ? { ci: ciResults } : {}),
      ...(hookResults.length > 0 ? { hooks: hookResults } : {}),
    });
    return;
  }

  const header = dryRun
    ? `[dry-run] OKF-KB harness bootstrap preview (${targetDir})`
    : `OKF-KB harness bootstrap complete (${targetDir})`;

  const lines = [
    header,
    ...(kbId ? [`  KB Scope:    ${kbId}`] : []),
    `  Workspace:   ${workspaceId}`,
    `  Targets:     ${targets.join(", ")}`,
    ...(!noMcp ? [`  MCP Profile: ${profile}`] : []),
    "",
    "Harness files:",
    ...fileResults.map(
      (item) => `  - [${formatFileStatus(item, dryRun)}] ${item.path}`,
    ),
  ];

  if (noMcp) {
    lines.push("", "MCP configs: skipped (--no-mcp)");
  } else {
    lines.push(
      "",
      "MCP configs:",
      ...mcpResults.map(
        (item) =>
          `  - [${formatMcpStatus(item, dryRun)}] ${item.displayName}: ${item.configPath}`,
      ),
    );
  }

  if (ciResults.length > 0) {
    lines.push(
      "",
      "CI/CD drift gate:",
      ...ciResults.flatMap((item) => [
        `  - [${formatFileStatus(item, dryRun)}] (${item.provider}) ${item.path}`,
        ...(item.note ? [`    ${item.note}`] : []),
      ]),
    );
  }

  if (hookResults.length > 0) {
    lines.push(
      "",
      "Git hooks:",
      ...hookResults.flatMap((item) => [
        `  - [${formatFileStatus(item, dryRun)}] (${item.hook}) ${item.path}`,
        ...(item.note ? [`    ${item.note}`] : []),
      ]),
    );
  }

  process.stdout.write(`${lines.join("\n")}\n`);
}
