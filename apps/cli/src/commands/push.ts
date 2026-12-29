import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import * as S from "@okf-kb/shared";
import * as A from "../args.js";
import { createKbClient, K } from "../client.js";
import { COMPILE_MODES, COMPILER_MODES, waitForCompileJob } from "./compile.js";
const PUSH_USAGE = `Usage: okfkb push <fileOrDir> [--kb <kbId>] [--max-size <size>] [--concurrency <n>] [--dry-run] [--no-gitignore] [--compile] [--mode init|update] [--compiler-mode auto|claude-agent-sdk|fallback] [--max-wait <ms>] [--json]
Upload a file or directory of text/code/document files as data sources into a knowledge base.`;
const SKIP_DIRS = new Set(
  ".git node_modules dist build .next .turbo .venv __pycache__ coverage".split(
    " ",
  ),
);
const SKIP_FILES = new Set([".DS_Store", "Thumbs.db", ".gitignore"]);
const parseMime = (spec: string) =>
  Object.fromEntries(
    spec.split(";").flatMap((g) => {
      const [m, es] = g.split("=");
      return es.split(",").map((e) => [e, m]);
    }),
  );
const DOC_MIME = parseMime(
  "application/pdf=.pdf;application/msword=.doc;application/vnd.openxmlformats-officedocument.wordprocessingml.document=.docx;application/vnd.ms-excel=.xls;application/vnd.openxmlformats-officedocument.spreadsheetml.sheet=.xlsx;application/vnd.ms-powerpoint=.ppt;application/vnd.openxmlformats-officedocument.presentationml.presentation=.pptx;application/vnd.oasis.opendocument.text=.odt;application/rtf=.rtf;application/epub+zip=.epub",
);
const TEXT_MIME = parseMime(
  "text/markdown=.md,.mdx,.markdown;text/plain=.txt,.rst,.adoc,.proto,.dockerfile,.env,.ini,.cfg;text/html=.html,.htm;application/xml=.xml;application/json=.json;application/x-ndjson=.jsonl;application/yaml=.yaml,.yml;application/toml=.toml;text/csv=.csv;text/tab-separated-values=.tsv;text/typescript=.ts,.tsx;text/javascript=.js,.jsx,.mjs,.cjs;text/x-python=.py;text/x-go=.go;text/x-rust=.rs;text/x-java=.java;text/x-kotlin=.kt;text/x-ruby=.rb;text/x-php=.php;text/x-c=.c,.h;text/x-c++=.cpp,.hpp;text/x-csharp=.cs;text/x-swift=.swift;application/sql=.sql;text/x-shellscript=.sh,.bash,.zsh;text/css=.css;text/x-scss=.scss;application/graphql=.graphql",
);
type Candidate = {
  abs: string;
  rel: string;
  size: number;
  kind: "text" | "doc";
  mimeType: string;
};
type Rule = {
  baseDir: string;
  neg: boolean;
  dirOnly: boolean;
  anchored: boolean;
  re: RegExp;
};
function parseGitignore(content: string, baseDir: string): Rule[] {
  return content.split(/\r?\n/u).flatMap((raw) => {
    let p = raw.trim();
    if (!p || p.startsWith("#")) return [];
    const neg = p.startsWith("!");
    if (neg) p = p.slice(1);
    const dirOnly = p.endsWith("/");
    if (dirOnly) p = p.slice(0, -1);
    const anchored = p.includes("/");
    if (p.startsWith("/")) p = p.slice(1);
    if (!p) return [];
    const re = new RegExp(
      `^${p
        .replace(/[.+^${}()|[\]\\]/gu, "\\$&")
        .replace(/\*\*\//gu, "\0D")
        .replace(/\*\*/gu, "\0A")
        .replace(/\*/gu, "[^/]*")
        .replace(/\?/gu, "[^/]")
        .replaceAll("\0D", "(?:.*/)?")
        .replaceAll("\0A", ".*")}$`,
      "u",
    );
    return [{ baseDir, neg, dirOnly, anchored, re }];
  });
}
function isIgnored(rel: string, isDir: boolean, rules: readonly Rule[]) {
  let ign = false;
  for (const r of rules) {
    if (
      (r.dirOnly && !isDir) ||
      (r.baseDir && rel !== r.baseDir && !rel.startsWith(`${r.baseDir}/`))
    )
      continue;
    const sub = r.baseDir ? rel.slice(r.baseDir.length + 1) : rel;
    if (r.re.test(r.anchored ? sub : path.posix.basename(sub))) ign = !r.neg;
  }
  return ign;
}
async function classify(
  abs: string,
  rel: string,
  size: number,
  maxB: number,
): Promise<Candidate | null> {
  if (size > maxB) return null;
  const ext = path.extname(abs).toLowerCase();
  const mime = DOC_MIME[ext] ?? TEXT_MIME[ext];
  if (mime)
    return {
      abs,
      rel,
      size,
      kind: DOC_MIME[ext] ? "doc" : "text",
      mimeType: mime,
    };
  return (await readFile(abs)).subarray(0, 8192).includes(0)
    ? null
    : { abs, rel, size, kind: "text", mimeType: "text/plain" };
}
async function collectDir(
  root: string,
  cur: string,
  maxB: number,
  useIgn: boolean,
  inh: readonly Rule[],
  skip: string[],
): Promise<Candidate[]> {
  const relDir = path.relative(root, cur).split(path.sep).join("/");
  const loc = useIgn
    ? await readFile(path.join(cur, ".gitignore"), "utf8").then(
        (c) => parseGitignore(c, relDir),
        () => [],
      )
    : [];
  const rules = loc.length ? [...inh, ...loc] : inh;
  const out: Candidate[] = [];
  for (const e of await readdir(cur, { withFileTypes: true })) {
    const abs = path.join(cur, e.name);
    const rel = path.relative(root, abs).split(path.sep).join("/");
    if (e.isDirectory()) {
      if (
        !SKIP_DIRS.has(e.name) &&
        !e.name.startsWith(".") &&
        !(useIgn && isIgnored(rel, true, rules))
      )
        out.push(...(await collectDir(root, abs, maxB, useIgn, rules, skip)));
    } else if (
      e.isFile() &&
      !SKIP_FILES.has(e.name) &&
      !(useIgn && isIgnored(rel, false, rules))
    ) {
      const c = await classify(abs, rel, (await stat(abs)).size, maxB);
      if (c) out.push(c);
      else skip.push(rel);
    }
  }
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}
export async function pushCommand(argv: readonly string[]): Promise<void> {
  const p = A.parseOrHelp(
    argv,
    "kb:s max-size:s concurrency:s dry-run:b no-gitignore:b compile:b:c mode:s:m compiler-mode:s max-wait:s json:b help:b:h",
    PUSH_USAGE,
  );
  if (!p) return;
  const { strings: s, booleans: b } = p;
  const rawTarget = A.reqPos(
    p.positionals,
    `Missing <fileOrDir> argument.\n\n${PUSH_USAGE}`,
  );
  const mode = A.parseOptEnum(s.mode, COMPILE_MODES, "--mode");
  const compilerMode = A.parseOptEnum(
    s["compiler-mode"],
    COMPILER_MODES,
    "--compiler-mode",
  );
  const maxB = s["max-size"]
    ? A.parseByteSize(s["max-size"], "max-size")
    : 10 * 1024 * 1024;
  const conc = A.parseOptInt(s.concurrency, "concurrency") ?? 4;
  const maxWaitMs = A.parseOptInt(s["max-wait"], "max-wait");
  const tp = path.resolve(rawTarget);
  const st = await stat(tp).catch(() => {
    throw new A.CliError(`Path does not exist: ${rawTarget}`);
  });
  const { client, kbId } = await createKbClient(s.kb);
  const skipped: string[] = [];
  let cands: Candidate[];
  if (st.isFile()) {
    const c = await classify(tp, path.basename(tp), st.size, maxB);
    if (!c)
      throw new A.CliError(
        st.size > maxB
          ? `File exceeds --max-size (${maxB} bytes): ${rawTarget}`
          : `Unsupported binary file for upload: ${rawTarget}`,
      );
    cands = [c];
  } else if (st.isDirectory()) {
    cands = await collectDir(tp, tp, maxB, !b["no-gitignore"], [], skipped);
    if (!cands.length)
      throw new A.CliError(
        `No supported text/code/doc files found in directory: ${rawTarget}`,
      );
  } else throw new A.CliError(`Path must be a file or directory: ${rawTarget}`);
  const skipNote = skipped.length
    ? ` (skipped ${skipped.length} unsupported/oversized file(s))`
    : "";
  if (b["dry-run"]) {
    const files = cands.map(({ rel, kind, mimeType, size }) => ({
      path: rel,
      kind,
      mimeType,
      size,
    }));
    if (b.json)
      return A.printJson({
        dryRun: true,
        kbId,
        wouldPushCount: files.length,
        skippedCount: skipped.length,
        files,
        skipped,
        wouldCompile: Boolean(b.compile),
      });
    cands.forEach((f, i) =>
      A.out(
        `[dry-run ${i + 1}/${cands.length}] ${f.rel} (${f.kind}, ${f.size} bytes)`,
      ),
    );
    return A.out(
      `[dry-run] Would push ${cands.length} source(s) to KB ${kbId}${skipNote}.`,
    );
  }
  let done = 0;
  let next = 0;
  const uploaded = new Array<S.DataSource>(cands.length);
  await Promise.all(
    Array.from({ length: Math.min(conc, cands.length) }, async () => {
      while (next < cands.length) {
        const idx = next++;
        const f = cands[idx];
        let body: unknown;
        if (f.kind === "doc" || f.size > 1536 * 1024) {
          const form = new FormData();
          form.append(
            "file",
            new File(
              [Uint8Array.from(await readFile(f.abs))],
              path.basename(f.rel),
              { type: f.mimeType },
            ),
          );
          form.append("name", f.rel);
          body = form;
        } else
          body = {
            type: "upload",
            name: f.rel,
            filename: path.basename(f.rel),
            uri: `repo://${f.rel}`,
            content: await readFile(f.abs, "utf8"),
            mimeType: f.mimeType,
          };
        const src = await client.u(
          "POST",
          K(kbId, "/sources"),
          "source",
          S.DataSourceSchema,
          body,
        );
        uploaded[idx] = src;
        if (!b.json)
          A.out(`[${++done}/${cands.length}] pushed ${f.rel} (${src.id})`);
      }
    }),
  );
  let job: S.CompileJob | undefined;
  if (b.compile) {
    const queued = await client.compileKb(kbId, { mode, compilerMode });
    if (!b.json) A.out(`\nCompiling KB ${kbId} (job ${queued.id})...`);
    job = await waitForCompileJob(client, queued.id, {
      maxWaitMs,
      quiet: Boolean(b.json),
    });
  }
  return b.json
    ? A.printJson({
        kbId,
        pushedCount: uploaded.length,
        skippedCount: skipped.length,
        sources: uploaded,
        job,
      })
    : A.out(`Pushed ${uploaded.length} source(s) to KB ${kbId}${skipNote}.`);
}
