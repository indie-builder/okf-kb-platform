import {
  ExternalConnectorTypeSchema,
  SyncConnectionStatusSchema,
  SyncModeSchema,
  type CompileJob,
  type ConnectorPluginManifest,
  type UpdateSyncConnectionInput,
} from "@okf-kb/shared";
import {
  CliError,
  formatPaginationFooter,
  formatTable,
  parseCliArgs,
  parsePositiveInt,
  parseSortOrder,
  printJson,
  type OptionSchema,
  type ParsedArgs,
} from "../args.js";
import { OkfKbClient, type ListPaginationParams } from "../client.js";
import { loadConfig, resolveKbId } from "../config.js";
import { waitForCompileJob } from "./compile.js";

const SYNC_USAGE = `Usage: okfkb sync <subcommand> [options]

Subcommands:
  plugins [--json]
      List all registered connector plugins (built-in + custom) and their required fields
  list [--kb <kbId>] [--page <n>] [--page-size <n>] [--sort-order asc|desc] [--json]
      List external sync connections for a knowledge base
  add <type> --name <name> [options]
      Create a sync connection for any registered plugin type (github, gitlab, feishu, lark, or custom)
  update <connId> [options]
      Update an existing sync connection's name, config, mode, status, or schedule
  pause <connId> [--kb <kbId>] [--json]
      Pause a sync connection
  resume <connId> [--kb <kbId>] [--json]
      Resume a paused sync connection
  browse [<connId> | --type <type> ...] [--parent <id>] [--kb <kbId>] [--json]
      Browse upstream resources for a saved connection or ad-hoc connector config
  test [<connId> | --type <type> ...] [--kb <kbId>] [--json]
      Test connectivity and credentials for a saved connection or ad-hoc connector config
  run <connId> [--kb <kbId>] [--mode incremental|full] [--wait] [--interval <ms>] [--max-wait <ms>] [--json]
      Trigger an external sync run (and optionally wait for any spawned OKF compile job)
  logs <connId> [--kb <kbId>] [--page <n>] [--page-size <n>] [--sort-order asc|desc] [--json]
      View sync run history for a connection
  delete <connId> [--kb <kbId>] [--json]
      Delete a sync connection

Connector Config Options (add / update / test --type / browse --type):
  --name <name>           Connection display name (required for add)
  --kb <kbId>             Target knowledge base ID (defaults to config defaultKbId)
  --repo-url <url>        GitHub/GitLab repository URL (auto-discovers owner/repo or projectId)
  --base-url <url>        Custom API base URL (GitHub Enterprise, self-hosted GitLab, Feishu/Lark)
  --owner <owner>         GitHub repository owner
  --repo <repo>           GitHub repository name
  --project-id <id>       GitLab project ID or path
  --branch <branch>       Git branch name
  --path <prefix>         Path prefix filter (repeatable)
  --ext <extension>       File extension filter (repeatable)
  --space-id <id>         Feishu/Lark Wiki space ID
  --folder-token <token>  Feishu/Lark Drive folder token
  --document-id <id>      Feishu/Lark document ID (repeatable)
  --token <token>         Personal access / API token
  --app-id <id>           Feishu/Lark app ID
  --app-secret <secret>   Feishu/Lark app secret
  --access-token <token>  Direct Feishu/Lark access token
  --config-json <json>    Arbitrary plugin config JSON object (for custom or built-in plugins)
  --set <key=value>       Set an individual plugin config key (repeatable)
  --mode <mode>           Default sync mode: incremental | full
  --status <status>       Connection status for update: active | paused | error
  --schedule <expr>       Sync schedule (e.g. every:1h or 5-field cron)
  --clear-schedule        Clear sync schedule (update only)
  --auto-compile          Enable automatic OKF v0.3 compile after sync changes (update)
  --no-auto-compile       Disable automatic OKF v0.3 compile after sync changes
  --sync-deletions        Delete KB sources removed upstream
  --no-sync-deletions     Keep KB sources removed upstream (update)
  --json                  Output raw JSON`;

const CONNECTOR_CONFIG_OPTIONS: OptionSchema = {
  "repo-url": { type: "string" },
  "base-url": { type: "string" },
  owner: { type: "string" },
  repo: { type: "string" },
  "project-id": { type: "string" },
  branch: { type: "string", short: "b" },
  path: { type: "string", multiple: true, short: "p" },
  ext: { type: "string", multiple: true },
  "space-id": { type: "string" },
  "folder-token": { type: "string" },
  "document-id": { type: "string", multiple: true },
  token: { type: "string" },
  "app-id": { type: "string" },
  "app-secret": { type: "string" },
  "access-token": { type: "string" },
  "config-json": { type: "string" },
  set: { type: "string", multiple: true },
};

function buildConnectorConfig(parsed: ParsedArgs): Record<string, unknown> {
  const connectorConfig: Record<string, unknown> = {};
  if (parsed.strings["config-json"]) {
    let decoded: unknown;
    try {
      decoded = JSON.parse(parsed.strings["config-json"]);
    } catch {
      throw new CliError("Option --config-json must contain valid JSON.");
    }
    if (!isPlainRecord(decoded)) {
      throw new CliError("Option --config-json must be a JSON object.");
    }
    Object.assign(connectorConfig, decoded);
  }

  for (const pair of parsed.multiStrings.set ?? []) {
    const [key, value] = parseKeyValuePair(pair);
    connectorConfig[key] = value;
  }

  if (parsed.strings["repo-url"]) {
    connectorConfig.repoUrl = parsed.strings["repo-url"];
  }
  if (parsed.strings["base-url"]) {
    connectorConfig.baseUrl = parsed.strings["base-url"];
  }
  if (parsed.strings.owner) connectorConfig.owner = parsed.strings.owner;
  if (parsed.strings.repo) connectorConfig.repo = parsed.strings.repo;
  if (parsed.strings["project-id"]) {
    connectorConfig.projectId = parsed.strings["project-id"];
  }
  if (parsed.strings.branch) connectorConfig.branch = parsed.strings.branch;
  if (parsed.multiStrings.path && parsed.multiStrings.path.length > 0) {
    connectorConfig.pathPrefixes = parsed.multiStrings.path;
  }
  if (parsed.multiStrings.ext && parsed.multiStrings.ext.length > 0) {
    connectorConfig.includeExtensions = parsed.multiStrings.ext;
  }
  if (parsed.strings["space-id"]) {
    connectorConfig.spaceId = parsed.strings["space-id"];
  }
  if (parsed.strings["folder-token"]) {
    connectorConfig.folderToken = parsed.strings["folder-token"];
  }
  if (
    parsed.multiStrings["document-id"] &&
    parsed.multiStrings["document-id"].length > 0
  ) {
    connectorConfig.documentIds = parsed.multiStrings["document-id"];
  }
  if (parsed.strings.token) connectorConfig.token = parsed.strings.token;
  if (parsed.strings["app-id"]) {
    connectorConfig.appId = parsed.strings["app-id"];
  }
  if (parsed.strings["app-secret"]) {
    connectorConfig.appSecret = parsed.strings["app-secret"];
  }
  if (parsed.strings["access-token"]) {
    connectorConfig.accessToken = parsed.strings["access-token"];
  }

  return connectorConfig;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseSetValue(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (
    (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
    (trimmed.startsWith("{") && trimmed.endsWith("}"))
  ) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      return raw;
    }
  }
  return raw;
}

function parseKeyValuePair(entry: string): [string, unknown] {
  const eqIndex = entry.indexOf("=");
  if (eqIndex <= 0) {
    throw new CliError(`Invalid --set "${entry}". Expected key=value format.`);
  }
  const key = entry.slice(0, eqIndex).trim();
  if (!key) {
    throw new CliError(`Invalid --set "${entry}". Key cannot be empty.`);
  }
  return [key, parseSetValue(entry.slice(eqIndex + 1))];
}

function formatPluginCapabilities(plugin: ConnectorPluginManifest): string {
  const enabled: string[] = [];
  if (plugin.capabilities.incremental) enabled.push("incremental");
  if (plugin.capabilities.browse) enabled.push("browse");
  if (plugin.capabilities.deletions) enabled.push("deletions");
  if (plugin.capabilities.webhook) enabled.push("webhook");
  return enabled.join(",") || "-";
}

function formatRequiredFields(plugin: ConnectorPluginManifest): string {
  const required = plugin.configFields
    .filter((field) => field.required)
    .map((field) => field.key);
  return required.length > 0 ? required.join(", ") : "(none)";
}

export async function syncCommand(argv: readonly string[]): Promise<void> {
  const sub = argv[0];
  if (!sub || sub === "--help" || sub === "-h" || sub === "help") {
    process.stdout.write(`${SYNC_USAGE}\n`);
    return;
  }

  if (sub === "plugins") {
    const parsed = parseCliArgs(argv.slice(1), {
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${SYNC_USAGE}\n`);
      return;
    }

    const config = await loadConfig();
    const client = new OkfKbClient(config);
    const plugins = await client.listConnectorPlugins();

    if (parsed.booleans.json) {
      printJson({ plugins });
      return;
    }

    if (plugins.length === 0) {
      process.stdout.write("No connector plugins registered.\n");
      return;
    }

    const rows = plugins.map((plugin) => [
      plugin.id,
      plugin.name,
      plugin.category,
      plugin.uriScheme,
      formatPluginCapabilities(plugin),
      formatRequiredFields(plugin),
    ]);
    process.stdout.write(
      `${formatTable(["ID", "NAME", "CATEGORY", "SCHEME", "CAPABILITIES", "REQUIRED FIELDS"], rows)}\n`,
    );
    return;
  }

  if (sub === "list") {
    const parsed = parseCliArgs(argv.slice(1), {
      kb: { type: "string" },
      page: { type: "string" },
      "page-size": { type: "string" },
      "sort-order": { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${SYNC_USAGE}\n`);
      return;
    }

    const paginationParams: ListPaginationParams = {
      ...(parsed.strings.page
        ? { page: parsePositiveInt(parsed.strings.page, "page") }
        : {}),
      ...(parsed.strings["page-size"]
        ? {
            pageSize: parsePositiveInt(
              parsed.strings["page-size"],
              "page-size",
            ),
          }
        : {}),
      ...(parsed.strings["sort-order"]
        ? { sortOrder: parseSortOrder(parsed.strings["sort-order"]) }
        : {}),
    };

    const config = await loadConfig();
    const kbId = resolveKbId(parsed.strings.kb, config);
    const client = new OkfKbClient(config);
    const { connections, pagination } = await client.listSyncConnectionsPage(
      kbId,
      paginationParams,
    );

    if (parsed.booleans.json) {
      printJson({
        kbId,
        connections,
        ...(pagination ? { pagination } : {}),
      });
      return;
    }

    if (connections.length === 0) {
      process.stdout.write(`No sync connections found for KB ${kbId}.\n`);
      if (pagination) {
        process.stdout.write(`${formatPaginationFooter(pagination)}\n`);
      }
      return;
    }

    const rows = connections.map((conn) => [
      conn.id,
      conn.name,
      conn.type,
      conn.status,
      conn.syncMode,
      conn.syncSchedule ?? "-",
      conn.autoCompile ? "yes" : "no",
      conn.lastSyncStatus
        ? `${conn.lastSyncStatus}${conn.lastSyncAt ? ` (${conn.lastSyncAt})` : ""}`
        : "-",
    ]);
    process.stdout.write(
      `${formatTable(["ID", "NAME", "TYPE", "STATUS", "MODE", "SCHEDULE", "AUTO-COMPILE", "LAST SYNC"], rows)}\n`,
    );
    if (pagination) {
      process.stdout.write(`${formatPaginationFooter(pagination)}\n`);
    }
    return;
  }

  if (sub === "add") {
    const parsed = parseCliArgs(argv.slice(1), {
      ...CONNECTOR_CONFIG_OPTIONS,
      name: { type: "string", short: "n" },
      kb: { type: "string" },
      mode: { type: "string", short: "m" },
      schedule: { type: "string" },
      "no-auto-compile": { type: "boolean" },
      "sync-deletions": { type: "boolean" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${SYNC_USAGE}\n`);
      return;
    }

    const rawType = parsed.positionals[0]?.trim().toLowerCase();
    if (!rawType) {
      throw new CliError(
        `Connector plugin <type> is required.\n\n${SYNC_USAGE}`,
      );
    }
    const typeParsed = ExternalConnectorTypeSchema.safeParse(rawType);
    if (!typeParsed.success) {
      throw new CliError(
        `Invalid connector type "${rawType}". Must match ^[a-z0-9][a-z0-9_-]*$.`,
      );
    }

    const name = parsed.strings.name?.trim();
    if (!name) {
      throw new CliError(`Missing required option --name.\n\n${SYNC_USAGE}`);
    }

    const syncModeRaw = parsed.strings.mode;
    const syncModeParsed = syncModeRaw
      ? SyncModeSchema.safeParse(syncModeRaw)
      : undefined;
    if (syncModeParsed && !syncModeParsed.success) {
      throw new CliError(
        `Invalid --mode "${syncModeRaw}". Expected incremental or full.`,
      );
    }

    const connectorConfig = buildConnectorConfig(parsed);

    const config = await loadConfig();
    const kbId = resolveKbId(parsed.strings.kb, config);
    const client = new OkfKbClient(config);

    const connection = await client.createSyncConnection(kbId, {
      name,
      type: typeParsed.data,
      config: connectorConfig,
      ...(syncModeParsed?.success ? { syncMode: syncModeParsed.data } : {}),
      ...(parsed.strings.schedule
        ? { syncSchedule: parsed.strings.schedule.trim() }
        : {}),
      autoCompile: !parsed.booleans["no-auto-compile"],
      ...(parsed.booleans["sync-deletions"] ? { syncDeletions: true } : {}),
    });

    if (parsed.booleans.json) {
      printJson({ connection });
      return;
    }

    process.stdout.write(
      [
        `Created sync connection ${connection.name} (${connection.id})`,
        `  KB:           ${connection.kbId}`,
        `  Type:         ${connection.type}`,
        `  Mode:         ${connection.syncMode}`,
        `  Schedule:     ${connection.syncSchedule ?? "(manual)"}`,
        `  Auto-compile: ${connection.autoCompile ? "enabled" : "disabled"}`,
        `  Credentials:  token=${connection.configSummary.hasToken ? "set" : "unset"}, appSecret=${connection.configSummary.hasAppSecret ? "set" : "unset"}`,
      ].join("\n") + "\n",
    );
    return;
  }

  if (sub === "update") {
    const parsed = parseCliArgs(argv.slice(1), {
      ...CONNECTOR_CONFIG_OPTIONS,
      name: { type: "string", short: "n" },
      kb: { type: "string" },
      mode: { type: "string", short: "m" },
      status: { type: "string" },
      schedule: { type: "string" },
      "clear-schedule": { type: "boolean" },
      "auto-compile": { type: "boolean" },
      "no-auto-compile": { type: "boolean" },
      "sync-deletions": { type: "boolean" },
      "no-sync-deletions": { type: "boolean" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${SYNC_USAGE}\n`);
      return;
    }

    const connId = parsed.positionals[0]?.trim();
    if (!connId) {
      throw new CliError(`Connection ID is required.\n\n${SYNC_USAGE}`);
    }

    const syncModeRaw = parsed.strings.mode;
    const syncModeParsed = syncModeRaw
      ? SyncModeSchema.safeParse(syncModeRaw)
      : undefined;
    if (syncModeParsed && !syncModeParsed.success) {
      throw new CliError(
        `Invalid --mode "${syncModeRaw}". Expected incremental or full.`,
      );
    }

    const statusRaw = parsed.strings.status;
    const statusParsed = statusRaw
      ? SyncConnectionStatusSchema.safeParse(statusRaw)
      : undefined;
    if (statusParsed && !statusParsed.success) {
      throw new CliError(
        `Invalid --status "${statusRaw}". Expected active, paused, or error.`,
      );
    }

    if (parsed.booleans["auto-compile"] && parsed.booleans["no-auto-compile"]) {
      throw new CliError(
        "Cannot specify both --auto-compile and --no-auto-compile.",
      );
    }
    if (
      parsed.booleans["sync-deletions"] &&
      parsed.booleans["no-sync-deletions"]
    ) {
      throw new CliError(
        "Cannot specify both --sync-deletions and --no-sync-deletions.",
      );
    }
    if (parsed.strings.schedule && parsed.booleans["clear-schedule"]) {
      throw new CliError(
        "Cannot specify both --schedule and --clear-schedule.",
      );
    }

    const connectorConfig = buildConnectorConfig(parsed);
    const patch: UpdateSyncConnectionInput = {
      ...(parsed.strings.name?.trim()
        ? { name: parsed.strings.name.trim() }
        : {}),
      ...(Object.keys(connectorConfig).length > 0
        ? { config: connectorConfig }
        : {}),
      ...(statusParsed?.success ? { status: statusParsed.data } : {}),
      ...(syncModeParsed?.success ? { syncMode: syncModeParsed.data } : {}),
      ...(parsed.booleans["clear-schedule"]
        ? { syncSchedule: null }
        : parsed.strings.schedule
          ? { syncSchedule: parsed.strings.schedule.trim() }
          : {}),
      ...(parsed.booleans["auto-compile"]
        ? { autoCompile: true }
        : parsed.booleans["no-auto-compile"]
          ? { autoCompile: false }
          : {}),
      ...(parsed.booleans["sync-deletions"]
        ? { syncDeletions: true }
        : parsed.booleans["no-sync-deletions"]
          ? { syncDeletions: false }
          : {}),
    };

    if (Object.keys(patch).length === 0) {
      throw new CliError(
        "Provide at least one field to update on the sync connection.",
      );
    }

    const config = await loadConfig();
    const kbId = resolveKbId(parsed.strings.kb, config);
    const client = new OkfKbClient(config);
    const connection = await client.updateSyncConnection(kbId, connId, patch);

    if (parsed.booleans.json) {
      printJson({ connection });
      return;
    }

    process.stdout.write(
      `Updated sync connection ${connection.name} (${connection.id}) [status: ${connection.status}, mode: ${connection.syncMode}, schedule: ${connection.syncSchedule ?? "(manual)"}]\n`,
    );
    return;
  }

  if (sub === "pause" || sub === "resume") {
    const parsed = parseCliArgs(argv.slice(1), {
      kb: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${SYNC_USAGE}\n`);
      return;
    }

    const connId = parsed.positionals[0]?.trim();
    if (!connId) {
      throw new CliError(`Connection ID is required.\n\n${SYNC_USAGE}`);
    }

    const nextStatus = sub === "pause" ? "paused" : "active";
    const config = await loadConfig();
    const kbId = resolveKbId(parsed.strings.kb, config);
    const client = new OkfKbClient(config);
    const connection = await client.updateSyncConnection(kbId, connId, {
      status: nextStatus,
    });

    if (parsed.booleans.json) {
      printJson({ connection });
      return;
    }

    process.stdout.write(
      `${sub === "pause" ? "Paused" : "Resumed"} sync connection ${connection.name} (${connection.id}) [status: ${connection.status}]\n`,
    );
    return;
  }

  if (sub === "browse") {
    const parsed = parseCliArgs(argv.slice(1), {
      ...CONNECTOR_CONFIG_OPTIONS,
      kb: { type: "string" },
      type: { type: "string", short: "t" },
      parent: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${SYNC_USAGE}\n`);
      return;
    }

    const config = await loadConfig();
    const kbId = resolveKbId(parsed.strings.kb, config);
    const client = new OkfKbClient(config);
    const parentId = parsed.strings.parent?.trim() || undefined;
    const rawType = parsed.strings.type?.trim().toLowerCase();

    let items;
    let label: string;
    if (rawType) {
      const typeParsed = ExternalConnectorTypeSchema.safeParse(rawType);
      if (!typeParsed.success) {
        throw new CliError(
          `Invalid connector type "${rawType}". Must match ^[a-z0-9][a-z0-9_-]*$.`,
        );
      }
      const connectorConfig = buildConnectorConfig(parsed);
      items = await client.browseSyncResourcesAdHoc(kbId, {
        type: typeParsed.data,
        config: connectorConfig,
        ...(parentId ? { parentId } : {}),
      });
      label = `${typeParsed.data} (ad-hoc)`;
    } else {
      const connId = parsed.positionals[0]?.trim();
      if (!connId) {
        throw new CliError(
          `Pass a connection ID or --type <plugin> for ad-hoc browse.\n\n${SYNC_USAGE}`,
        );
      }
      items = await client.browseSyncResources(kbId, connId, parentId);
      label = connId;
    }

    if (parsed.booleans.json) {
      printJson({ kbId, items });
      return;
    }

    if (items.length === 0) {
      process.stdout.write(`No upstream resources found for ${label}.\n`);
      return;
    }

    const rows = items.map((item) => [
      item.id,
      item.kind,
      item.name,
      item.path || "-",
      item.updatedAt ?? "-",
    ]);
    process.stdout.write(
      `${formatTable(["ID", "KIND", "NAME", "PATH", "UPDATED"], rows)}\n`,
    );
    return;
  }

  if (sub === "test") {
    const parsed = parseCliArgs(argv.slice(1), {
      ...CONNECTOR_CONFIG_OPTIONS,
      kb: { type: "string" },
      type: { type: "string", short: "t" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${SYNC_USAGE}\n`);
      return;
    }

    const config = await loadConfig();
    const kbId = resolveKbId(parsed.strings.kb, config);
    const client = new OkfKbClient(config);
    const rawType = parsed.strings.type?.trim().toLowerCase();

    if (rawType) {
      const typeParsed = ExternalConnectorTypeSchema.safeParse(rawType);
      if (!typeParsed.success) {
        throw new CliError(
          `Invalid connector type "${rawType}". Must match ^[a-z0-9][a-z0-9_-]*$.`,
        );
      }
      const connectorConfig = buildConnectorConfig(parsed);
      const result = await client.testSyncConnectionAdHoc(kbId, {
        type: typeParsed.data,
        config: connectorConfig,
      });

      if (parsed.booleans.json) {
        printJson({ kbId, type: typeParsed.data, ...result });
        if (!result.ok) process.exitCode = 1;
        return;
      }

      process.stdout.write(
        `[${result.ok ? "OK" : "FAILED"}] Ad-hoc ${typeParsed.data}${result.message ? `: ${result.message}` : ""}\n`,
      );
      if (result.details && Object.keys(result.details).length > 0) {
        process.stdout.write(`  Details: ${JSON.stringify(result.details)}\n`);
      }
      if (!result.ok) {
        process.exitCode = 1;
      }
      return;
    }

    const connId = parsed.positionals[0]?.trim();
    if (!connId) {
      throw new CliError(
        `Connection ID (or --type <plugin> for ad-hoc test) is required.\n\n${SYNC_USAGE}`,
      );
    }

    const result = await client.testSyncConnection(kbId, connId);

    if (parsed.booleans.json) {
      printJson({ kbId, connectionId: connId, ...result });
      if (!result.ok) process.exitCode = 1;
      return;
    }

    process.stdout.write(
      `[${result.ok ? "OK" : "FAILED"}] Connection ${connId}${result.message ? `: ${result.message}` : ""}\n`,
    );
    if (result.details && Object.keys(result.details).length > 0) {
      process.stdout.write(`  Details: ${JSON.stringify(result.details)}\n`);
    }
    if (!result.ok) {
      process.exitCode = 1;
    }
    return;
  }

  if (sub === "run") {
    const parsed = parseCliArgs(argv.slice(1), {
      kb: { type: "string" },
      mode: { type: "string", short: "m" },
      wait: { type: "boolean", short: "w" },
      interval: { type: "string" },
      "max-wait": { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${SYNC_USAGE}\n`);
      return;
    }

    const connId = parsed.positionals[0]?.trim();
    if (!connId) {
      throw new CliError(`Connection ID is required.\n\n${SYNC_USAGE}`);
    }

    const syncModeRaw = parsed.strings.mode;
    const syncModeParsed = syncModeRaw
      ? SyncModeSchema.safeParse(syncModeRaw)
      : undefined;
    if (syncModeParsed && !syncModeParsed.success) {
      throw new CliError(
        `Invalid --mode "${syncModeRaw}". Expected incremental or full.`,
      );
    }

    const intervalMs = parsed.strings.interval
      ? parsePositiveInt(parsed.strings.interval, "interval")
      : 1000;
    const maxWaitMs = parsed.strings["max-wait"]
      ? parsePositiveInt(parsed.strings["max-wait"], "max-wait")
      : undefined;

    const config = await loadConfig();
    const kbId = resolveKbId(parsed.strings.kb, config);
    const client = new OkfKbClient(config);
    const { syncRun, compileJob } = await client.runSyncConnection(
      kbId,
      connId,
      {
        trigger: "manual",
        ...(syncModeParsed?.success ? { syncMode: syncModeParsed.data } : {}),
      },
    );

    const spawnedJobId = compileJob?.id ?? syncRun.compileJobId ?? undefined;
    let finalCompileJob: CompileJob | null | undefined = compileJob;

    if (!parsed.booleans.json) {
      process.stdout.write(
        [
          `Sync run ${syncRun.id} [${syncRun.status}] (mode: ${syncRun.syncMode})`,
          `  Changes:     +${syncRun.itemsAdded} added, ~${syncRun.itemsUpdated} updated, -${syncRun.itemsDeleted} deleted, =${syncRun.itemsSkipped} skipped`,
          `  Drift:       ${syncRun.driftIssueCount} issue(s)`,
          `  Compile job: ${spawnedJobId ?? "(none)"}`,
          ...(syncRun.traceId ? [`  Trace ID:    ${syncRun.traceId}`] : []),
          ...(syncRun.errorMessage
            ? [`  Error:       ${syncRun.errorMessage}`]
            : []),
        ].join("\n") + "\n",
      );
    }

    if (parsed.booleans.wait && spawnedJobId) {
      if (!parsed.booleans.json) {
        process.stdout.write(`\nWaiting for compile job ${spawnedJobId}...\n`);
      }
      finalCompileJob = await waitForCompileJob(client, spawnedJobId, {
        intervalMs,
        ...(maxWaitMs !== undefined ? { maxWaitMs } : {}),
        quiet: Boolean(parsed.booleans.json),
      });
      if (!parsed.booleans.json) {
        process.stdout.write(
          `Compile job ${finalCompileJob.id} completed${finalCompileJob.completedPages !== undefined ? ` (${finalCompileJob.completedPages} pages)` : ""}.\n`,
        );
      }
    }

    if (parsed.booleans.json) {
      printJson({
        syncRun,
        compileJob: finalCompileJob ?? null,
      });
    }

    if (syncRun.status === "failed") {
      process.exitCode = 1;
    }
    return;
  }

  if (sub === "logs") {
    const parsed = parseCliArgs(argv.slice(1), {
      kb: { type: "string" },
      page: { type: "string" },
      "page-size": { type: "string" },
      "sort-order": { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${SYNC_USAGE}\n`);
      return;
    }

    const connId = parsed.positionals[0]?.trim();
    if (!connId) {
      throw new CliError(`Connection ID is required.\n\n${SYNC_USAGE}`);
    }

    const paginationParams: ListPaginationParams = {
      ...(parsed.strings.page
        ? { page: parsePositiveInt(parsed.strings.page, "page") }
        : {}),
      ...(parsed.strings["page-size"]
        ? {
            pageSize: parsePositiveInt(
              parsed.strings["page-size"],
              "page-size",
            ),
          }
        : {}),
      ...(parsed.strings["sort-order"]
        ? { sortOrder: parseSortOrder(parsed.strings["sort-order"]) }
        : {}),
    };

    const config = await loadConfig();
    const kbId = resolveKbId(parsed.strings.kb, config);
    const client = new OkfKbClient(config);
    const { logs, pagination } = await client.listSyncLogsPage(
      kbId,
      connId,
      paginationParams,
    );

    if (parsed.booleans.json) {
      printJson({
        kbId,
        connectionId: connId,
        logs,
        ...(pagination ? { pagination } : {}),
      });
      return;
    }

    if (logs.length === 0) {
      process.stdout.write(
        `No sync run logs found for connection ${connId}.\n`,
      );
      if (pagination) {
        process.stdout.write(`${formatPaginationFooter(pagination)}\n`);
      }
      return;
    }

    const rows = logs.map((log) => [
      log.id,
      log.status,
      log.trigger,
      log.syncMode,
      `+${log.itemsAdded}/~${log.itemsUpdated}/-${log.itemsDeleted}/=${log.itemsSkipped}`,
      String(log.driftIssueCount),
      log.compileJobId ?? "-",
      log.startedAt,
    ]);
    process.stdout.write(
      `${formatTable(["RUN ID", "STATUS", "TRIGGER", "MODE", "CHANGES", "DRIFT", "COMPILE JOB", "STARTED"], rows)}\n`,
    );
    if (pagination) {
      process.stdout.write(`${formatPaginationFooter(pagination)}\n`);
    }
    return;
  }

  if (sub === "delete") {
    const parsed = parseCliArgs(argv.slice(1), {
      kb: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    });
    if (parsed.booleans.help) {
      process.stdout.write(`${SYNC_USAGE}\n`);
      return;
    }

    const connId = parsed.positionals[0]?.trim();
    if (!connId) {
      throw new CliError(`Connection ID is required.\n\n${SYNC_USAGE}`);
    }

    const config = await loadConfig();
    const kbId = resolveKbId(parsed.strings.kb, config);
    const client = new OkfKbClient(config);
    const result = await client.deleteSyncConnection(kbId, connId);

    if (parsed.booleans.json) {
      printJson({ kbId, connectionId: connId, ...result });
      return;
    }

    process.stdout.write(
      `Deleted sync connection ${connId} from KB ${kbId}.\n`,
    );
    return;
  }

  throw new CliError(`Unknown sync subcommand: ${sub}\n\n${SYNC_USAGE}`);
}
