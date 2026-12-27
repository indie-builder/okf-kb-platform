import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Loader2,
  Terminal,
  Wifi,
  Workflow,
} from "lucide-react";
import { useMemo, useState } from "react";
import { getHealthReady } from "@/api";
import {
  PageHeader,
  PageSettingBody,
  PageSettingRow,
  PageSettingSection,
  PageShell,
} from "@/components/layout/PageShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/ui/segmented-control";
import type {
  ApiConfig,
  KnowledgeBase,
  KnowledgeBaseMode,
  Workspace,
} from "@/types";

interface KbIntegrationsViewProps {
  config: ApiConfig;
  workspace: Workspace | null;
  kb: KnowledgeBase;
  onOpenApiKeys: () => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

type IntegrationScope = "kb" | "workspace";
type McpClientKind = "claude-code" | "cursor" | "codex" | "antigravity";
type CurlPresetKind = "search" | "ask" | "pages";

const KB_MODE_LABELS: Record<KnowledgeBaseMode, string> = {
  hybrid: "混合库",
  docs: "文档库",
  code: "代码库",
};

const MCP_TOOL_GROUPS = [
  {
    category: "检索与问答",
    tools: ["kb_search", "kb_read", "kb_ask"],
    summary: "混合检索章节、读取带溯源原文、调用知识问答流",
  },
  {
    category: "资料与编译",
    tools: ["kb_ingest_source", "kb_compile_status", "kb_list_kbs"],
    summary: "接入外部资料源、查询知识编译状态与知识库清单",
  },
  {
    category: "协作与校验",
    tools: ["kb_begin", "kb_finish", "kb_inspect_page_claims"],
    summary: "结构化编纂文档、校验修复格式并巡检溯源声明",
  },
];

function sanitizeAlias(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28);
}

export function KbIntegrationsView({
  config,
  workspace,
  kb,
  onOpenApiKeys,
  onNotify,
}: KbIntegrationsViewProps) {
  const [scope, setScope] = useState<IntegrationScope>("kb");
  const [mcpClient, setMcpClient] = useState<McpClientKind>("claude-code");
  const [curlPreset, setCurlPreset] = useState<CurlPresetKind>("search");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [testingEndpoint, setTestingEndpoint] = useState(false);
  const [probeState, setProbeState] = useState<
    | { ok: true; latencyMs: number; detail: string }
    | { ok: false; detail: string }
    | null
  >(null);

  const effectiveOrigin = useMemo(() => {
    const custom = config.serverUrl.trim().replace(/\/+$/, "");
    if (custom) return custom;
    if (typeof window !== "undefined") return window.location.origin;
    return "http://localhost:3100";
  }, [config.serverUrl]);

  const effectiveKey = config.apiKey.trim() || "okf_dev_local_key";
  const wsId = workspace?.id ?? "ws-default";

  const mcpUrl =
    scope === "kb"
      ? `${effectiveOrigin}/mcp?kbId=${encodeURIComponent(kb.id)}`
      : `${effectiveOrigin}/mcp`;

  const serverAlias = useMemo(() => {
    if (scope === "workspace") return "okf-kb";
    const suffix = sanitizeAlias(kb.slug || kb.id.slice(-6)) || kb.id.slice(-6);
    return suffix.startsWith("okf-kb-") ? suffix : `okf-kb-${suffix}`;
  }, [scope, kb.slug, kb.id]);

  const mcpHeaders = useMemo<Record<string, string>>(() => {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${effectiveKey}`,
    };
    if (scope === "kb") {
      headers["X-OKF-KB-Id"] = kb.id;
    }
    return headers;
  }, [scope, effectiveKey, kb.id]);

  const mcpSnippet = useMemo(() => {
    if (mcpClient === "claude-code") {
      return JSON.stringify(
        {
          mcpServers: {
            [serverAlias]: {
              type: "http",
              url: mcpUrl,
              headers: mcpHeaders,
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
              headers: mcpHeaders,
            },
          },
        },
        null,
        2,
      );
    }
    if (mcpClient === "codex") {
      const tomlKey = serverAlias.replace(/-/g, "_");
      const headerPairs = Object.entries(mcpHeaders)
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
            headers: mcpHeaders,
          },
        },
      },
      null,
      2,
    );
  }, [mcpClient, serverAlias, mcpUrl, mcpHeaders]);

  const cliSnippet = useMemo(() => {
    const kbFlag = scope === "kb" ? ` --kb ${kb.id}` : "";
    return `okfkb login --server ${effectiveOrigin} --api-key ${effectiveKey} --workspace ${wsId}
okfkb push ./docs${kbFlag} --compile
okfkb search "核心架构说明"${kbFlag} --mode hybrid
okfkb ask "总结当前知识库的关键设计"${kbFlag}
okfkb pull ./okf-export${kbFlag} --format okf
okfkb mcp install cursor`;
  }, [scope, kb.id, effectiveOrigin, effectiveKey, wsId]);

  const curlSnippet = useMemo(() => {
    if (curlPreset === "search") {
      const body =
        scope === "kb"
          ? { query: "核心架构", mode: "hybrid", kbId: kb.id, limit: 10 }
          : { query: "核心架构", mode: "hybrid", workspaceId: wsId, limit: 10 };
      return `curl -X POST "${effectiveOrigin}/api/v1/search" \\
  -H "Authorization: Bearer ${effectiveKey}" \\
  -H "Content-Type: application/json" \\
  -d '${JSON.stringify(body)}'`;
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
      return `curl -X POST "${effectiveOrigin}/api/v1/ask" \\
  -H "Authorization: Bearer ${effectiveKey}" \\
  -H "Content-Type: application/json" \\
  -d '${JSON.stringify(body)}'`;
    }
    return `curl "${effectiveOrigin}/api/v1/kbs/${encodeURIComponent(kb.id)}/pages" \\
  -H "Authorization: Bearer ${effectiveKey}"`;
  }, [curlPreset, scope, kb.id, wsId, effectiveOrigin, effectiveKey]);

  const copyText = async (
    id: string,
    value: string,
    label = "已复制到剪贴板",
  ) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      onNotify(label, "success");
      window.setTimeout(() => {
        setCopiedId((curr) => (curr === id ? null : curr));
      }, 1800);
    } catch {
      onNotify("复制失败，请检查浏览器剪贴板权限", "error");
    }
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
          ...mcpHeaders,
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
        setProbeState({
          ok: true,
          latencyMs,
          detail:
            scope === "kb"
              ? `MCP 专属端点已连通（已绑定 ${kb.name}）`
              : "MCP 全库端点已连通",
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
        title="MCP 与 CLI 接入"
        meta={
          <span className="text-[12px] text-[#6B7280]">
            {kb.name} · Remote Streamable HTTP MCP、命令行与 REST 接口
          </span>
        }
        actions={
          <Button variant="outline" size="sm" onClick={onOpenApiKeys}>
            <KeyRound size={13} aria-hidden="true" />
            管理 API 密钥
            <ArrowRight size={12} aria-hidden="true" />
          </Button>
        }
      />

      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EAECEF] bg-[#FAFAFB] px-6 py-2.5 max-[860px]:px-4">
        <div className="flex flex-wrap items-center gap-3 text-[12.5px]">
          <div className="flex items-center gap-2">
            <span className="text-[#6B7280]">目标知识库</span>
            <span className="font-semibold text-[#0F0F10]">{kb.name}</span>
            <Badge variant="secondary">{KB_MODE_LABELS[kb.mode]}</Badge>
          </div>

          <span className="h-3.5 w-px bg-[#D8DCE3]" aria-hidden="true" />

          <div className="flex items-center gap-1.5">
            <span className="text-[#6B7280]">知识库 ID</span>
            <code className="rounded bg-white px-1.5 py-0.5 font-mono text-[11.5px] text-[#0F0F10] border border-[#EAECEF]">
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

        <div className="flex items-center gap-2">
          <span className="text-[12px] text-[#6B7280]">接入范围</span>
          <SegmentedControl
            aria-label="选择 MCP 与 CLI 接入作用域"
            value={scope}
            onValueChange={(val) => {
              if (val === "kb" || val === "workspace") {
                setScope(val);
                setProbeState(null);
              }
            }}
          >
            <SegmentedControlItem value="kb">
              当前知识库专属
            </SegmentedControlItem>
            <SegmentedControlItem value="workspace">
              整个项目全库
            </SegmentedControlItem>
          </SegmentedControl>
        </div>
      </div>

      <PageSettingBody className="max-w-[900px]">
        <PageSettingSection
          title="Remote Streamable HTTP MCP 接入"
          description={
            scope === "kb"
              ? `已锁定当前知识库「${kb.name}」，AI 编程工具或 Agent 调用检索、问答与编纂工具时将自动限定在本库内。`
              : `已切换为项目级全库范围，AI 编程工具可跨「${workspace?.name ?? "默认项目"}」下全部知识库检索与问答。`
          }
          actions={
            <Button
              variant="outline"
              size="xs"
              disabled={testingEndpoint}
              onClick={() => void handleTestEndpoint()}
            >
              {testingEndpoint ? (
                <Loader2
                  size={12}
                  className="animate-spin"
                  aria-hidden="true"
                />
              ) : (
                <Wifi size={12} aria-hidden="true" />
              )}
              {testingEndpoint ? "测试中..." : "测试端点连通性"}
            </Button>
          }
        >
          {probeState && (
            <div
              className={
                probeState.ok
                  ? "mt-3 flex items-center justify-between gap-2 rounded-xl border border-[#9BE8BA] bg-[#E6F9EE]/60 px-3.5 py-2.5 text-[12.5px] text-[#007A33]"
                  : "mt-3 flex items-center gap-2 rounded-xl border border-[#FECDCA] bg-[#FEF3F2] px-3.5 py-2.5 text-[12.5px] text-[#B42318]"
              }
            >
              <span className="inline-flex items-center gap-1.5 font-medium">
                {probeState.ok ? (
                  <CheckCircle2 size={14} aria-hidden="true" />
                ) : (
                  <AlertCircle size={14} aria-hidden="true" />
                )}
                {probeState.detail}
              </span>
              {probeState.ok && (
                <span className="font-mono text-[11.5px] tabular-nums">
                  {probeState.latencyMs} ms
                </span>
              )}
            </div>
          )}

          <PageSettingRow
            label="MCP 服务端点"
            description={
              scope === "kb"
                ? "同时支持 ?kbId= 查询参数与 X-OKF-KB-Id 请求头自动绑定当前知识库。"
                : "项目级 Streamable HTTP 端点，支持通过 Bearer API Key 访问全项目知识库。"
            }
          >
            <div className="flex items-center gap-2">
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
            </div>
          </PageSettingRow>

          <PageSettingRow
            label="客户端配置格式"
            description="选择您的 IDE 或 Agent 工具，复制即用的标准配置文件。"
          >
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
              <SegmentedControlItem value="cursor">Cursor</SegmentedControlItem>
              <SegmentedControlItem value="codex">Codex</SegmentedControlItem>
              <SegmentedControlItem value="antigravity">
                Antigravity
              </SegmentedControlItem>
            </SegmentedControl>
          </PageSettingRow>

          <div className="pt-4">
            <div className="relative">
              <Button
                variant="outline"
                size="xs"
                className="absolute top-2.5 right-2.5 border-[#303032] bg-[#161617] text-white/85 hover:bg-[#262626] hover:text-white"
                onClick={() =>
                  void copyText("mcp", mcpSnippet, "已复制 MCP 配置")
                }
              >
                {copiedId === "mcp" ? (
                  <Check
                    size={12}
                    className="text-[#00C352]"
                    aria-hidden="true"
                  />
                ) : (
                  <Copy size={12} aria-hidden="true" />
                )}
                {copiedId === "mcp" ? "已复制" : "复制配置"}
              </Button>
              <pre className="m-0 overflow-x-auto rounded-xl border border-[#303032] bg-[#0F0F10] px-4 py-3.5 pr-28 font-mono text-[12px] leading-relaxed text-[#F3F4F6]">
                {mcpSnippet}
              </pre>
            </div>
          </div>

          <div className="mt-5 flex flex-col gap-2">
            <div className="text-[12px] font-semibold text-[#4B5563]">
              已暴露 MCP 工具能力一览
            </div>
            <div className="divide-y divide-[#ECEEF2] rounded-xl border border-[#EAECEF] bg-[#FAFAFB]/60">
              {MCP_TOOL_GROUPS.map((group) => (
                <div
                  key={group.category}
                  className="grid grid-cols-[110px_1fr] items-center gap-3 px-4 py-2.5 text-[12.5px] max-[640px]:grid-cols-1 max-[640px]:gap-1"
                >
                  <span className="font-semibold text-[#0F0F10]">
                    {group.category}
                  </span>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    {group.tools.map((tool) => (
                      <code
                        key={tool}
                        className="rounded border border-[#EAECEF] bg-white px-1.5 py-0.5 font-mono text-[11px] text-[#1B5FD6]"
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
          </div>
        </PageSettingSection>

        <PageSettingSection
          title="okfkb CLI 命令行接入"
          description={
            scope === "kb"
              ? `所有命令均已预填当前知识库 ID（--kb ${kb.id}），可直接推送本地目录、执行混合检索或拉取 OKF 知识包。`
              : "已预填当前项目空间与 API 密钥，可直接跨库检索或批量管理知识资产。"
          }
          actions={
            <Button
              variant="outline"
              size="xs"
              onClick={() =>
                void copyText("cli", cliSnippet, "已复制 CLI 命令")
              }
            >
              {copiedId === "cli" ? (
                <Check
                  size={12}
                  className="text-[#00C352]"
                  aria-hidden="true"
                />
              ) : (
                <Terminal size={12} aria-hidden="true" />
              )}
              {copiedId === "cli" ? "已复制" : "复制命令"}
            </Button>
          }
        >
          <div className="pt-4">
            <pre className="m-0 overflow-x-auto rounded-xl border border-[#303032] bg-[#0F0F10] px-4 py-3.5 font-mono text-[12px] leading-relaxed text-[#F3F4F6]">
              {cliSnippet}
            </pre>
          </div>
        </PageSettingSection>

        <PageSettingSection
          title="REST API 快速调用（cURL）"
          description="直接在脚本、后端服务或 CI 流水线中通过 HTTP 接口检索、问答或拉取本知识库文档。"
          actions={
            <Button
              variant="outline"
              size="xs"
              onClick={() =>
                void copyText("curl", curlSnippet, "已复制 cURL 示例")
              }
            >
              {copiedId === "curl" ? (
                <Check
                  size={12}
                  className="text-[#00C352]"
                  aria-hidden="true"
                />
              ) : (
                <Copy size={12} aria-hidden="true" />
              )}
              {copiedId === "curl" ? "已复制" : "复制 cURL"}
            </Button>
          }
        >
          <div className="flex flex-col gap-3 pt-4">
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
                混合检索
              </SegmentedControlItem>
              <SegmentedControlItem value="ask">智能问答</SegmentedControlItem>
              <SegmentedControlItem value="pages">
                读取文档列表
              </SegmentedControlItem>
            </SegmentedControl>

            <pre className="m-0 overflow-x-auto rounded-xl border border-[#303032] bg-[#0F0F10] px-4 py-3.5 font-mono text-[12px] leading-relaxed text-[#F3F4F6]">
              {curlSnippet}
            </pre>
          </div>
        </PageSettingSection>
      </PageSettingBody>
    </PageShell>
  );
}
