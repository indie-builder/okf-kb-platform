import * as S from "@okf-kb/shared";
import * as A from "../args.js";
import { createClient } from "../client.js";
import { maskConfig, updateConfig } from "../config.js";
const WS_USAGE = `Usage: okfkb workspace <subcommand> [options]
Subcommands:
  list [--page <n>] [--page-size <n>] [--sort-order asc|desc] [--all] [--json]
  create <name> [--slug <slug>] [--description <desc>] [--use] [--json]
  use <wsId> [--json]  |  usage [wsId] [--days <n>] [--json]  |  api-key <list|create|revoke> [options]`;
const KEY_USAGE = `Usage: okfkb api-key <subcommand> [options]  (or: okfkb workspace api-key ...)
Subcommands:
  list [--workspace <wsId>] [--page <n>] [--page-size <n>] [--sort-order asc|desc] [--all] [--json]
  create <name> [--workspace <wsId>] [--role owner|admin|editor|viewer] [--scopes <csv>] [--allowed-kbs <csv>] [--expires-at <iso>] [--json]
  revoke <keyId> [--workspace <wsId>] [--json]
Valid Scopes: ${S.API_KEY_SCOPES.join(", ")}`;
export async function apiKeyCommand(argv: readonly string[]): Promise<void> {
  const m = A.matchSub(argv, KEY_USAGE, "api-key", {
    list: `workspace:s:w all:b ${A.PAGE_OPT_SPEC}`,
    create:
      "workspace:s:w role:s:r scope:m scopes:m allowed-kbs:m expires-at:s json:b help:b:h",
    revoke: "workspace:s:w json:b help:b:h",
  });
  if (!m) return;
  const { sub, p, s, b, pos, ms } = m;
  const { config, client } = await createClient();
  const wsId = s.workspace?.trim() || config.workspaceId;
  if (sub === "list") {
    const { items: apiKeys, pagination } = await client.pageOrAllRpc(
      async (query) => {
        const d = await client.rpc.workspaces.listApiKeys({
          params: { wsId },
          query,
        });
        return { items: d.apiKeys, pagination: d.pagination };
      },
      p,
    );
    if (b.json) return A.printJson({ workspaceId: wsId, apiKeys, pagination });
    return A.printTable(
      "ID|NAME|PREFIX|ROLE|SCOPES|ALLOWED KBS|STATUS|LAST USED|EXPIRES",
      apiKeys.map((k) => [
        k.id,
        k.name,
        k.prefix,
        k.role,
        k.scopes?.length ? k.scopes.join(",") : "all",
        k.allowedKbIds?.length ? k.allowedKbIds.join(",") : "all",
        k.revokedAt ? "revoked" : "active",
        k.lastUsedAt ?? "-",
        k.expiresAt ?? "-",
      ]),
      `No API keys in workspace ${wsId}.`,
      pagination,
    );
  }
  if (sub === "create") {
    const name = pos.join(" ").trim();
    if (!name)
      throw new A.CliError(`API key name is required.\n\n${KEY_USAGE}`);
    const role = A.parseOptEnum(
      s.role,
      ["owner", "admin", "editor", "viewer"] as const,
      "--role",
    );
    const scopes = [
      ...new Set(
        [...(ms.scope ?? []), ...(ms.scopes ?? [])].flatMap(A.splitCsv),
      ),
    ].map((sc) => A.parseEnum(sc, S.API_KEY_SCOPES, "scope"));
    const allowedKbIds = [
      ...new Set((ms["allowed-kbs"] ?? []).flatMap(A.splitCsv)),
    ];
    const expiresAt = s["expires-at"]?.trim() || undefined;
    if (expiresAt && Number.isNaN(Date.parse(expiresAt)))
      throw new A.CliError(
        `Invalid --expires-at "${expiresAt}". Expected an ISO-8601 timestamp.`,
      );
    const created = await client.rpc.workspaces.createApiKey({
      params: { wsId },
      body: {
        name,
        role,
        scopes: scopes.length ? scopes : undefined,
        allowedKbIds: allowedKbIds.length ? allowedKbIds : undefined,
        expiresAt,
      },
    });
    if (b.json)
      return A.printJson({
        secretKey: created.secretKey,
        apiKey: created.apiKey,
      });
    const k = created.apiKey;
    return A.outLines(
      `Created API key ${k.name} (${k.id})`,
      `  Workspace:   ${k.workspaceId}`,
      `  Role:        ${k.role}`,
      `  Scopes:      ${k.scopes?.length ? k.scopes.join(", ") : "all (role default)"}`,
      `  Allowed KBs: ${k.allowedKbIds?.length ? k.allowedKbIds.join(", ") : "all"}`,
      k.expiresAt && `  Expires:     ${k.expiresAt}`,
      `  Prefix:      ${k.prefix}`,
      `  Secret:      ${created.secretKey}`,
      "  Note:        Save this secret now; it will not be shown again.",
    );
  }
  const keyId = A.reqPos(pos, `API key ID is required.\n\n${KEY_USAGE}`);
  const res = await client.rpc.workspaces.revokeApiKey({
    params: { wsId, keyId },
  });
  return b.json
    ? A.printJson({ workspaceId: wsId, keyId, ...res })
    : A.out(`Revoked API key ${keyId} in workspace ${wsId}.`);
}
export async function workspaceCommand(argv: readonly string[]): Promise<void> {
  if (argv[0] === "api-key") return apiKeyCommand(argv.slice(1));
  const m = A.matchSub(argv, WS_USAGE, "workspace", {
    list: `all:b ${A.PAGE_OPT_SPEC}`,
    create: "slug:s description:s:d use:b json:b help:b:h",
    use: "json:b help:b:h",
    usage: "days:s json:b help:b:h",
  });
  if (!m) return;
  const { sub, p, s, b, pos } = m;
  const { config, client } = await createClient();
  if (sub === "list") {
    const { items: workspaces, pagination } = await client.pageOrAllRpc(
      async (query) => {
        const d = await client.rpc.workspaces.list({ query });
        return { items: d.workspaces, pagination: d.pagination };
      },
      p,
    );
    if (b.json)
      return A.printJson({
        workspaces,
        activeWorkspaceId: config.workspaceId,
        pagination,
      });
    return A.printTable(
      "|ID|SLUG|NAME|DESCRIPTION",
      workspaces.map((w) => [
        w.id === config.workspaceId ? "*" : "",
        w.id,
        w.slug,
        w.name,
        w.description ?? "",
      ]),
      "No workspaces found.",
      pagination,
    );
  }
  if (sub === "create") {
    const name = pos.join(" ").trim();
    if (!name)
      throw new A.CliError(`Workspace name is required.\n\n${WS_USAGE}`);
    const workspace = await client.createWorkspace({
      name,
      slug: s.slug,
      description: s.description,
    });
    if (b.use)
      await updateConfig({ workspaceId: workspace.id, defaultKbId: null });
    return b.json
      ? A.printJson({ workspace, active: Boolean(b.use) })
      : A.out(
          `Created workspace ${workspace.name} (${workspace.id}, slug: ${workspace.slug})${b.use ? " [active]" : ""}`,
        );
  }
  if (sub === "use") {
    const target = A.reqPos(pos, `Workspace ID is required.\n\n${WS_USAGE}`);
    const wss = await client.listWorkspaces();
    const match = wss.find((w) => w.id === target || w.slug === target);
    if (!match) {
      const av = wss.map((w) => `${w.id} (${w.slug})`).join(", ");
      throw new A.CliError(
        `Workspace "${target}" not found.${av ? ` Available: ${av}` : ""}`,
      );
    }
    const { config: next } = await updateConfig({
      workspaceId: match.id,
      ...(match.id !== config.workspaceId ? { defaultKbId: null } : {}),
    });
    return b.json
      ? A.printJson({ workspace: match, config: maskConfig(next) })
      : A.out(`Active workspace set to ${match.name} (${match.id})`);
  }
  const u = await client.rpc.workspaces.usage({
    params: { wsId: pos[0]?.trim() || config.workspaceId },
    query: { days: String(A.parseOptInt(s.days, "days") ?? 30) },
  });
  if (b.json) return A.printJson(u);
  const f = (n: number) => n.toLocaleString("en-US");
  const quota =
    u.monthlyQuotaTokens > 0
      ? `${u.quotaExceeded ? "EXCEEDED" : "OK"} (${f(u.totalTokens)} / ${f(u.monthlyQuotaTokens)} tokens, ${((u.totalTokens / u.monthlyQuotaTokens) * 100).toFixed(1)}%)`
      : "Unlimited";
  const byKind = new Map(u.byKind.map((e) => [e.kind, e]));
  A.outLines(
    `Workspace Usage (${u.workspaceId}) — Last ${u.periodDays} day(s)`,
    `  Total Events:  ${f(u.totalEvents)}`,
    `  Total Tokens:  ${f(u.totalTokens)} (input: ${f(u.totalInputTokens)}, output: ${f(u.totalOutputTokens)})`,
    `  Quota Status:  ${quota}`,
    `\nBreakdown by Kind:\n${A.formatTable(
      "KIND|EVENTS|INPUT TOKENS|OUTPUT TOKENS|TOTAL TOKENS",
      S.USAGE_EVENT_KINDS.map((k) => {
        const i = byKind.get(k);
        return [
          k,
          f(i?.count ?? 0),
          f(i?.inputTokens ?? 0),
          f(i?.outputTokens ?? 0),
          f(i?.totalTokens ?? 0),
        ];
      }),
    )}`,
    `\nTop Knowledge Bases:\n${
      u.byKb.length
        ? A.formatTable(
            "KB ID|EVENTS|TOTAL TOKENS",
            u.byKb.map((e) => [e.kbId, f(e.totalEvents), f(e.totalTokens)]),
          )
        : "  (none)"
    }`,
  );
}
