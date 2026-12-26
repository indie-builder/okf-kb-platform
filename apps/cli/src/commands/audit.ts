import {
  formatPaginationFooter,
  formatTable,
  parseCliArgs,
  parsePositiveInt,
  parseSortOrder,
  printJson,
} from "../args.js";
import { OkfKbClient, type ListPaginationParams } from "../client.js";
import { loadConfig } from "../config.js";

const AUDIT_USAGE = `Usage: okfkb audit [--workspace <wsId>] [--limit <n>] [--page <n>] [--page-size <n>] [--sort-order asc|desc] [--json]

Displays recent workspace governance audit logs.

Options:
  --workspace <wsId>   Target workspace ID (defaults to active workspace)
  --limit <n>          Maximum number of audit entries to fetch
  --page <n>           Page number (1-based)
  --page-size <n>      Items per page
  --sort-order <dir>   Sort direction: asc | desc
  --json               Output raw JSON`;

export async function auditCommand(argv: readonly string[]): Promise<void> {
  const parsed = parseCliArgs(argv, {
    workspace: { type: "string", short: "w" },
    limit: { type: "string", short: "n" },
    page: { type: "string" },
    "page-size": { type: "string" },
    "sort-order": { type: "string" },
    json: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  });

  if (parsed.booleans.help) {
    process.stdout.write(`${AUDIT_USAGE}\n`);
    return;
  }

  const page = parsed.strings.page
    ? parsePositiveInt(parsed.strings.page, "page")
    : undefined;
  const pageSize = parsed.strings["page-size"]
    ? parsePositiveInt(parsed.strings["page-size"], "page-size")
    : undefined;
  const sortOrder = parsed.strings["sort-order"]
    ? parseSortOrder(parsed.strings["sort-order"])
    : undefined;
  const limit = parsed.strings.limit
    ? parsePositiveInt(parsed.strings.limit, "limit")
    : page === undefined && pageSize === undefined
      ? 50
      : undefined;

  const params: ListPaginationParams & { limit?: number } = {
    ...(page !== undefined ? { page } : {}),
    ...(pageSize !== undefined ? { pageSize } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(sortOrder !== undefined ? { sortOrder } : {}),
  };

  const config = await loadConfig();
  const workspaceId = parsed.strings.workspace?.trim() || config.workspaceId;
  const client = new OkfKbClient(config);
  const { logs, pagination } = await client.listAuditLogsPage(
    workspaceId,
    params,
  );

  if (parsed.booleans.json) {
    printJson({
      workspaceId,
      ...(limit !== undefined ? { limit } : {}),
      logs,
      ...(pagination ? { pagination } : {}),
    });
    return;
  }

  if (logs.length === 0) {
    process.stdout.write(`No audit logs found for workspace ${workspaceId}.\n`);
    if (pagination) {
      process.stdout.write(`${formatPaginationFooter(pagination)}\n`);
    }
    return;
  }

  const rows = logs.map((entry) => [
    entry.createdAt,
    entry.action,
    entry.resourceId
      ? `${entry.resourceType}:${entry.resourceId}`
      : entry.resourceType,
    entry.actorRole,
    entry.requestId ?? "-",
  ]);

  process.stdout.write(
    `${formatTable(["TIMESTAMP", "ACTION", "RESOURCE", "ROLE", "REQUEST ID"], rows)}\n`,
  );
  if (pagination) {
    process.stdout.write(`${formatPaginationFooter(pagination)}\n`);
  }
}
