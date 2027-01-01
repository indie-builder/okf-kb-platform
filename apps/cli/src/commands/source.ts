import type * as S from "@okf-kb/shared";
import * as A from "../args.js";
import { createKbClient } from "../client.js";
const USAGE = `Usage: okfkb source <subcommand> [options]
Subcommands:
  list [--kb <kbId>] [--page <n>] [--page-size <n>] [--sort-order asc|desc] [--all] [--json]
  read <sourceId> [--kb <kbId>] [--json]
  sync <sourceId> [--kb <kbId>] [--json]  |  delete <sourceId> [--kb <kbId>] [--json]
  chunks <sourceId> [--kb <kbId>] [--page <n>] [--page-size <n>] [--sort-order asc|desc] [--all] [--json]`;
export async function sourceCommand(argv: readonly string[]): Promise<void> {
  const m = A.matchSub(argv, USAGE, "source", {
    list: `all:b ${A.KB_PAGE_OPT_SPEC}`,
    read: A.KB_OPT_SPEC,
    sync: A.KB_OPT_SPEC,
    chunks: `all:b ${A.KB_PAGE_OPT_SPEC}`,
    delete: A.KB_OPT_SPEC,
  });
  if (!m) return;
  const { sub, p, s, b, pos } = m;
  const { client, kbId } = await createKbClient(s.kb);
  if (sub === "list") {
    const { items: sources, pagination } = await client.pageOrAllRpc(
      async (query) => {
        const d = await client.rpc.kbs.listSources({
          params: { kbId },
          query,
        });
        return { items: d.sources, pagination: d.pagination };
      },
      p,
    );
    if (b.json) return A.printJson({ kbId, sources, pagination });
    return A.printTable(
      "ID|NAME|TYPE|STATUS|UPDATED|URI",
      sources.map((x) => [
        x.id,
        x.name,
        x.type,
        x.status,
        x.lastSyncedAt ?? x.updatedAt,
        x.uri ?? "-",
      ]),
      `No data sources found in KB ${kbId}.`,
      pagination,
    );
  }
  const sid = A.reqPos(pos, `Source ID is required.\n\n${USAGE}`);
  if (sub === "read") {
    const res = await client.rpc.kbs.getSourceContent({
      params: { kbId, sourceId: sid },
    });
    if (b.json) return A.printJson({ kbId, ...res });
    process.stdout.write(res.markdown);
    return;
  }
  if (sub === "sync") {
    const res = await client.rpc.kbs.syncSource({
      params: { kbId, sourceId: sid },
    });
    if (b.json) return A.printJson({ kbId, ...res });
    A.out(
      `Synced source ${res.source.name} (${res.source.id}) [status: ${res.source.status}] — ${res.driftIssues.length} drift issue(s)`,
    );
    if (res.driftIssues.length)
      A.out(
        `\n${A.formatTable(
          "KIND|PAGE|CLAIM|RESOURCES",
          res.driftIssues.map((i) => [
            i.kind,
            i.page,
            i.claimId,
            i.resources.join(", "),
          ]),
        )}`,
      );
    return;
  }
  if (sub === "chunks") {
    let source!: S.DataSource;
    const { items: chunks, pagination } = await client.pageOrAllRpc(
      async (query) => {
        const d = await client.rpc.kbs.listSourceChunks({
          params: { kbId, sourceId: sid },
          query,
        });
        source = d.source;
        return { items: d.chunks, pagination: d.pagination };
      },
      p,
      50,
    );
    if (b.json) return A.printJson({ kbId, source, chunks, pagination });
    A.out(
      `Source ${source.name} (${source.id}, type: ${source.type}, status: ${source.status}) — ${chunks.length} chunk(s)`,
    );
    for (const c of chunks)
      A.out(
        `\n[#${c.chunkIndex}] (${c.id})${c.heading ? ` — ${c.heading}` : ""}\n  ${A.trunc(c.content, 203)}`,
      );
    if (pagination)
      A.out(
        `${chunks.length ? "\n" : ""}${A.formatPaginationFooter(pagination)}`,
      );
    return;
  }
  const res = await client.rpc.kbs.deleteSource({
    params: { kbId, sourceId: sid },
  });
  return b.json
    ? A.printJson({ kbId, sourceId: sid, ...res })
    : A.out(`Deleted source ${sid} from KB ${kbId}.`);
}
