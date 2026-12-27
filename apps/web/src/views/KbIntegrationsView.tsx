import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  KeyRound,
  Loader2,
  Terminal,
  Wifi,
  Workflow,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { getHealthReady } from "@/api";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockCopyButton,
  CodeBlockFilename,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@/components/ai-elements/code-block";
import {
  PageHeader,
  PageSettingBody,
  PageShell,
  PageToolbar,
} from "@/components/layout/PageShell";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import type { ApiConfig, KnowledgeBase, Workspace } from "@/types";

interface KbIntegrationsViewProps {
  config: ApiConfig;
  workspace: Workspace | null;
  kb: KnowledgeBase;
  onOpenApiKeys: () => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

type IntegrationScope = "kb" | "workspace";
type IntegrationTab = "mcp" | "cli" | "rest";
type McpProfile = "agent" | "read" | "full";
type McpClientKind = "claude-code" | "cursor" | "codex" | "antigravity";
type CliPresetKind = "init" | "login" | "push" | "search" | "pull" | "mcp";
type CurlPresetKind = "search" | "ask" | "pages";

const MCP_CLIENT_FILENAMES: Record<McpClientKind, string> = {
  "claude-code": ".mcp.json",
  cursor: ".cursor/mcp.json",
  codex: "~/.codex/config.toml",
  antigravity: "mcp_config.json",
};

interface McpToolGroup {
  category: string;
  tools: string[];
  summary: string;
}

const MCP_TOOL_GROUPS_BY_PROFILE: Record<
  McpProfile,
  { count: number; groups: McpToolGroup[] }
> = {
  agent: {
    count: 6,
    groups: [
      {
        category: "检索与上下文",
        tools: ["kb_context", "kb_search", "kb_read_batch"],
        summary: "获取知识包上下文、按章节检索并批量读取原文",
      },
      {
        category: "治理与提案",
        tools: ["kb_check_diff", "kb_check_duplicate", "kb_propose_page"],
        summary: "检测变更漂移、写前查重并提交修订提案",
      },
    ],
  },
  read: {
    count: 4,
    groups: [
      {
        category: "只读检索",
        tools: ["kb_context", "kb_search", "kb_read", "kb_read_batch"],
        summary: "只读获取知识上下文、检索章节与读取文档正文",
      },
    ],
  },
  full: {
    count: 21,
    groups: [
      {
        category: "检索与问答",
        tools: [
          "kb_context",
          "kb_search",
          "kb_read",
          "kb_read_batch",
          "kb_ask",
          "kb_list_faqs",
        ],
        summary: "上下文打包、章节检索、批量读取、知识问答与 FAQ 查询",
      },
      {
        category: "治理与提案",
        tools: [
          "kb_propose_page",
          "kb_list_proposals",
          "kb_check_diff",
          "kb_check_duplicate",
          "kb_fact_sweep",
        ],
        summary: "提交/列出修订提案、变更漂移巡检、写前查重与事实纠偏",
      },
      {
        category: "资料与编译",
        tools: [
          "kb_list_workspaces",
          "kb_list_kbs",
          "kb_ingest_source",
          "kb_compile_status",
        ],
        summary: "查询项目与知识库、接入资料与跟踪编译进度",
      },
      {
        category: "编辑与校验",
        tools: [
          "kb_begin",
          "kb_submit_plan",
          "kb_next_page",
          "kb_inspect_page_claims",
          "kb_submit_page",
          "kb_finish",
        ],
        summary: "按编排计划读写文档、检查引用依据并完成校验提交",
      },
    ],
  },
};

function sanitizeAlias(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28);
}

function maskApiKey(raw: string): string {
  if (raw.startsWith("okf_")) return "okf_••••••";
  if (raw.length > 6) return `${raw.slice(0, 4)}••••••`;
  return "••••••";
}

function parseMcpInitializeDetail(rawText: string): string | null {
  const candidates: string[] = [];
  const trimmed = rawText.trim();
  if (trimmed.startsWith("{")) {
    candidates.push(trimmed);
  } else {
    for (const line of trimmed.split(/\r?\n/)) {
      if (line.startsWith("data:")) {
        const payload = line.slice(5).trim();
        if (payload.startsWith("{")) candidates.push(payload);
      }
    }
  }
  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        !("result" in parsed)
      ) {
        continue;
      }
      const result = (parsed as { result?: unknown }).result;
      if (typeof result !== "object" || result === null) continue;
      const serverInfo = (
        result as { serverInfo?: { name?: unknown; version?: unknown } }
      ).serverInfo;
      const protocolVersion = (result as { protocolVersion?: unknown })
        .protocolVersion;
      const parts: string[] = [];
      if (
        serverInfo &&
        typeof serverInfo.name === "string" &&
        serverInfo.name
      ) {
        parts.push(
          typeof serverInfo.version === "string" && serverInfo.version
            ? `${serverInfo.name} v${serverInfo.version}`
            : serverInfo.name,
        );
      }
      if (typeof protocolVersion === "string" && protocolVersion) {
        parts.push(`协议 ${protocolVersion}`);
      }
      if (parts.length > 0) return parts.join(" · ");
    } catch {
      continue;
    }
  }
  return null;
}

export function KbIntegrationsView({
  config,
  workspace,
  kb,
  onOpenApiKeys,
  onNotify,
}: KbIntegrationsViewProps) {
  const [scope, setScope] = useState<IntegrationScope>("kb");
  const [activeTab, setActiveTab] = useState<IntegrationTab>("mcp");
  const [mcpProfile, setMcpProfile] = useState<McpProfile>("agent");
  const [mcpClient, setMcpClient] = useState<McpClientKind>("claude-code");
  const [cliPreset, setCliPreset] = useState<CliPresetKind>("init");
  const [curlPreset, setCurlPreset] = useState<CurlPresetKind>("search");
  const [revealKey, setRevealKey] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [testingEndpoint, setTestingEndpoint] = useState(false);
  const [probeState, setProbeState] = useState<
    | { ok: true; latencyMs: number; detail: string; serverMeta?: string }
    | { ok: false; detail: string }
    | null
  >(null);

  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const effectiveOrigin = useMemo(() => {
    const custom = config.serverUrl.trim().replace(/\/+$/, "");
    if (custom) return custom;
    if (typeof window !== "undefined") return window.location.origin;
    return "http://localhost:3100";
  }, [config.serverUrl]);

  const hasConfiguredKey = config.apiKey.trim().length > 0;
  const rawKey = hasConfiguredKey ? config.apiKey.trim() : "okf_dev_local_key";
  const displayKey = revealKey ? rawKey : maskApiKey(rawKey);
  const wsId = workspace?.id ?? "ws-default";

  const mcpUrl =
    scope === "kb"
      ? `${effectiveOrigin}/mcp?kbId=${encodeURIComponent(kb.id)}&profile=${mcpProfile}`
      : `${effectiveOrigin}/mcp?profile=${mcpProfile}`;

  const activeProfileTools = MCP_TOOL_GROUPS_BY_PROFILE[mcpProfile];

  const serverAlias = useMemo(() => {
    if (scope === "workspace") return "okf-kb";
    const suffix = sanitizeAlias(kb.slug || kb.id.slice(-6)) || kb.id.slice(-6);
    return suffix.startsWith("okf-kb-") ? suffix : `okf-kb-${suffix}`;
  }, [scope, kb.slug, kb.id]);

  const probeHeaders = useMemo<Record<string, string>>(() => {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${rawKey}`,
    };
    if (scope === "kb") {
      headers["X-OKF-KB-Id"] = kb.id;
    }
    return headers;
  }, [scope, rawKey, kb.id]);

  const displayMcpHeaders = useMemo<Record<string, string>>(() => {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${displayKey}`,
    };
    if (scope === "kb") {
      headers["X-OKF-KB-Id"] = kb.id;
    }
    return headers;
  }, [scope, displayKey, kb.id]);

  const mcpSnippet = useMemo(() => {
    if (mcpClient === "claude-code") {
      return JSON.stringify(
        {
          mcpServers: {
            [serverAlias]: {
              type: "http",
              url: mcpUrl,
              headers: displayMcpHeaders,
            },
          },
        },
        null,
        2,
      );
    }
    if (mcpClient === "cursor") {
      return JSON.stringify(
        {
          mcpServers: {
            [serverAlias]: {
              url: mcpUrl,
              headers: displayMcpHeaders,
            },
          },
        },
        null,
        2,
      );
    }
    if (mcpClient === "codex") {
      const tomlKey = serverAlias.replace(/-/g, "_");
      const headerPairs = Object.entries(displayMcpHeaders)
        .map(([k, v]) => `"${k}" = "${v}"`)
        .join(", ");
      return `[mcp_servers.${tomlKey}]
url = "${mcpUrl}"
http_headers = { ${headerPairs} }`;
    }
    return JSON.stringify(
      {
        mcpServers: {
          [serverAlias]: {
            serverUrl: mcpUrl,
            headers: displayMcpHeaders,
          },
        },
      },
      null,
      2,
    );
  }, [mcpClient, serverAlias, mcpUrl, displayMcpHeaders]);

  const cliInstallCommand = `okfkb mcp install ${mcpClient}${scope === "kb" ? ` --kb ${kb.id}` : ""} --profile ${mcpProfile}`;
  const cliInitCommand = `okfkb init --kb ${kb.id} --profile ${mcpProfile} --ci github --hook pre-push`;

  const cliSnippet = useMemo(() => {
    const kbFlag = scope === "kb" ? ` --kb ${kb.id}` : "";
    if (cliPreset === "init") {
      return cliInitCommand;
    }
    if (cliPreset === "login") {
      return `okfkb login --server ${effectiveOrigin} --api-key ${displayKey} --workspace ${wsId}`;
    }
    if (cliPreset === "push") {
      return `okfkb push ./docs${kbFlag} --compile`;
    }
    if (cliPreset === "search") {
      return `okfkb search "核心架构说明"${kbFlag} --mode bm25\nokfkb ask "总结当前知识库的关键设计"${kbFlag}`;
    }
    if (cliPreset === "pull") {
      return `okfkb pull ./okf-export${kbFlag} --format okf`;
    }
    return cliInstallCommand;
  }, [
    cliPreset,
    cliInitCommand,
    scope,
    kb.id,
    effectiveOrigin,
    displayKey,
    wsId,
    cliInstallCommand,
  ]);

  const curlSpec = useMemo(() => {
    if (curlPreset === "search") {
      const body =
        scope === "kb"
          ? { query: "核心架构", mode: "bm25", kbId: kb.id, limit: 10 }
          : { query: "核心架构", mode: "bm25", workspaceId: wsId, limit: 10 };
      return {
        label: "POST /api/v1/search",
        code: `curl -X POST "${effectiveOrigin}/api/v1/search" \\
  -H "Authorization: Bearer ${displayKey}" \\
  -H "Content-Type: application/json" \\
  -d '${JSON.stringify(body)}'`,
      };
    }
    if (curlPreset === "ask") {
      const body =
        scope === "kb"
          ? {
              question: "梳理当前知识库的核心能力与接入方式",
              kbId: kb.id,
              stream: false,
            }
          : {
              question: "梳理当前项目的核心知识库能力",
              workspaceId: wsId,
              stream: false,
            };
      return {
        label: "POST /api/v1/ask",
        code: `curl -X POST "${effectiveOrigin}/api/v1/ask" \\
  -H "Authorization: Bearer ${displayKey}" \\
  -H "Content-Type: application/json" \\
  -d '${JSON.stringify(body)}'`,
      };
    }
    if (scope === "workspace") {
      return {
        label: `GET /api/v1/workspaces/${wsId}/kbs`,
        code: `curl "${effectiveOrigin}/api/v1/workspaces/${encodeURIComponent(wsId)}/kbs" \\
  -H "Authorization: Bearer ${displayKey}"`,
      };
    }
    return {
      label: `GET /api/v1/kbs/${kb.id}/pages`,
      code: `curl "${effectiveOrigin}/api/v1/kbs/${encodeURIComponent(kb.id)}/pages" \\
  -H "Authorization: Bearer ${displayKey}"`,
    };
  }, [curlPreset, scope, kb.id, wsId, effectiveOrigin, displayKey]);

  const copyText = async (
    id: string,
    value: string,
    label = "已复制到剪贴板",
  ) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      onNotify(label, "success");
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedId((curr) => (curr === id ? null : curr));
      }, 1800);
    } catch {
      onNotify("复制失败，请检查浏览器剪贴板权限", "error");
    }
  };

  const notifySnippetCopied = (target: string) => {
    onNotify(
      revealKey
        ? `已复制${target}（含当前 API 密钥）`
        : `已复制${target}（已脱敏，开启「显示密钥」可复制明文）`,
      "success",
    );
  };

  const handleTestEndpoint = async () => {
    setTestingEndpoint(true);
    setProbeState(null);
    const start = performance.now();
    try {
      const response = await fetch(mcpUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          ...probeHeaders,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2024-11-05",
            capabilities: {},
            clientInfo: { name: "okf-kb-console", version: "1.0.0" },
          },
        }),
      });
      const latencyMs = Math.max(1, Math.round(performance.now() - start));
      if (response.ok) {
        const bodyText = await response.text().catch(() => "");
        const serverMeta = parseMcpInitializeDetail(bodyText) ?? undefined;
        setProbeState({
          ok: true,
          latencyMs,
          detail:
            scope === "kb"
              ? `MCP 端点已连通（已绑定 ${kb.name}）`
              : "MCP 端点已连通",
          serverMeta,
        });
        onNotify(`MCP 端点连通性测试通过（${latencyMs} ms）`, "success");
      } else {
        const health = await getHealthReady(config).catch(() => null);
        if (health?.status === "ok") {
          setProbeState({
            ok: false,
            detail: `服务在线，但 MCP 端点返回状态码 ${response.status}（请检查 API Key 权限）`,
          });
        } else {
          setProbeState({
            ok: false,
            detail: `端点返回状态码 ${response.status}`,
          });
        }
      }
    } catch (err) {
      setProbeState({
        ok: false,
        detail:
          err instanceof Error ? err.message : "网络连接失败，请检查服务端状态",
      });
    } finally {
      setTestingEndpoint(false);
    }
  };

  return (
    <PageShell>
      <PageHeader
        icon={<Workflow size={16} />}
        title="API 与 MCP"
        meta={
          <span className="truncate text-[12px] text-[#6B7280]">{kb.name}</span>
        }
        actions={
          <Button variant="outline" size="sm" onClick={onOpenApiKeys}>
            <KeyRound size={13} aria-hidden="true" />
            管理 API 密钥
            <ArrowRight size={12} aria-hidden="true" />
          </Button>
        }
      />

      <PageToolbar
        left={
          <div className="flex flex-wrap items-center gap-2.5 text-[12px]">
            <SegmentedControl
              aria-label="选择接入作用域"
              value={scope}
              onValueChange={(val) => {
                if (val === "kb" || val === "workspace") {
                  setScope(val);
                  setProbeState(null);
                }
              }}
            >
              <SegmentedControlItem value="kb">当前知识库</SegmentedControlItem>
              <SegmentedControlItem value="workspace">
                整个项目
              </SegmentedControlItem>
            </SegmentedControl>

            <span
              className="h-3.5 w-px bg-[#D8DCE3] max-[640px]:hidden"
              aria-hidden="true"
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
                {copiedId === "kb-id" ? (
                  <Check
                    size={12}
                    className="text-[#00C352]"
                    aria-hidden="true"
                  />
                ) : (
                  <Copy size={12} aria-hidden="true" />
                )}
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
              checked={revealKey}
              onCheckedChange={setRevealKey}
            />
          </label>
        }
      />

      <PageSettingBody className="max-w-[900px] gap-5 py-6">
        {!hasConfiguredKey && (
          <div className="flex min-h-[34px] items-center justify-between gap-3 rounded-lg border border-[#EAECEF] bg-[#FAFAFB] px-3 py-1.5 text-[12px] text-[#4B5563]">
            <div className="flex min-w-0 items-center gap-2">
              <AlertTriangle
                size={13}
                className="shrink-0 text-[#D97706]"
                aria-hidden="true"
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

        <Tabs
          value={activeTab}
          onValueChange={(val) => {
            if (val === "mcp" || val === "cli" || val === "rest") {
              setActiveTab(val);
            }
          }}
        >
          <div className="h-10 border-b border-[#EAECEF]">
            <TabsList variant="underline" className="gap-1">
              <TabsTab variant="underline" value="mcp">
                MCP 接入
              </TabsTab>
              <TabsTab variant="underline" value="cli">
                CLI 命令行
              </TabsTab>
              <TabsTab variant="underline" value="rest">
                REST API
              </TabsTab>
            </TabsList>
          </div>

          <TabsPanel value="mcp" className="flex flex-col gap-6 pt-5">
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[12.5px] font-medium text-[#0F0F10]">
                  工具档位（Profile）
                </span>
                <SegmentedControl
                  aria-label="选择 MCP 工具档位"
                  value={mcpProfile}
                  onValueChange={(val) => {
                    if (val === "agent" || val === "read" || val === "full") {
                      setMcpProfile(val);
                      setProbeState(null);
                    }
                  }}
                >
                  <SegmentedControlItem value="agent">
                    agent 精简 · 6 工具（推荐）
                  </SegmentedControlItem>
                  <SegmentedControlItem value="read">
                    read 只读 · 4 工具
                  </SegmentedControlItem>
                  <SegmentedControlItem value="full">
                    full 全量 · 21 工具
                  </SegmentedControlItem>
                </SegmentedControl>
              </div>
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
                  {copiedId === "mcp-url" ? (
                    <Check
                      size={13}
                      className="text-[#00C352]"
                      aria-hidden="true"
                    />
                  ) : (
                    <Copy size={13} aria-hidden="true" />
                  )}
                  {copiedId === "mcp-url" ? "已复制" : "复制"}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={testingEndpoint}
                  onClick={() => void handleTestEndpoint()}
                >
                  {testingEndpoint ? (
                    <Loader2
                      size={13}
                      className="animate-spin"
                      aria-hidden="true"
                    />
                  ) : (
                    <Wifi size={13} aria-hidden="true" />
                  )}
                  {testingEndpoint ? "测试中..." : "测试连通性"}
                </Button>
              </div>

              {probeState && (
                <div
                  className={
                    probeState.ok
                      ? "flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#9BE8BA] bg-[#E6F9EE]/60 px-3 py-2 text-[12px] text-[#007A33]"
                      : "flex items-center gap-2 rounded-lg border border-[#FECDCA] bg-[#FEF3F2] px-3 py-2 text-[12px] text-[#B42318]"
                  }
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-2 font-medium">
                    {probeState.ok ? (
                      <CheckCircle2
                        size={13}
                        className="shrink-0"
                        aria-hidden="true"
                      />
                    ) : (
                      <AlertCircle
                        size={13}
                        className="shrink-0"
                        aria-hidden="true"
                      />
                    )}
                    <span>{probeState.detail}</span>
                    {probeState.ok && probeState.serverMeta && (
                      <span className="font-mono text-[11.5px] font-normal opacity-85">
                        ({probeState.serverMeta})
                      </span>
                    )}
                  </div>
                  {probeState.ok && (
                    <span className="font-mono text-[11.5px] tabular-nums">
                      {probeState.latencyMs} ms
                    </span>
                  )}
                </div>
              )}
            </div>

            <div
              className="flex flex-col gap-2.5"
              data-agent-hidden={revealKey && hasConfiguredKey ? "" : undefined}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[12.5px] font-medium text-[#0F0F10]">
                  客户端配置
                </span>
                <SegmentedControl
                  aria-label="MCP 客户端配置格式"
                  value={mcpClient}
                  onValueChange={(val) => {
                    if (
                      val === "claude-code" ||
                      val === "cursor" ||
                      val === "codex" ||
                      val === "antigravity"
                    ) {
                      setMcpClient(val);
                    }
                  }}
                >
                  <SegmentedControlItem value="claude-code">
                    Claude Code
                  </SegmentedControlItem>
                  <SegmentedControlItem value="cursor">
                    Cursor
                  </SegmentedControlItem>
                  <SegmentedControlItem value="codex">
                    Codex
                  </SegmentedControlItem>
                  <SegmentedControlItem value="antigravity">
                    Antigravity
                  </SegmentedControlItem>
                </SegmentedControl>
              </div>

              <CodeBlock
                code={mcpSnippet}
                language={mcpClient === "codex" ? "toml" : "json"}
                className="rounded-xl border-[#EAECEF]"
              >
                <CodeBlockHeader className="bg-[#FAFAFB]">
                  <CodeBlockTitle>
                    <CodeBlockFilename className="text-[12px] text-[#4B5563]">
                      {MCP_CLIENT_FILENAMES[mcpClient]}
                    </CodeBlockFilename>
                  </CodeBlockTitle>
                  <CodeBlockActions>
                    <CodeBlockCopyButton
                      aria-label="复制 MCP 配置"
                      onCopy={() => notifySnippetCopied(" MCP 配置")}
                    />
                  </CodeBlockActions>
                </CodeBlockHeader>
              </CodeBlock>

              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2 rounded-lg border border-[#EAECEF] bg-[#FAFAFB] px-3 py-1.5 text-[12px] text-[#6B7280]">
                  <div className="flex min-w-0 items-center gap-2">
                    <Terminal
                      size={13}
                      className="shrink-0"
                      aria-hidden="true"
                    />
                    <span className="shrink-0">一键初始化：</span>
                    <code className="truncate font-mono text-[11.5px] text-[#0F0F10]">
                      {cliInitCommand}
                    </code>
                  </div>
                  <Button
                    variant="ghost"
                    size="xs"
                    className="h-6 shrink-0 px-2 text-[11.5px]"
                    onClick={() =>
                      void copyText(
                        "mcp-cli-init",
                        cliInitCommand,
                        "已复制初始化命令",
                      )
                    }
                  >
                    {copiedId === "mcp-cli-init" ? (
                      <Check
                        size={12}
                        className="text-[#00C352]"
                        aria-hidden="true"
                      />
                    ) : (
                      <Copy size={12} aria-hidden="true" />
                    )}
                    {copiedId === "mcp-cli-init" ? "已复制" : "复制"}
                  </Button>
                </div>

                <div className="flex items-center justify-between gap-2 rounded-lg border border-[#EAECEF] bg-[#FAFAFB] px-3 py-1.5 text-[12px] text-[#6B7280]">
                  <div className="flex min-w-0 items-center gap-2">
                    <Terminal
                      size={13}
                      className="shrink-0"
                      aria-hidden="true"
                    />
                    <span className="shrink-0">CLI 安装：</span>
                    <code className="truncate font-mono text-[11.5px] text-[#0F0F10]">
                      {cliInstallCommand}
                    </code>
                  </div>
                  <Button
                    variant="ghost"
                    size="xs"
                    className="h-6 shrink-0 px-2 text-[11.5px]"
                    onClick={() =>
                      void copyText(
                        "mcp-cli-install",
                        cliInstallCommand,
                        "已复制安装命令",
                      )
                    }
                  >
                    {copiedId === "mcp-cli-install" ? (
                      <Check
                        size={12}
                        className="text-[#00C352]"
                        aria-hidden="true"
                      />
                    ) : (
                      <Copy size={12} aria-hidden="true" />
                    )}
                    {copiedId === "mcp-cli-install" ? "已复制" : "复制"}
                  </Button>
                </div>
              </div>
            </div>

            <Collapsible open={toolsOpen} onOpenChange={setToolsOpen}>
              <CollapsibleTrigger className="justify-between px-3.5 py-2.5 text-[12.5px] font-medium text-[#0F0F10]">
                <span>可用工具列表 ({activeProfileTools.count})</span>
                <ChevronRight
                  size={14}
                  className={cn(
                    "text-[#6B7280] transition-transform duration-150",
                    toolsOpen && "rotate-90",
                  )}
                  aria-hidden="true"
                />
              </CollapsibleTrigger>
              <CollapsiblePanel className="p-0">
                <div className="divide-y divide-[#ECEEF2]">
                  {activeProfileTools.groups.map((group) => (
                    <div
                      key={group.category}
                      className="grid grid-cols-[100px_1fr] items-center gap-3 px-4 py-2.5 text-[12.5px] max-[640px]:grid-cols-1 max-[640px]:gap-1"
                    >
                      <span className="font-medium text-[#0F0F10]">
                        {group.category}
                      </span>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        {group.tools.map((tool) => (
                          <code
                            key={tool}
                            className="rounded border border-[#EAECEF] bg-[#FAFAFB] px-1.5 py-0.5 font-mono text-[11px] text-[#1B5FD6]"
                          >
                            {tool}
                          </code>
                        ))}
                        <span className="text-[12px] text-[#6B7280]">
                          — {group.summary}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </CollapsiblePanel>
            </Collapsible>
          </TabsPanel>

          <TabsPanel
            value="cli"
            className="flex flex-col gap-3 pt-5"
            data-agent-hidden={revealKey && hasConfiguredKey ? "" : undefined}
          >
            <SegmentedControl
              aria-label="选择 CLI 命令场景"
              value={cliPreset}
              onValueChange={(val) => {
                if (
                  val === "init" ||
                  val === "login" ||
                  val === "push" ||
                  val === "search" ||
                  val === "pull" ||
                  val === "mcp"
                ) {
                  setCliPreset(val);
                }
              }}
            >
              <SegmentedControlItem value="init">
                一键初始化
              </SegmentedControlItem>
              <SegmentedControlItem value="login">
                登录认证
              </SegmentedControlItem>
              <SegmentedControlItem value="push">
                推送与编译
              </SegmentedControlItem>
              <SegmentedControlItem value="search">
                检索与问答
              </SegmentedControlItem>
              <SegmentedControlItem value="pull">拉取导出</SegmentedControlItem>
              <SegmentedControlItem value="mcp">安装 MCP</SegmentedControlItem>
            </SegmentedControl>

            <CodeBlock
              code={cliSnippet}
              language="bash"
              className="rounded-xl border-[#EAECEF]"
            >
              <CodeBlockHeader className="bg-[#FAFAFB]">
                <CodeBlockTitle>
                  <CodeBlockFilename className="text-[12px] text-[#4B5563]">
                    shell · okfkb
                  </CodeBlockFilename>
                </CodeBlockTitle>
                <CodeBlockActions>
                  <CodeBlockCopyButton
                    aria-label="复制 CLI 命令"
                    onCopy={() => notifySnippetCopied(" CLI 命令")}
                  />
                </CodeBlockActions>
              </CodeBlockHeader>
            </CodeBlock>
          </TabsPanel>

          <TabsPanel
            value="rest"
            className="flex flex-col gap-3 pt-5"
            data-agent-hidden={revealKey && hasConfiguredKey ? "" : undefined}
          >
            <SegmentedControl
              aria-label="选择 REST API 示例接口"
              value={curlPreset}
              onValueChange={(val) => {
                if (val === "search" || val === "ask" || val === "pages") {
                  setCurlPreset(val);
                }
              }}
            >
              <SegmentedControlItem value="search">
                文档检索
              </SegmentedControlItem>
              <SegmentedControlItem value="ask">智能问答</SegmentedControlItem>
              <SegmentedControlItem value="pages">
                {scope === "workspace" ? "知识库列表" : "文档列表"}
              </SegmentedControlItem>
            </SegmentedControl>

            <CodeBlock
              code={curlSpec.code}
              language="bash"
              className="rounded-xl border-[#EAECEF]"
            >
              <CodeBlockHeader className="bg-[#FAFAFB]">
                <CodeBlockTitle>
                  <CodeBlockFilename className="text-[12px] text-[#4B5563]">
                    {curlSpec.label}
                  </CodeBlockFilename>
                </CodeBlockTitle>
                <CodeBlockActions>
                  <CodeBlockCopyButton
                    aria-label="复制 cURL 示例"
                    onCopy={() => notifySnippetCopied(" cURL 示例")}
                  />
                </CodeBlockActions>
              </CodeBlockHeader>
            </CodeBlock>
          </TabsPanel>
        </Tabs>
      </PageSettingBody>
    </PageShell>
  );
}
