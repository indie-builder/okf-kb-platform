import path from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import * as U from "./_shared.js";
import type * as T from "./types.js";
export { normPath as normalizeWikiPagePath } from "./_shared.js";
export const WIKI_PLANNER_ALLOWED_TOOLS = [
  "mcp__okf-wiki-planner__list_sources",
  "mcp__okf-wiki-planner__read_source",
  "mcp__okf-wiki-planner__list_repo_files",
  "mcp__okf-wiki-planner__read_repo_file",
  "mcp__okf-wiki-planner__list_existing_pages",
  "mcp__okf-wiki-planner__read_page",
  "mcp__okf-wiki-planner__submit_plan",
] as const;
export const WIKI_WORKER_ALLOWED_TOOLS = [
  "mcp__okf-wiki-worker__read_source",
  "mcp__okf-wiki-worker__list_repo_files",
  "mcp__okf-wiki-worker__read_repo_file",
  "mcp__okf-wiki-worker__read_page",
  "mcp__okf-wiki-worker__write_page",
  "mcp__okf-wiki-worker__inspect_claims",
  "mcp__okf-wiki-worker__submit_page",
] as const;
const LINE_S = { startLine: U.iMin(1), endLine: U.iMin(1) };
const repoFn =
  <A, R>(fn: ((a: A) => Promise<R>) | undefined, w: string) =>
  async (a: A) =>
    fn
      ? U.ok(await fn(a))
      : U.err(
          "repo_tools_unavailable",
          `Repository file ${w} is not available for this knowledge base.`,
        );
function sharedTools(ports: T.WikiCompilerPorts, rpDesc: string) {
  return [
    U.rro(
      "read_source",
      "Read content or a line/page range from an ingested source or repo file.",
      {
        sourceId: U.s1,
        ...LINE_S,
        startChar: U.iMin(0),
        endChar: U.iMin(0),
        page: U.iMin(1),
      },
      async ({ sourceId, ...rest }) => {
        const r = U.def(rest) as T.SourceReadRange;
        const eff = Object.keys(r).length ? r : undefined;
        const content = await ports.readSource(sourceId, eff);
        return U.ok({
          sourceId,
          range: eff ?? null,
          charCount: content.length,
          content,
        });
      },
    ),
    U.rro(
      "list_repo_files",
      "List files in ingested Git repositories with optional filters.",
      { sourceId: U.s1o, dir: U.s1o, pattern: U.s1o, limit: U.iMin(1, 500) },
      repoFn(ports.listRepoFiles, "listing"),
    ),
    U.rro(
      "read_repo_file",
      "Read a file or line range from an ingested Git repository.",
      { sourceId: U.s1o, path: U.s1, ...LINE_S },
      repoFn(ports.readRepoFile, "reading"),
    ),
    U.rro("read_page", rpDesc, { path: U.s1 }, async (a) => {
      const p = U.normPath(a.path);
      const markdown = await ports.readPage(p);
      return U.ok({ path: p, exists: markdown !== null, markdown });
    }),
  ] as const;
}
export function createWikiPlannerMcpServer(
  ports: T.WikiCompilerPorts,
  hooks?: T.WikiPlannerMcpServerHooks,
): U.McpCfg {
  const [rs, lrf, rrf, rp] = sharedTools(
    ports,
    "Read an existing OKF page (read-only).",
  );
  const lt = <X>(n: string, d: string, k: string, fn: () => Promise<X[]>) =>
    U.rro(n, d, {}, async () => {
      const xs = await fn();
      return U.ok({ total: xs.length, [k]: xs });
    });
  return U.mkServer("okf-wiki-planner", [
    lt(
      "list_sources",
      "List all ingested sources available for compilation.",
      "sources",
      () => ports.listSources(),
    ),
    rs,
    lrf,
    rrf,
    lt(
      "list_existing_pages",
      "List existing OKF Markdown page paths.",
      "pages",
      () => ports.listExistingPages(),
    ),
    rp,
    U.reg(
      "submit_plan",
      "Submit the ordered compilation plan of OKF Markdown pages.",
      {
        summary: U.so,
        pages: z
          .array(
            z.object({
              path: U.s1,
              title: U.s1,
              type: U.s1o,
              purpose: U.s1,
              seedSourceIds: U.s1a,
              relatedPages: U.s1a,
              instructions: U.s1a,
            }),
          )
          .min(1),
      },
      async (a) => {
        const seen = new Set<string>();
        const pages: T.PlannedPage[] = [];
        for (const p of a.pages) {
          const norm = U.normPath(p.path);
          if (!norm.endsWith(".md"))
            return U.err(
              "invalid_page_path",
              `Planned page path must end with .md: ${p.path}`,
            );
          if (seen.has(norm)) continue;
          seen.add(norm);
          pages.push({
            ...p,
            path: norm,
            title: p.title.trim(),
            type: p.type?.trim(),
            purpose: p.purpose.trim(),
            relatedPages: p.relatedPages?.map(U.normPath),
          });
        }
        const plan: T.WikiPlan = { summary: a.summary?.trim(), pages };
        const res = await ports.submitPlan(plan);
        hooks?.onPlanSubmitted?.(plan, res);
        return U.ok({
          accepted: res.accepted,
          pages: pages.map((p) => p.path),
        });
      },
    ),
  ]);
}
export function createWikiPageWorkerMcpServer(
  ports: T.WikiCompilerPorts,
  assignedPath: string,
  hooks?: T.WikiPageWorkerMcpServerHooks,
): U.McpCfg {
  const asg = U.normPath(assignedPath);
  const sb = (v: string, r: string) =>
    U.err(
      "sandbox_violation",
      `Page worker may only ${v} assigned path "${asg}", got "${r}"`,
      { assignedPath: asg, requestedPath: r },
    );
  return U.mkServer("okf-wiki-worker", [
    ...sharedTools(ports, "Read any existing wiki page for context."),
    U.reg(
      "write_page",
      `Write OKF v0.3 Markdown strictly to assigned path (${asg}).`,
      { path: U.s1, markdown: U.s1 },
      async (a) => {
        const req = U.normPath(a.path);
        if (req !== asg) return sb("write to", req);
        await ports.writePage(asg, a.markdown);
        hooks?.onPageWritten?.(asg, a.markdown);
        const lw = ports.lintPage
          ? await ports.lintPage(asg, a.markdown)
          : undefined;
        const extra = lw
          ? {
              ...(lw.length && { lintWarnings: lw }),
              needsRepair: lw.length > 0,
            }
          : {};
        return U.ok({
          written: true,
          path: asg,
          bytes: Buffer.byteLength(a.markdown, "utf8"),
          ...extra,
        });
      },
    ),
    U.rro(
      "inspect_claims",
      "Inspect existing grounded claims for a page (defaults to assigned page).",
      { pagePath: U.s1o },
      async (a) => {
        const target = a.pagePath ? U.normPath(a.pagePath) : asg;
        const claims = await ports.inspectClaims(target);
        return U.ok({ pagePath: target, total: claims.length, claims });
      },
    ),
    U.reg(
      "submit_page",
      `Submit completed work and grounded claims for assigned page (${asg}).`,
      {
        path: U.s1o,
        summary: U.so,
        confirmedClaimIds: U.s1a,
        retractedClaimIds: U.s1a,
        claims: z
          .array(
            z.object({
              id: U.s1o,
              statement: U.s1,
              evidence: z
                .array(z.object({ resource: U.s1, excerpt: U.so }))
                .min(1),
            }),
          )
          .optional(),
      },
      async (a) => {
        if (a.path) {
          const req = U.normPath(a.path);
          if (req !== asg) return sb("submit", req);
        }
        const payload: T.SubmitPageInput = {
          ...a,
          path: asg,
          summary: a.summary?.trim(),
        };
        const res = await ports.submitPage(payload);
        hooks?.onPageSubmitted?.(payload, res);
        return U.ok({ path: asg, ...res });
      },
    ),
  ]);
}
const abortErr = () => new Error("Compilation aborted");
const mkOut = (
  p: T.PlannedPage,
  c: number,
  error?: string,
): T.CompiledPageOutcome => ({
  path: p.path,
  title: p.title,
  status: error ? "failed" : "completed",
  claimsSubmitted: c,
  ...(error && { error }),
});
async function runConc<X, R>(
  xs: readonly X[],
  c: number,
  fn: (x: X, i: number) => Promise<R>,
) {
  const out = new Array<R>(xs.length);
  let i = 0;
  const w = async () => {
    while (i < xs.length) {
      const k = i++;
      out[k] = await fn(xs[k]!, k);
    }
  };
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(c, xs.length || 1)) }, w),
  );
  return out;
}
const matchSrc = (id: string, set: ReadonlySet<string>) => {
  const p = id.split("::", 1)[0]!;
  return set.has(id) || (Boolean(p) && set.has(p));
};
const normPlan = (p: T.WikiPlan): T.WikiPlan => ({
  summary: p.summary,
  pages: p.pages.map((x) => ({
    ...x,
    path: U.normPath(x.path),
    relatedPages: x.relatedPages?.map(U.normPath),
  })),
});
function mkGate(m: number) {
  const max = Math.max(1, m);
  let [cur, act, okN] = [max, 0, 0];
  const q: Array<() => void> = [];
  const drain = () => {
    while (act < cur && q.length) {
      act++;
      q.shift()!();
    }
  };
  return {
    async acquire(sig?: AbortSignal) {
      if (sig?.aborted) throw abortErr();
      if (act < cur) {
        act++;
        return;
      }
      await new Promise<void>((res, rej) => {
        const wake = () => {
          sig?.removeEventListener("abort", onA);
          res();
        };
        const onA = () => {
          const i = q.indexOf(wake);
          if (i >= 0) q.splice(i, 1);
          rej(abortErr());
        };
        sig?.addEventListener("abort", onA, { once: true });
        q.push(wake);
      });
    },
    release: () => {
      act = Math.max(0, act - 1);
      drain();
    },
    rateLimit: () => {
      okN = 0;
      cur = 1;
    },
    success: () => {
      if (++okN >= 2 && cur < max) {
        cur++;
        okN = 0;
        drain();
      }
    },
  };
}
const RL_RE = /\b(?:429|529)\b|rate[_ -]?limit|too many requests|overloaded/iu;
const TR_RE =
  /\b50[234]\b|service unavailable|econnreset|etimedout|epipe|socket hang up|stream reset|connection reset|network error|fetch failed/iu;
const retryAfter = (msg: string) => {
  const m =
    /retry[-_ ]after\s*[:=]\s*(\d+(?:\.\d+)?)\s*(ms|s|sec|seconds)?/iu.exec(
      msg,
    );
  const v = m ? Number(m[1]) : NaN;
  return Number.isFinite(v) && v > 0
    ? Math.min(
        120_000,
        Math.ceil((m![2] ?? "s").toLowerCase() === "ms" ? v : v * 1000),
      )
    : null;
};
async function sleep(ms: number, sig?: AbortSignal) {
  if (ms <= 0) return;
  if (sig?.aborted) throw abortErr();
  await new Promise<void>((res, rej) => {
    const onA = () => {
      clearTimeout(t);
      rej(abortErr());
    };
    const t = setTimeout(() => {
      sig?.removeEventListener("abort", onA);
      res();
    }, ms);
    sig?.addEventListener("abort", onA, { once: true });
  });
}
async function runRetry(
  prompt: string,
  options: Parameters<typeof query>[0]["options"],
  maxR: number,
  baseD: number,
  sig: AbortSignal | undefined,
  gate: ReturnType<typeof mkGate>,
): Promise<string> {
  for (let a = 0; ;) {
    await gate.acquire(sig);
    try {
      let text = "";
      for await (const m of query({ prompt, options }))
        if (m.type === "result") {
          if (m.subtype !== "success")
            throw new Error(
              m.errors.join("; ") ||
                `Claude Agent SDK execution ended with ${m.subtype}`,
            );
          if (m.is_error)
            throw new Error(m.result || "Claude Agent SDK execution failed");
          text = m.result;
        }
      gate.success();
      gate.release();
      return text;
    } catch (e) {
      const msg = U.errMsg(e);
      const rl = RL_RE.test(msg);
      if (rl) gate.rateLimit();
      gate.release();
      if (a >= maxR || sig?.aborted || (!rl && !TR_RE.test(msg))) throw e;
      const b = retryAfter(msg) ?? baseD * 2 ** a++;
      await sleep(
        b + Math.floor(Math.random() * Math.max(50, Math.floor(b * 0.25))),
        sig,
      );
    }
  }
}
const dash = (s: string, re: RegExp) =>
  s
    .trim()
    .toLowerCase()
    .replace(re, "-")
    .replace(/^-+|-+$/gu, "");
const slug = (v: string, fb: string, separators = /[^a-z0-9]+/gu) => {
  const s = dash(v.replace(/\.[a-z0-9]{1,8}$/iu, ""), separators).slice(0, 48);
  return s.length >= 2 ? s : dash(fb, /[^a-z0-9]+/gu).slice(0, 32) || "topic";
};
const evidenceBase = (s: T.SourceDescriptor) =>
  s.kind === "git" && s.path ? `repo://${U.normPath(s.path)}` : `doc://${s.id}`;
const evUri = (s: T.SourceDescriptor, a: number, b: number) =>
  `${evidenceBase(s)}#L${Math.max(1, a)}-L${Math.max(1, a, b)}`;
const rel = (from: string, to: string) => {
  const r = path.posix.relative(
    path.posix.dirname(from).replace(/^\.$/u, ""),
    to,
  );
  return r.startsWith(".") ? r : `./${r}`;
};
const yStr = (v: string) => JSON.stringify(v.replace(/\r?\n/gu, " ").trim());
const sumTxt = (t: string, m: number) =>
  U.trunc(
    t
      .replace(/```[\s\S]*?```/gu, " ")
      .replace(/^[-*+]\s+/gmu, "")
      .replace(/\s+/gu, " ")
      .trim(),
    m,
  );
const mkFm = (
  type: string,
  title: string,
  desc: string,
  tags: string[],
  aliases: string[] = [],
  sources: Array<{ id: string; resource: string }> = [],
) => {
  const u = [
    ...new Set(tags.map((t) => dash(t, /[^\p{L}\p{N}_-]+/gu)).filter(Boolean)),
  ].slice(0, 8);
  const al = [...new Set(aliases.map((x) => x.trim()).filter(Boolean))].slice(
    0,
    6,
  );
  const srcYaml = sources.length
    ? `\nsources:\n${sources.map((s) => `  - id: ${yStr(s.id)}\n    resource: ${yStr(s.resource)}`).join("\n")}`
    : "";
  return `---\ntype: ${yStr(type)}\ntitle: ${yStr(title)}\ndescription: ${yStr(desc)}\ntags: [${u.map(yStr).join(", ")}]${al.length ? `\naliases: [${al.map(yStr).join(", ")}]` : ""}${srcYaml}\n---`;
};
const mkClaim = (
  statement: string,
  resource: string,
  excerpt?: string,
): T.ProposedClaim => ({ statement, evidence: [{ resource, excerpt }] });
function extractSecs(raw: string, fb: string) {
  const ls = raw.split(/\r?\n/u);
  const rec = (
    heading: string,
    startLine: number,
    endLine: number,
    body: string,
  ) => ({ heading, startLine, endLine, body });
  const out: ReturnType<typeof rec>[] = [];
  let [h, st, buf] = [fb, 1, [] as string[]];
  const flush = (end: number) => {
    const b = buf.join("\n").trim();
    if (b) out.push(rec(h, st, Math.max(st, end), b));
    buf = [];
  };
  ls.forEach((l, i) => {
    const m = /^(#{1,3})\s+(.+?)\s*$/u.exec(l);
    if (m) {
      flush(i);
      [h, st] = [m[2]!.trim(), i + 1];
    } else buf.push(l);
  });
  flush(ls.length);
  return out.length
    ? out.slice(0, 6)
    : [
        rec(
          fb,
          1,
          Math.max(1, ls.length),
          raw.trim() || "Source contains no extracted text content.",
        ),
      ];
}
type ProgFn = (
  p: T.WikiCompilePhase,
  m: string,
  t?: number,
  d?: number,
  c?: string,
) => void | Promise<void>;
async function runCompile(
  o: T.WikiCompilerRunOptions,
  sdk: boolean,
  mode: T.WikiCompilerMode,
  prog: ProgFn,
): Promise<T.CompileKnowledgeBaseResult> {
  const pSet = (xs?: readonly string[]) => new Set((xs ?? []).map(U.normPath));
  const preSet = pSet(o.completedPagePaths);
  const prot = o.force ? new Set<string>() : pSet(o.protectedVerifiedPages);
  const conc = Math.max(1, o.concurrency ?? 3);
  const gate = mkGate(conc);
  const [maxR, baseD, sig] = [
    Math.max(0, o.maxRetries ?? 3),
    Math.max(100, o.baseRetryDelayMs ?? 1500),
    o.abortController?.signal,
  ];
  const callSdk = (
    pr: string,
    n: string,
    srv: U.McpCfg,
    tl: readonly string[],
    tr: number,
    sys: string,
  ) => runRetry(pr, U.sdkOpts(o, n, srv, tl, tr, sys), maxR, baseD, sig, gate);
  const [srcs, rawEx] =
    !sdk || !o.initialPlan
      ? await Promise.all([o.ports.listSources(), o.ports.listExistingPages()])
      : [[], []];
  const ex = rawEx.map(U.normPath);
  const exSet = new Set(ex);
  const zh = /^zh(?:-|$)/i.test(o.language ?? "");
  const QS =
    exSet.has("quickstart.md") ||
    o.initialPlan?.pages.some((p) => p.path === "quickstart.md")
      ? "quickstart.md"
      : "wiki/quickstart.md";
  const qsPlanOf = (
    seedSourceIds: string[],
    relatedPages: string[],
  ): T.PlannedPage => ({
    path: QS,
    title: zh ? `${o.kbName}导览` : `${o.kbName} Quickstart`,
    type: "orientation-guide",
    purpose: `Orientation guide and knowledge map for ${o.kbName}.`,
    seedSourceIds,
    relatedPages,
  });
  const isInc = o.compileMode === "incremental" && ex.length > 0;
  const cands = srcs.slice(0, Math.max(0, (o.maxPages ?? 25) - 1));
  let plan: T.WikiPlan;
  let allE: Array<{ s: T.SourceDescriptor; p: T.PlannedPage }> = [];
  let topE: typeof allE = [];
  let qsP: T.PlannedPage | undefined;
  if (o.initialPlan) {
    plan = normPlan(o.initialPlan);
    if (!sdk) {
      const byId = new Map(srcs.map((s) => [s.id, s]));
      qsP = plan.pages.find((p) => p.path === QS);
      allE = topE = plan.pages
        .filter((p) => p.path !== QS)
        .flatMap((p) => {
          const s =
            p.seedSourceIds
              ?.map((id) => byId.get(id))
              .find((x): x is T.SourceDescriptor => x !== undefined) ?? srcs[0];
          return s ? [{ s, p }] : [];
        });
    }
  } else if (sdk) {
    await prog("planning", `Planning OKF wiki structure for ${o.kbName}`);
    let sub: T.WikiPlan | null = null;
    const srv = createWikiPlannerMcpServer(o.ports, {
      onPlanSubmitted: (p) => {
        sub = p;
      },
    });
    const mp = o.maxPages ?? 12;
    const sys = U.joinLines([
      `You are an Open Knowledge Format (OKF v0.3) Knowledge Base Architect.\nInspect available sources using list_sources and read_source, and inspect existing wiki pages using list_existing_pages and read_page.\nFor Git repository sources (especially large repositories), use list_repo_files to discover the directory structure and read_repo_file (with line ranges) to inspect key files on demand instead of reading huge concatenated source blobs.\n${isInc ? `This is an INCREMENTAL compilation run (at most ${mp} pages). Plan ONLY pages affected by new/changed sources or claim drift issues; omit untouched pages so they remain intact.` : `Design a clean, non-overlapping concept graph of Markdown pages (at most ${mp} pages) that always includes ${QS} as the top-level orientation-guide.`}\nCreate new pages inside wiki/ (wiki/concepts/, wiki/entities/, wiki/patterns/, or wiki/guides/). Keep existing paths when updating pages.\nNever plan reserved bundle files (subdir \`index.md\` or \`log.md\`) as frontmattered topic pages — they must remain free of YAML frontmatter.\nAssign every planned page concrete seedSourceIds and relatedPages for cross-linking (including epistemic relationships where newer docs supersede or contradict older ones).\nYou are strictly read-only over pages. Call submit_plan exactly once when your plan is ready.`,
      prot.size > 0 &&
        `Do NOT plan or overwrite these human-verified pages: ${[...prot].join(", ")}.`,
      o.language &&
        `Author all titles and summaries in language: ${o.language}.`,
      o.instructions && `Additional project instructions:\n${o.instructions}`,
    ]);
    const pr = U.joinLines([
      `Knowledge base name: ${o.kbName}`,
      o.kbDescription && `Description: ${o.kbDescription}`,
      o.kbMode && `Knowledge base mode: ${o.kbMode}`,
      `Compile mode: ${isInc ? "incremental" : "full"}\nIngested source count: ${srcs.length}\nExisting page count: ${ex.length}`,
      o.targetSourceIds?.length &&
        `Target source IDs: ${o.targetSourceIds.join(", ")}`,
      o.changedSourceIds?.length &&
        `Changed/new source IDs: ${o.changedSourceIds.join(", ")}`,
      o.driftPages?.length &&
        `Pages with claim drift: ${o.driftPages.join(", ")}`,
      o.driftSummary?.length &&
        `Drift issues:\n${o.driftSummary
          .slice(0, 20)
          .map((l) => `- ${l}`)
          .join("\n")}`,
      prot.size > 0 &&
        `Protected human-verified pages (do not overwrite): ${[...prot].join(", ")}`,
      "Inspect the sources and existing pages, then call submit_plan with the finalized wiki plan.",
    ]);
    await callSdk(
      pr,
      "okf-wiki-planner",
      srv,
      WIKI_PLANNER_ALLOWED_TOOLS,
      o.plannerMaxTurns ?? 12,
      sys,
    );
    if (!sub)
      throw new Error(
        "Wiki planner agent finished without calling submit_plan",
      );
    const raw = sub as T.WikiPlan;
    const canonical = (p: string) =>
      exSet.has(p) || p === QS || p.startsWith("wiki/") ? p : "wiki/" + p;
    const flt = new Map<string, T.PlannedPage>();
    for (const page of raw.pages) {
      const path = canonical(page.path);
      if (!prot.has(path))
        flt.set(path, {
          ...page,
          path,
          relatedPages: page.relatedPages?.map(canonical),
        });
    }
    plan = { summary: raw.summary, pages: [...flt.values()] };
    if (
      (!isInc || !exSet.has(QS)) &&
      !prot.has(QS) &&
      !plan.pages.some((p) => p.path === QS)
    ) {
      plan = {
        summary: plan.summary,
        pages: [
          qsPlanOf(
            srcs.map((s) => s.id),
            plan.pages.map((p) => p.path),
          ),
          ...plan.pages,
        ],
      };
    }
    if (JSON.stringify(raw) !== JSON.stringify(plan))
      await o.ports.submitPlan(plan);
  } else {
    await prog("planning", `Building deterministic OKF plan for ${o.kbName}`);
    const [tS, cS, dS] = [
      new Set(o.targetSourceIds),
      new Set(o.changedSourceIds),
      pSet(o.driftPages),
    ];
    const used = new Set([QS, ...ex]);
    allE = cands.map((s) => {
      const dir = s.kind === "git" ? "wiki/code" : "wiki/concepts";
      const base = slug(s.title || s.path || s.id, s.id, /[^\p{L}\p{N}]+/gu);
      let fp = o.existingTemplatePaths?.[evidenceBase(s)];
      if (!fp) {
        fp = `${dir}/${base}.md`;
        for (
          let n = 2;
          used.has(fp) || /\/(?:index|log|instructions)\.md$/u.test(fp);
          n++
        )
          fp = `${dir}/${base}-${n}.md`;
      }
      used.add(fp);
      return {
        s,
        p: {
          path: fp,
          title: s.title || base,
          type: s.kind === "git" ? "reference" : "concept",
          purpose: `Synthesize grounded OKF documentation from source ${s.title || s.id}.`,
          seedSourceIds: [s.id],
          relatedPages: [QS],
        },
      };
    });
    const allP = allE.map((e) => e.p.path);
    topE = allE.filter(
      ({ s, p }) =>
        !prot.has(p.path) &&
        (tS.size
          ? matchSrc(s.id, tS) || dS.has(p.path)
          : !isInc ||
            matchSrc(s.id, cS) ||
            dS.has(p.path) ||
            !exSet.has(p.path)),
    );
    qsP =
      !prot.has(QS) &&
      (!isInc || topE.length > 0 || dS.has(QS) || !exSet.has(QS))
        ? qsPlanOf(
            cands.map((s) => s.id),
            [...new Set([...allP, ...ex.filter((p) => p !== QS)])],
          )
        : undefined;
    const pages = [...(qsP ? [qsP] : []), ...topE.map((e) => e.p)];
    plan = {
      summary: isInc
        ? `Deterministic incremental OKF v0.3 wiki plan updating ${pages.length} affected page(s).`
        : `Deterministic OKF v0.3 wiki plan covering ${topE.length} source(s) across ${pages.length} page(s).`,
      pages,
    };
    await o.ports.submitPlan(plan);
  }
  if (!o.initialPlan) await o.onPlanCreated?.(plan);
  if (!plan.pages.length) {
    await prog(
      "complete",
      "Incremental compile skipped: no affected unprotected pages",
      0,
      0,
    );
    return { mode, plan, pages: [], completedCount: 0, failedCount: 0 };
  }
  const total = plan.pages.length;
  const outcomes = plan.pages
    .filter((p) => preSet.has(p.path))
    .map((p) => mkOut(p, 0));
  let done = outcomes.length;
  const pGen = (m: string, c?: string) => prog("generating", m, total, done, c);
  await pGen(
    done
      ? `${sdk ? "Resuming compilation" : "Resuming deterministic compilation"} (${done}/${total} already completed)`
      : sdk
        ? `Generating ${total} OKF page(s) with bounded concurrency`
        : `Compiling ${total} deterministic OKF v0.3 page(s)`,
  );
  const runP = async (
    p: T.PlannedPage,
    fn: () => Promise<number>,
    rf = true,
  ): Promise<T.CompiledPageOutcome> => {
    let out: T.CompiledPageOutcome;
    try {
      const c = await fn();
      done++;
      await pGen(
        `${sdk ? "Completed" : "Compiled"} ${p.path} (${done}/${total})`,
        p.path,
      );
      out = mkOut(p, c);
    } catch (e) {
      const er = U.errMsg(e);
      done++;
      if (rf) await pGen(`Failed ${p.path}: ${er}`, p.path);
      out = mkOut(p, 0, er);
    }
    await o.onPageCompleted?.(out);
    return out;
  };
  const save = async (
    p: string,
    md: string,
    summary: string,
    claims: T.ProposedClaim[],
  ) => {
    await o.ports.writePage(p, md);
    await o.ports.submitPage({ path: p, summary, claims });
    return claims.length;
  };
  if (sdk) {
    const runW = (p: T.PlannedPage) =>
      runP(p, async () => {
        let [wr, sub, cl] = [false, false, 0];
        const srv = createWikiPageWorkerMcpServer(o.ports, p.path, {
          onPageWritten: () => {
            wr = true;
          },
          onPageSubmitted: (i) => {
            sub = true;
            cl = (i.claims?.length ?? 0) + (i.confirmedClaimIds?.length ?? 0);
          },
        });
        const sibs = plan.pages
          .filter((c) => c.path !== p.path)
          .map((c) => `- ${c.path} (${c.title})`)
          .join("\n");
        const sys = U.joinLines([
          `You are an OKF v0.3 Wiki Page Author working in a strict single-page sandbox.\nYour ONLY writable page path is: ${p.path}\nWorkflow:\n1. Call inspect_claims for your assigned page to review any existing claims.\n2. Read relevant ingested sources with read_source (and any related wiki pages with read_page). For Git repositories, use list_repo_files and read_repo_file with line ranges on demand instead of reading huge concatenated repository blobs.\n3. Author complete OKF v0.3 Markdown and save it via write_page with path strictly equal to your assigned path.\n4. If write_page returns lintWarnings (e.g. invalid_mermaid, dlp_leak, broken_link, table_escaped_pipe, dangling_footnote, invalid_attested_computation, reserved_file_frontmatter), fix all reported warnings and re-run write_page before calling submit_page.\n5. Submit grounded claims via submit_page.\n\nOKF v0.3 Markdown requirements:\n- Begin with strict YAML frontmatter (no anchors/aliases/merge keys/tabs) containing: type, title, description, tags (YAML list), and bilingual ZH/EN \`aliases\` (3-6 synonyms, acronyms, and cross-lingual terms so zero-vector BM25 achieves strong cross-lingual and synonym recall).\n- OMIT \`verified:\` completely on agent-authored notes (trust-tier integrity OKF §5.3 — human verification is stamped only by humans).\n- Emit typed epistemic frontmatter link lists when applicable (\`supersedes\`, \`contradicts\`, \`corroborates\`, \`extends\`, \`complements\`, \`superseded_by\`) pointing to related relative \`.md\` pages.\n- Declare structured \`sources:\` entries with \`id\` and \`resource\` in frontmatter, and cite them inline in body prose using \`[^source-id]\` footnotes matching \`sources[].id\` (never leave dangling footnotes).\n- Use clear H1/H2 structure and concise, verifiable technical prose.\n- Include standard RFC-3986 relative Markdown links to related concept pages; NEVER escape \`\\|\` in table wikilinks.\n- Keep subdir \`index.md\` and \`log.md\` free of YAML frontmatter.\n- Every substantive factual claim submitted via submit_page MUST cite concrete evidence URIs:\n  * Use \`doc://<sourceId>#L<start>-L<end>\` (or \`doc://<sourceId>#page-<n>\`) for document, upload, URL, Feishu, or Notion sources.\n  * Use \`repo://<path>#L<start>-L<end>\` for Git repository source files.`,
          sibs && `\nOther pages in this wiki plan:\n${sibs}`,
          o.language && `\nWrite page content in language: ${o.language}.`,
          o.instructions && `\nAdditional instructions:\n${o.instructions}`,
        ]);
        const pr = U.joinLines([
          `Assigned page path: ${p.path}\nPage title: ${p.title}\nOKF type: ${p.type ?? (p.path === QS ? "orientation-guide" : "concept")}\nPurpose: ${p.purpose}`,
          p.seedSourceIds?.length &&
            `Seed source IDs: ${p.seedSourceIds.join(", ")}`,
          p.relatedPages?.length &&
            `Related pages to cross-link: ${p.relatedPages.join(", ")}`,
          p.instructions?.length &&
            `Page instructions:\n${p.instructions.map((x) => `- ${x}`).join("\n")}`,
          "Read the relevant sources, inspect existing claims, write the OKF v0.3 page via write_page, and finalize via submit_page.",
        ]);
        await callSdk(
          pr,
          "okf-wiki-worker",
          srv,
          WIKI_WORKER_ALLOWED_TOOLS,
          o.workerMaxTurns ?? 15,
          sys,
        );
        if (!wr) throw new Error(`Worker finished without writing ${p.path}`);
        if (!sub)
          await o.ports.submitPage({
            path: p.path,
            summary: `Generated ${p.title}`,
            claims: [],
          });
        return cl;
      });
    const pending = plan.pages.filter((p) => !preSet.has(p.path));
    outcomes.push(
      ...(await runConc(
        pending.filter((p) => p.path !== QS),
        conc,
        runW,
      )),
    );
    for (const p of pending.filter((x) => x.path === QS))
      outcomes.push(await runW(p));
  } else {
    const sums = new Map<string, { d: string; u: string }>();
    const pending = topE.filter(({ p }) => !preSet.has(p.path));
    const runT = ({ s, p }: (typeof allE)[number]) =>
      runP(p, async () => {
        const existing = await o.ports.inspectClaims(p.path);
        const old = existing.length ? await o.ports.readPage(p.path) : null;
        const oldSections = old ? extractSecs(U.stripFm(old), p.title) : [];
        const raw = await o.ports.readSource(s.id);
        const secs = extractSecs(raw, p.title);
        const ov =
          s.summary?.trim() ||
          sumTxt(secs[0]?.body ?? raw, 240) ||
          `Grounded overview derived from ${s.title}.`;
        const uri = evUri(
          s,
          1,
          Math.min(Math.max(1, raw.split(/\r?\n/u).length), 40),
        );
        const rls = (p.relatedPages ?? [])
          .map(
            (t) =>
              `- [${plan.pages.find((c) => c.path === t)?.title ?? o.existingPageTitles?.[t] ?? t}](${rel(p.path, t)})`,
          )
          .join("\n");
        const sMd = secs
          .map(
            (x) =>
              `## ${x.heading}\n\n${U.trunc(x.body, 1800)}\n\n> ${zh ? "原文" : "Source evidence"}: \`${evUri(s, x.startLine, x.endLine)}\`\n`,
          )
          .join("\n");
        const srcId = slug(s.id, "src-1");
        const fm = mkFm(
          p.type ?? "concept",
          p.title,
          sumTxt(ov, 160),
          [o.kbMode ?? "docs", s.kind, ...(s.tags ?? [])],
          [
            p.title,
            path.posix.basename(p.path, ".md"),
            s.title,
            ...(s.tags ?? []),
          ],
          [{ id: srcId, resource: uri }],
        );
        const overview =
          secs[0]?.body.trim() === ov
            ? ""
            : `## ${zh ? "概述" : "Overview"}\n\n${ov}[^${srcId}]\n\n`;
        const origin = s.uri
          ? `\n- ${zh ? "原始地址" : "Original URI"}: ${s.uri}`
          : "";
        const md = `${fm}\n\n# ${p.title}\n\n${overview}${sMd}\n## ${zh ? "来源" : "Evidence & Sources"}\n\n- \`${uri}\` — ${s.title}[^${srcId}]${origin}\n\n## ${zh ? "相关文档" : "Related Pages"}\n\n${rls}\n`;
        const cl = secs
          .flatMap((x) => {
            const st = sumTxt(x.body, 220);
            if (!st) return [];
            const prefix = `${s.title} (${x.heading}): `;
            const claim = mkClaim(
              prefix + st,
              evUri(s, x.startLine, x.endLine),
              sumTxt(x.body, 160),
            );
            const previous = oldSections.filter(
              (section) => section.heading === x.heading,
            );
            if (
              previous.length === 1 &&
              secs.filter((section) => section.heading === x.heading).length ===
                1
            ) {
              const text = previous[0]!.body.split(
                /\n>\s*(?:原文|Source evidence):/u,
              )[0]!;
              const prior = existing.find(
                (c) =>
                  c.status === "stale" &&
                  c.statement === prefix + sumTxt(text, 220) &&
                  c.evidence.length === 1 &&
                  [evidenceBase(s), s.uri].includes(
                    c.evidence[0]!.resource.split("#")[0]!,
                  ),
              );
              if (prior) claim.id = prior.id;
            }
            return [claim];
          })
          .slice(0, 5);
        sums.set(p.path, { d: sumTxt(ov, 140), u: uri });
        return save(p.path, md, `Compiled ${p.title} from ${s.id}`, cl);
      });
    outcomes.push(...(await runConc(pending, conc, runT)));
    if (qsP && !preSet.has(QS)) {
      outcomes.push(
        await runP(
          qsP,
          async () => {
            await o.ports.inspectClaims(QS);
            const desc =
              o.kbDescription?.trim() ||
              (zh
                ? `${o.kbName}的文档目录和原始资料。`
                : `Orientation guide and grounded concept map for ${o.kbName}.`);
            const kn = new Map<string, [string, string]>();
            for (const p of ex)
              if (p !== QS)
                kn.set(p, [
                  o.existingPageTitles?.[p] ?? path.posix.basename(p, ".md"),
                  "",
                ]);
            for (const { p } of allE) {
              const m = sums.get(p.path);
              if (exSet.has(p.path) || m || !isInc)
                kn.set(p.path, [p.title, m?.d ? ` — ${m.d}` : ""]);
            }
            const mLs = kn.size
              ? [...kn.entries()]
                  .map(([p, [t, sf]]) => `- [${t}](${rel(QS, p)})${sf}`)
                  .join("\n")
              : zh
                ? "- 暂无文档"
                : "- No documents yet.";
            const sLs = cands.length
              ? cands
                  .map((s) => `- **${s.title}** · \`${evidenceBase(s)}\``)
                  .join("\n")
              : zh
                ? "- 暂无原始资料"
                : "- None";
            const fm = mkFm(
              "orientation-guide",
              qsP.title,
              sumTxt(desc, 160),
              ["quickstart", "orientation", o.kbMode ?? "docs"],
              [o.kbName, qsP.title, "quickstart", "overview"],
            );
            const md = `${fm}\n\n# ${qsP.title}\n\n${desc}\n\n## ${zh ? "文档目录" : "Knowledge Map"}\n\n${mLs}\n\n## ${zh ? "原始资料" : "Indexed Sources"}\n\n${sLs}\n`;
            const cl = topE.slice(0, 8).map(({ s, p }) => {
              const m = sums.get(p.path);
              return mkClaim(
                `${o.kbName} documents "${p.title}" in ${p.path} grounded in source ${s.title}.`,
                m?.u ?? evUri(s, 1, 20),
                m?.d,
              );
            });
            return save(
              QS,
              md,
              `Compiled orientation guide for ${o.kbName}`,
              cl,
            );
          },
          false,
        ),
      );
    }
  }
  const byPath = new Map(outcomes.map((x) => [x.path, x]));
  const pages = plan.pages.map(
    (p) => byPath.get(p.path) ?? mkOut(p, 0, "Page was not executed"),
  );
  const okC = pages.filter((p) => p.status === "completed").length;
  await prog(
    "finalizing",
    `Finalizing compiled ${sdk ? "" : "OKF "}knowledge base`,
    total,
    total,
  );
  await prog(
    "complete",
    `Compiled ${okC}/${total} page(s) using ${sdk ? "Claude Agent SDK" : "template fallback"}`,
    total,
    okC,
  );
  return {
    mode,
    plan,
    pages,
    completedCount: okC,
    failedCount: pages.length - okC,
  };
}
export async function compileKnowledgeBaseWithAgent(
  o: T.WikiCompilerRunOptions,
): Promise<T.CompileKnowledgeBaseResult> {
  const sdk = U.useSdk(o);
  const mode: T.WikiCompilerMode = sdk
    ? "claude-agent-sdk"
    : "template-fallback";
  const prog: ProgFn = (phase, message, t, d, c) =>
    o.onProgress?.({
      phase,
      mode,
      message,
      ...U.def({ totalPages: t, completedPages: d, currentPage: c }),
    });
  try {
    return await runCompile(o, sdk, mode, prog);
  } catch (e) {
    await prog("failed", U.errMsg(e));
    throw e;
  }
}
