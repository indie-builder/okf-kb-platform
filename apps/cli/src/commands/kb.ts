import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import * as C from "@okf-kb/okf-core";
import * as S from "@okf-kb/shared";
import { z } from "zod";
import * as A from "../args.js";
import { createClient, createKbClient, type ImportOkfFile } from "../client.js";
import { readStoredConfig, updateConfig } from "../config.js";
const UTF8_DECODER = new TextDecoder("utf-8", {
  fatal: true,
  ignoreBOM: true,
});
const IMPORT_SC = z.looseObject({
  files: z.array(
    z.object({
      path: z.string().min(1),
      content: z.string(),
      encoding: S.BundleFileEncodingSchema.optional(),
    }),
  ),
});
const LINT_ORDER =
  "dlp_leak stale_verification invalid_mermaid broken_link orphan_page expired_stale_after table_escaped_pipe dangling_footnote invalid_attested_computation reserved_file_frontmatter".split(
    " ",
  );
const insideDir = (root: string, cand: string) => {
  const rel = path.relative(root, cand);
  return (
    rel === "" ||
    (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
  );
};
async function collectBundleFiles(
  realRoot: string,
  cur: string,
  relPrefix: string,
  res: ImportOkfFile[],
): Promise<void> {
  const entries = (await readdir(cur, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const e of entries) {
    if (e.name.startsWith(".") || e.name === "node_modules") continue;
    const fp = path.join(cur, e.name);
    const childRel = relPrefix ? `${relPrefix}/${e.name}` : e.name;
    const st = await lstat(fp);
    if (st.isSymbolicLink())
      throw new A.CliError(`Symbolic links are not allowed: ${childRel}`);
    const realChild = await realpath(fp);
    if (!insideDir(realRoot, realChild))
      throw new A.CliError(`Path escapes bundle directory: ${childRel}`);
    if (st.isDirectory())
      await collectBundleFiles(realRoot, realChild, childRel, res);
    else if (st.isFile()) {
      const validPath = C.validateRawBundlePath(childRel);
      const bytes = new Uint8Array(await readFile(realChild));
      if (C.isLosslessUtf8(bytes))
        res.push({
          path: validPath,
          content: UTF8_DECODER.decode(bytes),
          encoding: "utf8",
        });
      else
        res.push({
          path: validPath,
          content: Buffer.from(bytes).toString("base64"),
          encoding: "base64",
        });
    }
  }
}
const USAGE = `Usage: okfkb kb <subcommand> [options]
Subcommands:
  list [--workspace <wsId>] [--page <n>] [--page-size <n>] [--sort-order asc|desc] [--all] [--json]
  create <name> [--mode docs|code|hybrid] [--description <d>] [--language <l>] [--slug <s>] [--workspace <w>] [--use] [--json]
  update [kbId] [--kb <kbId>] [--name <n>] [--description <d>] [--mode docs|code|hybrid] [--language <l>] [--json]
  delete [kbId] [--kb <kbId>] [--json]  |  use <kbId> [--workspace <wsId>] [--json]
  pages [--kb <kbId>] [--page <n>] [--page-size <n>] [--sort-order asc|desc] [--all] [--json]
  claims | graph | lint | reindex [--kb <kbId>] [--json]
  import <bundleJsonOrDir> [--kb <kbId>] [--mode merge|replace] [--portable] [--message <msg>] [--json]
  verify <kbId> <page> [--publish] [--stale-after <YYYY-MM-DD>] [--expected-version <hash>] [--human-id <id>] [--note <note>] [--message <msg>] [--json]
  migrate-v03 <kbId> [--dry-run] [--portable-links] [--message <msg>] [--json]
  share-pattern <kbId> <page> [--target-kb <id>] [--target-path <path>] [--dry-run] [--json]
  pull-patterns <kbId> --from <sourceKbId> [--prefix <prefix>] [--dry-run] [--overwrite] [--json]`;
const MODES = ["docs", "code", "hybrid"] as const;
export async function kbCommand(argv: readonly string[]): Promise<void> {
  const m = A.matchSub(argv, USAGE, "kb", {
    list: `workspace:s:w all:b ${A.PAGE_OPT_SPEC}`,
    create:
      "mode:s:m description:s:d language:s:l slug:s workspace:s:w use:b json:b help:b:h",
    update:
      "kb:s name:s:n description:s:d mode:s:m language:s:l json:b help:b:h",
    delete: A.KB_OPT_SPEC,
    use: "workspace:s:w json:b help:b:h",
    pages: `all:b ${A.KB_PAGE_OPT_SPEC}`,
    claims: A.KB_OPT_SPEC,
    graph: A.KB_OPT_SPEC,
    lint: A.KB_OPT_SPEC,
    reindex: A.KB_OPT_SPEC,
    import: "kb:s mode:s:m portable:b message:s json:b help:b:h",
    verify:
      "kb:s publish:b stale-after:s expected-version:s human-id:s note:s message:s:m json:b help:b:h",
    "migrate-v03":
      "kb:s dry-run:b portable-links:b message:s:m json:b help:b:h",
    "share-pattern": "kb:s target-kb:s target-path:s dry-run:b json:b help:b:h",
    "pull-patterns":
      "kb:s from:s prefix:s dry-run:b overwrite:b json:b help:b:h",
  });
  if (!m) return;
  const { sub, p, s, b, pos } = m;
  const done = (v: unknown, msg: string) =>
    b.json ? A.printJson(v) : A.out(msg);
  if (sub === "list" || sub === "create" || sub === "use") {
    const { config, client } = await createClient();
    const wsId = s.workspace?.trim() || config.workspaceId;
    if (sub === "list") {
      const { items: kbs, pagination } = await client.pageOrAllRpc(
        async (query) => {
          const d = await client.rpc.workspaces.listKbs({
            params: { wsId },
            query,
          });
          return { items: d.kbs, pagination: d.pagination };
        },
        p,
      );
      if (b.json)
        return A.printJson({
          workspaceId: wsId,
          kbs,
          defaultKbId: config.defaultKbId ?? null,
          pagination,
        });
      return A.printTable(
        "|ID|NAME|MODE|LANG|PAGES|DESCRIPTION",
        kbs.map((k) => [
          k.id === config.defaultKbId ? "*" : "",
          k.id,
          k.name,
          k.mode,
          k.language,
          String(k.pageCount ?? 0),
          k.description ?? "",
        ]),
        `No knowledge bases in workspace ${wsId}.`,
        pagination,
      );
    }
    if (sub === "create") {
      const name = pos.join(" ").trim();
      if (!name)
        throw new A.CliError(`Knowledge base name is required.\n\n${USAGE}`);
      const kb = await client.createKb(wsId, {
        name,
        mode: A.parseOptEnum(s.mode, MODES, "--mode"),
        description: s.description,
        language: s.language,
        slug: s.slug,
      });
      if (b.use) await updateConfig({ workspaceId: wsId, defaultKbId: kb.id });
      return done(
        { kb, active: Boolean(b.use) },
        `Created KB ${kb.name} (${kb.id}, mode: ${kb.mode}, workspace: ${kb.workspaceId})${b.use ? " [default]" : ""}`,
      );
    }
    const target = A.reqPos(pos, `Knowledge base ID is required.\n\n${USAGE}`);
    const kbs = await client.listKbs(wsId);
    const match = kbs.find((k) => k.id === target || k.slug === target);
    if (!match)
      throw new A.CliError(
        `Knowledge base "${target}" not found in workspace ${wsId}.${kbs.length ? ` Available: ${kbs.map((k) => `${k.id} (${k.slug})`).join(", ")}` : ""}`,
      );
    const updated = await updateConfig({
      workspaceId: wsId,
      defaultKbId: match.id,
    });
    return done(
      {
        kb: match,
        config: {
          ...updated.config,
          apiKey: A.maskSecret(updated.config.apiKey),
        },
      },
      `Default KB set to ${match.name} (${match.id}) in workspace ${wsId}`,
    );
  }
  if (sub === "verify" || sub === "share-pattern") {
    const kbArg = pos.length >= 2 ? pos[0] : s.kb;
    const page = (pos.length >= 2 ? pos[1] : pos[0])?.trim();
    if (!page)
      throw new A.CliError(`Missing <kbId> <page> arguments.\n\n${USAGE}`);
    const { client, kbId } = await createKbClient(kbArg);
    if (sub === "verify") {
      const res = await client.verifyPage(kbId, {
        page,
        publish: b.publish || undefined,
        staleAfter: s["stale-after"],
        expectedVersionHash: s["expected-version"],
        humanId: s["human-id"]?.trim() || undefined,
        note: s.note?.trim() || undefined,
        commitMessage: s.message?.trim() || undefined,
      });
      return done(
        res,
        `${res.published ? "Published and verified" : "Verified"} ${res.page} in KB ${res.kbId} [trust: ${res.trustTier}] by ${res.verifiedBy} at ${res.verifiedAt} (commit: ${res.commitSha ?? "(none)"})`,
      );
    }
    const res = await client.sharePattern(kbId, {
      page,
      targetKbId: s["target-kb"]?.trim() || undefined,
      targetPath: s["target-path"]?.trim() || undefined,
      dryRun: Boolean(b["dry-run"]),
    });
    if (b.json) return A.printJson(res);
    A.outLines(
      `Share Pattern [${res.dryRun ? "dry-run" : res.blocked ? "blocked" : "shared"}] — ${res.sourceKbId}:${res.sourcePage}`,
      res.targetKbId
        ? `Target: ${res.targetKbId}:${res.targetPath ?? res.sourcePage}`
        : false,
      `Blocked: ${res.blocked ? "yes" : "no"} | Replacements: ${res.replacementsApplied} | Findings: ${res.findings.length}${res.commitSha ? ` | Commit: ${res.commitSha}` : ""}`,
      res.findings.length
        ? `\nFindings:\n${res.findings.map((f) => `  - ${f}`).join("\n")}`
        : false,
    );
    return;
  }
  const { client, kbId } = await createKbClient(
    sub === "import" ? s.kb : (pos[0] ?? s.kb),
  );
  if (sub === "migrate-v03") {
    const res = await client.migrateOkfV03(kbId, {
      dryRun: Boolean(b["dry-run"]),
      portableLinks: Boolean(b["portable-links"]),
      commitMessage: s.message?.trim() || undefined,
    });
    if (b.json) return A.printJson(res);
    A.outLines(
      `Migrate OKF v0.3 [${res.dryRun ? "dry-run" : "applied"}] — KB ${res.kbId}`,
      `Migrated pages: ${res.migratedPages.length} | Portable links converted: ${res.portableLinksConverted} | Warnings: ${res.warnings.length} | Commit: ${res.commitSha ?? "(none)"}`,
      res.migratedPages.length
        ? `\nPages:\n${res.migratedPages.map((pg) => `  - ${pg}`).join("\n")}`
        : false,
      res.warnings.length
        ? `\nWarnings:\n${res.warnings.map((w) => `  - ${w}`).join("\n")}`
        : false,
    );
    return;
  }
  if (sub === "pull-patterns") {
    const sourceKbId = s.from?.trim();
    if (!sourceKbId)
      throw new A.CliError(
        `Option --from <sourceKbId> is required.\n\n${USAGE}`,
      );
    const res = await client.pullPatterns(kbId, {
      sourceKbId,
      prefix: s.prefix?.trim() || undefined,
      dryRun: Boolean(b["dry-run"]),
      overwrite: Boolean(b.overwrite),
    });
    if (b.json) return A.printJson(res);
    A.outLines(
      `Pull Patterns [${res.dryRun ? "dry-run" : "applied"}] — ${res.sourceKbId} -> ${res.targetKbId}`,
      `Pulled: ${res.pulled.length} | Skipped duplicates: ${res.skippedDuplicates.length} | Blocked: ${res.blocked.length}${res.commitSha ? ` | Commit: ${res.commitSha}` : ""}`,
      res.pulled.length
        ? `\nPulled:\n${res.pulled.map((pg) => `  - ${pg}`).join("\n")}`
        : false,
      res.skippedDuplicates.length
        ? `\nSkipped Duplicates:\n${A.formatTable(
            "PAGE|REASON",
            res.skippedDuplicates.map((d) => [d.page, d.reason]),
          )}`
        : false,
      res.blocked.length
        ? `\nBlocked:\n${A.formatTable(
            "PAGE|FINDINGS",
            res.blocked.map((x) => [x.page, x.findings.join("; ")]),
          )}`
        : false,
    );
    return;
  }
  if (sub === "update") {
    const patch = {
      ...(s.name?.trim() ? { name: s.name.trim() } : {}),
      ...(s.description !== undefined ? { description: s.description } : {}),
      ...(s.mode ? { mode: A.parseOptEnum(s.mode, MODES, "--mode") } : {}),
      ...(s.language?.trim() ? { language: s.language.trim() } : {}),
    };
    if (!Object.keys(patch).length)
      throw new A.CliError(
        "Provide at least one option to update (--name, --description, --mode, or --language).",
      );
    const { kb } = await client.rpc.kbs.update({
      params: { kbId },
      body: patch,
    });
    return done(
      { kb },
      `Updated KB ${kb.name} (${kb.id}, mode: ${kb.mode}, lang: ${kb.language})`,
    );
  }
  if (sub === "delete") {
    const res = await client.rpc.kbs.delete({ params: { kbId } });
    if ((await readStoredConfig())?.defaultKbId === kbId)
      await updateConfig({ defaultKbId: null });
    return done({ kbId, ...res }, `Deleted KB ${kbId}.`);
  }
  if (sub === "pages") {
    const { items: pages, pagination } = await client.pageOrAllRpc(
      async (query) => {
        const d = await client.listPages(kbId, query);
        return { items: d.pages, pagination: d.pagination };
      },
      p,
    );
    if (b.json) return A.printJson({ kbId, pages, pagination });
    return A.printTable(
      "PATH|TYPE|STATUS|SOURCES|TITLE",
      pages.map((pg) => [
        pg.path,
        pg.type,
        pg.status ?? "stable",
        String(pg.sources.length),
        pg.title,
      ]),
      `No OKF pages in KB ${kbId}.`,
      pagination,
    );
  }
  if (sub === "claims") {
    const raw = await client.getKbClaims(kbId);
    const pages = Array.isArray(raw.pages)
      ? Object.fromEntries(raw.pages.map((e) => [e.page, { claims: e.claims }]))
      : Object.fromEntries(
          Object.entries(raw.pages).map(([page, entry]) => [
            page,
            Array.isArray(entry) ? { claims: entry } : entry,
          ]),
        );
    if (b.json) return A.printJson({ kbId, pages, issues: raw.issues });
    const es = Object.entries(pages);
    A.out(
      `KB ${kbId}: ${es.reduce((sum, [, d]) => sum + d.claims.length, 0)} claims across ${es.length} pages, ${raw.issues.length} drift issue(s).`,
    );
    if (raw.issues.length)
      A.out(
        `\n${A.formatTable(
          "KIND|PAGE|CLAIM|RESOURCES",
          raw.issues.map((i) => [
            i.kind,
            i.page,
            i.claimId,
            i.resources.join(", "),
          ]),
        )}`,
      );
    return;
  }
  if (sub === "graph") {
    const res = await client.rpc.cachedKbRead.graph({ params: { kbId } });
    if (res.status !== 200 || !("edges" in res.body))
      throw new A.CliError(
        `Unexpected ${res.status} response from /api/v1/kbs/${kbId}/graph`,
      );
    const g = res.body;
    if (b.json) return A.printJson(g);
    A.out(
      `Knowledge Graph for ${kbId}: ${g.nodes.length} nodes, ${g.edges.length} edges, types: ${g.types.join(", ") || "(none)"}`,
    );
    if (g.nodes.length)
      A.out(
        `\n${A.formatTable(
          "PATH|TYPE|TITLE",
          g.nodes.map((n) => [n.id, n.type, n.title]),
        )}`,
      );
    return;
  }
  if (sub === "lint") {
    const res = await client.rpc.cachedKbRead.lint({ params: { kbId } });
    if (res.status !== 200)
      throw new A.CliError(
        `Unexpected ${res.status} response from /api/v1/kbs/${kbId}/lint`,
      );
    const d = res.body;
    const wantedPages = d.wantedPages;
    if (b.json)
      return A.printJson({
        kbId,
        pageCount: d.pageCount,
        warnings: d.warnings,
        wantedPages,
      });
    A.out(
      `Lint report for KB ${kbId}: ${d.pageCount} page(s), ${d.warnings.length} warning(s), ${wantedPages.length} wanted page(s).`,
    );
    if (!d.warnings.length && !wantedPages.length)
      return A.out("All OKF lint checks passed with no warnings.");
    const grp = new Map<string, S.OkfLintWarningDto[]>();
    for (const w of d.warnings)
      (grp.get(w.code) ?? (grp.set(w.code, []), grp.get(w.code)!)).push(w);
    for (const code of [
      ...LINT_ORDER,
      ...[...grp.keys()].filter((c) => !LINT_ORDER.includes(c)),
    ]) {
      const items = grp.get(code);
      if (items?.length)
        A.out(
          `\n[${code}] (${items.length}):\n${A.formatTable(
            "PAGE|TARGET|MESSAGE",
            items.map((w) => [
              w.page,
              w.target ?? w.staleAfter ?? "-",
              w.message,
            ]),
          )}`,
        );
    }
    if (wantedPages.length) {
      const top = [...wantedPages]
        .sort((x, y) => y.count - x.count)
        .slice(0, 20);
      A.out(
        `\nTop Wanted Pages (${top.length}):\n${A.formatTable(
          "TARGET|REFS|REFERENCED BY",
          top.map((w) => [
            w.target,
            String(w.count),
            w.referencedBy.join(", "),
          ]),
        )}`,
      );
    }
    return;
  }
  if (sub === "reindex") {
    const r = await client.rpc.kbs.reindex({ params: { kbId } });
    return done(
      r,
      `Reindexed KB ${r.kbId}: ${r.pageCount} page(s), ${r.sectionCount} section(s)`,
    );
  }
  const target = A.reqPos(
    pos,
    `Missing <bundleJsonOrDir> argument.\n\n${USAGE}`,
  );
  const mode = A.parseOptEnum(s.mode, ["merge", "replace"] as const, "--mode");
  const resolved = path.resolve(target);
  const st = await lstat(resolved).catch(() => {
    throw new A.CliError(`Path not found: ${resolved}`);
  });
  if (st.isSymbolicLink())
    throw new A.CliError(`Symbolic links are not allowed: ${resolved}`);
  let files: ImportOkfFile[] = [];
  let jsonPortable: boolean | undefined;
  if (st.isDirectory()) {
    const realRoot = await realpath(resolved);
    await collectBundleFiles(realRoot, realRoot, "", files);
  } else if (st.isFile()) {
    const val = IMPORT_SC.safeParse(
      A.parseJson(
        await readFile(resolved, "utf8"),
        `Failed to parse JSON bundle "${resolved}"`,
      ),
    );
    if (!val.success)
      throw new A.CliError(
        `Invalid OKF bundle JSON "${resolved}": expected { files: [{ path, content }] }.`,
      );
    if (typeof val.data.portable === "boolean")
      jsonPortable = val.data.portable;
    files = val.data.files.map((f) => ({
      path: f.path.replace(/\\/gu, "/").replace(/^\/+/u, ""),
      content: f.content,
      ...(f.encoding ? { encoding: f.encoding } : {}),
    }));
  } else
    throw new A.CliError(
      `Target must be a JSON bundle file or directory: ${resolved}`,
    );
  if (!files.length)
    throw new A.CliError(`No importable bundle files found in "${resolved}".`);
  const hasPortableFiles = files.some((f) => {
    const norm = f.path
      .trim()
      .replace(/\\/gu, "/")
      .replace(/^\/+/u, "")
      .toLowerCase();
    return !norm.endsWith(".md") || /^(?:raw|bundle|logs)\//u.test(norm);
  });
  const portable =
    b.portable !== undefined
      ? b.portable
      : jsonPortable !== undefined
        ? jsonPortable
        : hasPortableFiles
          ? true
          : undefined;
  const res = await client.rpc.kbs.importOkf({
    params: { kbId },
    body: {
      files,
      mode,
      ...(portable !== undefined ? { portable } : {}),
      commitMessage: s.message?.trim() || undefined,
    },
  });
  return done(
    res,
    `Imported OKF bundle into KB ${res.kbId} (mode: ${res.mode})\n  Imported files: ${res.importedFiles}\n  Removed files:  ${res.removedFiles}\n  Pages indexed:  ${res.pageCount} (${res.sectionCount} sections)\n  Commit SHA:     ${res.commitSha ?? "(no changes)"}`,
  );
}
