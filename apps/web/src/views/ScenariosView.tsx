import * as I from "lucide-react";
import { useContext, useState } from "react";
import * as api from "@/api";
import type * as T from "@/types";
import type { KbSubView } from "@/lib/router";
import { UnsavedContext } from "@/lib/unsaved";
import { cn, middleTruncate } from "@/lib/utils";
import { evidenceOrigin, stripFrontmatter } from "@/utils/markdown";
import { shellArg } from "@/utils/cli";
import { KnowledgeRequestButton } from "@/components/KnowledgeRequestButton";
import {
  PageHeader,
  PageLoading,
  PageShell,
  PageState,
} from "@/components/layout/PageShell";
import { MarkdownView } from "@/components/MarkdownView";
import * as Q from "@/components/quality/QualitySectionShell";
import {
  matchScenarioText,
  scenarioBody,
  scenarioVersions,
} from "@okf-kb/shared";
import {
  DomainEditor,
  ScenarioEditor,
  kindLabel,
  chainKindLabel,
  controlKindLabel,
  stepRefKindLabel,
  stepDirectionLabel,
  sharedRefKindLabel,
  hydrationStateLabel,
  displayExcerpt,
} from "@/components/ScenarioEditor";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@/components/ui/tabs";

const pill = (dot: string, text: string, cls: string) => (
  <span
    className={cn(
      "inline-flex items-center gap-1.5 rounded-[5px] border px-2 py-0.5 text-xs font-medium whitespace-nowrap",
      cls,
    )}
  >
    <span className={cn("size-1.5 shrink-0 rounded-full", dot)} aria-hidden />
    {text}
  </span>
);

const state = {
  ready: pill(
    "bg-[#00C352]",
    "已核验",
    "border-[#A7F3C4] bg-[#ECFDF3] text-[#007A33]",
  ),
  review: pill(
    "bg-[#F59E0B]",
    "需复核",
    "border-[#FCD99B] bg-[#FFF7E6] text-[#9A4A00]",
  ),
  draft: pill(
    "bg-[#8C93A1]",
    "草稿",
    "border-[#E4E6EB] bg-[#F7F8FA] text-[#5C626E]",
  ),
  historical: pill(
    "bg-[#8C93A1]",
    "已归档",
    "border-[#E4E6EB] bg-[#F7F8FA] text-[#5C626E]",
  ),
};

const status: Record<T.DependencyState, string> = {
  current: "版本一致",
  pending: "待核对",
  changed: "版本变更",
  missing: "文档已移除",
  draft: "尚未发布",
  historical: "已归档",
  expired: "已到复核期",
  drift: "原始依据已变化",
  nested: "不能引用业务域",
  cycle: "存在循环依赖",
};

const issue: Record<T.ScenarioSummary["reasons"][number], string> = {
  questions: "还有问题待确认，请将结论写入规则后移除对应问题。",
  unverified: "场景内容尚未核验。",
  drift: "场景的原始依据存在变动或缺失。",
  expired: "场景已到复核期，请核对后设置新的复核日期。",
  dependency: "请核对下方标记的关联文档。",
  source: "原始资料已变化，请对照最新来源。",
  domain: "请确认业务域已发布，且边界仍然适用。",
  shared: "跨场景或跨库共享能力存在变更或缺失，请核对。",
};

const sourceLabels = {
  current: "版本一致",
  missing: "来源已移除",
  pending: "尚未核对",
  changed: "来源更新",
  unlinked: "未连接来源",
  offline: "离线快照",
};

const hydrationBadgeVariant: Record<
  T.ScenarioHydrationState,
  "success" | "secondary" | "warning" | "destructive"
> = {
  confirmed: "success",
  unconfirmed: "secondary",
  changed: "warning",
  missing: "destructive",
};

function VersionDialog(p: {
  config: T.ApiConfig;
  kbId: string;
  page: string;
  from: string;
  close: () => void;
}) {
  const [diff, , loading, error] = Q.useLoad(
    p,
    null,
    () => api.getPageDiff(p.config, p.kbId, p.page, p.from, "HEAD"),
    "无法读取原先的 Git 版本。若文档已移动，请从文档历史核对。",
  );
  return (
    <Q.Modal
      open
      onClose={p.close}
      title="自上次场景核验以来的变化"
      desc={<span className="break-all">{p.page}</span>}
      closeLabel="关闭版本差异"
      cls="max-w-[830px]"
    >
      {loading ? (
        <PageLoading />
      ) : (
        error ||
        (diff && (
          <>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-[#5C626E]">
              <span>
                上次核验 <code>{p.from.slice(0, 8)}</code> 至当前版本
              </span>
              <span className="text-[#007A33]">新增 {diff.additions} 行</span>
              <span className="text-[#B42318]">删除 {diff.deletions} 行</span>
            </div>
            <Q.DiffView
              lines={
                Q.parseDiff(
                  diff.unifiedDiff.match(/^@@ [\s\S]*/mu)?.[0] ?? "",
                )[0]
              }
              keyPrefix={p.page}
              lineNums
              cls="max-h-[56vh] border border-[#E4E6EB] rounded-[8px]"
              empty="这两个版本没有文本差异。"
            />
          </>
        ))
      )}
    </Q.Modal>
  );
}

function EvidenceDialog(p: {
  config: T.ApiConfig;
  kbId: string;
  page: string;
  resource: string;
  close: () => void;
}) {
  const [start, setStart] = useState<number>();
  const [entry, , loading, error] = Q.useLoad(
    p,
    null,
    () =>
      api.readScenarioEvidence(p.config, p.kbId, {
        scenario: p.page,
        resource: p.resource,
        startLine: start,
      }),
    "读取失败。请确认原始资料仍然存在。",
    String(start),
  );
  return (
    <Q.Modal
      open
      onClose={p.close}
      title={entry?.evidence.title ?? "原始依据"}
      desc={<span className="break-all">{p.resource}</span>}
      closeLabel="关闭原始依据"
      cls="max-w-[780px]"
    >
      {loading ? (
        <PageLoading />
      ) : (
        error ||
        (entry && (
          <>
            <div className="flex flex-wrap items-baseline justify-between gap-2 text-[13px] text-[#5C626E]">
              <span>原始资料 · 未经核验</span>
              <span>
                第 {entry.startLine}–{entry.endLine} 行，共 {entry.totalLines}{" "}
                行
              </span>
            </div>
            <pre className="max-h-[50vh] overflow-auto rounded-[8px] border border-[#E4E6EB] bg-[#FAFBFD] p-4 font-mono text-[13px] leading-6 text-[#0F0F10] whitespace-pre-wrap wrap-anywhere">
              {displayExcerpt(entry.text)
                .split("\n")
                .map((line, index) => (
                  <span className="flex" key={entry.startLine + index}>
                    <span
                      aria-hidden="true"
                      className="mr-3 w-9 shrink-0 border-r border-[#E4E6EB] pr-2 text-right text-[#5C626E] tabular-nums select-none"
                    >
                      {entry.startLine + index}
                    </span>
                    <span className="min-w-0">{line}</span>
                  </span>
                ))}
            </pre>
            <div className="flex justify-end gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={entry.startLine <= 1}
                onClick={() => setStart(Math.max(1, entry.startLine - 200))}
              >
                上一段
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={entry.endLine >= entry.totalLines}
                onClick={() => setStart(entry.endLine + 1)}
              >
                下一段
              </Button>
            </div>
          </>
        ))
      )}
    </Q.Modal>
  );
}

export function ScenariosView(p: {
  config: T.ApiConfig;
  kb: T.KnowledgeBase;
  page?: string;
  query: string;
  review: boolean;
  editMode?: "new" | "edit";
  canWrite: boolean;
  onChange: (
    page?: string,
    query?: string,
    review?: boolean,
    replace?: boolean,
  ) => void;
  onSyncEditMode?: (
    edit?: "new" | "edit",
    pagePath?: string,
    replace?: boolean,
  ) => void;
  onOpenPage: (path: string, section?: string, prov?: boolean) => void;
  onOpenExternalWikiPage?: (
    kbId: string,
    pagePath: string,
    section?: string,
  ) => void;
  onOpenExternalScenario?: (kbId: string, pagePath?: string) => void;
  onOpenAudit?: (auditId?: string) => void;
  onOpenProposal?: (proposalId: string) => void;
  onOpenEvals?: (params?: {
    evalTab?: "routing" | "benchmark";
    runId?: string;
    taskId?: string;
    arm?: string;
  }) => void;
  onOpenLedgers?: (scenarioPath?: string) => void;
  onOpenGraphImpact?: (params?: {
    scope?: "kb" | "workspace";
    target?: string;
    targetKind?: string;
    direction?: "reverse" | "forward" | "both";
    impactDepth?: number;
  }) => void;
  onView: (view: KbSubView) => void;
  onRequested: () => void;
  onUpdated: () => Promise<void>;
  onNotify: Q.NotifyFn;
}) {
  const { config, kb, canWrite } = p;
  const unsaved = useContext(UnsavedContext);
  const [panel, show] = useState<
    "verify" | "domain" | "rename" | "publish-domain" | null
  >(null);
  const [localEditMode, setLocalEditMode] = useState<
    "new" | "edit" | undefined
  >(undefined);
  const activeEditMode = p.onSyncEditMode ? p.editMode : localEditMode;
  const syncEditMode = (
    edit?: "new" | "edit",
    pagePath?: string,
    replace?: boolean,
  ) => {
    if (p.onSyncEditMode) {
      p.onSyncEditMode(edit, pagePath, replace);
    } else {
      setLocalEditMode(edit);
      if (pagePath !== undefined) p.onChange(pagePath, "", false, replace);
    }
  };
  const closeEditor = (pagePath?: string) => {
    if (unsaved) unsaved.current = null;
    syncEditMode(undefined, pagePath);
  };
  const [diff, compare] = useState<{ page: string; from: string }>();
  const [evidence, read] = useState<{ page: string; resource: string }>();
  const [chainFilter, setChainFilter] = useState<{
    scenario: string;
    chainId: string;
  }>({ scenario: "", chainId: "__all__" });
  const [date, setDate] = useState("");
  const [error, report] = useState("");
  const [busy, run] = Q.useBusy(report);
  const ctx = { config, kbId: kb.id };
  const [catalog, refresh, loading, failed] = Q.useLoad(
    ctx,
    null,
    () => api.listScenarios(config, kb.id),
    "场景加载失败",
  );
  const [workspaceKbs] = Q.useLoad(
    ctx,
    [] as T.KnowledgeBase[],
    () => api.listKbs(config, kb.workspaceId),
    "工作区知识库加载失败",
    kb.workspaceId,
  );
  const kbNameMap = new Map(workspaceKbs.map((item) => [item.id, item.name]));
  const all = catalog?.items ?? [];
  const term = p.query.trim().toLowerCase();
  const domains = catalog?.domains ?? [];
  const matches = (fields: string[]) =>
    fields.some((t) => t.toLowerCase().includes(term));
  const domainMap = new Map(domains.map((d) => [d.path, d]));
  const groups = new Map<string, T.ScenarioReport[]>();
  if (!p.review)
    for (const d of domains)
      if (!term || matches([d.title, d.owner ?? "", ...d.aliases]))
        groups.set(d.path, []);
  const byDomain = new Set(groups.keys());
  const included = p.review ? all.filter((r) => r.state === "review") : all;
  const found = matchScenarioText(included, term);
  const filtered = included
    .filter((r) => !term || byDomain.has(r.domainPath) || found.has(r))
    .sort((a, b) => (found.get(a) ?? 4) - (found.get(b) ?? 4));
  for (const item of filtered) {
    const list = groups.get(item.domainPath) ?? [];
    list.push(item);
    groups.set(item.domainPath, list);
  }
  const active = p.page
    ? filtered.find((c) => c.path === p.page)
    : (filtered.find((c) => c.state === "ready") ?? filtered[0]);
  const editTarget =
    activeEditMode === "edit" && p.page
      ? all.find((c) => c.path === p.page)
      : undefined;
  const selectedDomain = active
    ? undefined
    : domainMap.get(p.page ?? groups.keys().next().value ?? "");
  const selected = editTarget ?? active ?? selectedDomain;
  const [res, , pending, failure] = Q.useLoad(
    ctx,
    null,
    () =>
      selected
        ? api.getPageContent(config, kb.id, selected.path)
        : Promise.resolve(null),
    "正文加载失败",
    selected?.path + ":" + (selected?.versionHash ?? ""),
  );
  const [pendingProposal] = Q.useLoad(
    ctx,
    null as T.KbProposal | null,
    () =>
      active?.proposalId
        ? api.getKbProposal(config, kb.id, active.proposalId)
        : Promise.resolve(null),
    "无法加载待审提案详情",
    active?.proposalId ?? "",
  );
  const current =
    selected && res?.page.path === selected.path ? res.page : null;
  const loaded = current && current.versionHash === selected?.versionHash;
  const go = (path?: string) => p.onChange(path, p.query, p.review);
  const openExternalWiki = (
    targetKbId: string,
    pagePath: string,
    section?: string,
  ) => {
    if (p.onOpenExternalWikiPage)
      p.onOpenExternalWikiPage(targetKbId, pagePath, section);
    else p.onNotify(`无法跳转至跨库文档 ${targetKbId}/${pagePath}`, "info");
  };
  const openExternalScenario = (targetKbId: string, pagePath?: string) => {
    if (p.onOpenExternalScenario)
      p.onOpenExternalScenario(targetKbId, pagePath);
    else if (pagePath && p.onOpenExternalWikiPage)
      p.onOpenExternalWikiPage(targetKbId, pagePath);
    else
      p.onNotify(
        `无法跳转至跨库场景 ${targetKbId}${pagePath ? `/${pagePath}` : ""}`,
        "info",
      );
  };
  const change = async (path: string) => {
    show(null);
    await p.onUpdated();
    refresh();
    p.onChange(path, "", false, true);
  };
  const request = (
    <KnowledgeRequestButton
      config={config}
      kbs={[kb]}
      initial={p.query}
      onNotify={p.onNotify}
      onCreated={p.onRequested}
    />
  );
  const create = (
    <Button size="sm" onClick={() => syncEditMode("new", undefined)}>
      <I.Plus size={15} />
      新建场景
    </Button>
  );
  const publish = active?.state === "draft";
  const newDomain = (
    <Button
      aria-label="新建业务域"
      variant="outline"
      size="sm"
      onClick={() => show("domain")}
    >
      <I.FolderPlus size={15} />
      新建业务域
    </Button>
  );
  const saved = (
    savedPath: string,
    isProposal: boolean,
    proposalId?: string,
  ) => {
    if (unsaved) unsaved.current = null;
    show(null);
    if (isProposal) {
      p.onNotify("修订已提交，批准前保留原版本", "success");
      void p.onUpdated();
      if (proposalId && p.onOpenProposal) p.onOpenProposal(proposalId);
      else p.onView("review");
    } else {
      p.onNotify("草稿已保存，核验后即可发布", "success");
      refresh();
      syncEditMode(undefined, savedPath);
      void p.onUpdated();
    }
  };
  const onClose = () => show(null);
  const copy = (text: string) =>
    void navigator.clipboard.writeText(text).then(
      () => p.onNotify("已复制", "success"),
      () => p.onNotify("复制失败，请允许浏览器访问剪贴板", "error"),
    );
  const canVerify =
    active &&
    !active.proposalId &&
    !active.questions.length &&
    !active.reasons.includes("drift") &&
    active.state !== "historical" &&
    ["current", "changed", "pending"].includes(active.domainState) &&
    !active.evidence.some((e) => e.state === "missing") &&
    active.steps.every((s) =>
      ["current", "changed", "pending"].includes(s.state),
    ) &&
    !(active.chains ?? []).some((ch) =>
      ch.steps.some(
        (s) => !["current", "changed", "pending"].includes(s.state),
      ),
    );
  const showList = !!p.page && !!selected;

  const activeProposal =
    active?.proposalId && pendingProposal?.id === active.proposalId
      ? pendingProposal
      : null;
  const activeChains = active?.chains ?? [];
  const selectedChainId =
    active &&
    chainFilter.scenario === active.path &&
    activeChains.some((c) => c.id === chainFilter.chainId)
      ? chainFilter.chainId
      : "__all__";
  const selectedChain = activeChains.find((c) => c.id === selectedChainId);
  const displayedSteps = selectedChain
    ? selectedChain.steps
    : (active?.steps ?? []);
  const controlsById = new Map(
    (active?.controls ?? []).map((ctrl) => [ctrl.id, ctrl]),
  );

  const index = (
    <aside
      aria-label="按业务域浏览"
      className={cn(
        "flex min-h-0 min-w-0 flex-col border-r border-[#E4E6EB] bg-[#FAFBFD] @max-[780px]/scenes:border-r-0",
        showList && "@max-[780px]/scenes:hidden",
      )}
    >
      <div className="space-y-3 border-b border-[#ECEEF2] px-3.5 pt-4 pb-3">
        <InputGroup className="h-9 w-full bg-white">
          <I.Search aria-hidden size={15} className="text-[#5C626E]" />
          <Input
            aria-label="筛选业务场景"
            placeholder="场景、业务域或负责人"
            value={p.query}
            onValueChange={(q) => p.onChange(undefined, q, p.review, true)}
          />
          <InputClear aria-label="清空场景筛选">
            <I.X size={14} />
          </InputClear>
        </InputGroup>
        <div className="flex items-center justify-between gap-3 text-xs text-[#5C626E]">
          <span className="tabular-nums">
            {groups.size} 个业务域 · {filtered.length} 个场景
          </span>
          {canWrite && (
            <Button
              size="xs"
              variant={p.review ? "secondary" : "ghost"}
              aria-pressed={p.review}
              className="tabular-nums"
              onClick={() => p.onChange(undefined, p.query, !p.review)}
            >
              <I.ListFilter size={13} />
              需复核 {all.filter((s) => s.state === "review").length}
            </Button>
          )}
        </div>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="flex min-w-0 flex-col gap-5 px-2.5 pt-3 pb-8">
          {[...groups].map(([domain, items]) => {
            const domainTitle = domainMap.get(domain)?.title ?? "业务域未关联";
            return (
              <section key={domain}>
                <h2 className="mb-1">
                  <button
                    type="button"
                    disabled={!domainMap.has(domain)}
                    aria-current={
                      selectedDomain?.path === domain ? "page" : undefined
                    }
                    onClick={() => go(domain)}
                    className={cn(
                      "flex w-full cursor-pointer items-center gap-2 rounded-[6px] border border-transparent px-2.5 py-1.5 text-left text-[12.5px] font-medium text-[#474B54] transition-colors hover:bg-[#ECEEF2]/70 hover:text-[#0F0F10]",
                      selectedDomain?.path === domain &&
                        "border-[#C9DDFE] bg-[#EEF4FF] text-[#0F0F10] hover:bg-[#EEF4FF]",
                    )}
                  >
                    <I.Folder
                      size={14}
                      className={cn(
                        "shrink-0",
                        selectedDomain?.path === domain
                          ? "text-[#1D63DF]"
                          : "text-[#5C626E]",
                      )}
                    />
                    <span className="truncate" title={domainTitle}>
                      {domainTitle}
                    </span>
                    <span className="ml-auto shrink-0 text-xs tabular-nums text-[#5C626E]">
                      {domainMap.get(domain)?.state === "draft"
                        ? "草稿"
                        : items.length}
                    </span>
                  </button>
                </h2>
                {items.map((item) => (
                  <button
                    key={item.path}
                    type="button"
                    onClick={() => go(item.path)}
                    aria-current={item === active ? "page" : undefined}
                    className={cn(
                      "group my-0.5 block w-full min-w-0 cursor-pointer rounded-[8px] border border-transparent px-2.5 py-2.5 text-left transition-colors hover:bg-[#ECEEF2]/70 focus-visible:outline-2 focus-visible:outline-[#3782FF]",
                      item === active &&
                        "border-[#C9DDFE] bg-[#EEF4FF] hover:bg-[#EEF4FF] @max-[780px]/scenes:border-transparent @max-[780px]/scenes:bg-transparent",
                    )}
                  >
                    <div
                      title={item.title}
                      className="truncate text-[13.5px] font-medium text-[#0F0F10]"
                    >
                      {item.title}
                    </div>
                    <div className="mt-1.5 flex items-center justify-between gap-2 text-xs">
                      <span
                        className="truncate text-[#5C626E]"
                        title={item.owner || undefined}
                      >
                        {item.owner}
                      </span>
                      <span className="shrink-0">{state[item.state]}</span>
                    </div>
                  </button>
                ))}
              </section>
            );
          })}
          {!groups.size && (
            <div className="flex flex-col items-center gap-3 px-2 py-7 text-center text-[13px] text-[#5C626E]">
              {p.review && !term ? "没有待复核的场景" : "没有匹配的场景"}
              <Button
                size="sm"
                variant="outline"
                onClick={() => p.onChange(undefined, "", false, true)}
              >
                查看全部
              </Button>
              {term && request}
            </div>
          )}
          {catalog?.invalid.map((path) => (
            <button
              key={path}
              type="button"
              onClick={() => p.onOpenPage(path)}
              className="cursor-pointer rounded-[8px] border border-[#FCD99B] bg-[#FFF7E6] p-3 text-left text-xs break-all text-[#9A4A00]"
            >
              场景格式有误，打开文档检查
              <br />
              {path}
            </button>
          ))}
        </div>
      </ScrollArea>
      {canWrite && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E4E6EB] bg-[#FAFBFD] px-3 py-2.5">
          {newDomain}
          <Button
            variant="ghost"
            size="icon"
            aria-label="刷新场景"
            disabled={loading}
            onClick={refresh}
          >
            <I.RefreshCw size={15} />
          </Button>
        </div>
      )}
    </aside>
  );

  const back = (
    <Button
      size="sm"
      variant="ghost"
      className="-mb-2 -ml-2 self-start @min-[781px]/scenes:hidden"
      onClick={() => go()}
    >
      <I.ChevronLeft size={15} />
      场景目录
    </Button>
  );

  const domainDetail = selectedDomain && (
    <div
      key={selectedDomain.path}
      className={cn(
        "min-w-0 flex-1 overflow-y-auto bg-white",
        !p.page && "@max-[780px]/scenes:hidden",
      )}
    >
      <div className="mx-auto flex max-w-[960px] flex-col gap-6 px-10 py-8 @max-[930px]/scenes:px-6 @max-[780px]/scenes:px-4 @max-[780px]/scenes:pt-3">
        {back}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-2xl font-semibold tracking-[-0.02em] wrap-anywhere text-[#0F0F10]">
              {selectedDomain.title}
            </h2>
            <div className="mt-2 flex flex-wrap items-center gap-3 text-[13px] text-[#5C626E]">
              业务域 ·{" "}
              {
                {
                  current: "已发布",
                  draft: "草稿",
                  expired: "已到复核期",
                  historical: "已归档",
                }[selectedDomain.state]
              }
              {selectedDomain.owner && <span>{selectedDomain.owner}</span>}
              <button
                type="button"
                className="cursor-pointer text-[#1D63DF] hover:underline"
                onClick={() => p.onOpenPage(selectedDomain.path)}
              >
                查看 OKF 文档
              </button>
            </div>
          </div>
          {canWrite && selectedDomain.state !== "historical" && (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={!loaded}
                size="sm"
                onClick={() => show("rename")}
              >
                <I.PencilLine size={14} />
                编辑业务域
              </Button>
              {selectedDomain.state === "draft" && (
                <Button
                  disabled={!loaded}
                  size="sm"
                  onClick={() => {
                    show("publish-domain");
                    report("");
                  }}
                >
                  核验并发布业务域
                </Button>
              )}
            </div>
          )}
        </div>
        {pending ? (
          <PageLoading />
        ) : (
          failure ||
          (!loaded ? (
            <PageState title="内容已变化" retry={refresh} />
          ) : (
            <MarkdownView
              markdown={current.markdown}
              compact
              omitLeadingTitle={selectedDomain.title}
              currentPath={selectedDomain.path}
              onNavigateWiki={p.onOpenPage}
            />
          ))
        )}
        {selectedDomain.aliases.length > 0 && (
          <p className="text-[13px] text-[#5C626E]">
            常用叫法　{selectedDomain.aliases.join("、")}
          </p>
        )}
        <section>
          <h3 className="border-b border-[#ECEEF2] pb-3 text-[15px] font-semibold text-[#0F0F10]">
            所属场景
          </h3>
          {all
            .filter((item) => item.domainPath === selectedDomain.path)
            .map((item) => (
              <button
                key={item.path}
                type="button"
                onClick={() => p.onChange(item.path, "", false)}
                className="flex w-full cursor-pointer flex-wrap items-center gap-3 border-b border-[#ECEEF2] py-3.5 text-left text-sm font-medium text-[#0F0F10] transition-colors hover:bg-[#FAFBFD] hover:text-[#1D63DF]"
              >
                <I.Route size={15} className="shrink-0 text-[#1D63DF]" />
                <span className="min-w-0 flex-1 wrap-anywhere">
                  {item.title}
                </span>
                <span className="text-xs font-normal text-[#5C626E]">
                  {item.owner}
                </span>
                {state[item.state]}
                <I.ChevronRight size={14} className="text-[#5C626E]" />
              </button>
            ))}
          {!all.some((item) => item.domainPath === selectedDomain.path) && (
            <div className="py-6 text-sm leading-6 text-[#5C626E]">
              该业务域还没有场景。
              {canWrite
                ? selectedDomain.state === "draft"
                  ? "先核对业务边界并发布，再添加场景。"
                  : "可从已有业务文档编纂场景，或手动整理核验步骤。"
                : null}
            </div>
          )}
        </section>
      </div>
    </div>
  );

  const detail = active && (
    <div
      key={active.path}
      className={cn(
        "min-w-0 flex-1 overflow-y-auto bg-white",
        !p.page && "@max-[780px]/scenes:hidden",
      )}
    >
      <div className="mx-auto flex w-full max-w-[960px] flex-col gap-6 px-10 py-8 @max-[930px]/scenes:px-6 @max-[780px]/scenes:gap-5 @max-[780px]/scenes:px-4 @max-[780px]/scenes:pt-3">
        {back}
        <div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-2xl font-semibold tracking-[-0.02em] wrap-anywhere text-[#0F0F10] @max-[780px]/scenes:text-xl">
              {active.title}
            </h2>
            <div className="flex flex-wrap gap-1.5">
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  p.onOpenLedgers
                    ? p.onOpenLedgers(active.path)
                    : p.onView("ledgers")
                }
              >
                <I.ClipboardCheck size={14} aria-hidden />
                核验台账
              </Button>
              {canWrite && active.proposalId && (
                <Button
                  size="sm"
                  onClick={() =>
                    p.onOpenProposal
                      ? p.onOpenProposal(active.proposalId!)
                      : p.onView("review")
                  }
                >
                  <I.GitPullRequest size={14} />
                  处理待审修订
                </Button>
              )}
              {canWrite &&
                !active.proposalId &&
                active.state !== "historical" && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => syncEditMode("edit", active.path)}
                    disabled={!loaded}
                  >
                    <I.PencilLine size={14} />
                    编辑场景
                  </Button>
                )}
              {canWrite && canVerify && active.state !== "ready" && (
                <Button
                  size="sm"
                  disabled={!loaded}
                  onClick={() => {
                    setDate("");
                    report("");
                    show("verify");
                  }}
                >
                  <I.CheckCheck size={15} />
                  {publish ? "核验并发布" : "重新核验"}
                </Button>
              )}
            </div>
          </div>
          <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[13px] text-[#5C626E]">
            {state[active.state]}
            <button
              type="button"
              className="cursor-pointer wrap-anywhere hover:text-[#1D63DF] hover:underline"
              disabled={!domainMap.has(active.domainPath)}
              onClick={() => p.onChange(active.domainPath, "", false)}
            >
              {active.domain}
            </button>
            {active.research?.environment && (
              <span>{active.research.environment}</span>
            )}
            {active.research?.autoUpdate && (
              <span className="inline-flex items-center gap-1.5">
                <I.RefreshCcw size={13} />
                自动提案
              </span>
            )}
            <span className="inline-flex min-w-0 items-center gap-1.5 wrap-anywhere">
              <I.UserRound size={14} aria-hidden />
              {active.owner}
            </span>
            <button
              type="button"
              className="inline-flex cursor-pointer items-center gap-1 text-[#1D63DF] hover:underline"
              onClick={() => p.onOpenPage(active.path)}
            >
              查看 OKF 文档
              <I.ArrowUpRight aria-hidden size={14} />
            </button>
          </div>
        </div>

        {activeProposal?.candidateBranch && (
          <div className="space-y-2 rounded-[8px] border border-[#C9DDFE] bg-[#EEF4FF]/65 px-4 py-3 text-xs text-[#0F0F10]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <I.GitBranch size={14} className="shrink-0 text-[#1D63DF]" />
                <span className="font-semibold">候选分支隔离提案</span>
                <code
                  title={activeProposal.candidateBranch}
                  className="rounded-[5px] border border-[#C9DDFE] bg-white px-1.5 py-0.5 font-mono text-[11px] text-[#0F0F10]"
                >
                  {middleTruncate(activeProposal.candidateBranch, 44)}
                </code>
                {activeProposal.candidateCommitSha && (
                  <span className="font-mono tabular-nums text-[#474B54]">
                    提交 {activeProposal.candidateCommitSha.slice(0, 8)}
                  </span>
                )}
                {activeProposal.candidateBaseSha && (
                  <span className="font-mono tabular-nums text-[#474B54]">
                    基线 {activeProposal.candidateBaseSha.slice(0, 8)}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {activeProposal.reverifiedAt ? (
                  <Badge variant="success">
                    已复核 ·{" "}
                    {new Date(activeProposal.reverifiedAt).toLocaleString()}
                  </Badge>
                ) : activeProposal.rebasedFromSha ? (
                  <Badge variant="warning">已变基 · 依赖待复核</Badge>
                ) : null}
                {canWrite && (
                  <Button
                    size="xs"
                    variant="outline"
                    className="bg-white"
                    onClick={() =>
                      p.onOpenProposal
                        ? p.onOpenProposal(activeProposal.id)
                        : p.onView("review")
                    }
                  >
                    <I.GitPullRequest size={12} aria-hidden />
                    复核提案
                  </Button>
                )}
              </div>
            </div>
            {activeProposal.rebasedFromSha && (
              <div className="font-mono text-[11px] tabular-nums text-[#474B54]">
                已从基线 {activeProposal.rebasedFromSha.slice(0, 8)}{" "}
                变基到最新主干
              </div>
            )}
          </div>
        )}

        {active.state === "review" && (
          <div
            role="status"
            className="flex items-start gap-2 rounded-[8px] border border-[#FCD99B] bg-[#FFF7E6] px-4 py-3 text-[13px] leading-relaxed text-[#9A4A00]"
          >
            <I.AlertCircle size={16} className="mt-0.5 shrink-0" />
            <div>
              <strong>暂不作为现行场景使用</strong>
              <p className="mt-1">
                {active.reasons.map((r) => issue[r]).join("")}
              </p>
            </div>
          </div>
        )}
        {pending ? (
          <PageLoading label="正在加载业务规则" />
        ) : (
          failure ||
          (!loaded ? (
            <PageState title="文档版本已变化" retry={refresh} />
          ) : (
            <div className="min-w-0 text-sm leading-7 text-[#0F0F10]">
              <MarkdownView
                markdown={scenarioBody(stripFrontmatter(current.markdown))}
                currentPath={active.path}
                compact
                omitLeadingTitle={active.title}
                onNavigateWiki={p.onOpenPage}
              />
              {!!active.aliases.length && (
                <p className="mt-2 text-[13px] wrap-anywhere text-[#5C626E]">
                  常用叫法　{active.aliases.join("、")}
                </p>
              )}
            </div>
          ))
        )}
        {active.domainState !== "current" &&
          active.domainState !== "pending" && (
            <div className="flex flex-wrap items-center gap-2 text-[13px] text-[#9A4A00]">
              业务域 · {status[active.domainState]}
              {domainMap.has(active.domainPath) && (
                <Button
                  variant="link"
                  size="xs"
                  onClick={() => p.onChange(active.domainPath)}
                >
                  查看业务域
                </Button>
              )}
              {active.domainState === "changed" && active.baseline && (
                <Button
                  variant="link"
                  size="xs"
                  onClick={() =>
                    compare({ page: active.domainPath, from: active.baseline! })
                  }
                >
                  查看变化
                </Button>
              )}
            </div>
          )}
        {!!active.questions.length && (
          <div className="rounded-[8px] border border-[#FCD99B] bg-[#FFF7E6] px-4 py-3 text-[13px] leading-relaxed text-[#9A4A00]">
            <h3 className="mb-1 font-medium">待确认问题 · 暂不能发布</h3>
            {active.questions.map((q, i) => (
              <p key={i} className="wrap-anywhere">
                {q}
              </p>
            ))}
          </div>
        )}

        {!!active.controls?.length && (
          <section className="space-y-2.5">
            <h3 className="text-[15px] font-semibold text-[#0F0F10]">
              运行时开关与环境控制
            </h3>
            <div className="grid gap-2.5 sm:grid-cols-2">
              {active.controls.map((ctrl) => (
                <div
                  key={ctrl.id}
                  className="space-y-1.5 rounded-[8px] border border-[#E4E6EB] bg-[#FAFBFD] p-3 text-xs"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="accent">
                      {controlKindLabel[ctrl.kind]}
                    </Badge>
                    <code className="font-mono font-semibold text-[#0F0F10]">
                      {ctrl.key}
                    </code>
                    {ctrl.defaultValue !== undefined && (
                      <span className="ml-auto font-mono text-[#5C626E]">
                        默认: {ctrl.defaultValue}
                      </span>
                    )}
                  </div>
                  <p className="text-[13px] text-[#474B54] wrap-anywhere">
                    {ctrl.condition}
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {ctrl.environments.map((env) => (
                      <Badge key={env} variant="outline">
                        {env}
                      </Badge>
                    ))}
                    {ctrl.resource && (
                      <span className="font-mono text-[11px] text-[#5C626E] wrap-anywhere">
                        {ctrl.resource}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        <section>
          {(() => {
            const selectedChainCard = selectedChain && (
              <div className="mb-3 space-y-2 rounded-[8px] border border-[#C9DDFE] bg-[#EEF4FF]/55 p-3.5 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="accent">
                    {chainKindLabel[selectedChain.kind]}
                  </Badge>
                  <span className="font-semibold text-[#0F0F10]">
                    {selectedChain.name}
                  </span>
                  <code className="rounded-[5px] border border-[#E4E6EB] bg-white px-1.5 py-0.5 text-[11px] text-[#474B54]">
                    入口: {selectedChain.entry}
                  </code>
                </div>
                {selectedChain.condition && (
                  <p className="text-[13px] text-[#474B54]">
                    触发条件：{selectedChain.condition}
                  </p>
                )}
                {!!selectedChain.controlIds?.length && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[#5C626E]">受控开关：</span>
                    {selectedChain.controlIds.map((cid) => {
                      const ctrl = controlsById.get(cid);
                      return (
                        <Badge key={cid} variant="outline">
                          {ctrl ? `${ctrl.key} (${cid})` : cid}
                        </Badge>
                      );
                    })}
                  </div>
                )}
                {!!selectedChain.branches?.length && (
                  <div className="space-y-1 border-t border-[#C9DDFE] pt-2">
                    <span className="font-medium text-[#0F0F10]">
                      分支跳转：
                    </span>
                    {selectedChain.branches.map((br, bi) => {
                      const targetExists = activeChains.some(
                        (c) => c.id === br.targetChainId,
                      );
                      return (
                        <div
                          key={bi}
                          className="flex flex-wrap items-center gap-1.5 text-[#474B54]"
                        >
                          <span>当「{br.condition}」→</span>
                          {targetExists ? (
                            <button
                              type="button"
                              className="cursor-pointer font-medium text-[#1D63DF] hover:underline"
                              onClick={() =>
                                setChainFilter({
                                  scenario: active.path,
                                  chainId: br.targetChainId,
                                })
                              }
                            >
                              {activeChains.find(
                                (c) => c.id === br.targetChainId,
                              )?.name ?? br.targetChainId}
                            </button>
                          ) : (
                            <code>{br.targetChainId}</code>
                          )}
                          {br.rationale && (
                            <span className="text-[#5C626E]">
                              （{br.rationale}）
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );

            const stepsList = (
              <ol className="border-t border-[#ECEEF2]">
                {displayedSteps.map((s, i) => {
                  const warning =
                    s.state !== "current" && s.state !== "pending";
                  const stepKbId = s.refKbId;
                  const isCrossKb = !!stepKbId && stepKbId !== kb.id;
                  return (
                    <li
                      key={i}
                      className="flex items-start gap-3 border-b border-[#ECEEF2] py-4"
                    >
                      <span className="grid size-6 shrink-0 place-items-center rounded-full border border-[#C9DDFE] bg-[#EEF4FF] text-xs font-semibold tabular-nums text-[#1D63DF]">
                        {i + 1}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                          <h4 className="text-[14.5px] leading-6 font-medium wrap-anywhere text-[#0F0F10]">
                            {s.action}
                          </h4>
                          <span
                            className={cn(
                              "inline-flex items-center gap-1 text-xs",
                              warning
                                ? "font-medium text-[#9A4A00]"
                                : s.state === "current"
                                  ? "font-medium text-[#007A33]"
                                  : "text-[#5C626E]",
                            )}
                          >
                            {s.state === "current" ? (
                              <I.Check size={13} className="text-[#007A33]" />
                            ) : warning ? (
                              <I.AlertCircle size={13} />
                            ) : null}
                            {status[s.state]}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                          {!isCrossKb && s.title ? (
                            <button
                              type="button"
                              className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 text-left text-[13px] break-all text-[#1D63DF] hover:underline"
                              onClick={() =>
                                s.refKind === "scenario"
                                  ? p.onChange(s.page, "", false)
                                  : p.onOpenPage(
                                      s.page,
                                      undefined,
                                      s.state === "drift",
                                    )
                              }
                            >
                              {s.refKind === "scenario" ? (
                                <I.Route size={14} className="shrink-0" />
                              ) : (
                                <I.FileText size={14} className="shrink-0" />
                              )}
                              {s.title}
                              <I.ArrowUpRight size={13} className="shrink-0" />
                            </button>
                          ) : isCrossKb && stepKbId ? (
                            <button
                              type="button"
                              title={`${stepKbId}/${s.page}`}
                              className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 text-left text-[13px] break-all text-[#1D63DF] hover:underline"
                              onClick={() =>
                                s.refKind === "scenario"
                                  ? openExternalScenario(stepKbId, s.page)
                                  : openExternalWiki(stepKbId, s.page)
                              }
                            >
                              {s.refKind === "scenario" ? (
                                <I.Route
                                  size={14}
                                  className="shrink-0"
                                  aria-hidden
                                />
                              ) : (
                                <I.FileText
                                  size={14}
                                  className="shrink-0"
                                  aria-hidden
                                />
                              )}
                              <span>{s.title ?? s.page}</span>
                              <I.ArrowUpRight
                                size={13}
                                className="shrink-0"
                                aria-hidden
                              />
                            </button>
                          ) : (
                            <span className="text-xs break-all text-[#5C626E]">
                              {s.title ? `${s.title} (${s.page})` : s.page}
                            </span>
                          )}
                          {!isCrossKb &&
                            s.state === "changed" &&
                            active.baseline && (
                              <Button
                                size="xs"
                                variant="outline"
                                onClick={() =>
                                  compare({
                                    page: s.page,
                                    from: active.baseline!,
                                  })
                                }
                              >
                                <I.GitCompare size={13} />
                                查看变化
                              </Button>
                            )}
                        </div>
                        {(s.kind ||
                          s.symbol ||
                          s.when ||
                          (s.refKind && s.refKind !== "page") ||
                          s.direction ||
                          isCrossKb ||
                          (!selectedChain && s.chainId)) && (
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs leading-5 wrap-anywhere text-[#5C626E]">
                            {s.refKind && s.refKind !== "page" && (
                              <Badge variant="accent">
                                {stepRefKindLabel[s.refKind]}
                              </Badge>
                            )}
                            {s.direction && (
                              <Badge variant="secondary">
                                {stepDirectionLabel[s.direction]}
                              </Badge>
                            )}
                            {isCrossKb && s.refKbId && (
                              <Badge variant="outline">
                                跨库: {kbNameMap.get(s.refKbId) ?? s.refKbId}
                              </Badge>
                            )}
                            {!selectedChain && s.chainId && (
                              <Badge variant="outline">链路: {s.chainId}</Badge>
                            )}
                            {s.kind && <span>{kindLabel[s.kind]}</span>}
                            {s.symbol && <code>{s.symbol}</code>}
                            {s.when && <span>仅当 {s.when}</span>}
                          </div>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ol>
            );

            if (activeChains.length === 0) {
              return (
                <>
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-[15px] font-semibold text-[#0F0F10]">
                      核验步骤
                    </h3>
                  </div>
                  {stepsList}
                </>
              );
            }

            return (
              <Tabs
                value={selectedChainId}
                onValueChange={(value) => {
                  if (typeof value === "string")
                    setChainFilter({ scenario: active.path, chainId: value });
                }}
              >
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-[15px] font-semibold text-[#0F0F10]">
                    链路与核验步骤
                  </h3>
                  <TabsList
                    aria-label="选择业务链路"
                    className="flex-wrap border-[#E4E6EB] bg-[#F7F8FA]"
                  >
                    <TabsTab value="__all__" className="tabular-nums">
                      全部步骤 ({active.steps.length})
                    </TabsTab>
                    {activeChains.map((ch) => (
                      <TabsTab
                        key={ch.id}
                        value={ch.id}
                        className="gap-1 data-selected:text-[#1D63DF]"
                      >
                        {ch.name}
                        <span className="text-[11px] tabular-nums opacity-80">
                          ({ch.steps.length})
                        </span>
                      </TabsTab>
                    ))}
                  </TabsList>
                </div>
                <TabsPanel value="__all__">
                  {selectedChainId === "__all__" && stepsList}
                </TabsPanel>
                {activeChains.map((ch) => (
                  <TabsPanel key={ch.id} value={ch.id}>
                    {selectedChainId === ch.id && (
                      <>
                        {selectedChainCard}
                        {stepsList}
                      </>
                    )}
                  </TabsPanel>
                ))}
              </Tabs>
            );
          })()}
        </section>

        {!!active.sharedDependencies?.length && (
          <section className="space-y-2">
            <h3 className="border-b border-[#ECEEF2] pb-2.5 text-[15px] font-semibold text-[#0F0F10]">
              跨场景与共享能力依赖
            </h3>
            <div className="divide-y divide-[#ECEEF2]">
              {active.sharedDependencies.map((dep) => {
                const depKbId = dep.kbId;
                const isCrossKb = !!depKbId && depKbId !== kb.id;
                return (
                  <div
                    key={dep.id}
                    className="flex flex-wrap items-start justify-between gap-2 py-3 text-[13px]"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="accent">
                          {sharedRefKindLabel[dep.kind]}
                        </Badge>
                        {!isCrossKb ? (
                          <button
                            type="button"
                            className="cursor-pointer font-medium text-[#1D63DF] hover:underline"
                            onClick={() =>
                              dep.kind === "scenario"
                                ? p.onChange(dep.page, "", false)
                                : p.onOpenPage(dep.page)
                            }
                          >
                            {dep.title ?? dep.page}
                          </button>
                        ) : depKbId ? (
                          <button
                            type="button"
                            title={`${depKbId}/${dep.page}`}
                            className="inline-flex cursor-pointer items-center gap-1 font-medium text-[#1D63DF] hover:underline"
                            onClick={() =>
                              dep.kind === "scenario"
                                ? openExternalScenario(depKbId, dep.page)
                                : openExternalWiki(depKbId, dep.page)
                            }
                          >
                            <span>{dep.title ?? dep.page}</span>
                            <I.ArrowUpRight
                              size={13}
                              className="shrink-0"
                              aria-hidden
                            />
                          </button>
                        ) : (
                          <span className="font-medium text-[#0F0F10]">
                            {dep.title ?? dep.page}
                          </span>
                        )}
                        {isCrossKb && dep.kbId && (
                          <Badge variant="outline">
                            跨库: {kbNameMap.get(dep.kbId) ?? dep.kbId}
                          </Badge>
                        )}
                        {dep.chainId && (
                          <Badge variant="outline">链路: {dep.chainId}</Badge>
                        )}
                      </div>
                      <p className="text-xs text-[#5C626E] wrap-anywhere">
                        {dep.role} ·{" "}
                        <span className="font-mono">{dep.page}</span>
                      </p>
                    </div>
                    <Badge variant={hydrationBadgeVariant[dep.state]}>
                      {hydrationStateLabel[dep.state]}
                    </Badge>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {!!active.claimBindings?.length && (
          <section className="space-y-2">
            <h3 className="border-b border-[#ECEEF2] pb-2.5 text-[15px] font-semibold text-[#0F0F10]">
              逐断言依据绑定
            </h3>
            <div className="divide-y divide-[#ECEEF2]">
              {active.claimBindings.map((binding) => {
                const readable = active.evidence.some(
                  (ev) =>
                    ev.resource === binding.resource && !!ev.currentVersion,
                );
                return (
                  <div
                    key={binding.id}
                    className="flex flex-wrap items-start justify-between gap-2 py-3 text-[13px]"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-xs text-[#5C626E]">
                          {binding.id}
                        </span>
                        <span className="font-medium text-[#0F0F10] wrap-anywhere">
                          {binding.statement}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-[#5C626E] wrap-anywhere">
                        <code className="font-mono">{binding.resource}</code>
                        {binding.chainId && (
                          <Badge variant="outline">
                            链路: {binding.chainId}
                          </Badge>
                        )}
                        {binding.environment && (
                          <Badge variant="outline">{binding.environment}</Badge>
                        )}
                        {binding.revision && (
                          <span className="font-mono">
                            基线 {binding.revision.slice(0, 10)}
                          </span>
                        )}
                        {binding.currentRevision &&
                          binding.currentRevision !== binding.revision && (
                            <span className="font-mono text-[#9A4A00]">
                              → 当前 {binding.currentRevision.slice(0, 10)}
                            </span>
                          )}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Badge variant={hydrationBadgeVariant[binding.state]}>
                        {hydrationStateLabel[binding.state]}
                      </Badge>
                      {readable && (
                        <Button
                          variant="outline"
                          size="xs"
                          onClick={() =>
                            read({
                              page: active.path,
                              resource: binding.resource,
                            })
                          }
                        >
                          查看原文
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {!!active.repoBaselines?.length && (
          <section className="space-y-2">
            <h3 className="border-b border-[#ECEEF2] pb-2.5 text-[15px] font-semibold text-[#0F0F10]">
              多仓库基线快照
            </h3>
            <div className="grid gap-2 sm:grid-cols-2">
              {active.repoBaselines.map((baseline, idx) => (
                <div
                  key={idx}
                  className="space-y-1 rounded-[8px] border border-[#E4E6EB] bg-[#FAFBFD] px-3 py-2.5 text-xs"
                >
                  <div className="font-mono font-semibold text-[#0F0F10] wrap-anywhere">
                    {baseline.repository}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-[#5C626E]">
                    {baseline.branch && <span>分支: {baseline.branch}</span>}
                    <span>Commit: {baseline.commitSha.slice(0, 12)}</span>
                    {baseline.environment && (
                      <Badge variant="outline">{baseline.environment}</Badge>
                    )}
                    {baseline.configUnit && (
                      <Badge variant="secondary">{baseline.configUnit}</Badge>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {!!active.evidence.length && (
          <section>
            <h3 className="border-b border-[#ECEEF2] pb-3 text-[15px] font-semibold text-[#0F0F10]">
              原始依据
            </h3>
            {active.evidence.map((entry, i) => (
              <div
                key={i}
                className="flex flex-wrap items-center gap-2 border-b border-[#ECEEF2] py-3 text-[13px]"
              >
                <div className="min-w-0 flex-1 basis-48">
                  <div className="font-medium wrap-anywhere text-[#0F0F10]">
                    {entry.title ?? entry.resource}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs wrap-anywhere text-[#5C626E]">
                    <span>{evidenceOrigin(entry.resource)}</span>
                    {entry.title && <span>{entry.resource}</span>}
                    {entry.state === "changed" && (
                      <span title={entry.version}>
                        版本 {(entry.revision ?? entry.version)?.slice(0, 12)} →
                      </span>
                    )}
                    {entry.currentVersion && (
                      <span
                        title={entry.currentRevision ?? entry.currentVersion}
                      >
                        版本{" "}
                        {(entry.currentRevision ?? entry.currentVersion).slice(
                          0,
                          12,
                        )}
                      </span>
                    )}
                  </div>
                </div>
                <span
                  className={cn(
                    "text-xs",
                    ["changed", "missing", "unlinked"].includes(entry.state)
                      ? "font-medium text-[#9A4A00]"
                      : "text-[#5C626E]",
                  )}
                >
                  {sourceLabels[entry.state]}
                </span>
                {entry.currentVersion && (
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() =>
                      read({ page: active.path, resource: entry.resource })
                    }
                  >
                    查看原文
                  </Button>
                )}
              </div>
            ))}
          </section>
        )}
        {active.evidence.some((entry) => entry.state === "unlinked") && (
          <p className="text-[13px] leading-6 text-[#9A4A00]">
            有来源尚未接入，当前只能核对文档版本。严格核验检索会排除这些场景。
            {canWrite && (
              <Button size="xs" variant="link" onClick={() => p.onView("sync")}>
                管理同步连接
              </Button>
            )}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-5">
          <span className="text-[13px] text-muted-foreground">
            {active.state === "ready"
              ? "用本地智能体按步骤查阅"
              : "本场景不在现行检索范围内"}
          </span>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                copy(
                  `okfkb context --kb ${kb.id} --scenario ${shellArg(active.path)}${selectedChain ? ` --chain ${shellArg(selectedChain.id)}` : ""}${active.research?.environment ? ` --environment ${shellArg(active.research.environment)}` : ""}${active.state === "ready" ? " --trust current" : ""}`,
                )
              }
            >
              <I.Terminal size={14} />
              复制 CLI 命令
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                copy(
                  JSON.stringify(
                    {
                      name: "kb_context",
                      arguments: {
                        kbId: kb.id,
                        scenario: active.path,
                        ...(selectedChain ? { chain: selectedChain.id } : {}),
                        ...(active.research?.environment
                          ? { environment: active.research.environment }
                          : {}),
                        includeShared: true,
                        trust: active.state === "ready" ? "current" : "all",
                      },
                    },
                    null,
                    2,
                  ),
                )
              }
            >
              <I.Copy size={14} />
              复制 MCP 调用
            </Button>
          </div>
        </div>
      </div>
    </div>
  );

  if (activeEditMode) {
    const editorTitle =
      activeEditMode === "new" ? "新建业务场景" : "编辑业务场景";
    const backAction = (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => closeEditor(editTarget?.path ?? active?.path)}
      >
        <I.ArrowLeft size={14} aria-hidden />
        返回业务场景
      </Button>
    );

    if (!canWrite) {
      return (
        <PageShell>
          <PageHeader title={editorTitle} icon={<I.Route size={17} />} />
          <PageState
            icon={<I.Route size={20} />}
            title="当前角色没有编辑业务场景的权限"
            description="请联系工作区管理员授予文档写入权限。"
          >
            <Button
              size="sm"
              onClick={() => closeEditor(editTarget?.path ?? active?.path)}
            >
              <I.ArrowLeft size={14} aria-hidden />
              返回业务场景
            </Button>
          </PageState>
        </PageShell>
      );
    }

    if (loading) {
      return (
        <PageShell>
          <PageHeader
            title={editorTitle}
            icon={<I.Route size={17} />}
            actions={backAction}
          />
          <PageLoading label="正在加载业务场景" />
        </PageShell>
      );
    }

    if (failed) {
      return (
        <PageShell>
          <PageHeader
            title={editorTitle}
            icon={<I.Route size={17} />}
            actions={backAction}
          />
          {failed}
        </PageShell>
      );
    }

    if (activeEditMode === "edit") {
      if (!editTarget) {
        return (
          <PageShell>
            <PageHeader title={editorTitle} icon={<I.Route size={17} />} />
            <PageState
              icon={<I.Route size={20} />}
              title="未找到该业务场景"
              description={
                p.page
                  ? `路径 ${p.page} 对应的业务场景不存在或已被移除。`
                  : "未指定要编辑的业务场景，请返回场景列表重新选择。"
              }
            >
              <Button size="sm" onClick={() => closeEditor(undefined)}>
                <I.ArrowLeft size={14} aria-hidden />
                返回业务场景
              </Button>
            </PageState>
          </PageShell>
        );
      }
      if (failure) {
        return (
          <PageShell>
            <PageHeader
              title={editorTitle}
              icon={<I.Route size={17} />}
              actions={backAction}
            />
            {failure}
          </PageShell>
        );
      }
      if (!loaded) {
        return (
          <PageShell>
            <PageHeader
              title={editorTitle}
              icon={<I.Route size={17} />}
              actions={backAction}
            />
            {!pending && current ? (
              <PageState title="文档版本已变化" retry={refresh} />
            ) : (
              <PageLoading label="正在加载业务场景" />
            )}
          </PageShell>
        );
      }
    }

    return (
      <ScenarioEditor
        key={
          activeEditMode === "edit" && editTarget
            ? `edit:${editTarget.path}:${editTarget.versionHash}`
            : "new"
        }
        {...ctx}
        layout="page"
        workspaceId={kb.workspaceId}
        domains={domains}
        domain={
          editTarget?.domainPath ?? selectedDomain?.path ?? active?.domainPath
        }
        initial={activeEditMode === "edit" ? editTarget : undefined}
        body={
          activeEditMode === "edit" && current
            ? scenarioBody(stripFrontmatter(current.markdown))
            : ""
        }
        onSaved={saved}
        onClose={() => closeEditor(editTarget?.path ?? active?.path)}
        onDocuments={() => {
          if (unsaved) unsaved.current = null;
          p.onView("wiki");
        }}
      />
    );
  }

  return (
    <PageShell>
      <PageHeader
        title="业务场景"
        icon={<I.Route size={17} />}
        actions={
          canWrite && !!(domains.length || all.length) ? (
            <>
              {!!all.length && (
                <Button
                  aria-label="全量自查"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    p.onOpenAudit ? p.onOpenAudit() : p.onView("audits")
                  }
                >
                  <I.ShieldAlert size={15} />
                  <span className="@max-[490px]/navigation:hidden">
                    全量自查
                  </span>
                  <span className="hidden @max-[490px]/navigation:inline">
                    自查
                  </span>
                </Button>
              )}
              {!!all.length && (
                <Button
                  aria-label="变更影响"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    p.onOpenGraphImpact
                      ? p.onOpenGraphImpact({
                          target: active?.path,
                          targetKind: active ? "scenario" : undefined,
                        })
                      : p.onView("graph")
                  }
                >
                  <I.GitCompare size={15} />
                  <span className="@max-[490px]/navigation:hidden">
                    变更影响
                  </span>
                  <span className="hidden @max-[490px]/navigation:inline">
                    影响
                  </span>
                </Button>
              )}
              {!!all.length && (
                <Button
                  aria-label="任务评测"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    p.onOpenEvals ? p.onOpenEvals() : p.onView("evals")
                  }
                >
                  <I.ListChecks size={15} />
                  <span className="@max-[490px]/navigation:hidden">
                    任务评测
                  </span>
                  <span className="hidden @max-[490px]/navigation:inline">
                    评测
                  </span>
                </Button>
              )}
              {!!domains.length && create}
            </>
          ) : undefined
        }
      />
      {loading ? (
        <PageLoading />
      ) : (
        failed ||
        (!all.length && !domains.length && !catalog?.invalid.length ? (
          <PageState
            title={canWrite ? "先划分业务域" : "还没有业务场景"}
            icon={<I.Route size={20} />}
            description={
              canWrite
                ? "先写清业务范围和负责团队，再从已有文档编纂场景。"
                : "可以先查阅 OKF 文档，或向维护者提交需要补充的业务流程。"
            }
          >
            <Button
              variant="outline"
              size="sm"
              onClick={() => p.onView("wiki")}
            >
              查阅文档
            </Button>
            {canWrite ? newDomain : request}
          </PageState>
        ) : (
          <div className="@container/scenes flex min-h-0 min-w-0 flex-1">
            <div className="grid min-h-0 w-full min-w-0 grid-cols-[268px_minmax(0,1fr)] @max-[780px]/scenes:grid-cols-1">
              {index}
              {detail || domainDetail || (
                <PageState
                  className="@max-[780px]/scenes:hidden"
                  title={
                    p.page
                      ? "这个场景已移除或不在当前筛选范围"
                      : "没有可显示的场景"
                  }
                  description="调整筛选条件或从左侧重新选择。"
                />
              )}
            </div>
          </div>
        ))
      )}
      {diff && (
        <VersionDialog {...ctx} {...diff} close={() => compare(undefined)} />
      )}
      {evidence && (
        <EvidenceDialog {...ctx} {...evidence} close={() => read(undefined)} />
      )}
      {(panel === "domain" || (panel === "rename" && loaded)) && (
        <DomainEditor
          {...ctx}
          onSaved={saved}
          onClose={onClose}
          initial={panel === "rename" ? selectedDomain : undefined}
          body={
            panel === "rename" && current
              ? stripFrontmatter(current.markdown).trim()
              : ""
          }
        />
      )}
      {panel === "publish-domain" && selectedDomain && (
        <Q.Modal
          open
          busy={!!busy}
          title="发布业务域"
          desc={`确认「${selectedDomain.title}」的业务边界与维护人。发布后，场景可以引用这版业务域。`}
          closeLabel="关闭发布"
          onClose={onClose}
        >
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={onClose}>
              取消
            </Button>
            <Button
              size="sm"
              disabled={!!busy}
              onClick={() =>
                void run(
                  "domain",
                  async () => {
                    await api.verifyPage(config, kb.id, {
                      page: selectedDomain.path,
                      publish: true,
                      expectedVersionHash: selectedDomain.versionHash,
                    });
                    p.onNotify("业务域已发布", "success");
                    await change(selectedDomain.path);
                  },
                  "业务域发布失败",
                )
              }
            >
              确认发布
            </Button>
          </div>
        </Q.Modal>
      )}
      {panel === "verify" && active && (
        <Q.Modal
          open
          busy={!!busy}
          title={publish ? "核验并发布场景" : "重新核验场景"}
          desc="确认已逐项核对业务规则与关联文档。系统将记录你的身份和本次核验的文档版本。"
          closeLabel="关闭核验"
          onClose={() => show(null)}
        >
          <p className="text-sm font-medium wrap-anywhere">
            {active.title} · {active.steps.length} 个步骤
          </p>
          <label className="flex flex-col gap-1 text-[13px]">
            下次复核日期{!active.reasons.includes("expired") && "（选填）"}
            <Input
              type="date"
              aria-label="下次复核日期"
              value={date}
              onValueChange={setDate}
            />
          </label>
          {error && (
            <p role="alert" className="text-[13px] text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => show(null)}
              disabled={!!busy}
            >
              取消
            </Button>
            <Button
              size="sm"
              disabled={!!busy || (!date && active.reasons.includes("expired"))}
              onClick={() =>
                void run(
                  "verify",
                  async () => {
                    await api.verifyPage(config, kb.id, {
                      page: active.path,
                      publish: publish || undefined,
                      expectedVersionHash: active.versionHash,
                      expectedDependencies: scenarioVersions(active),
                      staleAfter: date || undefined,
                    });
                    p.onNotify(
                      publish ? "已核验并发布场景" : "场景核验已更新",
                      "success",
                    );
                    await change(active.path);
                  },
                  "核验失败，请重新检查当前版本",
                )
              }
            >
              {busy ? "正在核验…" : publish ? "确认发布" : "确认核验"}
            </Button>
          </div>
        </Q.Modal>
      )}
    </PageShell>
  );
}
