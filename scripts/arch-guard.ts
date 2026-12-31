import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "..");
const RADIX_RE =
  /(?:from|import|require\s*\()\s*["']((?:@radix-ui|radix-ui)(?:\/[^"']*)?)["']/gu;
const SERVER_RE =
  /(?:from|import|require\s*\()\s*["']([^"']*(?:@okf-kb\/server|apps\/server)[^"']*)["']/gu;
const SQL_DDL_RE =
  /\b(CREATE\s+TABLE|DROP\s+TABLE)\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?(?:(?:"?public"?\.)?["`]?([a-zA-Z_][a-zA-Z0-9_]*)["`]?)/giu;
const STR_RE = /"([^"]+)"|'([^']+)'/gu;
const ENV_RE = /^\s*(?:#\s*)?(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/u;
const ENV_ALLOW = new Set(
  "NODE_ENV HOST ALLOW_LOCAL_GIT_PATHS ALLOWED_LOCAL_GIT_ROOTS WORKER_HEALTH_PORT WORKER_POLL_MS SHUTDOWN_TIMEOUT_MS CREDENTIAL_ENCRYPTION_KEY CONNECTOR_PLUGIN_MODULES BOOTSTRAP_ADMIN_EMAIL BOOTSTRAP_ADMIN_PASSWORD OKF_API_URL AUTH_REGISTRATION_MODE ALLOW_USER_WORKSPACE_CREATE SESSION_TTL_SEC CLI_SESSION_TTL_SEC COOKIE_SECURE COOKIE_SAME_SITE DEV_API_KEY".split(
    " ",
  ),
);

const read = (rel: string) => Bun.file(path.join(ROOT, rel)).text();

async function glob(pat: string): Promise<string[]> {
  const out: string[] = [];
  for await (const e of new Bun.Glob(pat).scan({ cwd: ROOT })) out.push(e);
  return out.sort();
}

function parity(
  name: string,
  a: Set<string>,
  b: Set<string>,
  la: string,
  lb: string,
  noun: string,
) {
  const dA = [...a].filter((x) => !b.has(x)).sort();
  const dB = [...b].filter((x) => !a.has(x)).sort();
  return {
    name,
    detail: `${a.size} ${la} ${noun} == ${b.size} ${lb} ${noun}`,
    errors: [
      ...(!a.size ? [`no ${noun} parsed from ${la}`] : []),
      ...(!b.size ? [`no ${noun} parsed from ${lb}`] : []),
      ...(dA.length ? [`${noun} only in ${la}: ${dA.join(", ")}`] : []),
      ...(dB.length ? [`${noun} only in ${lb}: ${dB.join(", ")}`] : []),
    ],
  };
}

function envKeys(src: string): Set<string> {
  const m = /\bconst\s+EnvSchema\s*=\s*z\s*\.object\s*\(\s*\{/u.exec(src);
  const keys = new Set<string>();
  if (!m) return keys;
  let depth = 0,
    q = "",
    esc = false,
    bol = false;
  for (let i = m.index + m[0].length - 1; i < src.length; i += 1) {
    const c = src[i]!;
    if (q) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === q) q = "";
    } else if (c === '"' || c === "'" || c === "`") [q, bol] = [c, false];
    else if (c === "{") [depth, bol] = [depth + 1, false];
    else if (c === "}") {
      [depth, bol] = [depth - 1, false];
      if (!depth) break;
    } else if (c === "\n") bol = true;
    else if (depth === 1 && bol && !/\s/u.test(c)) {
      const k = /^([A-Z][A-Z0-9_]*)\s*:/u.exec(src.slice(i))?.[1];
      if (k) keys.add(k);
      bol = false;
    }
  }
  return keys;
}

async function tables(pat: string): Promise<Set<string>> {
  const set = new Set<string>();
  for (const fp of await glob(pat)) {
    const sql = (await read(fp))
      .replace(/\/\*[\s\S]*?\*\//gu, " ")
      .replace(/--[^\n]*/gu, " ");
    for (const m of sql.matchAll(SQL_DDL_RE)) {
      const act = (m[1] ?? "").toUpperCase();
      const tbl = (m[2] ?? "").toLowerCase();
      if (!tbl) continue;
      if (act.startsWith("CREATE")) set.add(tbl);
      else if (act.startsWith("DROP")) set.delete(tbl);
    }
  }
  return set;
}

const t0 = performance.now();
const web = await Promise.all(
  (await glob("apps/web/src/**/*.{ts,tsx}")).map(async (p) => ({
    path: p,
    text: await read(p),
  })),
);
const scan = (re: RegExp, label: string) =>
  web.flatMap((f) =>
    [...f.text.matchAll(re)].map(
      (m) => `${f.path}: forbidden ${label} "${m[1]}"`,
    ),
  );
const strs = (s: string) =>
  new Set(
    [...s.matchAll(STR_RE)].map((m) => m[1] ?? m[2] ?? "").filter(Boolean),
  );

const [pkg, css, schema, pg, pSrc, lSrc, cfg, ex] = await Promise.all([
  Bun.file(path.join(ROOT, "apps/web/package.json")).json() as Promise<
    Record<string, unknown>
  >,
  read("apps/web/src/styles.css"),
  read("apps/server/src/db/schema/postgres.ts"),
  tables("apps/server/migrations/postgres/*.sql"),
  read("packages/shared/src/proposal.ts"),
  read("packages/okf-core/src/linter.ts"),
  read("apps/server/src/config.ts"),
  read(".env.example"),
]);

const radixErrs = scan(RADIX_RE, "Radix import");
for (const sec of "dependencies devDependencies peerDependencies optionalDependencies".split(
  " ",
)) {
  const deps = pkg[sec];
  if (deps && typeof deps === "object")
    for (const d of Object.keys(deps))
      if (d === "radix-ui" || d.startsWith("@radix-ui/"))
        radixErrs.push(
          `apps/web/package.json (${sec}): forbidden dependency "${d}"`,
        );
}

const cssExp = '@import "@ui-sdk/core/layer.css";';
const cssL1 = (css.split(/\r?\n/u, 1)[0] ?? "").replace(/^\uFEFF/u, "");
const sh = strs(
  /export\s+const\s+OKF_LINT_WARNING_CODES\s*=\s*\[([\s\S]*?)\]\s*as\s+const/u.exec(
    pSrc,
  )?.[1] ?? "",
);
const co = strs(
  /export\s+type\s+OkfLintWarningCode\s*=\s*([\s\S]*?);/u.exec(lSrc)?.[1] ?? "",
);
const sk = envKeys(cfg);
const ek = new Set(
  ex
    .split(/\r?\n/u)
    .map((l) => ENV_RE.exec(l)?.[1])
    .filter((k): k is string => Boolean(k)),
);
const miss = [...sk].filter((k) => !ek.has(k) && !ENV_ALLOW.has(k)).sort();

const results = [
  {
    name: "zero-radix",
    detail: `scanned ${web.length} web files + apps/web/package.json`,
    errors: radixErrs,
  },
  {
    name: "ui-sdk-css-layer",
    detail: "verified line 1 of apps/web/src/styles.css",
    errors:
      cssL1 === cssExp
        ? []
        : [`apps/web/src/styles.css:1 must be '${cssExp}', found '${cssL1}'`],
  },
  {
    name: "web-server-boundary",
    detail: `scanned ${web.length} web files`,
    errors: scan(SERVER_RE, "server import"),
  },
  parity(
    "migration-table-parity",
    new Set([...schema.matchAll(/pgTable\(\s*"(\w+)"/gu)].map((m) => m[1]!)),
    pg,
    "postgres schema",
    "postgres migrations",
    "tables",
  ),
  parity(
    "okf-lint-code-parity",
    sh,
    co,
    "packages/shared/src/proposal.ts",
    "packages/okf-core/src/linter.ts",
    "codes",
  ),
  {
    name: "env-example-parity",
    detail: `${sk.size} schema keys checked against ${ek.size} .env.example keys`,
    errors: [
      ...(!sk.size
        ? ["failed to parse EnvSchema keys from apps/server/src/config.ts"]
        : []),
      ...(!ek.size ? ["failed to parse env keys from .env.example"] : []),
      ...(miss.length
        ? [`EnvSchema keys missing from .env.example: ${miss.join(", ")}`]
        : []),
    ],
  },
];

const ms = Math.round(performance.now() - t0);
for (const r of results) {
  if (!r.errors.length) console.log(`[PASS] ${r.name} (${r.detail})`);
  else {
    console.error(`[FAIL] ${r.name}`);
    for (const e of r.errors) console.error(`  - ${e}`);
  }
}
const failed = results.filter((r) => r.errors.length > 0).length;
if (failed) {
  console.error(
    `arch-guard failed: ${failed}/${results.length} rules failed (${ms}ms)`,
  );
  process.exit(1);
}
console.log(
  `arch-guard passed: ${results.length}/${results.length} rules passed (${ms}ms)`,
);
