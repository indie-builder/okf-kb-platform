import * as S from "@okf-kb/shared";
import * as A from "../args.js";
import { createClient, W } from "../client.js";
const AUDIT_USAGE = `Usage: okfkb audit [--workspace <wsId>] [--q <text>] [--role <role>] [--auth-type <type>] [--limit <n>] [--page <n>] [--page-size <n>] [--sort-order asc|desc] [--json]
Display recent workspace governance audit logs.`;
export async function auditCommand(argv: readonly string[]): Promise<void> {
  const p = A.parseOrHelp(
    argv,
    `workspace:s:w q:s role:s auth-type:s limit:s:n ${A.PAGE_OPT_SPEC}`,
    AUDIT_USAGE,
  );
  if (!p) return;
  const pg = A.parsePagination(p.strings);
  const limit =
    A.parseOptInt(p.strings.limit, "limit") ??
    (pg.page === undefined && pg.pageSize === undefined ? 50 : undefined);
  const { config, client } = await createClient();
  const wsId = p.strings.workspace?.trim() || config.workspaceId;
  const { logs, pagination } = await client.g(
    W(wsId, "/audit-logs"),
    S.AuditLogListResponseSchema,
    {
      ...pg,
      limit,
      q: p.strings.q,
      role: p.strings.role,
      authType: p.strings["auth-type"],
    },
  );
  if (p.booleans.json)
    return A.printJson({ workspaceId: wsId, limit, logs, pagination });
  A.printTable(
    "TIMESTAMP|ACTION|RESOURCE|ROLE|REQUEST ID",
    logs.map((e) => [
      e.createdAt,
      e.action,
      e.resourceId ? `${e.resourceType}:${e.resourceId}` : e.resourceType,
      e.actorRole,
      e.requestId ?? "-",
    ]),
    `No audit logs found for workspace ${wsId}.`,
    pagination,
  );
}
