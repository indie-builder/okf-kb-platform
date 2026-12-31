import type * as S from "@okf-kb/shared";

const RANGE_RE = /#L([1-9]\d*)(?:-L([1-9]\d*))?$/u;
const GEN = new Set(
  "src apps packages lib dist index ts tsx js jsx mjs cjs md json yaml yml py go rs".split(
    " ",
  ),
);

export interface ParsedDiffFile {
  path: string;
  deleted: boolean;
  hunks: Array<{ start: number; end: number }>;
}

export function normalizeRepoFilePath(raw: string): string {
  const s = raw
    .trim()
    .replace(/^"|"$/gu, "")
    .replace(/^[a-z][a-z0-9+.-]*:\/\//iu, "");
  const p = s
    .split(/[?#]/u, 1)[0]!
    .replaceAll("\\", "/")
    .replace(/^\/+|^\.\//u, "");
  return p === "dev/null" ? "" : p;
}

export const extractPathFromResource = (r: string) =>
  normalizeRepoFilePath(r).toLowerCase();

export function pathsMatch(res: string, target: string) {
  if (!res || !target) return false;
  const t = target.toLowerCase();
  return (
    res === t ||
    res.endsWith(`/${t}`) ||
    (res.includes("/") && t.endsWith(`/${res}`))
  );
}

export function mergeDiffFiles(
  gitDiff?: string,
  changed?: readonly S.CheckDiffChangedFile[],
): ParsedDiffFile[] {
  const map = new Map<string, ParsedDiffFile>();
  const add = (
    raw: string,
    del: boolean,
    h: Array<{ start: number; end: number }> = [],
  ) => {
    const p = normalizeRepoFilePath(raw);
    if (!p) return;
    const k = p.toLowerCase();
    const c = map.get(k);
    if (!c) return void map.set(k, { path: p, deleted: del, hunks: [...h] });
    c.deleted ||= del;
    c.hunks.push(...h);
  };
  if (gitDiff) {
    let [oldP, newP, del] = [
      null as string | null,
      null as string | null,
      false,
    ];
    let hunks: Array<{ start: number; end: number }> = [];
    const flush = () => {
      if (oldP) add(oldP, del, hunks);
      if (newP && newP.toLowerCase() !== oldP?.toLowerCase())
        add(newP, false, hunks);
      oldP = newP = null;
      del = false;
      hunks = [];
    };
    for (const line of gitDiff.split(/\r?\n/u)) {
      const ln = /^(?:diff --git|---|\+\+\+) "/u.test(line)
        ? line.replace(/(?:\\[23][0-7]{2})+/gu, (digits) =>
            Buffer.from(
              digits
                .split("\\")
                .slice(1)
                .map((octal) => Number.parseInt(octal, 8)),
            ).toString("utf8"),
          )
        : line;
      const mg = /^diff --git "?a\/(.+?)"? "?b\/(.+?)"?$/u.exec(ln);
      if (mg) {
        flush();
        [oldP, newP] = [mg[1] ?? null, mg[2] ?? null];
      } else if (ln.startsWith("deleted file mode")) del = true;
      else if (ln.startsWith("--- ")) {
        const m = /^--- (?:"?a\/)?([^"\t]+)"?/u.exec(ln)?.[1];
        if (m && m !== "/dev/null") {
          if (!oldP && !newP) flush();
          oldP = m;
        }
      } else if (ln.startsWith("+++ ")) {
        const m = /^\+\+\+ (?:"?b\/)?([^"\t]+)"?/u.exec(ln)?.[1];
        if (m === "/dev/null") del = true;
        else if (m) newP = m;
      } else if (ln.startsWith("@@ ")) {
        const mh = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u.exec(ln);
        if (mh) {
          const [os, ol] = [
            Number(mh[1]),
            mh[2] !== undefined ? Number(mh[2]) : 1,
          ];
          const start = Math.max(1, os);
          hunks.push({ start, end: ol > 0 ? os + ol - 1 : start });
        }
      }
    }
    flush();
  }
  for (const f of changed ?? []) add(f.path, Boolean(f.deleted), f.hunks ?? []);
  return Array.from(map.values());
}

export function extractNormalizedContextPaths(
  files?: readonly string[],
  gitDiff?: string,
) {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [
    ...(files ?? []),
    ...mergeDiffFiles(gitDiff).map((f) => f.path),
  ]) {
    const p = normalizeRepoFilePath(raw);
    const k = p.toLowerCase();
    if (p && !seen.has(k)) {
      seen.add(k);
      out.push(p);
    }
  }
  return out;
}

export function deriveContextQuery(paths: readonly string[], gitDiff?: string) {
  const terms: string[] = [];
  const seen = new Set<string>();
  const add = (tok: string) => {
    const c = tok.trim().toLowerCase();
    if (c.length < 2 || GEN.has(c) || seen.has(c)) return;
    seen.add(c);
    terms.push(c);
  };
  for (const p of paths) {
    for (const part of p
      .replace(/([\p{Ll}\d])([\p{Lu}])/gu, "$1 $2")
      .split(/[/._-]+|\s+/u)) {
      add(part);
      if (terms.length >= 16) return terms.join(" ");
    }
  }
  const declRe =
    /\b(?:function|class|interface|type|const|export|def|async)\s+([A-Za-z_][A-Za-z0-9_]{2,})/u;
  for (const ln of gitDiff?.split(/\r?\n/u) ?? []) {
    if (terms.length >= 16) break;
    const hunk = /^@@[^@]+@@\s*(.+)$/u.exec(ln)?.[1];
    if (hunk) {
      for (const m of hunk.matchAll(/[A-Za-z_][A-Za-z0-9_]{2,}/gu)) {
        add(m[0]);
        if (terms.length >= 16) break;
      }
    } else if (ln.startsWith("+") && !ln.startsWith("+++")) {
      const id = declRe.exec(ln)?.[1];
      if (id) add(id);
    }
  }
  return terms.join(" ");
}

const splitLines = (t: string) => {
  if (!t) return [];
  const ls = t.replaceAll("\r\n", "\n").split("\n");
  if (ls.at(-1) === "") ls.pop();
  return ls;
};

export function buildUnifiedDiff(
  fp: string,
  before: string | null,
  after: string,
) {
  if (before === null) {
    const ls = splitLines(after);
    return [
      "--- /dev/null",
      `+++ b/${fp}`,
      `@@ -0,0 +1,${ls.length} @@`,
      ...ls.map((l) => `+${l}`),
    ].join("\n");
  }
  if (before === after) return "";
  const [a, b] = [splitLines(before), splitLines(after)];
  const ops: Array<{ t: " " | "-" | "+"; l: string; o: number; n: number }> =
    [];
  if (a.length * b.length <= 2_000_000) {
    const [n, m, w] = [a.length, b.length, b.length + 1];
    const dp = new Int32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        dp[i * w + j] =
          a[i] === b[j]
            ? dp[(i + 1) * w + j + 1]! + 1
            : Math.max(dp[(i + 1) * w + j]!, dp[i * w + j + 1]!);
      }
    }
    let [i, j] = [0, 0];
    while (i < n || j < m) {
      if (i < n && j < m && a[i] === b[j])
        ops.push({ t: " ", l: a[i++]!, o: i, n: ++j });
      else if (j >= m || (i < n && dp[(i + 1) * w + j]! >= dp[i * w + j + 1]!))
        ops.push({ t: "-", l: a[i++]!, o: i, n: j + 1 });
      else ops.push({ t: "+", l: b[j++]!, o: i + 1, n: j });
    }
  } else {
    a.forEach((l, i) => ops.push({ t: "-", l, o: i + 1, n: 1 }));
    b.forEach((l, j) => ops.push({ t: "+", l, o: a.length + 1, n: j + 1 }));
  }
  const hunks: Array<{ s: number; e: number }> = [];
  ops.forEach((op, idx) => {
    if (op.t === " ") return;
    const [s, e] = [Math.max(0, idx - 3), Math.min(ops.length - 1, idx + 3)];
    const prev = hunks.at(-1);
    if (prev && s <= prev.e + 1) prev.e = Math.max(prev.e, e);
    else hunks.push({ s, e });
  });
  if (!hunks.length) return "";
  const out = [`--- a/${fp}`, `+++ b/${fp}`];
  for (const h of hunks) {
    const sl = ops.slice(h.s, h.e + 1);
    const [oc, nc, f] = [
      sl.filter((o) => o.t !== "+").length,
      sl.filter((o) => o.t !== "-").length,
      sl[0]!,
    ];
    const [os, ns] = [
      oc ? f.o : Math.max(0, f.o - 1),
      nc ? f.n : Math.max(0, f.n - 1),
    ];
    out.push(
      `@@ -${os},${oc} +${ns},${nc} @@`,
      ...sl.map((o) => `${o.t}${o.l}`),
    );
  }
  return out.join("\n");
}

export function parseEvidenceFileAndRange(uri: string) {
  const t = uri.trim();
  const sc = /^([a-z][a-z0-9+.-]*):\/\//iu.exec(t)?.[1]?.toLowerCase();
  if (!t || (sc && !["repo", "file", "github", "gitlab"].includes(sc)))
    return null;
  const m = RANGE_RE.exec(t);
  const p = normalizeRepoFilePath(t).toLowerCase();
  return p
    ? {
        path: p,
        range: m ? { start: Number(m[1]), end: Number(m[2] ?? m[1]) } : null,
      }
    : null;
}

export function buildDriftRepairPrompt(
  kb: S.KnowledgeBase,
  files: readonly string[],
  pages: readonly S.DiffAffectedPage[],
) {
  const body = pages.flatMap((p) => [
    `- ${p.path} ("${p.title}", status=${p.status}, verified=${p.verifiedCount})`,
    ...p.affectedClaims.map(
      (c) =>
        `  - [${c.reason}] claim ${c.claimId} (${c.evidenceUri}): ${c.statement}`,
    ),
    ...(p.matchedSources.length
      ? [`  - matched sources: ${p.matchedSources.join(", ")}`]
      : []),
  ]);
  return [
    `Knowledge Base Drift Detected in "${kb.name}" (kbId: ${kb.id}).`,
    `Changed files checked (${files.length}): ${files.join(", ")}`,
    `Affected pages: ${pages.length}`,
    "",
    "Affected pages and drifted claims:",
    ...body,
    "",
    "Required repair steps:",
    `1. For each affected page above, call \`kb_inspect_page_claims\` with \`{ "kbId": "${kb.id}", "page": "<path>" }\` and read the current page content.`,
    "2. Verify how the code changes affect each drifted claim and update the OKF page Markdown so every claim accurately reflects the updated code and line ranges.",
    `3. Submit each updated page via \`kb_propose_page\` with \`{ "kbId": "${kb.id}", "path": "<path>", "markdown": "<updated markdown>", "summary": "<concise summary>", "claimOps": [...] }\` so reviewers can approve and merge the update cleanly.`,
  ].join("\n");
}
