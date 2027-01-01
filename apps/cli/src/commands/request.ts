import * as A from "../args.js";
import { createKbClient, toContractPaginationQuery } from "../client.js";

const USAGE = `Usage: okfkb request <subcommand> [--kb <kbId>] [--json]
  submit <question>    Send this question to library maintainers
  list [--team] [--status open|answered] [--q <query>] [--page <n>] [--page-size <n>]
  reply <requestId> --answer <text> [--source-page <path>]`;

export async function requestCommand(argv: readonly string[]) {
  const m = A.matchSub(argv, USAGE, "request", {
    submit: A.KB_OPT_SPEC,
    list: `team:b status:s q:s:q page:s page-size:s ${A.KB_OPT_SPEC}`,
    reply: `answer:s source-page:s ${A.KB_OPT_SPEC}`,
  });
  if (!m) return;
  const { sub, s, b, pos } = m;
  const { client, kbId } = await createKbClient(s.kb);
  if (sub === "list") {
    const status = A.parseOptEnum(
      s.status,
      ["open", "answered"] as const,
      "--status",
    );
    const data = await client.rpc.kbs.listRequests({
      params: { kbId },
      query: {
        ...toContractPaginationQuery({
          q: s.q?.trim() || undefined,
          page: A.parseOptInt(s.page, "page"),
          pageSize: A.parseOptInt(s["page-size"], "page-size"),
        }),
        ...(status !== undefined ? { status } : {}),
        scope: b.team ? "team" : "mine",
      },
    });
    if (b.json) return A.printJson({ kbId, ...data });
    if (!data.items.length) return A.out("No knowledge requests found.");
    for (const item of data.items)
      A.outLines(
        `[${item.answer ? "answered" : "open"}] ${item.id}  ${item.question}`,
        item.answer,
        item.sourcePage && "  " + item.sourcePage,
        "",
      );
    A.out(
      `Page ${data.pagination.page} of ${data.pagination.totalPages} · ${data.pagination.total} requests`,
    );
    return;
  }
  const reply = sub === "reply";
  const question = pos.join(" ").trim();
  if (!question || (reply && !s.answer?.trim())) throw new A.CliError(USAGE);
  const { request } = reply
    ? await client.rpc.kbs.replyToRequest({
        params: { kbId, requestId: pos[0]! },
        body: { answer: s.answer!, sourcePage: s["source-page"] },
      })
    : await client.rpc.kbs.createRequest({
        params: { kbId },
        body: { question },
      });
  if (b.json) return A.printJson({ request });
  A.out(`${reply ? "Answered" : "Submitted"} ${request.id} in ${kbId}.`);
}
