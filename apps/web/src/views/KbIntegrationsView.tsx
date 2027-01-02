import {
  KbSearchResponseSchema,
  type KbSearchResponse,
  type KbSearchTrust,
  MCP_CLIENTS,
  MCP_INSTALL_TARGETS,
  MCP_PROFILES,
  type McpInstallTarget as Client,
  type McpProfile as Profile,
  mcpConnection,
  mcpJsonEntry,
  mcpTomlBlock,
} from "@okf-kb/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth, usePermissions } from "@/lib/auth-context";
import {
  isTerminalAccessError,
  kbPageSampleQuery,
  kbScenariosQuery,
  kbSourceSampleQuery,
  purgeKbCache,
  purgeQueryData,
  qk,
  recoverKbCache,
} from "@/lib/queries";
import * as Sel from "@/components/ui/select";
import * as L from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ApiClientError, getApiConnectionScope, getHealthReady } from "@/api";
import { filterSelect } from "@/components/quality/QualitySectionShell";
import { readPageCommand, shellArg } from "@/utils/cli";
import * as CB from "@/components/ai-elements/code-block";
import * as P from "@/components/layout/PageShell";
import { Button } from "@/components/ui/button";
import { SearchTrustPicker } from "@/components/SearchTrustPicker";
import { Input } from "@/components/ui/input";
import * as Col from "@/components/ui/collapsible";
import * as SC from "@/components/ui/segmented-control";
import * as TUI from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import type { ApiConfig, KnowledgeBase, Workspace } from "@/types";

interface KbIntegrationsViewProps {
  config: ApiConfig;
  workspace: Workspace | null;
  kb?: KnowledgeBase;
  kbs: KnowledgeBase[];
  wsId: string;
  kbAccessDenied?: boolean;
  onKbAccessDenied?: () => void;
  onRetryKbAccess?: () => void;
  onSelectScope: (kbId?: string) => void;
  onOpenApiKeys?: () => void;
  onOpenPage: (kbId: string, page: string, section?: string) => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

const isAccessDeniedError = (error: unknown): error is ApiClientError =>
  error instanceof ApiClientError &&
  (error.status === 401 || error.status === 403);

type TabId = "mcp" | "cli" | "rest";
type CliPreset =
  | "provision"
  | "init"
  | "login"
  | "account"
  | "push"
  | "search"
  | "scenarios"
  | "pull"
  | "mcp"
  | "sources"
  | "request";
type CurlPreset = "search" | "ask" | "pages";
type Probe =
  | { ok: true; latencyMs: number; detail: string; serverMeta?: string }
  | { ok: false; detail: string };

const TOOLS: Record<Profile, string[]> = {
  agent: [
    "检索与上下文|kb_context kb_search kb_read_batch|获取知识包上下文、按章节检索并批量读取原文",
    "业务场景与图谱|kb_list_scenarios kb_read_evidence kb_compile_scenario kb_business_graph kb_impact_analysis kb_scenario_audit|按域定位场景、查阅来源、预览编纂、图谱影响分析与漂移自查",
    "核验台账与鉴证|kb_ledger_open kb_ledger_record kb_ledger_get kb_list_computations kb_attest_computation|维护任务核验台账与缺口上报，查询并校验鉴证计算",
    "治理与提案|kb_check_diff kb_check_duplicate kb_propose_page|检测变更漂移、写前查重并提交修订提案",
    "需求、评测与状态|kb_request_knowledge kb_list_requests kb_benchmark_runs kb_eval_suites kb_sync_provision_status|提交/查询知识需求、查看评测摘要与同步接入进度",
  ],
  read: [
    "检索与阅读|kb_context kb_search kb_read kb_read_batch|只读获取知识上下文、检索章节与批量读取文档正文",
    "业务场景与图谱|kb_list_scenarios kb_read_evidence kb_business_graph kb_impact_analysis|浏览业务域、场景核验步骤、原始依据与业务知识图谱影响分析",
    "台账与鉴证|kb_ledger_get kb_list_computations kb_attest_computation|查询任务核验台账、鉴证计算契约与执行校验",
    "评测与同步状态|kb_benchmark_runs kb_eval_suites kb_sync_provision_status|查看基准与评测摘要及外围自动同步接入状态",
  ],
  full: [
    "检索与问答|kb_context kb_search kb_read kb_read_batch kb_ask kb_list_faqs|上下文打包、章节检索、批量读取、知识问答与 FAQ 查询",
    "业务场景与图谱|kb_list_scenarios kb_read_evidence kb_compile_scenario kb_save_domain kb_save_scenario kb_business_graph kb_impact_analysis kb_scenario_audit|查阅与编纂业务知识，维护场景和业务域，图谱影响分析与漂移自查",
    "核验台账与鉴证|kb_ledger_open kb_ledger_record kb_ledger_get kb_list_computations kb_attest_computation|维护任务核验台账与缺口上报，查询并校验鉴证计算",
    "评测与基准|kb_evaluate_scenarios kb_scenario_runs kb_benchmark_run kb_benchmark_runs kb_eval_suites kb_eval_generate kb_eval_run|运行场景路由评测、3-Arm 基准对照与标准化评测集管理",
    "提案与治理|kb_propose_page kb_list_proposals kb_review_proposal kb_proposal_rebase kb_check_diff kb_check_duplicate kb_fact_sweep|提交、审核与变基修订提案，执行漂移巡检、查重与事实纠偏",
    "知识需求|kb_request_knowledge kb_list_requests|向本库维护者提交问题，查看当前身份收到的回复",
    "外围自动同步|kb_list_connector_plugins kb_sync_provision kb_sync_provision_status kb_sync_list kb_sync_upsert kb_sync_test kb_sync_browse kb_sync_run kb_sync_logs kb_sync_delete|发现连接器插件（含 web-crawl），自动建库接入并管理同步连接、触发与日志",
    "知识库与编译|kb_list_workspaces kb_list_kbs kb_create kb_ingest_source kb_compile kb_compile_status|查询与创建工作区知识库、接入原始资料、触发编译并跟踪进度",
    "协同编辑与校验|kb_begin kb_submit_plan kb_next_page kb_inspect_page_claims kb_submit_page kb_finish|按编排计划读写文档、检查引用依据并完成校验提交",
    "核验、迁移与共享|kb_verify_page kb_migrate_v03 kb_share_pattern kb_pull_patterns|人工核验、迁移 OKF v0.3、脱敏共享与跨库拉取",
  ],
};

const FULL_OPS_SCOPE_HINTS = [
  [
    "kb_list_connector_plugins",
    "已认证（无额外写权限）",
    "列出内置与已注册连接器（含 github / gitlab / feishu / lark / web-crawl）",
  ],
  [
    "kb_sync_list · kb_sync_logs · kb_sync_provision_status",
    "sync:read（kb:read 或 sync:manage）",
    "只读查看同步连接、执行日志与自动接入进度",
  ],
  [
    "kb_sync_provision",
    "sync:manage；默认 autoCompile 需 compile:run，默认 autoGenerateScenarios: true（含已有库）需 page:write，配置 autoEvalSuiteId 须同时具备 page:write + kb:read；自动建库另需 kb:create（全部知识库且非单库端点）。使用「同步与编译」预设接入已有库请传 --no-auto-scenarios（或 autoGenerateScenarios: false），或补充 kb:write",
    "一键完成外围接入、编译、业务场景草稿生成与可选自动评测",
  ],
  [
    "kb_sync_upsert · kb_sync_run",
    "sync:manage（启用 autoCompile 叠加 compile:run；启用 autoGenerateScenarios 叠加 page:write；配置 autoEvalSuiteId 须同时叠加 page:write + kb:read）",
    "创建/更新同步连接并手动触发同步",
  ],
  [
    "kb_sync_test · kb_sync_browse · kb_sync_delete",
    "sync:manage",
    "连通性测试、浏览远端资源与删除同步连接",
  ],
  [
    "kb_create",
    "kb:create（kb:write）+ 非单库端点且不限 allowedKbIds",
    "在工作区创建新知识库",
  ],
  [
    "kb_compile",
    "compile:run（kb:compile）",
    "触发知识库 compile / sync / verify 任务",
  ],
] as const;

const countTools = (profile: Profile) =>
  TOOLS[profile].reduce(
    (sum, group) => sum + group.split("|")[1].split(" ").length,
    0,
  );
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
  profile: MCP_PROFILES.map(
    (key) =>
      [
        key,
        { agent: "智能体", read: "只读", full: "全量" }[key] +
          " · " +
          countTools(key),
      ] as const,
  ),
  client: MCP_INSTALL_TARGETS.map((key) => [key, MCP_CLIENTS[key][0]] as const),
  cli: parseOpts<CliPreset>(
    "provision:外围自动同步接入|account:个人账号登录|login:API 密钥登录|search:检索与上下文|scenarios:业务场景|request:知识需求|sources:查看资料和同步连接|pull:导出 OKF 文档|mcp:安装 MCP|init:初始化智能体配置|push:推送资料并编译",
  ),
};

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
}) =>
  p.opts.length > 3 ? (
    <Sel.Select
      items={p.opts.map(([value, label]) => ({ value, label }))}
      value={p.v}
      onValueChange={(v) => v && p.set(v)}
    >
      <Sel.SelectTrigger
        aria-label={p.aria}
        className="h-8 w-[220px] bg-surface"
      >
        <Sel.SelectValue />
      </Sel.SelectTrigger>
      <Sel.SelectContent>
        {p.opts.map(([key, label]) => (
          <Sel.SelectItem key={key} value={key}>
            {label}
          </Sel.SelectItem>
        ))}
      </Sel.SelectContent>
    </Sel.Select>
  ) : (
    <SC.SegmentedControl
      aria-label={p.aria}
      className="h-8 max-w-full"
      value={p.v}
      onValueChange={(val) => {
        const h = p.opts.find(([k]) => k === val);
        if (h) p.set(h[0]);
      }}
    >
      {p.opts.map(([k, txt]) => (
        <SC.SegmentedControlItem key={k} value={k} className="h-full py-0">
          {txt}
        </SC.SegmentedControlItem>
      ))}
    </SC.SegmentedControl>
  );

const CopyIcon = (p: { ok: boolean; sz?: number }) =>
  p.ok ? (
    <L.Check size={p.sz ?? 12} className="text-ok" aria-hidden />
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
    className="min-w-0 max-w-full rounded-[10px] border border-border-subtle bg-surface-subtle/60 [&_pre]:min-w-0 [&_pre]:max-w-full [&_pre]:overflow-x-auto [&_pre]:whitespace-pre [&_pre_code]:text-[13px] [&_pre_code]:leading-relaxed"
  >
    <CB.CodeBlockHeader className="border-border-subtle bg-surface-subtle/80 px-3.5 py-2">
      <CB.CodeBlockTitle>
        <CB.CodeBlockFilename className="font-mono text-[12px] text-text-secondary">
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

function ScenarioCommands(p: {
  config: ApiConfig;
  kbId: string;
  kbAccessDenied?: boolean;
  onAccessDenied?: () => void;
  onRetryAccess?: () => void;
  onCopy: (target: string) => void;
}) {
  const [path, choose] = useState("");
  const queryClient = useQueryClient();
  const enabled = Boolean(p.kbId) && !p.kbAccessDenied;
  const scenariosQuery = useQuery({
    ...kbScenariosQuery(p.config, p.kbId),
    enabled,
  });
  const accessDenied =
    enabled &&
    !scenariosQuery.isFetching &&
    isAccessDeniedError(scenariosQuery.error);
  const accessDeniedSig = accessDenied
    ? `${p.kbId}:${scenariosQuery.errorUpdatedAt}:${scenariosQuery.errorUpdateCount}`
    : "";
  const lastDeniedSigRef = useRef("");
  const onAccessDeniedRef = useRef(p.onAccessDenied);
  onAccessDeniedRef.current = p.onAccessDenied;
  useEffect(() => {
    if (!accessDeniedSig || accessDeniedSig === lastDeniedSigRef.current)
      return;
    lastDeniedSigRef.current = accessDeniedSig;
    onAccessDeniedRef.current?.();
  }, [accessDeniedSig]);
  const terminalError =
    enabled &&
    scenariosQuery.isError &&
    isTerminalAccessError(scenariosQuery.error);
  useEffect(() => {
    if (!enabled || !terminalError || isAccessDeniedError(scenariosQuery.error))
      return;
    purgeQueryData(queryClient, qk.kbScenarios(p.config, p.kbId));
  }, [
    enabled,
    terminalError,
    scenariosQuery.error,
    scenariosQuery.errorUpdatedAt,
    queryClient,
    p.config,
    p.kbId,
  ]);
  if (p.kbAccessDenied || accessDenied) {
    return (
      <P.PageState
        className="border-b border-border-subtle py-6"
        title="没有访问权限"
        description="当前账号没有查看此知识库业务场景的权限，请联系工作区管理员或重试。"
        retry={p.onRetryAccess}
      />
    );
  }
  const catalog = terminalError ? null : (scenariosQuery.data ?? null);
  const loading =
    !terminalError &&
    (scenariosQuery.isPending || (!catalog && scenariosQuery.isFetching));
  const retry = () => void scenariosQuery.refetch();
  if (loading) return <P.PageLoading />;
  if (scenariosQuery.isError && (!catalog || terminalError))
    return (
      <P.PageState
        className="border-b border-border-subtle py-6"
        title="场景目录加载失败"
        retry={retry}
      />
    );
  const refreshWarning =
    scenariosQuery.isError && Boolean(catalog) && !terminalError;
  const ready = catalog?.items.filter((r) => r.state === "ready") ?? [];
  const selected = ready.find((r) => r.path === path) ?? ready[0];
  const evidence = selected?.evidence.find((e) => e.state === "current");
  const read = `okfkb context --kb ${p.kbId} --trust current`;
  const commands = [`okfkb scenario list --kb ${p.kbId}`];
  if (selected) {
    const scene = shellArg(selected.path);
    commands.push(
      `${read} --scenarios ${shellArg(selected.aliases[0] ?? selected.title)} --json`,
      `${read} --scenario ${scene} --json`,
    );
    if (evidence)
      commands.push(
        `okfkb scenario evidence ${scene} --resource ${shellArg(evidence.resource)} --kb ${p.kbId}`,
      );
  }
  return (
    <>
      {refreshWarning && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-[8px] border border-warn-border bg-warn-bg px-3 py-2 text-[12px] text-warn"
        >
          <span className="min-w-0 truncate">
            场景目录刷新失败，当前保留上次内容
          </span>
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="h-6 shrink-0 bg-surface px-2"
            onClick={retry}
          >
            重试
          </Button>
        </div>
      )}
      {selected ? (
        <div className="flex flex-wrap items-center gap-3 text-[13px] text-text-secondary">
          <span>已核验场景</span>
          {filterSelect(
            selected.path,
            choose,
            ready.map((s) => [s.path, s.domain + " / " + s.title]),
            "选择已核验场景",
            "max-w-full h-8 w-[290px] bg-surface",
          )}
          <span className="tabular-nums text-muted-foreground">
            {selected.steps.length} 个核验步骤
            {evidence ? " · 包含原文读取命令" : ""}
          </span>
        </div>
      ) : (
        <span className="text-[13px] text-muted-foreground">
          当前库暂无可用场景。可用以下命令查看全部场景和复核状态。
        </span>
      )}
      <Snippet
        code={commands.join("\n")}
        lang="bash"
        file="shell · okfkb"
        target="CLI 命令"
        onCopy={p.onCopy}
      />
    </>
  );
}

function McpCheck({
  config,
  kb,
  endpointUrl,
  headers,
  onOpenPage,
  onCopyUrl,
  copied,
}: Pick<KbIntegrationsViewProps, "config" | "kb" | "onOpenPage"> &
  ReturnType<typeof mcpConnection> & {
    onCopyUrl: () => void;
    copied: boolean;
  }) {
  const [testing, setTesting] = useState(false);
  const [probe, setProbe] = useState<Probe | null>(null);
  const [query, setQuery] = useState("");
  const [trust, setTrust] = useState<KbSearchTrust>("all");
  const [results, setResults] = useState<KbSearchResponse | null>(null);
  const [failure, setFailure] = useState("");
  const [running, setRunning] = useState(false);
  const call = (body: string) =>
    fetch(endpointUrl, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...headers,
      },
      body,
    });
  const testEndpoint = async () => {
    setTesting(true);
    setProbe(null);
    const t0 = performance.now();
    try {
      const res = await call(INIT_BODY);
      const latencyMs = Math.max(1, Math.round(performance.now() - t0));
      if (res.ok) {
        const detail = kb
          ? `MCP 端点已连通（已绑定 ${kb.name}）`
          : "MCP 端点已连通";
        const serverMeta =
          parseMcpInit(await res.text().catch(() => "")) ?? undefined;
        if (!serverMeta) {
          setProbe({
            ok: false,
            detail: "未收到有效的 MCP 初始化结果，请检查服务地址。",
          });
          return;
        }
        setProbe({
          ok: true,
          latencyMs,
          detail: detail + " · 使用当前登录会话",
          serverMeta,
        });
      } else {
        const ok =
          (await getHealthReady(config).catch(() => null))?.status === "ok";
        setProbe({
          ok: false,
          detail: ok
            ? `服务在线，但 MCP 端点返回状态码 ${res.status}（请检查 API Key 权限）`
            : `端点返回状态码 ${res.status}`,
        });
      }
    } catch (err) {
      setProbe({
        ok: false,
        detail:
          err instanceof Error ? err.message : "网络连接失败，请检查服务端状态",
      });
    } finally {
      setTesting(false);
    }
  };

  const search = async () => {
    if (!query.trim() || running) return;
    setFailure("");
    setRunning(true);
    setResults(null);
    try {
      const response = await call(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "kb_search",
            arguments: {
              query: query.trim(),
              trust,
              limit: 3,
              mode: "graph",
              includeRaw: false,
            },
          },
        }),
      );
      if (!response.ok)
        return setFailure(
          `MCP 返回 ${response.status}，请检查当前身份能否访问所选范围。`,
        );
      const reply = (await response.json()) as {
        result?: { isError?: boolean; content?: { text?: string }[] };
        error?: { message?: string };
      };
      const body = reply.result?.content?.[0]?.text;
      if (reply.result?.isError || !body)
        return setFailure(
          reply.error?.message ||
            "检索工具未能完成请求，请核对所选范围和凭据。",
        );
      const parsed = KbSearchResponseSchema.safeParse(JSON.parse(body));
      if (!parsed.success)
        return setFailure("接入端返回的内容不符合检索结果格式。");
      setResults(parsed.data);
    } catch {
      setFailure("未能读取 MCP 的检索结果。请检查连接后重试。");
    } finally {
      setRunning(false);
    }
  };
  const probeDot = testing
    ? "bg-warn-dot"
    : probe
      ? probe.ok
        ? "bg-ok-dot"
        : "bg-err-dot"
      : "bg-[var(--border-control)]";
  return (
    <aside className="flex min-w-0 flex-col divide-y divide-border-subtle rounded-[12px] border border-border-subtle bg-surface shadow-[0_1px_2px_rgba(15,39,92,0.03)] @min-[840px]/access:sticky @min-[840px]/access:top-5 @min-[840px]/access:self-start">
      <section className="flex flex-col gap-3 p-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-[15px] font-semibold tracking-normal text-foreground">
            <L.Cable size={15} className="text-muted-foreground" aria-hidden />
            验证连接
          </h2>
          <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-muted-foreground">
            <span
              className={cn("size-2 shrink-0 rounded-full", probeDot)}
              aria-hidden
            />
            {testing
              ? "探测中"
              : probe
                ? probe.ok
                  ? "已连通"
                  : "异常"
                : "会话"}
          </span>
        </div>
        <p className="text-[13px] leading-relaxed text-text-secondary">
          使用当前登录会话测试此端点。本地客户端仍需配置授权。
        </p>
        <div className="rounded-[8px] bg-surface-subtle p-3">
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="text-[12px] font-medium text-text-secondary">
              MCP 端点
            </span>
            <Button
              variant="ghost"
              size="xs"
              className="min-w-[76px] justify-center"
              onClick={onCopyUrl}
              aria-label="复制 MCP 端点"
            >
              <CopyIcon ok={copied} />
              {copied ? "已复制" : "复制"}
            </Button>
          </div>
          <code className="block font-mono text-[12px] leading-relaxed wrap-anywhere text-foreground">
            {endpointUrl}
          </code>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="bg-surface"
          disabled={testing}
          onClick={() => void testEndpoint()}
        >
          {testing ? (
            <L.Loader2 size={14} className="animate-spin" aria-hidden />
          ) : (
            <L.Wifi size={14} aria-hidden />
          )}
          {testing ? "测试中…" : "测试连通性"}
        </Button>
        {probe && (
          <div
            role="status"
            className={cn(
              "flex items-start gap-2 rounded-[10px] border px-3 py-2.5 text-[13px] leading-relaxed wrap-anywhere",
              probe.ok
                ? "border-ok-border bg-ok-bg/85 text-ok"
                : "border-err-border bg-err-bg/85 text-err",
            )}
          >
            {probe.ok ? (
              <L.CheckCircle2
                size={15}
                className="mt-0.5 shrink-0 text-ok"
                aria-hidden
              />
            ) : (
              <L.AlertCircle
                size={15}
                className="mt-0.5 shrink-0 text-err"
                aria-hidden
              />
            )}
            <div>
              {probe.detail}
              {probe.ok && (
                <p className="mt-1 font-mono text-[12px] tabular-nums text-text-secondary">
                  {probe.serverMeta} · {probe.latencyMs} ms
                </p>
              )}
            </div>
          </div>
        )}
      </section>
      <section className="flex min-w-0 flex-col gap-3 p-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[15px] font-semibold tracking-normal text-foreground">
            试查知识库
          </h2>
          <SearchTrustPicker
            value={trust}
            disabled={running}
            onChange={(v) => {
              setTrust(v);
              setResults(null);
              setFailure("");
            }}
          />
        </div>
        <p className="text-[13px] leading-relaxed text-text-secondary">
          调用{" "}
          <code className="rounded-[5px] border border-border-subtle bg-surface px-1 py-0.5 font-mono text-[12px] text-foreground">
            kb_search
          </code>
          ，核对智能体能查到的文档。
        </p>
        <form
          className="flex min-w-0 items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void search();
          }}
        >
          <Input
            aria-label="MCP 试查关键词"
            className="h-8 min-w-0 flex-1"
            maxLength={2000}
            value={query}
            disabled={running}
            onValueChange={(q) => {
              setQuery(q);
              setResults(null);
              setFailure("");
            }}
            placeholder="输入业务关键词"
          />
          <Button
            size="sm"
            type="submit"
            className="h-8 min-w-[72px] shrink-0 justify-center"
            disabled={running || !query.trim()}
          >
            {running ? "试查中" : failure ? "重试" : "试查"}
          </Button>
        </form>
        {failure && (
          <p
            role="alert"
            className="rounded-[10px] border border-err-border bg-err-bg/85 px-3 py-2 text-[13px] leading-5 wrap-anywhere text-err"
          >
            {failure}
          </p>
        )}
        {results && (
          <div
            aria-live="polite"
            className="divide-y divide-border-subtle text-[13px] text-muted-foreground"
          >
            <p className="pb-2 text-[12px] tabular-nums text-muted-foreground">
              {results.total
                ? `命中 ${results.total} 条，展示 ${results.results.length} 条`
                : "工具调用成功，当前范围没有匹配结果。"}
            </p>
            {results.results.map((r) => {
              const faq = r.page.startsWith("faq/");
              const path = faq ? r.sources?.[0] : r.page;
              return (
                <div
                  key={[r.kbId, r.page, r.section].join("/")}
                  className="py-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate text-[12px] text-muted-foreground">
                      {r.kbName ?? kb?.name} ·{" "}
                      {faq ? "标准问答" : r.heading || "文档"}
                    </span>
                    <span className="shrink-0 rounded-[5px] border border-accent-border/70 bg-accent px-1.5 py-0.5 font-mono text-[12px] font-medium tabular-nums text-accent-foreground">
                      {r.score.toFixed(2)}
                    </span>
                  </div>
                  {path ? (
                    <Button
                      size="sm"
                      variant="link"
                      className="h-auto max-w-full justify-start px-0 py-0.5 text-left whitespace-normal text-accent-foreground"
                      onClick={() =>
                        onOpenPage(r.kbId, path, faq ? undefined : r.section)
                      }
                    >
                      <span className="line-clamp-2 wrap-anywhere">
                        {r.title}
                      </span>
                      <L.ArrowUpRight size={13} aria-hidden />
                    </Button>
                  ) : (
                    <p className="font-medium text-foreground">{r.title}</p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </aside>
  );
}

export function KbIntegrationsView({
  config,
  workspace,
  kb,
  kbs,
  wsId,
  kbAccessDenied,
  onKbAccessDenied,
  onRetryKbAccess,
  onSelectScope,
  onOpenPage,
  onOpenApiKeys,
  onNotify,
}: KbIntegrationsViewProps) {
  const { hasPermission } = usePermissions(wsId);
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [st, setSt] = useState({
    tab: "mcp" as TabId,
    profile: (hasPermission("page:write") ? "agent" : "read") as Profile,
    client: "claude" as Client,
    cli: (user ? "account" : "login") as CliPreset,
    curl: "search" as CurlPreset,
    toolsOpen: false,
    fullOpsOpen: false,
    copied: null as string | null,
    viaCli: false,
    trust: "all" as KbSearchTrust,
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
  const kbId = kb?.id ?? "";
  const single = !!kb;
  useLayoutEffect(() => {
    setSt((s) => ({
      ...s,
      copied: null,
      cli:
        !kbId && ["sources", "pull", "push", "request"].includes(s.cli)
          ? "search"
          : s.cli,
    }));
  }, [kbId]);
  const kbDenied = Boolean(kbId) && Boolean(kbAccessDenied);
  const kbScope = kbId ? `${getApiConnectionScope(config)}:${kbId}` : "";
  const [localDeniedKbScope, setLocalDeniedKbScope] = useState<string | null>(
    null,
  );
  const lastDeniedSigRef = useRef("");
  const prevKbDeniedRef = useRef(kbDenied);
  const localAccessDenied = Boolean(kbScope) && localDeniedKbScope === kbScope;
  const sampleEnabled =
    Boolean(kbId) && st.tab === "cli" && !kbDenied && !localAccessDenied;
  const pageSampleQuery = useQuery({
    ...kbPageSampleQuery(config, kbId),
    enabled: sampleEnabled,
  });
  const sourceSampleQuery = useQuery({
    ...kbSourceSampleQuery(config, kbId),
    enabled: sampleEnabled,
  });
  const pageSampleAccessDenied =
    sampleEnabled &&
    !pageSampleQuery.isFetching &&
    isAccessDeniedError(pageSampleQuery.error);
  const sourceSampleAccessDenied =
    sampleEnabled &&
    !sourceSampleQuery.isFetching &&
    isAccessDeniedError(sourceSampleQuery.error);
  const accessDenied =
    Boolean(kbId) &&
    (kbDenied ||
      localAccessDenied ||
      pageSampleAccessDenied ||
      sourceSampleAccessDenied);
  const sampleDeniedSig =
    !kbDenied && pageSampleAccessDenied
      ? `page:${kbScope}:${pageSampleQuery.errorUpdatedAt}:${pageSampleQuery.errorUpdateCount}`
      : !kbDenied && sourceSampleAccessDenied
        ? `source:${kbScope}:${sourceSampleQuery.errorUpdatedAt}:${sourceSampleQuery.errorUpdateCount}`
        : "";
  const resetDeniedKbQueries = () => {
    if (!kbId) return;
    lastDeniedSigRef.current = "";
    setLocalDeniedKbScope(null);
    [
      qk.kbScenarios(config, kbId),
      qk.kbPageSample(config, kbId),
      qk.kbSourceSample(config, kbId),
    ].forEach((queryKey) => {
      const state = queryClient.getQueryState(queryKey);
      if (isAccessDeniedError(state?.error)) {
        void queryClient.resetQueries({ queryKey, exact: true });
      }
    });
  };
  const triggerLocalAccessDenied = () => {
    if (!kbId) return;
    setLocalDeniedKbScope(kbScope);
    purgeKbCache(queryClient, config, kbId);
    onKbAccessDenied?.();
  };
  useEffect(() => {
    lastDeniedSigRef.current = "";
    setLocalDeniedKbScope(null);
  }, [kbScope]);
  useEffect(() => {
    const wasDenied = prevKbDeniedRef.current;
    prevKbDeniedRef.current = kbDenied;
    if (wasDenied && !kbDenied && kbId) {
      lastDeniedSigRef.current = "";
      setLocalDeniedKbScope(null);
      [
        qk.kbScenarios(config, kbId),
        qk.kbPageSample(config, kbId),
        qk.kbSourceSample(config, kbId),
      ].forEach((queryKey) => {
        const state = queryClient.getQueryState(queryKey);
        if (isAccessDeniedError(state?.error)) {
          void queryClient.resetQueries({ queryKey, exact: true });
        }
      });
    }
  }, [kbDenied, kbId, queryClient, config]);
  useEffect(() => {
    if (!sampleDeniedSig || sampleDeniedSig === lastDeniedSigRef.current)
      return;
    lastDeniedSigRef.current = sampleDeniedSig;
    setLocalDeniedKbScope(kbScope);
    purgeKbCache(queryClient, config, kbId);
    onKbAccessDenied?.();
  }, [sampleDeniedSig, kbScope, queryClient, config, kbId, onKbAccessDenied]);
  const pageSampleTerminalError =
    sampleEnabled &&
    pageSampleQuery.isError &&
    isTerminalAccessError(pageSampleQuery.error);
  const sourceSampleTerminalError =
    sampleEnabled &&
    sourceSampleQuery.isError &&
    isTerminalAccessError(sourceSampleQuery.error);
  useEffect(() => {
    if (
      !sampleEnabled ||
      !pageSampleTerminalError ||
      isAccessDeniedError(pageSampleQuery.error)
    )
      return;
    purgeQueryData(queryClient, qk.kbPageSample(config, kbId));
  }, [
    sampleEnabled,
    pageSampleTerminalError,
    pageSampleQuery.error,
    pageSampleQuery.errorUpdatedAt,
    queryClient,
    config,
    kbId,
  ]);
  useEffect(() => {
    if (
      !sampleEnabled ||
      !sourceSampleTerminalError ||
      isAccessDeniedError(sourceSampleQuery.error)
    )
      return;
    purgeQueryData(queryClient, qk.kbSourceSample(config, kbId));
  }, [
    sampleEnabled,
    sourceSampleTerminalError,
    sourceSampleQuery.error,
    sourceSampleQuery.errorUpdatedAt,
    queryClient,
    config,
    kbId,
  ]);
  const samplePage =
    sampleEnabled && !accessDenied && !pageSampleTerminalError
      ? pageSampleQuery.data?.pages[0]
      : undefined;
  const sampleSourceId =
    sampleEnabled && !accessDenied && !sourceSampleTerminalError
      ? sourceSampleQuery.data?.sources[0]?.id
      : undefined;
  const sampleRefreshWarning =
    sampleEnabled &&
    ((st.cli === "search" &&
      pageSampleQuery.isError &&
      Boolean(samplePage) &&
      !pageSampleTerminalError) ||
      (st.cli === "sources" &&
        sourceSampleQuery.isError &&
        Boolean(sampleSourceId) &&
        !sourceSampleTerminalError));
  const scopes = [
    { value: "", label: "整个工作区" },
    ...kbs.map((k) => ({ value: k.id, label: k.name })),
  ];
  const sf = { workspaceId: wsId, ...(single && { kbId }) };
  const connection = { serverUrl: origin, profile: st.profile, ...sf };
  const { endpointUrl: mcpUrl, headers } = mcpConnection({
    ...connection,
    apiKey: "YOUR_OKF_API_KEY",
  });
  const toolGroups = TOOLS[st.profile];
  const alias = "okf-" + (single ? kbId : wsId);
  const { key, entry } = mcpJsonEntry(st.client, mcpUrl, headers);
  const mcpSnippet =
    st.client === "codex"
      ? mcpTomlBlock(alias, mcpUrl, headers)
      : JSON.stringify({ [key]: { [alias]: entry } }, null, 2);
  const targetFlag = " --workspace " + wsId + (single ? " --kb " + kbId : "");
  const initCmd =
    "okfkb init" +
    targetFlag +
    " --targets " +
    st.client +
    " --profile " +
    st.profile +
    " --dry-run";
  const installCmd =
    "okfkb mcp install " +
    st.client +
    targetFlag +
    " --profile " +
    st.profile +
    " --name " +
    alias;
  const login = `okfkb login --server ${shellArg(origin)} --workspace ${wsId}`;
  const selectLibrary =
    "\nokfkb kb list" + (single ? "\nokfkb kb use " + kbId : "");
  const query = shellArg(samplePage?.title || "查询关键词");
  const trustFlag = st.trust === "all" ? "" : ` --trust ${st.trust}`;
  const provisionWs = workspace?.id || "<workspace-id>";
  const cliMap: Record<CliPreset, string> = {
    provision: [
      `okfkb sync provision web-crawl --workspace ${provisionWs} --seed-url <url>${single ? ` --kb ${kbId}` : ""} --wait`,
      `okfkb sync provision github --workspace ${provisionWs} --repo-url <repo>${single ? ` --kb ${kbId}` : ""} --wait`,
      `okfkb sync operations --workspace ${provisionWs}${single ? ` --kb ${kbId}` : ""}`,
    ].join("\n"),
    init: initCmd,
    account: login + selectLibrary,
    login: login + " --api-key YOUR_OKF_API_KEY" + selectLibrary,
    request: `okfkb request list --kb ${kbId}\nokfkb request submit "$QUESTION" --kb ${kbId}`,
    scenarios: `okfkb context --workspace ${wsId} --scenarios --trust current --json`,
    sources:
      "okfkb sync list --kb " +
      kbId +
      "\nokfkb source list --kb " +
      kbId +
      (sampleSourceId
        ? `\nokfkb source read ${sampleSourceId} --kb ${kbId}`
        : ""),
    push: "okfkb push ./docs --kb " + kbId + " --compile",
    search:
      `okfkb search ${query}${targetFlag}${trustFlag} --mode graph --json\nokfkb context ${query}${targetFlag}${trustFlag} --format markdown` +
      (samplePage && !trustFlag
        ? "\n" + readPageCommand(samplePage.path, kbId)
        : ""),
    pull: "okfkb pull ./okf-export --kb " + kbId + " --format okf",
    mcp: installCmd,
  };
  const mcpProvisionExample = JSON.stringify(
    {
      tool: "kb_sync_provision",
      arguments: {
        workspaceId: wsId,
        ...(single ? { kbId } : {}),
        type: "web-crawl",
        config: {
          seedUrls: ["https://docs.example.com/"],
          maxDepth: 2,
          maxPages: 30,
        },
        autoCompile: true,
        autoGenerateScenarios: true,
      },
    },
    null,
    2,
  );
  const cliOpts = OPTS.cli.filter(
    ([key]) =>
      (single || !["sources", "pull", "push", "request"].includes(key)) &&
      (key !== "account" || !!user) &&
      (key !== "push" ||
        (hasPermission("source:write") && hasPermission("compile:run"))),
  );
  const postCurl = (path: string, body: Record<string, unknown>) => ({
    label: `POST ${path}`,
    code: `curl -X POST "${origin}${path}" \\\n  -H "Authorization: Bearer YOUR_OKF_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '${JSON.stringify(body)}'`,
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
            question: single
              ? "梳理当前知识库的核心能力与接入方式"
              : "梳理当前工作区的核心知识库能力",
            ...sf,
            stream: false,
          })
        : {
            label: !single
              ? `GET /api/v1/workspaces/${wsId}/kbs`
              : `GET /api/v1/kbs/${kbId}/pages`,
            code: `curl "${origin}${!single ? `/api/v1/workspaces/${encodeURIComponent(wsId)}/kbs` : `/api/v1/kbs/${encodeURIComponent(kbId)}/pages`}" \\\n  -H "Authorization: Bearer YOUR_OKF_API_KEY"`,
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
    onNotify("已复制" + target, "success");

  const credentialHint = (st.tab !== "cli" || st.cli === "login") && (
    <div className="flex min-h-[38px] flex-wrap items-center justify-between gap-3 rounded-r-[8px] border-l-2 border-l-warn-dot bg-warn-bg/50 px-3.5 py-2 text-[12px] text-warn">
      <div className="flex min-w-0 flex-1 basis-[220px] items-center gap-2">
        <L.AlertTriangle size={13} className="shrink-0 text-warn" aria-hidden />
        <span>
          {onOpenApiKeys
            ? "示例使用占位密钥，请替换为授权范围内的 API 密钥。"
            : "请向工作区管理员申请 API 密钥。CLI 也支持个人账号登录。"}
        </span>
      </div>
      {onOpenApiKeys && (
        <button
          type="button"
          onClick={onOpenApiKeys}
          className="shrink-0 cursor-pointer font-medium text-accent-foreground transition-[transform,scale,opacity] duration-[160ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:underline active:scale-[0.97] motion-reduce:active:scale-100"
        >
          去签发密钥
        </button>
      )}
    </div>
  );
  const quickCli = [
    ["mcp-cli-init", "预览配置", initCmd],
    ["mcp-cli-install", "CLI 安装", installCmd],
  ] as const;

  return (
    <P.PageShell>
      <P.PageHeader
        icon={<L.Workflow size={16} />}
        title="MCP 与 CLI"
        meta={
          <span className="truncate text-[13px] text-muted-foreground">
            {workspace?.name}
            {kb && " / " + kb.name}
          </span>
        }
        actions={
          onOpenApiKeys && (
            <Button
              variant="ghost"
              size="sm"
              className="text-text-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
              onClick={onOpenApiKeys}
            >
              <L.KeyRound size={13} aria-hidden />
              管理 API 密钥
              <L.ArrowRight size={12} aria-hidden />
            </Button>
          )
        }
      />
      <TUI.Tabs
        value={st.tab}
        onValueChange={(v) => {
          if (v === "mcp" || v === "cli" || v === "rest") set({ tab: v });
        }}
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <P.PageToolbar
          className="border-border-subtle bg-surface"
          left={
            <div className="flex flex-wrap items-center gap-2.5 text-[12px]">
              <span className="text-[13px] font-medium text-foreground">
                接入范围
              </span>
              <Sel.Select
                items={scopes}
                value={kbId}
                onValueChange={(v) => {
                  if (v !== null && v !== kbId) onSelectScope(v || undefined);
                }}
              >
                <Sel.SelectTrigger
                  aria-label="选择接入范围"
                  className="h-8 w-[220px] bg-surface"
                >
                  <Sel.SelectValue />
                </Sel.SelectTrigger>
                <Sel.SelectContent>
                  {scopes.map((scope) => (
                    <Sel.SelectItem key={scope.value} value={scope.value}>
                      {scope.label}
                    </Sel.SelectItem>
                  ))}
                </Sel.SelectContent>
              </Sel.Select>
              <span className="h-3.5 w-px bg-border-strong" aria-hidden />
              <div className="flex items-center gap-1.5">
                <span className="text-muted-foreground">
                  {single ? "知识库 ID" : "工作区 ID"}
                </span>
                <code className="rounded-[6px] border border-border-subtle bg-surface px-2 py-0.5 font-mono text-[12px] text-foreground">
                  {single ? kbId : wsId}
                </code>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="size-6"
                  aria-label={single ? "复制知识库 ID" : "复制工作区 ID"}
                  onClick={() =>
                    void copyText("kb-id", single ? kbId : wsId, "已复制 ID")
                  }
                >
                  <CopyIcon ok={st.copied === "kb-id"} />
                </Button>
              </div>
            </div>
          }
          right={
            <div className="flex flex-wrap items-center gap-3">
              <TUI.TabsList
                aria-label="接入协议"
                className="h-8 border-border-subtle bg-surface-subtle/80 p-0.5"
              >
                <TUI.TabsTab
                  value="mcp"
                  className="h-full px-2.5 py-0 text-[12px]"
                >
                  MCP 接入
                </TUI.TabsTab>
                <TUI.TabsTab
                  value="cli"
                  className="h-full px-2.5 py-0 text-[12px]"
                >
                  CLI 命令行
                </TUI.TabsTab>
                <TUI.TabsTab
                  value="rest"
                  className="h-full px-2.5 py-0 text-[12px]"
                >
                  REST API
                </TUI.TabsTab>
              </TUI.TabsList>
            </div>
          }
        />
        {accessDenied ? (
          <P.PageState
            title="没有访问权限"
            description="当前账号没有查看此知识库接入示例的权限，请联系工作区管理员或重试。"
            retry={() => {
              resetDeniedKbQueries();
              onRetryKbAccess?.();
              void recoverKbCache(queryClient, config, kbId);
            }}
          />
        ) : (
          <P.PageSettingBody className="@container/access max-w-[1160px] gap-5 py-6">
            <TUI.TabsPanel value="mcp" className="outline-none">
              <div className="grid min-w-0 grid-cols-1 gap-5 @min-[840px]/access:grid-cols-[minmax(0,1fr)_minmax(320px,34%)]">
                <div className="flex min-w-0 flex-col gap-5 rounded-[12px] border border-border-subtle bg-surface p-5 shadow-[0_1px_2px_rgba(15,39,92,0.03)]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-[15px] font-semibold tracking-normal text-foreground">
                      配置本地客户端
                    </h2>
                    <Picker
                      aria="MCP 客户端配置格式"
                      v={st.client}
                      opts={OPTS.client}
                      set={(client) => set({ client })}
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[13px] font-medium text-foreground">
                      工具集
                    </span>
                    <Picker
                      aria="选择 MCP 工具集"
                      v={st.profile}
                      opts={OPTS.profile}
                      set={(profile) => set({ profile })}
                    />
                  </div>
                  <p className="-mt-3 text-[13px] leading-relaxed text-text-secondary">
                    {st.profile === "read"
                      ? "开放 14 个只读工具，涵盖检索阅读、场景图谱、台账鉴证、评测摘要与同步状态。"
                      : st.profile === "agent"
                        ? "开放 22 个智能体工具，支持读取上下文、核验台账、漂移自查与提交修订提案。"
                        : "开放全部 61 个工具，涵盖外围自动同步（kb_sync_provision / web-crawl）、同步连接管理、建库与编译触发。"}{" "}
                    实际权限由登录身份和密钥范围决定。
                  </p>
                  <div className="flex min-w-0 flex-col gap-3 border-t border-border-subtle pt-5">
                    <SC.SegmentedControl
                      aria-label="安装方式"
                      value={st.viaCli ? "cli" : "file"}
                      className="h-8 self-start"
                      onValueChange={(v) => {
                        if (v) set({ viaCli: v === "cli" });
                      }}
                    >
                      <SC.SegmentedControlItem
                        value="file"
                        className="h-full py-0"
                      >
                        配置文件
                      </SC.SegmentedControlItem>
                      <SC.SegmentedControlItem
                        value="cli"
                        className="h-full py-0"
                      >
                        用 CLI 安装
                      </SC.SegmentedControlItem>
                    </SC.SegmentedControl>
                    {st.viaCli ? (
                      <div className="flex min-w-0 flex-col gap-4">
                        <p className="text-[13px] leading-relaxed text-text-secondary">
                          在已登录 okfkb 的终端先预览变更，再安装到{" "}
                          {MCP_CLIENTS[st.client][0]}
                          。配置包含登录凭据，请勿分享或提交。
                        </p>
                        {quickCli.map(([id, lbl, cmd]) => (
                          <Snippet
                            key={id}
                            code={cmd}
                            lang="bash"
                            file={lbl}
                            target={lbl}
                            onCopy={onCopySnippet}
                          />
                        ))}
                        <Button
                          variant="link"
                          className="self-start px-0"
                          onClick={() =>
                            set({
                              tab: "cli",
                              cli: user ? "account" : "login",
                            })
                          }
                        >
                          查看 CLI 登录命令
                          <L.ArrowRight size={14} />
                        </Button>
                      </div>
                    ) : (
                      <>
                        {credentialHint}
                        <Snippet
                          code={mcpSnippet}
                          lang={st.client === "codex" ? "toml" : "json"}
                          file={"~/" + MCP_CLIENTS[st.client][2]}
                          target="MCP 配置"
                          onCopy={onCopySnippet}
                        />
                      </>
                    )}
                  </div>
                  <div className="flex flex-col">
                    <Col.Collapsible
                      open={st.toolsOpen}
                      onOpenChange={(toolsOpen) => set({ toolsOpen })}
                      className="rounded-none border-0 border-t border-border-subtle bg-transparent"
                    >
                      <Col.CollapsibleTrigger className="justify-between px-0 py-3 text-[13px] font-medium text-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-transparent [@media(hover:hover)_and_(pointer:fine)]:hover:text-accent-foreground">
                        <span className="tabular-nums">
                          工具清单 ({countTools(st.profile)})
                        </span>
                        <L.ChevronRight
                          size={14}
                          className={cn(
                            "text-muted-foreground transition-transform duration-[160ms] ease-[var(--ease-out)] motion-reduce:transition-none",
                            st.toolsOpen && "rotate-90",
                          )}
                          aria-hidden
                        />
                      </Col.CollapsibleTrigger>
                      <Col.CollapsiblePanel className="border-t border-border-subtle bg-transparent p-0">
                        <div className="divide-y divide-border-subtle">
                          {toolGroups.map((line) => {
                            const [cat = "", tools = "", summary = ""] =
                              line.split("|");
                            return (
                              <div
                                key={cat}
                                className="grid grid-cols-[100px_1fr] items-center gap-3 py-2.5 text-[13px]"
                              >
                                <span className="font-medium text-foreground">
                                  {cat}
                                </span>
                                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                  {tools.split(" ").map((t) => (
                                    <code
                                      key={t}
                                      className="rounded-[5px] border border-border-subtle bg-surface-subtle px-1.5 py-0.5 font-mono text-[12px] text-accent-foreground"
                                    >
                                      {t}
                                    </code>
                                  ))}
                                  <span className="text-[12px] text-muted-foreground">
                                    — {summary}
                                  </span>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </Col.CollapsiblePanel>
                    </Col.Collapsible>
                    <Col.Collapsible
                      open={st.fullOpsOpen}
                      onOpenChange={(fullOpsOpen) => set({ fullOpsOpen })}
                      className="rounded-none border-0 border-t border-border-subtle bg-transparent"
                    >
                      <Col.CollapsibleTrigger className="justify-between px-0 py-3 text-[13px] font-medium text-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-transparent [@media(hover:hover)_and_(pointer:fine)]:hover:text-accent-foreground">
                        <span>全量运维与自动同步示例（full 工具集）</span>
                        <L.ChevronRight
                          size={14}
                          className={cn(
                            "text-muted-foreground transition-transform duration-[160ms] ease-[var(--ease-out)] motion-reduce:transition-none",
                            st.fullOpsOpen && "rotate-90",
                          )}
                          aria-hidden
                        />
                      </Col.CollapsibleTrigger>
                      <Col.CollapsiblePanel className="border-t border-border-subtle bg-transparent px-0 pt-3 pb-0">
                        <div className="flex flex-col gap-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="m-0 min-w-0 flex-1 basis-[240px] text-[13px] leading-relaxed text-muted-foreground">
                              通过{" "}
                              <code className="font-mono text-foreground">
                                kb_sync_provision
                              </code>{" "}
                              接入 GitHub、GitLab、飞书或{" "}
                              <code className="font-mono text-foreground">
                                web-crawl
                              </code>
                              ，并结合{" "}
                              <code className="font-mono text-foreground">
                                kb_sync_*
                              </code>
                              、
                              <code className="font-mono text-foreground">
                                kb_create
                              </code>{" "}
                              与{" "}
                              <code className="font-mono text-foreground">
                                kb_compile
                              </code>{" "}
                              完成全生命周期自动化。
                            </p>
                            {st.profile !== "full" && (
                              <Button
                                size="xs"
                                variant="outline"
                                className="shrink-0 bg-surface"
                                onClick={() => set({ profile: "full" })}
                              >
                                切换到全量 · 61
                              </Button>
                            )}
                          </div>
                          <Snippet
                            code={mcpProvisionExample}
                            lang="json"
                            file="MCP · kb_sync_provision (web-crawl)"
                            target="MCP 自动同步示例"
                            onCopy={onCopySnippet}
                          />
                          <div className="divide-y divide-border-subtle border-t border-border-subtle">
                            {FULL_OPS_SCOPE_HINTS.map(([tool, scope, note]) => (
                              <div
                                key={tool}
                                className="flex flex-col gap-1 py-2.5 text-[12px]"
                              >
                                <div className="flex flex-wrap items-baseline justify-between gap-2">
                                  <code className="font-mono font-medium text-accent-foreground">
                                    {tool}
                                  </code>
                                  <span className="font-mono text-[12px] text-text-secondary">
                                    {scope}
                                  </span>
                                </div>
                                <span className="text-muted-foreground">
                                  {note}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      </Col.CollapsiblePanel>
                    </Col.Collapsible>
                  </div>
                </div>
                <McpCheck
                  key={mcpUrl}
                  {...mcpConnection(connection)}
                  config={config}
                  kb={kb}
                  onOpenPage={onOpenPage}
                  copied={st.copied === "mcp-url"}
                  onCopyUrl={() => void copyText("mcp-url", mcpUrl)}
                />
              </div>
            </TUI.TabsPanel>
            <TUI.TabsPanel value="cli" className="outline-none">
              <section className="flex min-w-0 flex-col gap-4 rounded-[12px] border border-border-subtle bg-surface p-5 shadow-[0_1px_2px_rgba(15,39,92,0.03)]">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 className="text-[15px] font-semibold tracking-normal text-foreground">
                    在终端使用 okfkb
                  </h2>
                  <Picker
                    aria="选择 CLI 命令场景"
                    v={st.cli}
                    opts={cliOpts}
                    set={(cli) => set({ cli })}
                  />
                </div>
                {credentialHint}
                <p className="m-0 text-[13px] leading-relaxed text-text-secondary">
                  {st.cli === "provision"
                    ? "使用 okfkb sync provision 接入网页抓取（web-crawl）、GitHub、GitLab 或飞书，自动完成同步、编译与业务场景生成。自动新建库需 kb:create + sync:manage + compile:run + page:write（自定义密钥勾选 kb:read、kb:write、sync:manage、kb:compile，范围选「全部知识库」）；接入已有库默认开启 autoGenerateScenarios: true（需 page:write），配置 autoEvalSuiteId 须同时具备 page:write + kb:read。使用「同步与编译」预设接入已有库时请加 --no-auto-scenarios，或补充 kb:write。"
                    : st.cli === "account"
                      ? "在终端运行登录命令，按提示输入邮箱和密码。会话过期后需重新登录。"
                      : st.cli === "login"
                        ? "使用工作区签发的密钥登录。密钥的角色和知识库范围决定可执行的操作。"
                        : st.cli === "scenarios"
                          ? single
                            ? "先查目录，再按任务定位场景，最后读取核验步骤与可用原文。"
                            : "查看当前工作区各知识库中可用的场景。切换到单个知识库，可生成场景和原文读取命令。"
                          : st.cli === "search" && !samplePage
                            ? "将查询关键词换成要查找的内容。"
                            : st.cli === "mcp" || st.cli === "init"
                              ? "请先登录 CLI。配置会使用当前凭据，请勿提交到代码仓库。"
                              : "在已登录的终端中运行以下命令。"}
                </p>
                {st.cli === "search" && (
                  <div className="flex items-center gap-3 text-[13px] text-text-secondary">
                    文档可信范围{" "}
                    <SearchTrustPicker
                      value={st.trust}
                      onChange={(trust) => set({ trust })}
                    />
                  </div>
                )}
                {(st.cli === "init" || st.cli === "mcp") && (
                  <div className="flex flex-wrap gap-3">
                    <Picker
                      aria="CLI 安装目标客户端"
                      opts={OPTS.client}
                      v={st.client}
                      set={(client) => set({ client })}
                    />
                    <Picker
                      aria="CLI 安装工具集"
                      opts={OPTS.profile}
                      v={st.profile}
                      set={(profile) => set({ profile })}
                    />
                  </div>
                )}
                {sampleRefreshWarning && (
                  <div
                    role="alert"
                    className="flex items-center justify-between gap-2 rounded-[8px] border border-warn-border bg-warn-bg px-3 py-2 text-[12px] text-warn"
                  >
                    <span className="min-w-0 truncate">
                      示例刷新失败，当前保留上次内容
                    </span>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      className="h-6 shrink-0 bg-surface px-2"
                      onClick={() => {
                        if (st.cli === "search") void pageSampleQuery.refetch();
                        if (st.cli === "sources")
                          void sourceSampleQuery.refetch();
                      }}
                    >
                      重试
                    </Button>
                  </div>
                )}
                {st.cli === "scenarios" && single ? (
                  <ScenarioCommands
                    key={kbId}
                    config={config}
                    kbId={kbId}
                    kbAccessDenied={accessDenied}
                    onAccessDenied={triggerLocalAccessDenied}
                    onRetryAccess={() => {
                      resetDeniedKbQueries();
                      onRetryKbAccess?.();
                      void recoverKbCache(queryClient, config, kbId);
                    }}
                    onCopy={onCopySnippet}
                  />
                ) : (
                  <Snippet
                    code={cliMap[st.cli]}
                    lang="bash"
                    file="shell · okfkb"
                    target="CLI 命令"
                    onCopy={onCopySnippet}
                  />
                )}
                <div className="mt-1 flex flex-wrap items-center gap-3 border-t border-border-subtle pt-4">
                  {(st.cli === "account" || st.cli === "login") && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => set({ cli: "search" })}
                    >
                      登录后试查文档
                      <L.ArrowRight size={14} aria-hidden />
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="link"
                    onClick={() => set({ tab: "mcp", viaCli: true })}
                  >
                    安装到本地智能体
                    <L.ArrowRight size={14} aria-hidden />
                  </Button>
                </div>
              </section>
            </TUI.TabsPanel>
            <TUI.TabsPanel value="rest" className="outline-none">
              <section className="flex min-w-0 flex-col gap-4 rounded-[12px] border border-border-subtle bg-surface p-5 shadow-[0_1px_2px_rgba(15,39,92,0.03)]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-[15px] font-semibold tracking-normal text-foreground">
                    调用 REST API
                  </h2>
                  <Picker
                    aria="选择 REST API 示例接口"
                    v={st.curl}
                    opts={parseOpts<CurlPreset>(
                      `search:文档检索|ask:智能问答|pages:${!single ? "知识库列表" : "文档列表"}`,
                    )}
                    set={(curl) => set({ curl })}
                  />
                </div>
                {credentialHint}
                <Snippet
                  code={curlSpec.code}
                  lang="bash"
                  file={curlSpec.label}
                  target="cURL 示例"
                  onCopy={onCopySnippet}
                />
              </section>
            </TUI.TabsPanel>
          </P.PageSettingBody>
        )}
      </TUI.Tabs>
    </P.PageShell>
  );
}
