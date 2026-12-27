import {
  API_KEY_SCOPES,
  ApiKeyScopeSchema,
  RbacRoleSchema,
  USAGE_EVENT_KINDS,
  type ApiKeyScope,
} from "@okf-kb/shared";
import {
  CliError,
  formatPaginationFooter,
  formatTable,
  maskSecret,
  parseCliArgs,
  parsePositiveInt,
  parseSortOrder,
  printJson,
} from "../args.js";
import { OkfKbClient, type ListPaginationParams } from "../client.js";
import { loadConfig, updateConfig } from "../config.js";

const WORKSPACE_USAGE = `Usage: okfkb workspace <subcommand> [options]

Subcommands:
  list [--page <n>] [--page-size <n>] [--sort-order asc|desc] [--all]
                                                  List accessible workspaces
  create <name> [--slug <slug>] [--description <desc>] [--use]
                                                  Create a workspace
  use <wsId>                                      Set active workspace in config
  usage [wsId] [--days <n>] [--json]              Show workspace token usage and quota summary
  api-key <list|create|revoke> [options]          Manage workspace API keys

Options:
  --page <n>                                      Page number (1-based)
  --page-size <n>                                 Items per page (default: 100)
  --sort-order asc|desc                           Sort direction
  --all                                           Fetch all pages automatically
  --json                                          Output raw JSON`;

const API_KEY_USAGE = `Usage: okfkb api-key <subcommand> [options]
   or: okfkb workspace api-key <subcommand> [options]

Subcommands:
  list [--workspace <wsId>] [--page <n>] [--page-size <n>] [--sort-order asc|desc] [--all] [--json]
      List API keys in the workspace
  create <name> [--workspace <wsId>] [--role owner|admin|editor|viewer] [--scopes <csv>] [--allowed-kbs <csv>] [--expires-at <iso>] [--json]
      Create a new workspace API key (prints secret once)
  revoke <keyId> [--workspace <wsId>] [--json]
      Revoke an existing workspace API key

Valid Scopes:
  ${API_KEY_SCOPES.join(", ")}`;

export async function apiKeyCommand(argv: readonly string[]): Promise<void> {
  const sub = argv[0];
  if (!sub || sub === "--help" || sub === "-h" || sub === "help") {
    process.stdout.write(`${API_KEY_USAGE}\n`);
    return;
  }

  if (sub === "list") {
    const parsed = parseCliArgs(argv.slice(1), {
      workspace: { type: "string", short: "w" },
      page: { type: "string" },
      "page-size": { type: "string" },
      "sort-order": { type: "string" },
      all: { type: "boolean" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${API_KEY_USAGE}\n`);
      return;
    }

    const paginationParams: ListPaginationParams = {
      ...(parsed.strings.page
        ? { page: parsePositiveInt(parsed.strings.page, "page") }
        : {}),
      pageSize: parsed.strings["page-size"]
        ? parsePositiveInt(parsed.strings["page-size"], "page-size")
        : 100,
      ...(parsed.strings["sort-order"]
        ? { sortOrder: parseSortOrder(parsed.strings["sort-order"]) }
        : {}),
    };

    const config = await loadConfig();
    const workspaceId = parsed.strings.workspace?.trim() || config.workspaceId;
    const client = new OkfKbClient(config);
    const { apiKeys, pagination } = parsed.booleans.all
      ? {
          apiKeys: await client.listApiKeys(workspaceId),
          pagination: undefined,
        }
      : await client.listApiKeysPage(workspaceId, paginationParams);

    if (parsed.booleans.json) {
      printJson({
        workspaceId,
        apiKeys,
        ...(pagination ? { pagination } : {}),
      });
      return;
    }

    if (apiKeys.length === 0) {
      process.stdout.write(`No API keys in workspace ${workspaceId}.\n`);
      if (pagination) {
        process.stdout.write(`${formatPaginationFooter(pagination)}\n`);
      }
      return;
    }

    const rows = apiKeys.map((key) => [
      key.id,
      key.name,
      key.prefix,
      key.role,
      key.scopes && key.scopes.length > 0 ? key.scopes.join(",") : "all",
      key.allowedKbIds && key.allowedKbIds.length > 0
        ? key.allowedKbIds.join(",")
        : "all",
      key.revokedAt ? "revoked" : "active",
      key.lastUsedAt ?? "-",
      key.expiresAt ?? "-",
    ]);
    process.stdout.write(
      `${formatTable(["ID", "NAME", "PREFIX", "ROLE", "SCOPES", "ALLOWED KBS", "STATUS", "LAST USED", "EXPIRES"], rows)}\n`,
    );
    if (pagination) {
      process.stdout.write(`${formatPaginationFooter(pagination)}\n`);
    }
    return;
  }

  if (sub === "create") {
    const parsed = parseCliArgs(argv.slice(1), {
      workspace: { type: "string", short: "w" },
      role: { type: "string", short: "r" },
      scope: { type: "string", multiple: true },
      scopes: { type: "string", multiple: true },
      "allowed-kbs": { type: "string", multiple: true },
      "expires-at": { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${API_KEY_USAGE}\n`);
      return;
    }

    const name = parsed.positionals.join(" ").trim();
    if (!name) {
      throw new CliError(`API key name is required.\n\n${API_KEY_USAGE}`);
    }

    const rawRole = parsed.strings.role;
    const roleParsed = rawRole ? RbacRoleSchema.safeParse(rawRole) : undefined;
    if (roleParsed && !roleParsed.success) {
      throw new CliError(
        `Invalid --role "${rawRole}". Expected owner, admin, editor, or viewer.`,
      );
    }

    const rawScopes = [
      ...(parsed.multiStrings.scope ?? []),
      ...(parsed.multiStrings.scopes ?? []),
    ]
      .flatMap((entry) => entry.split(","))
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    const uniqueRawScopes = [...new Set(rawScopes)];
    const scopes: ApiKeyScope[] = uniqueRawScopes.map((scope) => {
      const result = ApiKeyScopeSchema.safeParse(scope);
      if (!result.success) {
        throw new CliError(
          `Invalid scope "${scope}". Expected one of: ${API_KEY_SCOPES.join(", ")}.`,
        );
      }
      return result.data;
    });

    const allowedKbIds = [
      ...new Set(
        (parsed.multiStrings["allowed-kbs"] ?? [])
          .flatMap((entry) => entry.split(","))
          .map((entry) => entry.trim())
          .filter((entry) => entry.length > 0),
      ),
    ];

    const expiresAt = parsed.strings["expires-at"]?.trim() || undefined;
    if (expiresAt && Number.isNaN(Date.parse(expiresAt))) {
      throw new CliError(
        `Invalid --expires-at "${expiresAt}". Expected an ISO-8601 timestamp.`,
      );
    }

    const config = await loadConfig();
    const workspaceId = parsed.strings.workspace?.trim() || config.workspaceId;
    const client = new OkfKbClient(config);
    const created = await client.createApiKey(workspaceId, {
      name,
      ...(roleParsed?.success ? { role: roleParsed.data } : {}),
      ...(scopes.length > 0 ? { scopes } : {}),
      ...(allowedKbIds.length > 0 ? { allowedKbIds } : {}),
      ...(expiresAt ? { expiresAt } : {}),
    });

    if (parsed.booleans.json) {
      printJson(created);
      return;
    }

    process.stdout.write(
      [
        `Created API key ${created.apiKey.name} (${created.apiKey.id})`,
        `  Workspace:   ${created.apiKey.workspaceId}`,
        `  Role:        ${created.apiKey.role}`,
        `  Scopes:      ${created.apiKey.scopes && created.apiKey.scopes.length > 0 ? created.apiKey.scopes.join(", ") : "all (role default)"}`,
        `  Allowed KBs: ${created.apiKey.allowedKbIds && created.apiKey.allowedKbIds.length > 0 ? created.apiKey.allowedKbIds.join(", ") : "all"}`,
        ...(created.apiKey.expiresAt
          ? [`  Expires:     ${created.apiKey.expiresAt}`]
          : []),
        `  Prefix:      ${created.apiKey.prefix}`,
        `  Secret:      ${created.secretKey}`,
        `  Note:        Save this secret now; it will not be shown again.`,
      ].join("\n") + "\n",
    );
    return;
  }

  if (sub === "revoke") {
    const parsed = parseCliArgs(argv.slice(1), {
      workspace: { type: "string", short: "w" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${API_KEY_USAGE}\n`);
      return;
    }

    const keyId = parsed.positionals[0]?.trim();
    if (!keyId) {
      throw new CliError(`API key ID is required.\n\n${API_KEY_USAGE}`);
    }

    const config = await loadConfig();
    const workspaceId = parsed.strings.workspace?.trim() || config.workspaceId;
    const client = new OkfKbClient(config);
    const result = await client.revokeApiKey(workspaceId, keyId);

    if (parsed.booleans.json) {
      printJson({ workspaceId, keyId, ...result });
      return;
    }

    process.stdout.write(
      `Revoked API key ${keyId} in workspace ${workspaceId}.\n`,
    );
    return;
  }

  throw new CliError(`Unknown api-key subcommand: ${sub}\n\n${API_KEY_USAGE}`);
}

export async function workspaceCommand(argv: readonly string[]): Promise<void> {
  const sub = argv[0];
  if (!sub || sub === "--help" || sub === "-h" || sub === "help") {
    process.stdout.write(`${WORKSPACE_USAGE}\n`);
    return;
  }

  if (sub === "api-key") {
    await apiKeyCommand(argv.slice(1));
    return;
  }

  if (sub === "list") {
    const parsed = parseCliArgs(argv.slice(1), {
      page: { type: "string" },
      "page-size": { type: "string" },
      "sort-order": { type: "string" },
      all: { type: "boolean" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${WORKSPACE_USAGE}\n`);
      return;
    }

    const paginationParams: ListPaginationParams = {
      ...(parsed.strings.page
        ? { page: parsePositiveInt(parsed.strings.page, "page") }
        : {}),
      pageSize: parsed.strings["page-size"]
        ? parsePositiveInt(parsed.strings["page-size"], "page-size")
        : 100,
      ...(parsed.strings["sort-order"]
        ? { sortOrder: parseSortOrder(parsed.strings["sort-order"]) }
        : {}),
    };

    const config = await loadConfig();
    const client = new OkfKbClient(config);
    const { workspaces, pagination } = parsed.booleans.all
      ? { workspaces: await client.listWorkspaces(), pagination: undefined }
      : await client.listWorkspacesPage(paginationParams);

    if (parsed.booleans.json) {
      printJson({
        workspaces,
        activeWorkspaceId: config.workspaceId,
        ...(pagination ? { pagination } : {}),
      });
      return;
    }

    if (workspaces.length === 0) {
      process.stdout.write("No workspaces found.\n");
      if (pagination) {
        process.stdout.write(`${formatPaginationFooter(pagination)}\n`);
      }
      return;
    }

    const rows = workspaces.map((ws) => [
      ws.id === config.workspaceId ? "*" : "",
      ws.id,
      ws.slug,
      ws.name,
      ws.description ?? "",
    ]);
    process.stdout.write(
      `${formatTable(["", "ID", "SLUG", "NAME", "DESCRIPTION"], rows)}\n`,
    );
    if (pagination) {
      process.stdout.write(`${formatPaginationFooter(pagination)}\n`);
    }
    return;
  }

  if (sub === "create") {
    const parsed = parseCliArgs(argv.slice(1), {
      slug: { type: "string" },
      description: { type: "string", short: "d" },
      use: { type: "boolean" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${WORKSPACE_USAGE}\n`);
      return;
    }
    const name = parsed.positionals.join(" ").trim();
    if (!name) {
      throw new CliError("Workspace name is required.\n\n" + WORKSPACE_USAGE);
    }

    const config = await loadConfig();
    const client = new OkfKbClient(config);
    const workspace = await client.createWorkspace({
      name,
      ...(parsed.strings.slug ? { slug: parsed.strings.slug } : {}),
      ...(parsed.strings.description
        ? { description: parsed.strings.description }
        : {}),
    });

    if (parsed.booleans.use) {
      await updateConfig({ workspaceId: workspace.id, defaultKbId: null });
    }

    if (parsed.booleans.json) {
      printJson({ workspace, active: Boolean(parsed.booleans.use) });
      return;
    }

    process.stdout.write(
      `Created workspace ${workspace.name} (${workspace.id}, slug: ${workspace.slug})${parsed.booleans.use ? " [active]" : ""}\n`,
    );
    return;
  }

  if (sub === "use") {
    const parsed = parseCliArgs(argv.slice(1), {
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${WORKSPACE_USAGE}\n`);
      return;
    }
    const target = parsed.positionals[0]?.trim();
    if (!target) {
      throw new CliError("Workspace ID is required.\n\n" + WORKSPACE_USAGE);
    }

    const config = await loadConfig();
    const client = new OkfKbClient(config);
    const workspaces = await client.listWorkspaces();
    const match = workspaces.find(
      (ws) => ws.id === target || ws.slug === target,
    );
    if (!match) {
      const available = workspaces
        .map((ws) => `${ws.id} (${ws.slug})`)
        .join(", ");
      throw new CliError(
        `Workspace "${target}" not found.${available ? ` Available: ${available}` : ""}`,
      );
    }

    const switched = match.id !== config.workspaceId;
    const updated = await updateConfig({
      workspaceId: match.id,
      ...(switched ? { defaultKbId: null } : {}),
    });

    if (parsed.booleans.json) {
      const authType = updated.config.authType ?? "api_key";
      printJson({
        workspace: match,
        config: {
          serverUrl: updated.config.serverUrl,
          authType,
          ...(authType === "session"
            ? { token: maskSecret(updated.config.apiKey) }
            : { apiKey: maskSecret(updated.config.apiKey) }),
          workspaceId: updated.config.workspaceId,
          ...(updated.config.defaultKbId
            ? { defaultKbId: updated.config.defaultKbId }
            : {}),
        },
      });
      return;
    }

    process.stdout.write(
      `Active workspace set to ${match.name} (${match.id})\n`,
    );
    return;
  }

  if (sub === "usage") {
    const parsed = parseCliArgs(argv.slice(1), {
      days: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${WORKSPACE_USAGE}\n`);
      return;
    }

    const days = parsed.strings.days
      ? parsePositiveInt(parsed.strings.days, "days")
      : 30;
    const config = await loadConfig();
    const workspaceId = parsed.positionals[0]?.trim() || config.workspaceId;
    const client = new OkfKbClient(config);
    const usage = await client.getWorkspaceUsage(workspaceId, days);

    if (parsed.booleans.json) {
      printJson(usage);
      return;
    }

    const quotaLine =
      usage.monthlyQuotaTokens > 0
        ? `${usage.quotaExceeded ? "EXCEEDED" : "OK"} (${usage.totalTokens.toLocaleString("en-US")} / ${usage.monthlyQuotaTokens.toLocaleString("en-US")} tokens, ${((usage.totalTokens / usage.monthlyQuotaTokens) * 100).toFixed(1)}%)`
        : "Unlimited";

    process.stdout.write(
      [
        `Workspace Usage (${usage.workspaceId}) — Last ${usage.periodDays} day(s)`,
        `  Total Events:  ${usage.totalEvents.toLocaleString("en-US")}`,
        `  Total Tokens:  ${usage.totalTokens.toLocaleString("en-US")} (input: ${usage.totalInputTokens.toLocaleString("en-US")}, output: ${usage.totalOutputTokens.toLocaleString("en-US")})`,
        `  Quota Status:  ${quotaLine}`,
      ].join("\n") + "\n",
    );

    const byKindMap = new Map(usage.byKind.map((entry) => [entry.kind, entry]));
    const kindRows = USAGE_EVENT_KINDS.map((kind) => {
      const item = byKindMap.get(kind);
      return [
        kind,
        (item?.count ?? 0).toLocaleString("en-US"),
        (item?.inputTokens ?? 0).toLocaleString("en-US"),
        (item?.outputTokens ?? 0).toLocaleString("en-US"),
        (item?.totalTokens ?? 0).toLocaleString("en-US"),
      ];
    });
    process.stdout.write(
      `\nBreakdown by Kind:\n${formatTable(["KIND", "EVENTS", "INPUT TOKENS", "OUTPUT TOKENS", "TOTAL TOKENS"], kindRows)}\n`,
    );

    process.stdout.write("\nTop Knowledge Bases:\n");
    if (usage.byKb.length === 0) {
      process.stdout.write("  (none)\n");
    } else {
      const kbRows = usage.byKb.map((entry) => [
        entry.kbId,
        entry.totalEvents.toLocaleString("en-US"),
        entry.totalTokens.toLocaleString("en-US"),
      ]);
      process.stdout.write(
        `${formatTable(["KB ID", "EVENTS", "TOTAL TOKENS"], kbRows)}\n`,
      );
    }
    return;
  }

  throw new CliError(
    `Unknown workspace subcommand: ${sub}\n\n${WORKSPACE_USAGE}`,
  );
}
