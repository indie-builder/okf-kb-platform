import * as L from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { getHealthReady } from "@/api";
import * as CB from "@/components/ai-elements/code-block";
import * as P from "@/components/layout/PageShell";
import { Button } from "@/components/ui/button";
import * as Col from "@/components/ui/collapsible";
import * as SC from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import * as TUI from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import type { ApiConfig, KnowledgeBase, Workspace } from "@/types";

interface KbIntegrationsViewProps {
  config: ApiConfig;
  workspace: Workspace | null;
  kb: KnowledgeBase;
  onOpenApiKeys: () => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

type Scope = "kb" | "workspace";
type TabId = "mcp" | "cli" | "rest";
type Profile = "agent" | "read" | "full";
type Client = "claude-code" | "cursor" | "codex" | "antigravity";
type CliPreset = "init" | "login" | "push" | "search" | "pull" | "mcp";
type CurlPreset = "search" | "ask" | "pages";
type Probe =
  | { ok: true; latencyMs: number; detail: string; serverMeta?: string }
  | { ok: false; detail: string };

const FILES: Record<Client, string> = {
  "claude-code": ".mcp.json",
  cursor: ".cursor/mcp.json",
  codex: "~/.codex/config.toml",
  antigravity: "mcp_config.json",
};

const TOOLS: Record<Profile, [number, string[]]> = {
  agent: [
    6,
    [
      "检索与上下文|kb_context kb_search kb_read_batch|获取知识包上下文、按章节检索并批量读取原文",
      "治理与提案|kb_check_diff kb_check_duplicate kb_propose_page|检测变更漂移、写前查重并提交修订提案",
    ],
  ],
  read: [
    4,
    [
      "只读检索|kb_context kb_search kb_read kb_read_batch|只读获取知识上下文、检索章节与读取文档正文",
    ],
  ],
  full: [
    21,
    [
      "检索与问答|kb_context kb_search kb_read kb_read_batch kb_ask kb_list_faqs|上下文打包、章节检索、批量读取、知识问答与 FAQ 查询",
      "治理与提案|kb_propose_page kb_list_proposals kb_check_diff kb_check_duplicate kb_fact_sweep|提交/列出修订提案、变更漂移巡检、写前查重与事实纠偏",
      "资料与编译|kb_list_workspaces kb_list_kbs kb_ingest_source kb_compile_status|查询项目与知识库、接入资料与跟踪编译进度",
      "编辑与校验|kb_begin kb_submit_plan kb_next_page kb_inspect_page_claims kb_submit_page kb_finish|按编排计划读写文档、检查引用依据并完成校验提交",
    ],
  ],
};

const INIT_BODY = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "okf-kb-console", version: "1.0.0" },
  },
});

const parseOpts = <T extends string>(spec: string) =>
  spec.split("|").map((x) => {
    const [k, v = ""] = x.split(":");
    return [k as T, v] as const;
  });

const OPTS = {
  scope: parseOpts<Scope>("kb:当前知识库|workspace:整个项目"),
  profile: parseOpts<Profile>(
    "agent:agent 精简 · 6 工具（推荐）|read:read 只读 · 4 工具|full:full 全量 · 21 工具",
  ),
  client: parseOpts<Client>(
    "claude-code:Claude Code|cursor:Cursor|codex:Codex|antigravity:Antigravity",
  ),
  cli: parseOpts<CliPreset>(
    "init:一键初始化|login:登录认证|push:推送与编译|search:检索与问答|pull:拉取导出|mcp:安装 MCP",
  ),
  tabs: parseOpts<TabId>("mcp:MCP 接入|cli:CLI 命令行|rest:REST API"),
};

const aliasOf = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28);
const maskKey = (s: string) =>
  s.startsWith("okf_")
    ? "okf_••••••"
    : s.length > 6
      ? `${s.slice(0, 4)}••••••`
      : "••••••";

function parseMcpInit(raw: string): string | null {
  const t = raw.trim();
  const list = t.startsWith("{")
    ? [t]
    : t
        .split(/\r?\n/)
        .flatMap((l) =>
          l.startsWith("data:") && l.slice(5).trim().startsWith("{")
            ? [l.slice(5).trim()]
            : [],
        );
  for (const item of list) {
    try {
      const r = (
        JSON.parse(item) as {
          result?: {
            serverInfo?: { name?: unknown; version?: unknown };
            protocolVersion?: unknown;
          };
        }
      ).result;
      if (!r || typeof r !== "object") continue;
      const parts = [
        typeof r.serverInfo?.name === "string" && r.serverInfo.name
          ? `${r.serverInfo.name}${typeof r.serverInfo.version === "string" && r.serverInfo.version ? ` v${r.serverInfo.version}` : ""}`
          : "",
        typeof r.protocolVersion === "string" && r.protocolVersion
          ? `协议 ${r.protocolVersion}`
          : "",
      ].filter(Boolean);
      if (parts.length) return parts.join(" · ");
    } catch {
      continue;
    }
  }
  return null;
}

const Picker = <T extends string>(p: {
  aria: string;
  v: T;
  opts: ReadonlyArray<readonly [T, string]>;
  set: (v: T) => void;
}) => (
  <SC.SegmentedControl
    aria-label={p.aria}
    value={p.v}
    onValueChange={(val) => {
      const h = p.opts.find(([k]) => k === val);
      if (h) p.set(h[0]);
    }}
  >
    {p.opts.map(([k, txt]) => (
      <SC.SegmentedControlItem key={k} value={k}>
        {txt}
      </SC.SegmentedControlItem>
    ))}
  </SC.SegmentedControl>
);

const CopyIcon = (p: { ok: boolean; sz?: number }) =>
  p.ok ? (
    <L.Check size={p.sz ?? 12} className="text-[#00C352]" aria-hidden />
  ) : (
    <L.Copy size={p.sz ?? 12} aria-hidden />
  );

const Snippet = (p: {
  code: string;
  lang: "json" | "toml" | "bash";
  file: string;
  target: string;
  onCopy: (t: string) => void;
}) => (
  <CB.CodeBlock
    code={p.code}
    language={p.lang}
    className="rounded-xl border-[#EAECEF]"
  >
    <CB.CodeBlockHeader className="bg-[#FAFAFB]">
      <CB.CodeBlockTitle>
        <CB.CodeBlockFilename className="text-[12px] text-[#4B5563]">
          {p.file}
        </CB.CodeBlockFilename>
      </CB.CodeBlockTitle>
      <CB.CodeBlockActions>
        <CB.CodeBlockCopyButton
          aria-label={`复制 ${p.target}`}
          onCopy={() => p.onCopy(` ${p.target}`)}
        />
      </CB.CodeBlockActions>
    </CB.CodeBlockHeader>
  </CB.CodeBlock>
);

export function KbIntegrationsView({
  config,
  workspace,
  kb,
  onOpenApiKeys,
  onNotify,
}: KbIntegrationsViewProps) {
  const [st, setSt] = useState({
    scope: "kb" as Scope,
    tab: "mcp" as TabId,
    profile: "agent" as Profile,
    client: "claude-code" as Client,
    cli: "init" as CliPreset,
    curl: "search" as CurlPreset,
    reveal: false,
    toolsOpen: false,
    copied: null as string | null,
    testing: false,
    probe: null as Probe | null,
  });
  const set = (p: Partial<typeof st>) => setSt((s) => ({ ...s, ...p }));
  const timerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  const origin =
    config.serverUrl.trim().replace(/\/+$/, "") ||
    (typeof window !== "undefined"
      ? window.location.origin
      : "http://localhost:3100");
  const hasKey = config.apiKey.trim().length > 0;
  const rawKey = hasKey ? config.apiKey.trim() : "okf_dev_local_key";
  const displayKey = st.reveal ? rawKey : maskKey(rawKey);
  const wsId = workspace?.id ?? "ws-default";
  const hidden = st.reveal && hasKey ? "" : undefined;
  const mcpUrl = `${origin}/mcp?${st.scope === "kb" ? `kbId=${encodeURIComponent(kb.id)}&` : ""}profile=${st.profile}`;
  const [toolCount, toolGroups] = TOOLS[st.profile];
  const suffix = aliasOf(kb.slug || kb.id.slice(-6)) || kb.id.slice(-6);
  const alias =
    st.scope === "workspace"
      ? "okf-kb"
      : suffix.startsWith("okf-kb-")
        ? suffix
        : `okf-kb-${suffix}`;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${displayKey}`,
    ...(st.scope === "kb" ? { "X-OKF-KB-Id": kb.id } : {}),
  };
  const mcpSnippet =
    st.client === "codex"
      ? `[mcp_servers.${alias.replace(/-/g, "_")}]\nurl = "${mcpUrl}"\nhttp_headers = { ${Object.entries(
          headers,
        )
          .map(([k, v]) => `"${k}" = "${v}"`)
          .join(", ")} }`
      : JSON.stringify(
          {
            mcpServers: {
              [alias]:
                st.client === "claude-code"
                  ? { type: "http", url: mcpUrl, headers }
                  : st.client === "cursor"
                    ? { url: mcpUrl, headers }
                    : { serverUrl: mcpUrl, headers },
            },
          },
          null,
          2,
        );

  const kbFlag = st.scope === "kb" ? ` --kb ${kb.id}` : "";
  const initCmd = `okfkb init --kb ${kb.id} --profile ${st.profile} --ci github --hook pre-push`;
  const installCmd = `okfkb mcp install ${st.client}${kbFlag} --profile ${st.profile}`;
  const cliMap: Record<CliPreset, string> = {
    init: initCmd,
    login: `okfkb login --server ${origin} --api-key ${displayKey} --workspace ${wsId}`,
    push: `okfkb push ./docs${kbFlag} --compile`,
    search: `okfkb search "核心架构说明"${kbFlag} --mode bm25\nokfkb ask "总结当前知识库的关键设计"${kbFlag}`,
    pull: `okfkb pull ./okf-export${kbFlag} --format okf`,
    mcp: installCmd,
  };

  const sf = st.scope === "kb" ? { kbId: kb.id } : { workspaceId: wsId };
  const postCurl = (path: string, body: Record<string, unknown>) => ({
    label: `POST ${path}`,
    code: `curl -X POST "${origin}${path}" \\\n  -H "Authorization: Bearer ${displayKey}" \\\n  -H "Content-Type: application/json" \\\n  -d '${JSON.stringify(body)}'`,
  });
  const curlSpec =
    st.curl === "search"
      ? postCurl("/api/v1/search", {
          query: "核心架构",
          mode: "bm25",
          ...sf,
          limit: 10,
        })
      : st.curl === "ask"
        ? postCurl("/api/v1/ask", {
            question:
              st.scope === "kb"
                ? "梳理当前知识库的核心能力与接入方式"
                : "梳理当前项目的核心知识库能力",
            ...sf,
            stream: false,
          })
        : {
            label:
              st.scope === "workspace"
                ? `GET /api/v1/workspaces/${wsId}/kbs`
                : `GET /api/v1/kbs/${kb.id}/pages`,
            code: `curl "${origin}${st.scope === "workspace" ? `/api/v1/workspaces/${encodeURIComponent(wsId)}/kbs` : `/api/v1/kbs/${encodeURIComponent(kb.id)}/pages`}" \\\n  -H "Authorization: Bearer ${displayKey}"`,
          };

  const copyText = async (
    id: string,
    val: string,
    label = "已复制到剪贴板",
  ) => {
    try {
      await navigator.clipboard.writeText(val);
      set({ copied: id });
      onNotify(label, "success");
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(
        () => setSt((s) => (s.copied === id ? { ...s, copied: null } : s)),
        1800,
      );
    } catch {
      onNotify("复制失败，请检查浏览器剪贴板权限", "error");
    }
  };

  const onCopySnippet = (target: string) =>
    onNotify(
      st.reveal
        ? `已复制${target}（含当前 API 密钥）`
        : `已复制${target}（已脱敏，开启「显示密钥」可复制明文）`,
      "success",
    );

  const testEndpoint = async () => {
    set({ testing: true, probe: null });
    const t0 = performance.now();
    try {
      const res = await fetch(mcpUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          Authorization: `Bearer ${rawKey}`,
          ...(st.scope === "kb" ? { "X-OKF-KB-Id": kb.id } : {}),
        },
        body: INIT_BODY,
      });
      const latencyMs = Math.max(1, Math.round(performance.now() - t0));
      if (res.ok) {
        const detail =
          st.scope === "kb"
            ? `MCP 端点已连通（已绑定 ${kb.name}）`
            : "MCP 端点已连通";
        const serverMeta =
          parseMcpInit(await res.text().catch(() => "")) ?? undefined;
        set({ probe: { ok: true, latencyMs, detail, serverMeta } });
        onNotify(`MCP 端点连通性测试通过（${latencyMs} ms）`, "success");
      } else {
        const ok =
          (await getHealthReady(config).catch(() => null))?.status === "ok";
        set({
          probe: {
            ok: false,
            detail: ok
              ? `服务在线，但 MCP 端点返回状态码 ${res.status}（请检查 API Key 权限）`
              : `端点返回状态码 ${res.status}`,
          },
        });
      }
    } catch (err) {
      set({
        probe: {
          ok: false,
          detail:
            err instanceof Error
              ? err.message
              : "网络连接失败，请检查服务端状态",
        },
      });
    } finally {
      set({ testing: false });
    }
  };

  const quickCli = [
    ["mcp-cli-init", "一键初始化：", initCmd, "已复制初始化命令"],
    ["mcp-cli-install", "CLI 安装：", installCmd, "已复制安装命令"],
  ] as const;

  return (
    <P.PageShell>
      <P.PageHeader
        icon={<L.Workflow size={16} />}
        title="API 与 MCP"
        meta={
          <span className="truncate text-[12px] text-[#6B7280]">{kb.name}</span>
        }
        actions={
          <Button variant="outline" size="sm" onClick={onOpenApiKeys}>
            <L.KeyRound size={13} aria-hidden />
            管理 API 密钥
            <L.ArrowRight size={12} aria-hidden />
          </Button>
        }
      />
      <P.PageToolbar
        left={
          <div className="flex flex-wrap items-center gap-2.5 text-[12px]">
            <Picker
              aria="选择接入作用域"
              v={st.scope}
              opts={OPTS.scope}
              set={(scope) => set({ scope, probe: null })}
            />
            <span
              className="h-3.5 w-px bg-[#D8DCE3] max-[640px]:hidden"
              aria-hidden
            />
            <div className="flex items-center gap-1.5">
              <span className="text-[#6B7280]">KB ID</span>
              <code className="rounded border border-[#EAECEF] bg-white px-1.5 py-0.5 font-mono text-[11px] text-[#0F0F10]">
                {kb.id}
              </code>
              <Button
                variant="ghost"
                size="icon-sm"
                className="size-6"
                aria-label="复制知识库 ID"
                onClick={() => void copyText("kb-id", kb.id, "已复制知识库 ID")}
              >
                <CopyIcon ok={st.copied === "kb-id"} />
              </Button>
            </div>
          </div>
        }
        right={
          <label className="flex cursor-pointer items-center gap-2 text-[12px] text-[#4B5563]">
            <span>显示密钥</span>
            <Switch
              size="sm"
              aria-label="在代码示例中显示明文 API 密钥"
              checked={st.reveal}
              onCheckedChange={(reveal) => set({ reveal })}
            />
          </label>
        }
      />
      <P.PageSettingBody className="max-w-[900px] gap-5 py-6">
        {!hasKey && (
          <div className="flex min-h-[34px] items-center justify-between gap-3 rounded-lg border border-[#EAECEF] bg-[#FAFAFB] px-3 py-1.5 text-[12px] text-[#4B5563]">
            <div className="flex min-w-0 items-center gap-2">
              <L.AlertTriangle
                size={13}
                className="shrink-0 text-[#D97706]"
                aria-hidden
              />
              <span className="truncate">
                当前未配置个人 API
                密钥，示例暂用本地占位密钥，生产接入请先签发密钥。
              </span>
            </div>
            <button
              type="button"
              onClick={onOpenApiKeys}
              className="shrink-0 cursor-pointer font-medium text-[#1B5FD6] hover:underline"
            >
              去签发密钥
            </button>
          </div>
        )}
        <TUI.Tabs
          value={st.tab}
          onValueChange={(v) =>
            (v === "mcp" || v === "cli" || v === "rest") && set({ tab: v })
          }
        >
          <div className="h-10 border-b border-[#EAECEF]">
            <TUI.TabsList variant="underline" className="gap-1">
              {OPTS.tabs.map(([v, txt]) => (
                <TUI.TabsTab key={v} variant="underline" value={v}>
                  {txt}
                </TUI.TabsTab>
              ))}
            </TUI.TabsList>
          </div>
          <TUI.TabsPanel value="mcp" className="flex flex-col gap-6 pt-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[12.5px] font-medium text-[#0F0F10]">
                工具档位（Profile）
              </span>
              <Picker
                aria="选择 MCP 工具档位"
                v={st.profile}
                opts={OPTS.profile}
                set={(profile) => set({ profile, probe: null })}
              />
            </div>
            <div className="flex flex-col gap-2">
              <div className="text-[12.5px] font-medium text-[#0F0F10]">
                端点地址
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <code className="min-w-0 flex-1 truncate rounded-lg border border-[#EAECEF] bg-[#FAFAFB] px-3 py-1.5 font-mono text-[12px] text-[#0F0F10]">
                  {mcpUrl}
                </code>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void copyText("mcp-url", mcpUrl)}
                >
                  <CopyIcon ok={st.copied === "mcp-url"} sz={13} />
                  {st.copied === "mcp-url" ? "已复制" : "复制"}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={st.testing}
                  onClick={() => void testEndpoint()}
                >
                  {st.testing ? (
                    <L.Loader2 size={13} className="animate-spin" aria-hidden />
                  ) : (
                    <L.Wifi size={13} aria-hidden />
                  )}
                  {st.testing ? "测试中..." : "测试连通性"}
                </Button>
              </div>
              {st.probe && (
                <div
                  className={
                    st.probe.ok
                      ? "flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#9BE8BA] bg-[#E6F9EE]/60 px-3 py-2 text-[12px] text-[#007A33]"
                      : "flex items-center gap-2 rounded-lg border border-[#FECDCA] bg-[#FEF3F2] px-3 py-2 text-[12px] text-[#B42318]"
                  }
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-2 font-medium">
                    {st.probe.ok ? (
                      <L.CheckCircle2
                        size={13}
                        className="shrink-0"
                        aria-hidden
                      />
                    ) : (
                      <L.AlertCircle
                        size={13}
                        className="shrink-0"
                        aria-hidden
                      />
                    )}
                    <span>{st.probe.detail}</span>
                    {st.probe.ok && st.probe.serverMeta && (
                      <span className="font-mono text-[11.5px] font-normal opacity-85">
                        ({st.probe.serverMeta})
                      </span>
                    )}
                  </div>
                  {st.probe.ok && (
                    <span className="font-mono text-[11.5px] tabular-nums">
                      {st.probe.latencyMs} ms
                    </span>
                  )}
                </div>
              )}
            </div>
            <div className="flex flex-col gap-2.5" data-agent-hidden={hidden}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[12.5px] font-medium text-[#0F0F10]">
                  客户端配置
                </span>
                <Picker
                  aria="MCP 客户端配置格式"
                  v={st.client}
                  opts={OPTS.client}
                  set={(client) => set({ client })}
                />
              </div>
              <Snippet
                code={mcpSnippet}
                lang={st.client === "codex" ? "toml" : "json"}
                file={FILES[st.client]}
                target="MCP 配置"
                onCopy={onCopySnippet}
              />
              <div className="flex flex-col gap-1.5">
                {quickCli.map(([id, lbl, cmd, toast]) => (
                  <div
                    key={id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-[#EAECEF] bg-[#FAFAFB] px-3 py-1.5 text-[12px] text-[#6B7280]"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <L.Terminal size={13} className="shrink-0" aria-hidden />
                      <span className="shrink-0">{lbl}</span>
                      <code className="truncate font-mono text-[11.5px] text-[#0F0F10]">
                        {cmd}
                      </code>
                    </div>
                    <Button
                      variant="ghost"
                      size="xs"
                      className="h-6 shrink-0 px-2 text-[11.5px]"
                      onClick={() => void copyText(id, cmd, toast)}
                    >
                      <CopyIcon ok={st.copied === id} />
                      {st.copied === id ? "已复制" : "复制"}
                    </Button>
                  </div>
                ))}
              </div>
            </div>
            <Col.Collapsible
              open={st.toolsOpen}
              onOpenChange={(toolsOpen) => set({ toolsOpen })}
            >
              <Col.CollapsibleTrigger className="justify-between px-3.5 py-2.5 text-[12.5px] font-medium text-[#0F0F10]">
                <span>可用工具列表 ({toolCount})</span>
                <L.ChevronRight
                  size={14}
                  className={cn(
                    "text-[#6B7280] transition-transform duration-150",
                    st.toolsOpen && "rotate-90",
                  )}
                  aria-hidden
                />
              </Col.CollapsibleTrigger>
              <Col.CollapsiblePanel className="p-0">
                <div className="divide-y divide-[#ECEEF2]">
                  {toolGroups.map((line) => {
                    const [cat = "", tools = "", summary = ""] =
                      line.split("|");
                    return (
                      <div
                        key={cat}
                        className="grid grid-cols-[100px_1fr] items-center gap-3 px-4 py-2.5 text-[12.5px] max-[640px]:grid-cols-1 max-[640px]:gap-1"
                      >
                        <span className="font-medium text-[#0F0F10]">
                          {cat}
                        </span>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          {tools.split(" ").map((t) => (
                            <code
                              key={t}
                              className="rounded border border-[#EAECEF] bg-[#FAFAFB] px-1.5 py-0.5 font-mono text-[11px] text-[#1B5FD6]"
                            >
                              {t}
                            </code>
                          ))}
                          <span className="text-[12px] text-[#6B7280]">
                            — {summary}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </Col.CollapsiblePanel>
            </Col.Collapsible>
          </TUI.TabsPanel>
          <TUI.TabsPanel
            value="cli"
            className="flex flex-col gap-3 pt-5"
            data-agent-hidden={hidden}
          >
            <Picker
              aria="选择 CLI 命令场景"
              v={st.cli}
              opts={OPTS.cli}
              set={(cli) => set({ cli })}
            />
            <Snippet
              code={cliMap[st.cli]}
              lang="bash"
              file="shell · okfkb"
              target="CLI 命令"
              onCopy={onCopySnippet}
            />
          </TUI.TabsPanel>
          <TUI.TabsPanel
            value="rest"
            className="flex flex-col gap-3 pt-5"
            data-agent-hidden={hidden}
          >
            <Picker
              aria="选择 REST API 示例接口"
              v={st.curl}
              opts={parseOpts<CurlPreset>(
                `search:文档检索|ask:智能问答|pages:${st.scope === "workspace" ? "知识库列表" : "文档列表"}`,
              )}
              set={(curl) => set({ curl })}
            />
            <Snippet
              code={curlSpec.code}
              lang="bash"
              file={curlSpec.label}
              target="cURL 示例"
              onCopy={onCopySnippet}
            />
          </TUI.TabsPanel>
        </TUI.Tabs>
      </P.PageSettingBody>
    </P.PageShell>
  );
}
