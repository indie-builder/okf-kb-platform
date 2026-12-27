import * as S from "@okf-kb/shared";
import * as A from "../args.js";
import { createKbClient, K, wpg } from "../client.js";
import { printProvenance } from "./read.js";
const USAGE = `Usage: okfkb page <subcommand> [options]
Subcommands:
  read <path> [--kb <kbId>] [--provenance] [--json]  |  delete <path> [--kb <kbId>] [--json]
  put <path> [--file <localFile> | --stdin] [--message <msg>] [--author-name <name>] [--author-email <email>] [--kb <kbId>] [--json]
  history [path] [--kb <kbId>] [--page <n>] [--page-size <n>] [--sort-order asc|desc] [--json]
  diff <path> --from <sha> [--to <sha>] [--kb <kbId>] [--json]
  rollback <path> --to <sha> [--message <msg>] [--author-name <name>] [--author-email <email>] [--kb <kbId>] [--json]
  move <fromPath> <toPath> [--kb <kbId>] [--no-rewrite-links] [--message <msg>] [--json]`;
export async function pageCommand(argv: readonly string[]): Promise<void> {
  const m = A.matchSub(argv, USAGE, "page", {
    read: `provenance:b:p ${A.KB_OPT_SPEC}`,
    put: `file:s:f stdin:b message:s:m author-name:s author-email:s ${A.KB_OPT_SPEC}`,
    delete: A.KB_OPT_SPEC,
    history: A.KB_PAGE_OPT_SPEC,
    diff: `from:s to:s ${A.KB_OPT_SPEC}`,
    rollback: `to:s message:s:m author-name:s author-email:s ${A.KB_OPT_SPEC}`,
    move: `no-rewrite-links:b message:s:m ${A.KB_OPT_SPEC}`,
  });
  if (!m) return;
  const { sub, p, s, b, pos } = m;
  const { client, kbId } = await createKbClient(s.kb);
  const reqPath = () => A.reqPos(pos, `Page <path> is required.\n\n${USAGE}`);
  if (sub === "read") {
    const res = await client.getPageContent(kbId, reqPath());
    if (b.json) return A.printJson({ kbId, ...res });
    process.stdout.write(
      res.page.markdown.endsWith("\n")
        ? res.page.markdown
        : `${res.page.markdown}\n`,
    );
    if (b.provenance) printProvenance(res.page.sources, res.claims);
    return;
  }
  if (sub === "put") {
    const pagePath = reqPath();
    const markdown = await A.readMarkdownInput(p, USAGE);
    const res = await client.req<{
      page: S.OkfPage;
      validation: unknown;
      repaired: boolean;
    }>("PUT", K(kbId, "/pages/content"), {
      body: {
        path: pagePath,
        markdown,
        commitMessage: s.message?.trim() || undefined,
        authorName: s["author-name"]?.trim() || undefined,
        authorEmail: s["author-email"]?.trim() || undefined,
      },
    });
    return b.json
      ? A.printJson({ kbId, ...res })
      : A.out(
          `Saved page ${res.page.path} (${res.page.title}) [version: ${res.page.versionHash.slice(0, 12)}]${res.repaired ? " [frontmatter repaired]" : ""}`,
        );
  }
  if (sub === "delete") {
    const pagePath = reqPath();
    const res = await client.d(K(kbId, "/pages/content"), { path: pagePath });
    return b.json
      ? A.printJson({ kbId, path: pagePath, ...res })
      : A.out(`Deleted page ${pagePath} from KB ${kbId}.`);
  }
  if (sub === "history") {
    const pagePath = pos[0]?.trim() || undefined;
    const { revisions, pagination } = await client.g(
      K(kbId, "/pages/history"),
      wpg("revisions", S.PageRevisionSchema),
      { ...A.parsePagination(s, 50), path: pagePath },
    );
    if (b.json)
      return A.printJson({ kbId, path: pagePath, revisions, pagination });
    return A.printTable(
      "SHA|COMMITTED AT|AUTHOR|MESSAGE",
      revisions.map((r) => [r.sha, r.committedAt, r.authorName, r.message]),
      `No revision history found${pagePath ? ` for ${pagePath}` : ""} in KB ${kbId}.`,
      pagination,
    );
  }
  if (sub === "diff") {
    const pagePath = reqPath();
    const fromSha = s.from?.trim();
    if (!fromSha)
      throw new A.CliError(`Option --from <sha> is required.\n\n${USAGE}`);
    const diff = await client.u(
      "GET",
      K(kbId, "/pages/diff"),
      "diff",
      S.PageDiffSchema,
      undefined,
      { path: pagePath, from: fromSha, to: s.to?.trim() || "HEAD" },
    );
    if (b.json) return A.printJson({ kbId, diff });
    A.out(
      `Diff ${diff.pagePath} (${diff.fromSha}..${diff.toSha}) +${diff.additions} -${diff.deletions}`,
    );
    if (diff.unifiedDiff)
      process.stdout.write(
        diff.unifiedDiff.endsWith("\n")
          ? diff.unifiedDiff
          : `${diff.unifiedDiff}\n`,
      );
    return;
  }
  if (sub === "rollback") {
    const pagePath = reqPath();
    const revisionSha = s.to?.trim();
    if (!revisionSha)
      throw new A.CliError(`Option --to <sha> is required.\n\n${USAGE}`);
    const page = await client.u(
      "POST",
      K(kbId, "/pages/rollback"),
      "page",
      S.OkfPageSchema,
      {
        path: pagePath,
        revisionSha,
        message: s.message?.trim() || undefined,
        authorName: s["author-name"]?.trim() || undefined,
        authorEmail: s["author-email"]?.trim() || undefined,
      },
    );
    return b.json
      ? A.printJson({ kbId, page })
      : A.out(
          `Rolled back page ${page.path} to ${revisionSha} [version: ${page.versionHash.slice(0, 12)}]`,
        );
  }
  const [fromPath, toPath] = [pos[0]?.trim(), pos[1]?.trim()];
  if (!fromPath || !toPath)
    throw new A.CliError(
      `Both <fromPath> and <toPath> are required.\n\n${USAGE}`,
    );
  const res = await client.p(
    K(kbId, "/pages/move"),
    S.MoveOkfPageResponseSchema,
    {
      fromPath,
      toPath,
      rewriteLinks: b["no-rewrite-links"] ? false : undefined,
      commitMessage: s.message?.trim() || undefined,
    },
  );
  return b.json
    ? A.printJson(res)
    : A.out(
        `Moved page ${res.fromPath} -> ${res.toPath} in KB ${res.kbId}\n  Rewritten pages (${res.rewrittenPages.length}): ${res.rewrittenPages.join(", ") || "(none)"}\n  Commit SHA: ${res.commitSha ?? "(none)"}`,
      );
}
