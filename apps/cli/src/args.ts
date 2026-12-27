import { readFile } from "node:fs/promises";
import path from "node:path";
export class CliError extends Error {
  readonly exitCode: number;
  readonly code?: string;
  readonly requestId?: string;
  readonly traceId?: string;
  readonly status?: number;
  constructor(
    m: string,
    ec = 1,
    d?: {
      code?: string;
      requestId?: string;
      traceId?: string;
      status?: number;
    },
  ) {
    super(m);
    this.name = "CliError";
    this.exitCode = ec;
    Object.assign(this, d);
  }
}
export type ParsedArgs = {
  positionals: string[];
  strings: Record<string, string>;
  multiStrings: Record<string, string[]>;
  booleans: Record<string, boolean>;
};
export const PAGE_OPT_SPEC = "page:s page-size:s sort-order:s json:b help:b:h";
export const KB_OPT_SPEC = "kb:s json:b help:b:h";
export const KB_PAGE_OPT_SPEC = `kb:s ${PAGE_OPT_SPEC}`;
export function parseCliArgs(
  argv: readonly string[],
  spec: string,
): ParsedArgs {
  const sc = new Map<string, [boolean, boolean]>();
  const sh = new Map<string, string>();
  for (const tok of spec.trim().split(/\s+/u)) {
    if (!tok) continue;
    const [n, k = "s", short] = tok.split(":");
    sc.set(n, [k === "b", k === "m"]);
    if (short) sh.set(short, n);
  }
  const a: ParsedArgs = {
    positionals: [],
    strings: {},
    multiStrings: {},
    booleans: {},
  };
  for (let i = 0; i < argv.length; i += 1) {
    const t = argv[i];
    if (t === "--") {
      a.positionals.push(...argv.slice(i + 1));
      break;
    }
    if (t.startsWith("--") || (t.startsWith("-") && t.length === 2)) {
      const lng = t.startsWith("--");
      const eq = lng ? t.indexOf("=") : -1;
      const k = lng
        ? eq === -1
          ? t.slice(2)
          : t.slice(2, eq)
        : sh.get(t.slice(1));
      const sp = k ? sc.get(k) : undefined;
      if (!k || !sp)
        throw new CliError(`Unknown option: ${lng ? `--${k ?? ""}` : t}`);
      const inl = eq === -1 ? undefined : t.slice(eq + 1);
      if (sp[0]) {
        a.booleans[k] =
          inl !== undefined ? inl !== "false" && inl !== "0" : true;
        continue;
      }
      const val = inl ?? argv[i + 1];
      if (val === undefined || (inl === undefined && val.startsWith("--")))
        throw new CliError(`Option ${lng ? `--${k}` : t} requires a value.`);
      if (sp[1]) (a.multiStrings[k] ??= []).push(val);
      else a.strings[k] = val;
      if (inl === undefined) i += 1;
    } else a.positionals.push(t);
  }
  return a;
}
export const out = (t: string) => void process.stdout.write(`${t}\n`);
export const outLines = (...ls: Array<string | false | null | undefined>) =>
  out(ls.filter((x): x is string => typeof x === "string").join("\n"));
export const err = (t: string) => void process.stderr.write(`${t}\n`);
export const printJson = (v: unknown) => out(JSON.stringify(v, null, 2));
export const maskSecret = (s: string) =>
  s.length <= 8 ? "*".repeat(s.length) : `${s.slice(0, 6)}...${s.slice(-4)}`;
export const tryJson = (
  s: string,
): { ok: true; val: unknown } | { ok: false } => {
  try {
    return { ok: true, val: JSON.parse(s) as unknown };
  } catch {
    return { ok: false };
  }
};
export const parseJson = (s: string, msg: string): unknown => {
  const r = tryJson(s);
  if (!r.ok) throw new CliError(msg);
  return r.val;
};
const ANSI_RE = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;]*m`, "gu");
const hex = (s: string) => s.split(",").map((x) => Number.parseInt(x, 16));
const ZW = hex(
  "0,0,300,36f,1ab0,1aff,1dc0,1dff,200b,200d,20d0,20ff,fe00,fe0f,fe20,fe2f,feff,feff",
);
const WIDE = hex(
  "1100,115f,2329,232a,2e80,303e,3040,33ff,3400,4dbf,4e00,a4cf,a960,a97f,ac00,d7a3,f900,faff,fe10,fe19,fe30,fe6b,ff01,ff60,ffe0,ffe6,1f300,1f9ff,20000,3fffd",
);
const inP = (c: number, a: readonly number[]) => {
  for (let i = 0; i < a.length; i += 2)
    if (c >= a[i] && c <= a[i + 1]) return true;
  return false;
};
const dWidth = (t: string) => {
  let w = 0;
  for (const ch of t.replace(ANSI_RE, "")) {
    const c = ch.codePointAt(0);
    if (c !== undefined && !inP(c, ZW)) w += inP(c, WIDE) ? 2 : 1;
  }
  return w;
};
export function formatTable(
  hdrs: string | readonly string[],
  rows: readonly (readonly string[])[],
) {
  const hs = typeof hdrs === "string" ? hdrs.split("|") : hdrs;
  const ws = hs.map((h, i) =>
    Math.max(dWidth(h), ...rows.map((r) => dWidth(r[i] ?? ""))),
  );
  const row = (cs: readonly string[]) =>
    cs
      .map((c, i) => c + " ".repeat(Math.max(0, ws[i] - dWidth(c))))
      .join("  ")
      .trimEnd();
  return [
    row(hs),
    ws.map((w) => "-".repeat(w)).join("  "),
    ...rows.map(row),
  ].join("\n");
}
export function printTable(
  hdrs: string | readonly string[],
  rows: readonly (readonly string[])[],
  empty?: string,
  pg?: { page: number; totalPages: number; total: number },
) {
  out(!rows.length && empty ? empty : formatTable(hdrs, rows));
  if (pg) out(formatPaginationFooter(pg));
}
const UPOW = Object.fromEntries(
  ":0 b:0 k:1 kb:1 kib:1 m:2 mb:2 mib:2 g:3 gb:3 gib:3"
    .split(" ")
    .map((x) => [x.split(":")[0], Number(x.split(":")[1])]),
);
export function parseByteSize(raw: string, flag: string) {
  const m = /^\s*(\d+(?:\.\d+)?)\s*([kmg]?i?b?)?\s*$/iu.exec(raw);
  const exp = m ? UPOW[(m[2] ?? "").toLowerCase()] : undefined;
  if (!m || exp === undefined)
    throw new CliError(
      `Option --${flag} must be a positive byte size (e.g. 5242880, 10MB, 512KB).`,
    );
  const n = Math.floor(Number.parseFloat(m[1]) * 1024 ** exp);
  if (!Number.isFinite(n) || n <= 0)
    throw new CliError(`Option --${flag} must be a positive byte size.`);
  return n;
}
export async function readStdinText() {
  const cs: Buffer[] = [];
  for await (const c of process.stdin)
    cs.push(typeof c === "string" ? Buffer.from(c, "utf8") : Buffer.from(c));
  return Buffer.concat(cs).toString("utf8");
}
export function parsePositiveInt(raw: string, flag: string) {
  const v = Number.parseInt(raw, 10);
  if (!Number.isFinite(v) || v <= 0 || String(v) !== raw.trim())
    throw new CliError(`Option --${flag} must be a positive integer.`);
  return v;
}
export const parseOptInt = (raw: string | undefined, flag: string) =>
  raw !== undefined ? parsePositiveInt(raw, flag) : undefined;
export const parsePagination = (
  s: Record<string, string>,
  defSize?: number,
) => ({
  page: parseOptInt(s.page, "page"),
  pageSize: parseOptInt(s["page-size"], "page-size") ?? defSize,
  sortOrder: parseOptEnum(
    s["sort-order"],
    ["asc", "desc"] as const,
    "--sort-order",
  ),
});
export const formatPaginationFooter = (p: {
  page: number;
  totalPages: number;
  total: number;
}) => `Page ${p.page}/${p.totalPages} (total ${p.total})`;
export const splitCsv = (raw?: string) =>
  raw
    ? raw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
export const trunc = (t: string, max: number) => {
  const n = t.replace(/\s+/gu, " ").trim();
  return !n ? "-" : n.length <= max ? n : `${n.slice(0, max - 3)}...`;
};
export function parseEnum<T extends string>(
  raw: string,
  allowed: readonly T[],
  flag: string,
): T {
  const v = raw.trim().toLowerCase() as T;
  if (allowed.includes(v)) return v;
  throw new CliError(
    `Invalid ${flag} "${raw}". Expected ${allowed.join("|")}.`,
  );
}
export const parseOptEnum = <T extends string>(
  raw: string | undefined,
  allowed: readonly T[],
  flag: string,
) => (raw ? parseEnum(raw, allowed, flag) : undefined);
export function parseOrHelp(
  argv: readonly string[],
  spec: string,
  usage: string,
) {
  const p = parseCliArgs(argv, spec);
  if (p.booleans.help) {
    out(usage);
    return undefined;
  }
  return p;
}
export function reqPos(pos: readonly string[], msg: string) {
  const v = pos[0]?.trim();
  if (!v) throw new CliError(msg);
  return v;
}
export async function readMarkdownInput(p: ParsedArgs, usage: string) {
  const f = p.strings.file?.trim();
  if (f && p.booleans.stdin)
    throw new CliError("Cannot specify both --file and --stdin.");
  if (f) return readFile(path.resolve(f), "utf8");
  if (p.booleans.stdin || !process.stdin.isTTY) return readStdinText();
  throw new CliError(
    `Provide page Markdown via --file <path> or --stdin.\n\n${usage}`,
  );
}
export function resolveKbScope(
  p: ParsedArgs,
  cfg: { workspaceId: string; defaultKbId?: string },
  splitKb = false,
) {
  const ex = [
    ...new Set(
      (p.multiStrings.kb ?? []).flatMap((v) => (splitKb ? splitCsv(v) : [v])),
    ),
  ];
  const ws = p.strings.workspace?.trim();
  const kbs = ex.length ? ex : !ws && cfg.defaultKbId ? [cfg.defaultKbId] : [];
  return {
    workspaceId: ws || cfg.workspaceId,
    kbId: kbs.length === 1 ? kbs[0] : undefined,
    kbIds: kbs.length ? kbs : undefined,
  };
}
export function matchSub<K extends string>(
  argv: readonly string[],
  usage: string,
  label: string,
  specs: Record<K, string>,
) {
  const [sub, ...rest] = argv;
  if (!sub || sub === "--help" || sub === "-h" || sub === "help") {
    out(usage);
    return undefined;
  }
  if (!(sub in specs))
    throw new CliError(`Unknown ${label} subcommand: ${sub}\n\n${usage}`);
  const p = parseOrHelp(rest, specs[sub as K], usage);
  return p
    ? {
        sub: sub as K,
        p,
        s: p.strings,
        b: p.booleans,
        pos: p.positionals,
        ms: p.multiStrings,
      }
    : undefined;
}
export function extractGlobalOptions(argv: readonly string[]) {
  const rest: string[] = [];
  let timeoutMs: number | undefined;
  let noColor = false;
  for (let i = 0; i < argv.length; i += 1) {
    const t = argv[i];
    if (t === "--") {
      rest.push(...argv.slice(i));
      break;
    }
    if (t === "--no-color") noColor = true;
    else if (t === "--timeout") {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--"))
        throw new CliError(
          "Option --timeout requires a value in milliseconds.",
        );
      timeoutMs = parsePositiveInt(v, "timeout");
    } else if (t.startsWith("--timeout="))
      timeoutMs = parsePositiveInt(t.slice(10), "timeout");
    else rest.push(t);
  }
  return { timeoutMs, noColor, rest };
}
