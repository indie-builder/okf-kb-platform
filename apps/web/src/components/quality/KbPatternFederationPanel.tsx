import {
  Check,
  ChevronRight,
  Copy,
  Download,
  Loader2,
  Plus,
  Send,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Trash2,
} from "lucide-react";
import { useEffect, useState } from "react";
import { pullPatterns, sharePattern } from "@/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import * as Col from "@/components/ui/collapsible";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import * as Tab from "@/components/ui/tabs";
import type {
  ApiConfig,
  KnowledgeBase,
  OkfPageSummary,
  PullPatternsResponse,
  SharePatternResponse,
} from "@/types";
import { shellArg } from "@/utils/cli";
import * as Q from "./QualitySectionShell";

interface KbPatternFederationPanelProps {
  config: ApiConfig;
  kbId: string;
  pages: OkfPageSummary[];
  kbs: KnowledgeBase[];
  canPreviewPull: boolean;
  onNotify: Q.NotifyFn;
}

type EntityPair = { id: string; source: string; replacement: string };
const NONE_TARGET = "__preview_only__";
const splitList = (raw: string) =>
  raw
    .split(/[,，\n]+/)
    .map((x) => x.trim())
    .filter(Boolean);

export function KbPatternFederationPanel(p: KbPatternFederationPanelProps) {
  const peerKbs = p.kbs.filter((k) => k.id !== p.kbId);
  const [expanded, setExpanded] = useState(true);
  const [tab, setTab] = useState<"share" | "pull">("share");
  const [sharePage, setSharePage] = useState("");
  const [targetKbId, setTargetKbId] = useState(NONE_TARGET);
  const [targetPath, setTargetPath] = useState("");
  const [pairs, setPairs] = useState<EntityPair[]>([]);
  const [denylist, setDenylist] = useState("");
  const [allowedDomains, setAllowedDomains] = useState("");
  const [advRulesOpen, setAdvRulesOpen] = useState(false);
  const [shareRes, setShareRes] = useState<SharePatternResponse | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [sourceKbId, setSourceKbId] = useState("");
  const [prefix, setPrefix] = useState("patterns/");
  const [overwrite, setOverwrite] = useState(false);
  const [pullRes, setPullRes] = useState<PullPatternsResponse | null>(null);
  const [busyId, runBusy] = Q.useBusy(p.onNotify);
  const busy = busyId !== null;

  useEffect(() => {
    if (
      (!sharePage && p.pages.length > 0) ||
      (sharePage && !p.pages.some((pg) => pg.path === sharePage))
    )
      setSharePage(p.pages[0]?.path ?? "");
  }, [p.pages, sharePage]);

  useEffect(() => {
    if (
      (!sourceKbId && peerKbs.length > 0) ||
      (sourceKbId && !peerKbs.some((k) => k.id === sourceKbId))
    )
      setSourceKbId(peerKbs[0]?.id ?? "");
  }, [peerKbs, sourceKbId]);

  const pageOpts = p.pages.map(
    (pg) => [pg.path, pg.title ? `${pg.title} (${pg.path})` : pg.path] as const,
  );
  const targetKbOpts: Array<readonly [string, string]> = [
    [NONE_TARGET, "仅脱敏预览（不指定目标库）"],
    ...peerKbs.map((k) => [k.id, k.name] as const),
  ];
  const sourceKbOpts = peerKbs.map((k) => [k.id, k.name] as const);

  const entityEntries = pairs
    .map((row) => [row.source.trim(), row.replacement.trim()] as const)
    .filter(([k, v]) => Boolean(k && v));
  const entityReplacements = entityEntries.length
    ? Object.fromEntries(entityEntries)
    : undefined;
  const customDenylist = splitList(denylist);
  const allowedDomainsList = splitList(allowedDomains);
  const hasCustomRedaction = Boolean(
    entityReplacements || customDenylist.length || allowedDomainsList.length,
  );

  const effTarget = targetKbId === NONE_TARGET ? undefined : targetKbId;
  const trimmedTargetPath = targetPath.trim();
  const advRuleCount = [
    Boolean(trimmedTargetPath),
    entityEntries.length > 0,
    customDenylist.length > 0,
    allowedDomainsList.length > 0,
  ].filter(Boolean).length;
  const shareCliCmd = [
    `okfkb kb share-pattern ${p.kbId} ${shellArg(sharePage || "<page>")}`,
    effTarget ? `--target-kb ${effTarget}` : "",
    trimmedTargetPath ? `--target-path ${shellArg(trimmedTargetPath)}` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const shareMcpPayload = JSON.stringify(
    {
      name: "kb_share_pattern",
      arguments: {
        kbId: p.kbId,
        page: sharePage || "<page>",
        ...(effTarget ? { targetKbId: effTarget } : {}),
        ...(trimmedTargetPath ? { targetPath: trimmedTargetPath } : {}),
        ...(entityReplacements ? { entityReplacements } : {}),
        ...(customDenylist.length ? { customDenylist } : {}),
        ...(allowedDomainsList.length
          ? { allowedDomains: allowedDomainsList }
          : {}),
        dryRun: false,
      },
    },
    null,
    2,
  );
  const pullCliCmd = [
    `okfkb kb pull-patterns ${p.kbId} --from ${sourceKbId || "<sourceKbId>"}`,
    prefix.trim() && prefix.trim() !== "patterns/"
      ? `--prefix ${shellArg(prefix.trim())}`
      : "",
    overwrite ? "--overwrite" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const copyValue = (key: string, value: string, msg: string) =>
    void navigator.clipboard
      .writeText(value)
      .then(() => {
        setCopiedKey(key);
        p.onNotify(msg, "success");
        window.setTimeout(
          () => setCopiedKey((cur) => (cur === key ? null : cur)),
          1800,
        );
      })
      .catch(() => p.onNotify("复制失败，请检查剪贴板权限", "error"));

  const runSharePreview = () => {
    if (!sharePage) return;
    void runBusy(
      "share-dry",
      async () => {
        const res = await sharePattern(p.config, p.kbId, {
          page: sharePage,
          ...(effTarget ? { targetKbId: effTarget } : {}),
          ...(trimmedTargetPath ? { targetPath: trimmedTargetPath } : {}),
          ...(entityReplacements ? { entityReplacements } : {}),
          ...(customDenylist.length ? { customDenylist } : {}),
          ...(allowedDomainsList.length
            ? { allowedDomains: allowedDomainsList }
            : {}),
          dryRun: true,
        });
        setShareRes(res);
        if (res.blocked) {
          p.onNotify(
            `DLP 检测到 ${res.findings.length} 项敏感特征，已阻止共享外发`,
            "error",
          );
          return;
        }
        p.onNotify(
          `DLP 脱敏预览通过（应用 ${res.replacementsApplied} 处实体替换）`,
          "info",
        );
      },
      "脱敏预览失败",
    );
  };

  const runPullPreview = () => {
    if (!sourceKbId || !p.canPreviewPull) return;
    void runBusy(
      "pull-dry",
      async () => {
        const res = await pullPatterns(p.config, p.kbId, {
          sourceKbId,
          prefix: prefix.trim(),
          overwrite,
          dryRun: true,
        });
        setPullRes(res);
        p.onNotify(
          `拉取预览：可导入 ${res.pulled.length} 篇、跳过重复 ${res.skippedDuplicates.length} 篇、DLP 拦截 ${res.blocked.length} 篇`,
          "info",
        );
      },
      "预览拉取 Pattern 失败",
    );
  };

  const addPair = () => {
    setPairs((prev) => [
      ...prev,
      {
        id: `${Date.now()}-${prev.length}`,
        source: "",
        replacement: "",
      },
    ]);
    setShareRes(null);
  };

  const updatePair = (
    id: string,
    field: "source" | "replacement",
    value: string,
  ) => {
    setPairs((prev) =>
      prev.map((row) => (row.id === id ? { ...row, [field]: value } : row)),
    );
    setShareRes(null);
  };

  const removePair = (id: string) => {
    setPairs((prev) => prev.filter((row) => row.id !== id));
    setShareRes(null);
  };

  const cliHintBox = (
    key: string,
    mcpTool: string,
    cmd: string,
    extraNote?: string,
    mcpOnly = false,
  ) => (
    <div className="rounded-[10px] border border-border-subtle bg-surface-subtle/50 px-4 py-3 text-left">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex min-w-0 items-center gap-2 text-[13px] font-medium text-foreground">
          <Terminal
            size={14}
            className="shrink-0 text-muted-foreground"
            aria-hidden
          />
          {mcpOnly ? "MCP 参数（含自定义规则）" : "CLI / MCP 执行"}
        </span>
        <div className="flex shrink-0 items-center gap-2">
          <span className="font-mono text-[12px] text-muted-foreground">
            {mcpTool}
          </span>
          {mcpOnly && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="h-7 shrink-0 gap-1.5 px-2 text-[12px]"
              onClick={() => copyValue(key, cmd, "已复制 MCP JSON 参数")}
            >
              {copiedKey === key ? (
                <Check size={12} className="text-ok" aria-hidden />
              ) : (
                <Copy size={12} className="text-muted-foreground" aria-hidden />
              )}
              {copiedKey === key ? "已复制" : "复制 JSON"}
            </Button>
          )}
        </div>
      </div>
      {mcpOnly ? (
        <pre className="m-0 mt-2.5 max-h-[220px] overflow-auto border-t border-border-subtle/70 pt-2.5 font-mono text-[12px] leading-relaxed text-foreground select-all">
          {cmd}
        </pre>
      ) : (
        <div className="mt-2.5 flex items-center gap-2 border-t border-border-subtle/70 pt-2.5">
          <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-[12px] leading-5 text-foreground select-all">
            {cmd}
          </code>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="h-7 shrink-0 gap-1.5 px-2 text-[12px]"
            onClick={() => copyValue(key, cmd, "已复制 CLI 命令")}
          >
            {copiedKey === key ? (
              <Check size={12} className="text-ok" aria-hidden />
            ) : (
              <Copy size={12} className="text-muted-foreground" aria-hidden />
            )}
            {copiedKey === key ? "已复制" : "复制"}
          </Button>
        </div>
      )}
      {extraNote && (
        <p className="m-0 mt-2 text-[12px] text-muted-foreground">
          {extraNote}
        </p>
      )}
    </div>
  );

  return (
    <Q.QualitySectionShell
      title="跨库共享与拉取"
      summary="预览 DLP 脱敏与拉取 · 写入走 CLI / MCP"
      toggle={[
        expanded,
        () => setExpanded((v) => !v),
        shareRes?.blocked || (pullRes?.blocked.length ?? 0) > 0
          ? "bg-err-dot"
          : "bg-ok-dot",
        <ChevronRight
          size={14}
          aria-hidden
          className={`shrink-0 text-muted-foreground transition-transform duration-[160ms] ease-[var(--ease-out)] motion-reduce:transition-none ${expanded ? "rotate-90" : ""}`}
        />,
      ]}
    >
      {expanded && (
        <div className="border-t border-border-subtle bg-surface px-6 py-4">
          <Tab.Tabs
            value={tab}
            onValueChange={(v) => (v === "share" || v === "pull") && setTab(v)}
            className="gap-4"
          >
            <div className="flex items-center justify-between gap-3">
              <Tab.TabsList className="h-8 border-border-subtle bg-surface-subtle/80 p-0.5">
                <Tab.TabsTab
                  value="share"
                  className="h-full px-2.5 py-0 text-[12px]"
                >
                  <Send size={12} aria-hidden />
                  分享预览
                </Tab.TabsTab>
                <Tab.TabsTab
                  value="pull"
                  className="h-full px-2.5 py-0 text-[12px]"
                >
                  <Download size={12} aria-hidden />
                  拉取预览
                </Tab.TabsTab>
              </Tab.TabsList>
            </div>

            <Tab.TabsPanel value="share" className="flex flex-col gap-3.5">
              <div className="grid min-w-0 grid-cols-2 gap-3 [&>*]:min-w-0">
                <Field name="shareSourcePage">
                  <FieldLabel>源文档</FieldLabel>
                  {Q.filterSelect(
                    sharePage,
                    (v) => {
                      setSharePage(v);
                      setShareRes(null);
                    },
                    pageOpts,
                    "选择要脱敏共享的文档",
                    "h-9 w-full",
                    !pageOpts.length || busy,
                  )}
                </Field>
                <Field name="shareTargetKb">
                  <FieldLabel>目标知识库（用于生成命令）</FieldLabel>
                  {Q.filterSelect(
                    targetKbId,
                    (v) => {
                      setTargetKbId(v);
                      setShareRes(null);
                    },
                    targetKbOpts,
                    "选择目标知识库",
                    "h-9 w-full",
                    busy,
                  )}
                </Field>
              </div>

              <Col.Collapsible
                open={advRulesOpen}
                onOpenChange={setAdvRulesOpen}
                className="border-border-subtle bg-surface-subtle/40"
              >
                <Col.CollapsibleTrigger className="justify-between px-3.5 py-2.5 text-[13px] font-medium text-foreground">
                  <span className="flex items-center gap-2">
                    <ChevronRight
                      size={14}
                      className={`shrink-0 text-muted-foreground transition-transform duration-[160ms] ease-[var(--ease-out)] motion-reduce:transition-none ${advRulesOpen ? "rotate-90" : ""}`}
                      aria-hidden
                    />
                    <span>高级脱敏与路径规则（可选）</span>
                  </span>
                  {advRuleCount > 0 && (
                    <span className="rounded-full border border-accent-border bg-accent px-2 py-0.5 font-mono text-[12px] font-normal tabular-nums text-accent-foreground">
                      已配置 {advRuleCount} 项
                    </span>
                  )}
                </Col.CollapsibleTrigger>
                <Col.CollapsibleContent className="flex flex-col gap-3.5 border-t border-border-subtle bg-surface p-3.5">
                  <Field name="shareTargetPath">
                    <FieldLabel>目标路径（可选）</FieldLabel>
                    <Input
                      className="h-9 font-mono text-[12px]"
                      value={targetPath}
                      disabled={busy}
                      onValueChange={(v) => {
                        setTargetPath(v);
                        setShareRes(null);
                      }}
                      placeholder="默认 patterns/<文件名>.md"
                    />
                  </Field>

                  <div className="flex flex-col gap-2 border-t border-border-subtle pt-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12px] font-medium text-foreground">
                        实体匿名化映射（自动覆盖连字符/下划线/品牌变体）
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="text-accent-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent"
                        disabled={busy}
                        onClick={addPair}
                      >
                        <Plus size={11} aria-hidden />
                        添加映射
                      </Button>
                    </div>
                    {pairs.length === 0 ? (
                      <p className="m-0 text-[12px] text-muted-foreground">
                        可添加项目代号、客户名、内部域名等映射（例如 AcmeCorp →
                        [ORG_A]）。
                      </p>
                    ) : (
                      <div className="flex flex-col gap-2">
                        {pairs.map((row) => (
                          <div
                            key={row.id}
                            className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2"
                          >
                            <Input
                              aria-label="原实体名称"
                              className="h-9"
                              value={row.source}
                              disabled={busy}
                              onValueChange={(v) =>
                                updatePair(row.id, "source", v)
                              }
                              placeholder="原实体名称（如 AcmeCorp）"
                            />
                            <Input
                              aria-label="替换占位词"
                              className="h-9"
                              value={row.replacement}
                              disabled={busy}
                              onValueChange={(v) =>
                                updatePair(row.id, "replacement", v)
                              }
                              placeholder="匿名占位词（如 [ORG_A]）"
                            />
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              aria-label="删除映射行"
                              className="text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-err-bg [@media(hover:hover)_and_(pointer:fine)]:hover:text-err"
                              disabled={busy}
                              onClick={() => removePair(row.id)}
                            >
                              <Trash2 size={12} aria-hidden />
                            </Button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="grid min-w-0 grid-cols-2 gap-3 [&>*]:min-w-0">
                    <Field name="shareDenylist">
                      <FieldLabel>
                        自定义敏感禁用词（逗号分隔，可选）
                      </FieldLabel>
                      <Input
                        className="h-9"
                        value={denylist}
                        disabled={busy}
                        onValueChange={(v) => {
                          setDenylist(v);
                          setShareRes(null);
                        }}
                        placeholder="如 internal-prod, secret-project"
                      />
                    </Field>
                    <Field name="shareAllowedDomains">
                      <FieldLabel>
                        允许保留的外链域名（逗号分隔，可选）
                      </FieldLabel>
                      <Input
                        className="h-9"
                        value={allowedDomains}
                        disabled={busy}
                        onValueChange={(v) => {
                          setAllowedDomains(v);
                          setShareRes(null);
                        }}
                        placeholder="如 docs.example.com, github.com"
                      />
                    </Field>
                  </div>
                </Col.CollapsibleContent>
              </Col.Collapsible>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  disabled={!sharePage || busy}
                  onClick={runSharePreview}
                >
                  {busyId === "share-dry" ? (
                    <Loader2 size={12} className="animate-spin" aria-hidden />
                  ) : (
                    <ShieldCheck size={12} aria-hidden />
                  )}
                  {busyId === "share-dry" ? "脱敏审查中..." : "预览脱敏结果"}
                </Button>
              </div>

              {hasCustomRedaction
                ? cliHintBox(
                    "share-mcp",
                    "kb_share_pattern",
                    shareMcpPayload,
                    "CLI 不支持实体匿名化映射、自定义禁用词与允许外链域名参数；请使用上方 MCP JSON 参数以完整保留自定义脱敏规则并执行写入。",
                    true,
                  )
                : cliHintBox(
                    "share-cli",
                    "kb_share_pattern",
                    shareCliCmd,
                    "如需传入自定义实体映射、禁用词或允许域名并写入目标库，配置上方规则后将自动切换为 MCP kb_share_pattern JSON 参数。",
                  )}

              {shareRes && (
                <div
                  className={`flex flex-col gap-3 p-3.5 text-[12px] ${Q.CLS.box}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge
                        variant={shareRes.blocked ? "destructive" : "success"}
                      >
                        {shareRes.blocked ? (
                          <ShieldAlert size={11} aria-hidden />
                        ) : (
                          <ShieldCheck size={11} aria-hidden />
                        )}
                        {shareRes.blocked
                          ? `DLP 拦截（${shareRes.findings.length} 项命中）`
                          : "DLP 审查通过（预览）"}
                      </Badge>
                      <span className="font-mono tabular-nums text-text-secondary">
                        实体替换 {shareRes.replacementsApplied} 处
                      </span>
                      {shareRes.targetPath && (
                        <code className="font-mono text-[12px] text-text-secondary">
                          → {shareRes.targetPath}
                        </code>
                      )}
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      className="bg-surface"
                      onClick={() =>
                        copyValue(
                          "share-md",
                          shareRes.sanitizedMarkdown,
                          "已复制脱敏后的 Markdown",
                        )
                      }
                    >
                      {copiedKey === "share-md" ? (
                        <Check size={11} className="text-ok" aria-hidden />
                      ) : (
                        <Copy size={11} aria-hidden />
                      )}
                      {copiedKey === "share-md"
                        ? "已复制"
                        : "复制脱敏 Markdown"}
                    </Button>
                  </div>

                  {shareRes.findings.length > 0 && (
                    <div className="flex flex-col gap-1 rounded-[10px] border border-err-border bg-err-bg/85 px-3 py-2 text-err">
                      <div className="font-medium tabular-nums">
                        DLP 命中明细 ({shareRes.findings.length})
                      </div>
                      {shareRes.findings.map((f, i) => (
                        <div
                          key={`${f}-${i}`}
                          className="font-mono text-[12px]"
                        >
                          {f}
                        </div>
                      ))}
                    </div>
                  )}

                  <pre className="m-0 max-h-[240px] overflow-auto rounded-[8px] border border-border-subtle bg-surface p-3 font-mono text-[12px] leading-relaxed whitespace-pre-wrap text-foreground">
                    {shareRes.sanitizedMarkdown}
                  </pre>
                </div>
              )}
            </Tab.TabsPanel>

            <Tab.TabsPanel value="pull" className="flex flex-col gap-3.5">
              {peerKbs.length === 0 ? (
                <div
                  className={`px-3.5 py-3 text-[12px] text-muted-foreground ${Q.CLS.box}`}
                >
                  当前工作空间暂无其他知识库可供拉取 Pattern。
                </div>
              ) : (
                <>
                  <div className="grid min-w-0 grid-cols-2 gap-3 [&>*]:min-w-0">
                    <Field name="pullSourceKb">
                      <FieldLabel>源知识库</FieldLabel>
                      {Q.filterSelect(
                        sourceKbId,
                        (v) => {
                          setSourceKbId(v);
                          setPullRes(null);
                        },
                        sourceKbOpts,
                        "选择拉取来源知识库",
                        "h-9 w-full",
                        busy,
                      )}
                    </Field>
                    <Field name="pullPrefix">
                      <FieldLabel>路径前缀（默认 patterns/）</FieldLabel>
                      <Input
                        className="h-9 font-mono text-[12px]"
                        value={prefix}
                        disabled={busy}
                        onValueChange={(v) => {
                          setPrefix(v);
                          setPullRes(null);
                        }}
                        placeholder="patterns/"
                      />
                    </Field>
                  </div>

                  <label className="flex cursor-pointer items-center gap-2 text-[12px] text-text-secondary">
                    <Checkbox
                      checked={overwrite}
                      disabled={busy}
                      onCheckedChange={(checked) => {
                        setOverwrite(Boolean(checked));
                        setPullRes(null);
                      }}
                    />
                    <span>覆盖已存在的重复 Pattern 文档（overwrite）</span>
                  </label>

                  <div className="flex flex-wrap items-center gap-2">
                    {p.canPreviewPull ? (
                      <Button
                        type="button"
                        variant="default"
                        size="sm"
                        disabled={!sourceKbId || busy}
                        onClick={runPullPreview}
                      >
                        {busyId === "pull-dry" ? (
                          <Loader2
                            size={12}
                            className="animate-spin"
                            aria-hidden
                          />
                        ) : (
                          <ShieldCheck size={12} aria-hidden />
                        )}
                        {busyId === "pull-dry" ? "预览中..." : "预览变更"}
                      </Button>
                    ) : (
                      <span className="text-[12px] text-muted-foreground">
                        需具备 kb:update 权限方可在 Web 预览拉取结果
                      </span>
                    )}
                  </div>

                  {cliHintBox("pull-cli", "kb_pull_patterns", pullCliCmd)}

                  {pullRes && (
                    <div
                      className={`flex flex-col gap-3 p-3.5 text-[12px] ${Q.CLS.box}`}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="accent">预览变更</Badge>
                        <span className="font-mono tabular-nums text-ok">
                          可导入 {pullRes.pulled.length} 篇
                        </span>
                        <span className="text-border-strong">·</span>
                        <span className="font-mono tabular-nums text-text-secondary">
                          跳过重复 {pullRes.skippedDuplicates.length} 篇
                        </span>
                        <span className="text-border-strong">·</span>
                        <span className="font-mono tabular-nums text-err">
                          DLP 拦截 {pullRes.blocked.length} 篇
                        </span>
                      </div>

                      {pullRes.pulled.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {pullRes.pulled.map((pg) => (
                            <span
                              key={pg}
                              className="rounded-[6px] border border-border-subtle bg-surface px-2 py-0.5 font-mono text-[12px] text-text-secondary"
                            >
                              {pg}
                            </span>
                          ))}
                        </div>
                      )}

                      {pullRes.skippedDuplicates.length > 0 && (
                        <div className="flex flex-col gap-1 text-text-secondary">
                          <div className="font-medium text-foreground">
                            跳过重复
                          </div>
                          {pullRes.skippedDuplicates.map((s) => (
                            <div
                              key={s.page}
                              className="flex items-center justify-between gap-2"
                            >
                              <code className="min-w-0 truncate font-mono text-[12px] text-foreground">
                                {s.page}
                              </code>
                              <span className="shrink-0 text-[12px] text-muted-foreground">
                                {s.reason}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}

                      {pullRes.blocked.length > 0 && (
                        <div className="flex flex-col gap-1 rounded-[10px] border border-err-border bg-err-bg/85 px-3 py-2 text-err">
                          <div className="font-medium tabular-nums">
                            DLP 拦截文档 ({pullRes.blocked.length})
                          </div>
                          {pullRes.blocked.map((b) => (
                            <div key={b.page} className="text-[12px]">
                              <code className="font-mono font-semibold">
                                {b.page}
                              </code>
                              ：{b.findings.join("；")}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </Tab.TabsPanel>
          </Tab.Tabs>
        </div>
      )}
    </Q.QualitySectionShell>
  );
}
