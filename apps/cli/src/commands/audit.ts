import * as S from "@okf-kb/shared";
import * as A from "../args.js";
import { createClient, toContractPaginationQuery } from "../client.js";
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
  const role = A.parseOptEnum(p.strings.role, S.RBAC_ROLES, "--role");
  const authType = A.parseOptEnum(
    p.strings["auth-type"],
    S.AUTH_TYPES,
    "--auth-type",
  );
  const { config, client } = await createClient();
  const wsId = p.strings.workspace?.trim() || config.workspaceId;
  const pgQuery = toContractPaginationQuery({
    ...pg,
    limit,
    q: p.strings.q?.trim() || undefined,
  });
  const { logs, pagination } = await client.rpc.workspaces.listAuditLogs({
    params: { wsId },
    query:
      pgQuery || role !== undefined || authType !== undefined
        ? {
            ...pgQuery,
            ...(role !== undefined ? { role } : {}),
            ...(authType !== undefined ? { authType } : {}),
          }
        : undefined,
  });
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
