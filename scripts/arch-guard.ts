import path from "node:path";

interface RuleResult {
  name: string;
  errors: string[];
  detail: string;
}

const ROOT = path.resolve(import.meta.dir, "..");

const RADIX_SPECIFIER_RE =
  /(?:from|import|require\s*\()\s*["']((?:@radix-ui|radix-ui)(?:\/[^"']*)?)["']/gu;
const SERVER_IMPORT_RE =
  /(?:from|import|require\s*\()\s*["']([^"']*(?:@okf-kb\/server|apps\/server)[^"']*)["']/gu;
const SQL_TABLE_DDL_RE =
  /\b(CREATE\s+(?:VIRTUAL\s+)?TABLE|DROP\s+TABLE)\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?(?:(?:"?public"?\.)?["`]?([a-zA-Z_][a-zA-Z0-9_]*)["`]?)/giu;
const STRING_LITERAL_RE = /"([^"]+)"|'([^']+)'/gu;
const ENV_LINE_RE = /^\s*(?:#\s*)?(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/u;

const ENV_EXAMPLE_ALLOWLIST = new Set([
  "NODE_ENV",
  "HOST",
  "ALLOW_LOCAL_GIT_PATHS",
  "ALLOWED_LOCAL_GIT_ROOTS",
  "WORKER_HEALTH_PORT",
  "WORKER_POLL_MS",
  "SHUTDOWN_TIMEOUT_MS",
  "CREDENTIAL_ENCRYPTION_KEY",
  "CONNECTOR_PLUGIN_MODULES",
  "BOOTSTRAP_ADMIN_EMAIL",
  "BOOTSTRAP_ADMIN_PASSWORD",
  "OKF_API_URL",
  "AUTH_REGISTRATION_MODE",
  "ALLOW_USER_WORKSPACE_CREATE",
  "SESSION_TTL_SEC",
  "CLI_SESSION_TTL_SEC",
  "COOKIE_SECURE",
  "COOKIE_SAME_SITE",
  "DEV_API_KEY",
]);

function repoPath(relativePath: string): string {
  return path.join(ROOT, relativePath);
}

async function globFiles(pattern: string): Promise<string[]> {
  const files: string[] = [];
  for await (const entry of new Bun.Glob(pattern).scan({ cwd: ROOT })) {
    files.push(entry);
  }
  return files.sort();
}

function stripSqlComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//gu, " ").replace(/--[^\n]*/gu, " ");
}

function extractStringLiterals(source: string): Set<string> {
  const values = new Set<string>();
  for (const match of source.matchAll(STRING_LITERAL_RE)) {
    const value = match[1] ?? match[2];
    if (value) values.add(value);
  }
  return values;
}

function extractEnvSchemaKeys(source: string): Set<string> {
  const schemaMatch = /\bconst\s+EnvSchema\s*=\s*z\s*\.object\s*\(\s*\{/u.exec(
    source,
  );
  if (!schemaMatch) return new Set();

  const startIndex = schemaMatch.index + schemaMatch[0].length - 1;
  let depth = 0;
  let quote: string | null = null;
  let escaped = false;
  let endIndex = -1;

  for (let i = startIndex; i < source.length; i += 1) {
    const ch = source[i]!;
    if (quote) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        endIndex = i;
        break;
      }
    }
  }

  if (endIndex === -1) return new Set();

  const keys = new Set<string>();
  const body = source.slice(startIndex + 1, endIndex);
  let bodyDepth = 0;
  let bodyQuote: string | null = null;
  let bodyEscaped = false;
  let lineStart = true;

  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i]!;
    if (bodyQuote) {
      if (bodyEscaped) {
        bodyEscaped = false;
      } else if (ch === "\\") {
        bodyEscaped = true;
      } else if (ch === bodyQuote) {
        bodyQuote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      bodyQuote = ch;
      lineStart = false;
      continue;
    }
    if (ch === "{") {
      bodyDepth += 1;
      lineStart = false;
      continue;
    }
    if (ch === "}") {
      bodyDepth -= 1;
      lineStart = false;
      continue;
    }
    if (ch === "\n") {
      lineStart = true;
      continue;
    }
    if (bodyDepth === 0 && lineStart) {
      if (ch === " " || ch === "\t" || ch === "\r") continue;
      const keyMatch = /^([A-Z][A-Z0-9_]*)\s*:/u.exec(body.slice(i));
      if (keyMatch?.[1]) {
        keys.add(keyMatch[1]);
      }
      lineStart = false;
    }
  }

  return keys;
}

async function loadWebSourceFiles(): Promise<
  Array<{ path: string; text: string }>
> {
  const paths = await globFiles("apps/web/src/**/*.{ts,tsx}");
  return Promise.all(
    paths.map(async (filePath) => ({
      path: filePath,
      text: await Bun.file(repoPath(filePath)).text(),
    })),
  );
}

async function checkZeroRadix(
  webFiles: ReadonlyArray<{ path: string; text: string }>,
): Promise<RuleResult> {
  const errors: string[] = [];

  for (const file of webFiles) {
    for (const match of file.text.matchAll(RADIX_SPECIFIER_RE)) {
      errors.push(`${file.path}: forbidden Radix import "${match[1]}"`);
    }
  }

  const pkg = (await Bun.file(
    repoPath("apps/web/package.json"),
  ).json()) as Record<string, unknown>;
  const depSections = [
    "dependencies",
    "devDependencies",
    "peerDependencies",
    "optionalDependencies",
  ];
  for (const section of depSections) {
    const deps = pkg[section];
    if (!deps || typeof deps !== "object") continue;
    for (const depName of Object.keys(deps)) {
      if (depName === "radix-ui" || depName.startsWith("@radix-ui/")) {
        errors.push(
          `apps/web/package.json (${section}): forbidden dependency "${depName}"`,
        );
      }
    }
  }

  return {
    name: "zero-radix",
    errors,
    detail: `scanned ${webFiles.length} web files + apps/web/package.json`,
  };
}

async function checkCssLayerOrder(): Promise<RuleResult> {
  const expected = '@import "@ui-sdk/core/layer.css";';
  const content = await Bun.file(repoPath("apps/web/src/styles.css")).text();
  const firstLine = (content.split(/\r?\n/u, 1)[0] ?? "").replace(
    /^\uFEFF/u,
    "",
  );
  const errors =
    firstLine === expected
      ? []
      : [
          `apps/web/src/styles.css:1 must be '${expected}', found '${firstLine}'`,
        ];

  return {
    name: "ui-sdk-css-layer",
    errors,
    detail: "verified line 1 of apps/web/src/styles.css",
  };
}

function checkWebServerBoundary(
  webFiles: ReadonlyArray<{ path: string; text: string }>,
): RuleResult {
  const errors: string[] = [];

  for (const file of webFiles) {
    for (const match of file.text.matchAll(SERVER_IMPORT_RE)) {
      errors.push(`${file.path}: forbidden server import "${match[1]}"`);
    }
  }

  return {
    name: "web-server-boundary",
    errors,
    detail: `scanned ${webFiles.length} web files`,
  };
}

async function collectDialectTables(globPattern: string): Promise<Set<string>> {
  const files = await globFiles(globPattern);
  const tables = new Set<string>();

  for (const filePath of files) {
    const sql = stripSqlComments(await Bun.file(repoPath(filePath)).text());
    for (const match of sql.matchAll(SQL_TABLE_DDL_RE)) {
      const action = (match[1] ?? "").toUpperCase();
      const tableName = (match[2] ?? "").toLowerCase();
      if (!tableName || action.includes("VIRTUAL")) continue;
      if (action.startsWith("CREATE")) {
        tables.add(tableName);
      } else if (action.startsWith("DROP")) {
        tables.delete(tableName);
      }
    }
  }

  return tables;
}

async function checkMigrationTableParity(): Promise<RuleResult> {
  const [sqliteTables, postgresTables] = await Promise.all([
    collectDialectTables("apps/server/migrations/sqlite/*.sql"),
    collectDialectTables("apps/server/migrations/postgres/*.sql"),
  ]);

  const errors: string[] = [];
  if (sqliteTables.size === 0) {
    errors.push("no relational tables parsed from sqlite migrations");
  }
  if (postgresTables.size === 0) {
    errors.push("no relational tables parsed from postgres migrations");
  }

  const onlyInSqlite = [...sqliteTables]
    .filter((table) => !postgresTables.has(table))
    .sort();
  const onlyInPostgres = [...postgresTables]
    .filter((table) => !sqliteTables.has(table))
    .sort();

  if (onlyInSqlite.length > 0) {
    errors.push(`tables only in sqlite: ${onlyInSqlite.join(", ")}`);
  }
  if (onlyInPostgres.length > 0) {
    errors.push(`tables only in postgres: ${onlyInPostgres.join(", ")}`);
  }

  return {
    name: "migration-table-parity",
    errors,
    detail: `${sqliteTables.size} sqlite tables == ${postgresTables.size} postgres tables`,
  };
}

async function checkOkfLintCodeParity(): Promise<RuleResult> {
  const [proposalSrc, linterSrc] = await Promise.all([
    Bun.file(repoPath("packages/shared/src/proposal.ts")).text(),
    Bun.file(repoPath("packages/okf-core/src/linter.ts")).text(),
  ]);

  const sharedMatch =
    /export\s+const\s+OKF_LINT_WARNING_CODES\s*=\s*\[([\s\S]*?)\]\s*as\s+const/u.exec(
      proposalSrc,
    );
  const coreMatch =
    /export\s+type\s+OkfLintWarningCode\s*=\s*([\s\S]*?);/u.exec(linterSrc);

  const sharedCodes = sharedMatch
    ? extractStringLiterals(sharedMatch[1] ?? "")
    : new Set<string>();
  const coreCodes = coreMatch
    ? extractStringLiterals(coreMatch[1] ?? "")
    : new Set<string>();

  const errors: string[] = [];
  if (sharedCodes.size === 0) {
    errors.push(
      "failed to parse OKF_LINT_WARNING_CODES from packages/shared/src/proposal.ts",
    );
  }
  if (coreCodes.size === 0) {
    errors.push(
      "failed to parse OkfLintWarningCode from packages/okf-core/src/linter.ts",
    );
  }

  const onlyInShared = [...sharedCodes]
    .filter((code) => !coreCodes.has(code))
    .sort();
  const onlyInCore = [...coreCodes]
    .filter((code) => !sharedCodes.has(code))
    .sort();

  if (onlyInShared.length > 0) {
    errors.push(
      `codes only in packages/shared/src/proposal.ts: ${onlyInShared.join(", ")}`,
    );
  }
  if (onlyInCore.length > 0) {
    errors.push(
      `codes only in packages/okf-core/src/linter.ts: ${onlyInCore.join(", ")}`,
    );
  }

  return {
    name: "okf-lint-code-parity",
    errors,
    detail: `${sharedCodes.size} shared codes == ${coreCodes.size} core codes`,
  };
}

async function checkEnvExampleParity(): Promise<RuleResult> {
  const [configSrc, envExampleSrc] = await Promise.all([
    Bun.file(repoPath("apps/server/src/config.ts")).text(),
    Bun.file(repoPath(".env.example")).text(),
  ]);

  const schemaKeys = extractEnvSchemaKeys(configSrc);
  const exampleKeys = new Set<string>();
  for (const line of envExampleSrc.split(/\r?\n/u)) {
    const match = ENV_LINE_RE.exec(line);
    if (match?.[1]) {
      exampleKeys.add(match[1]);
    }
  }

  const errors: string[] = [];
  if (schemaKeys.size === 0) {
    errors.push(
      "failed to parse EnvSchema keys from apps/server/src/config.ts",
    );
  }
  if (exampleKeys.size === 0) {
    errors.push("failed to parse env keys from .env.example");
  }

  const missing = [...schemaKeys]
    .filter((key) => !exampleKeys.has(key) && !ENV_EXAMPLE_ALLOWLIST.has(key))
    .sort();

  if (missing.length > 0) {
    errors.push(
      `EnvSchema keys missing from .env.example: ${missing.join(", ")}`,
    );
  }

  return {
    name: "env-example-parity",
    errors,
    detail: `${schemaKeys.size} schema keys checked against ${exampleKeys.size} .env.example keys`,
  };
}

const startedAt = performance.now();
const webFiles = await loadWebSourceFiles();
const results = await Promise.all([
  checkZeroRadix(webFiles),
  checkCssLayerOrder(),
  Promise.resolve(checkWebServerBoundary(webFiles)),
  checkMigrationTableParity(),
  checkOkfLintCodeParity(),
  checkEnvExampleParity(),
]);

const elapsedMs = Math.round(performance.now() - startedAt);
const failures = results.filter((result) => result.errors.length > 0);

for (const result of results) {
  if (result.errors.length === 0) {
    console.log(`[PASS] ${result.name} (${result.detail})`);
  } else {
    console.error(`[FAIL] ${result.name}`);
    for (const error of result.errors) {
      console.error(`  - ${error}`);
    }
  }
}

if (failures.length > 0) {
  console.error(
    `arch-guard failed: ${failures.length}/${results.length} rules failed (${elapsedMs}ms)`,
  );
  process.exit(1);
}

console.log(
  `arch-guard passed: ${results.length}/${results.length} rules passed (${elapsedMs}ms)`,
);
