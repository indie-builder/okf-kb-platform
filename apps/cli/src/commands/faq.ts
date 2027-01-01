import * as A from "../args.js";
import { createKbClient, toContractPaginationQuery } from "../client.js";
const USAGE = `Usage: okfkb faq <subcommand> [options]
Subcommands:
  list [--kb <kbId>] [--q <query>] [--page <n>] [--page-size <n>] [--json]
  add --question <q> --answer <a> [--similar <q2>]... [--source-page <path>] [--tags <csv>] [--kb <kbId>] [--json]
  delete <faqId> [--kb <kbId>] [--json]`;
export async function faqCommand(argv: readonly string[]): Promise<void> {
  const m = A.matchSub(argv, USAGE, "faq", {
    list: `q:s:q page:s page-size:s ${A.KB_OPT_SPEC}`,
    add: `question:s answer:s similar:m source-page:s tags:m ${A.KB_OPT_SPEC}`,
    delete: A.KB_OPT_SPEC,
  });
  if (!m) return;
  const { sub, s, b, pos, ms } = m;
  const { client, kbId } = await createKbClient(s.kb);
  if (sub === "list") {
    const q = s.q?.trim() || undefined;
    const res = await client.rpc.kbs.listFaqs({
      params: { kbId },
      query: toContractPaginationQuery({
        q,
        page: A.parseOptInt(s.page, "page"),
        pageSize: A.parseOptInt(s["page-size"], "page-size"),
      }),
    });
    if (b.json) return A.printJson({ kbId, ...res });
    return A.printTable(
      "ID|STATUS|HITS|SIMILAR|QUESTION|TAGS|SOURCE PAGE",
      res.items.map((i) => [
        i.id,
        i.enabled ? "enabled" : "disabled",
        String(i.hitCount),
        String(i.similarQuestions.length),
        A.trunc(i.question, 48),
        i.tags.join(",") || "-",
        i.sourcePage?.trim() || "-",
      ]),
      `No FAQs found in KB ${kbId}${q ? ` matching "${q}"` : ""}.`,
      res.pagination,
    );
  }
  if (sub === "add") {
    const [question, answer] = [s.question?.trim(), s.answer?.trim()];
    if (!question || !answer)
      throw new A.CliError(
        `Options --question and --answer are both required.\n\n${USAGE}`,
      );
    const similarQuestions = [
      ...new Set((ms.similar ?? []).map((x) => x.trim()).filter(Boolean)),
    ];
    const tags = [...new Set((ms.tags ?? []).flatMap(A.splitCsv))];
    const { faq } = await client.rpc.kbs.createFaq({
      params: { kbId },
      body: {
        question,
        answer,
        similarQuestions: similarQuestions.length
          ? similarQuestions
          : undefined,
        sourcePage: s["source-page"]?.trim() || undefined,
        tags: tags.length ? tags : undefined,
      },
    });
    if (b.json) return A.printJson({ kbId, faq });
    return A.outLines(
      `Created FAQ ${faq.id} in KB ${kbId}`,
      `  Question:    ${faq.question}`,
      `  Similar:     ${faq.similarQuestions.join(" | ") || "-"}`,
      `  Tags:        ${faq.tags.join(", ") || "-"}`,
      `  Source Page: ${faq.sourcePage ?? "-"}`,
    );
  }
  const faqId = A.reqPos(pos, `FAQ <faqId> is required.\n\n${USAGE}`);
  const res = await client.rpc.kbs.deleteFaq({ params: { kbId, faqId } });
  return b.json
    ? A.printJson({ kbId, faqId, ...res })
    : A.out(`Deleted FAQ ${faqId} from KB ${kbId}.`);
}
