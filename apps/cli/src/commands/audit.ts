import {
  formatTable,
  parseCliArgs,
  parsePositiveInt,
  printJson,
} from "../args.js";
import { OkfKbClient } from "../client.js";
import { loadConfig } from "../config.js";

const AUDIT_USAGE = `Usage: okfkb audit [--workspace <wsId>] [--limit <n>] [--json]

Displays recent workspace governance audit logs.

Options:
  --workspace <wsId>   Target workspace ID (defaults to active workspace)
  --limit <n>          Maximum number of audit entries to fetch (default: 50)
  --json               Output raw JSON`;

export async function auditCommand(argv: readonly string[]): Promise<void> {
  const parsed = parseCliArgs(argv, {
    workspace: { type: "string", short: "w" },
    limit: { type: "string", short: "n" },
    json: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  });

  if (parsed.booleans.help) {
    process.stdout.write(`${AUDIT_USAGE}\n`);
    return;
  }

  const limit = parsed.strings.limit
    ? parsePositiveInt(parsed.strings.limit, "limit")
    : 50;

  const config = await loadConfig();
  const workspaceId = parsed.strings.workspace?.trim() || config.workspaceId;
  const client = new OkfKbClient(config);
  const logs = await client.listAuditLogs(workspaceId, limit);

  if (parsed.booleans.json) {
    printJson({ workspaceId, limit, logs });
    return;
  }

  if (logs.length === 0) {
    process.stdout.write(`No audit logs found for workspace ${workspaceId}.\n`);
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
}
