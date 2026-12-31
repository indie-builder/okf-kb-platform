import { useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  GitBranch,
  Link2,
  Plus,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import {
  saveDomain,
  saveScenario,
  listKbs,
  listPages,
  listSources,
  compileScenario,
} from "@/api";
import {
  DOMAIN_TAG,
  SHARED_CAPABILITY_TAG,
  DEPENDENCY_KINDS,
  STEP_REF_KINDS,
  STEP_DIRECTIONS,
  SCENARIO_CHAIN_KINDS,
  SCENARIO_CONTROL_KINDS,
  SCENARIO_SHARED_REF_KINDS,
  SCENARIO_COMPILE_MODES,
} from "@okf-kb/shared";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import * as Q from "@/components/quality/QualitySectionShell";
import { PageLoading, PageState } from "@/components/layout/PageShell";
import { evidenceOrigin } from "@/utils/markdown";
import { useUnsavedChanges } from "@/lib/unsaved";
import type * as T from "@/types";

type EditorProps = {
  config: T.ApiConfig;
  kbId: string;
  body: string;
  onSaved: (path: string, proposal: boolean) => void;
  onClose: () => void;
};

type ControlDraft = {
  id: string;
  kind: T.ScenarioControlKind;
  key: string;
  environmentsText: string;
  condition: string;
  resource: string;
  defaultValue: string;
};

type ChainDraft = {
  id: string;
  name: string;
  entry: string;
  kind: T.ScenarioChainKind;
  condition: string;
  controlIds: string[];
  steps: T.ScenarioStepInput[];
  branches: T.ScenarioBranch[];
};

type ClaimBindingDraft = {
  id: string;
  statement: string;
  chainId: string;
  controlIds: string[];
  resource: string;
  revision: string;
  version?: string;
  environment: string;
};

type SharedDepDraft = {
  id: string;
  kind: T.ScenarioSharedRefKind;
  kbId: string;
  page: string;
  version?: string;
  role: string;
  chainId: string;
};

const label =
  "flex min-w-0 flex-col gap-1.5 text-[13px] font-medium text-[#394B60]";
const names = (v: string) => [
  ...new Set(
    v
      .split(/\n/u)
      .map((s) => s.trim())
      .filter(Boolean),
  ),
];
const words = (v: string) => names(v.replace(/[,，]/gu, "\n"));
const opt = (v?: string) => {
  const trimmed = v?.trim();
  return trimmed ? trimmed : undefined;
};

export const displayExcerpt = (text: string) =>
  text.startsWith("<untrusted-snippet ")
    ? text
        .replace(/^<untrusted-snippet [^>]*>|<\/untrusted-snippet>$/gu, "")
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&quot;", '"')
        .replaceAll("&#39;", "'")
        .replaceAll("&amp;", "&")
    : text;

export const kindLabel: Record<T.ScenarioStepInput["kind"] & string, string> = {
  rule: "业务规则",
  api: "接口",
  event: "消息事件",
  config: "配置与实验",
  data: "数据表",
  implementation: "代码实现",
  exception: "异常与补偿",
};

export const chainKindLabel: Record<T.ScenarioChainKind, string> = {
  sync: "同步主链",
  async: "异步链路",
  branch: "条件分支",
  compensation: "异常补偿",
  fallback: "降级兜底",
};

export const controlKindLabel: Record<T.ScenarioControlKind, string> = {
  feature_flag: "功能开关",
  gray_release: "灰度发布",
  env: "环境变量",
  config: "配置项",
  compat: "兼容策略",
};

export const stepRefKindLabel: Record<T.StepRefKind, string> = {
  page: "知识文档",
  scenario: "业务场景",
  shared_capability: "共享能力",
};

export const stepDirectionLabel: Record<T.StepDirection, string> = {
  calls: "调用",
  publishes: "发布事件",
  consumes: "消费事件",
  reads: "读取",
  writes: "写入",
  compensates: "补偿",
  gated_by: "受控于",
};

export const sharedRefKindLabel: Record<T.ScenarioSharedRefKind, string> = {
  scenario: "业务场景",
  shared_capability: "共享能力",
};

export const hydrationStateLabel: Record<T.ScenarioHydrationState, string> = {
  confirmed: "已确认",
  unconfirmed: "待确认",
  changed: "已变化",
  missing: "依据缺失",
};

const compileModeLabel: Record<T.ScenarioCompileMode, string> = {
  auto: "自动选择",
  llm: "LLM 综合",
  fallback: "离线结构化",
};

const matchLabel = {
  selected: "手动选择",
  query: "业务词",
  identifier: "同名标识",
  linked: "文档引用",
};

const registrationKindLabel = {
  route: "路由",
  callback: "回调",
  cron: "定时任务",
  webhook: "Webhook",
};

const compensationKindLabel = {
  retry: "重试",
  compensate: "补偿",
  reconcile: "对账",
  fallback: "降级",
};

const isDomainPage = (pg: Pick<T.OkfPageSummary, "type" | "tags">) =>
  pg.type.toLowerCase() === "entity" && pg.tags.includes(DOMAIN_TAG);

const inferRefKind = (pg?: T.OkfPageSummary): T.StepRefKind | undefined => {
  if (!pg) return undefined;
  if (pg.scenario != null) return "scenario";
  if (pg.tags.includes(SHARED_CAPABILITY_TAG)) return "shared_capability";
  return "page";
};

const pageOptionLabel = (
  pg: T.OkfPageSummary,
  uniqueTitles: boolean,
): string => {
  const prefix =
    pg.scenario != null
      ? "[场景] "
      : pg.tags.includes(SHARED_CAPABILITY_TAG)
        ? "[共享能力] "
        : "";
  return prefix + (uniqueTitles ? pg.title : `${pg.title} · ${pg.path}`);
};

const sanitizeStep = (
  step: T.ScenarioStepInput,
  currentKbId: string,
): T.ScenarioStepInput => ({
  action: step.action.trim(),
  page: step.page.trim(),
  ...(step.kind ? { kind: step.kind } : {}),
  ...(opt(step.when) ? { when: opt(step.when) } : {}),
  ...(opt(step.symbol) ? { symbol: opt(step.symbol) } : {}),
  ...(step.refKind ? { refKind: step.refKind } : {}),
  ...(opt(step.refKbId) && opt(step.refKbId) !== currentKbId
    ? { refKbId: opt(step.refKbId) }
    : {}),
  ...(step.direction ? { direction: step.direction } : {}),
  ...(opt(step.chainId) ? { chainId: opt(step.chainId) } : {}),
});

const toStepInput = (step: T.ScenarioStepInput): T.ScenarioStepInput => ({
  action: step.action,
  page: step.page,
  kind: step.kind,
  when: step.when,
  symbol: step.symbol,
  refKind: step.refKind,
  refKbId: step.refKbId,
  direction: step.direction,
  chainId: step.chainId,
});

const toControlDraft = (ctrl: T.ScenarioRuntimeControl): ControlDraft => ({
  id: ctrl.id,
  kind: ctrl.kind,
  key: ctrl.key,
  environmentsText: ctrl.environments.join("，"),
  condition: ctrl.condition,
  resource: ctrl.resource ?? "",
  defaultValue: ctrl.defaultValue ?? "",
});

const toChainDraft = (chain: T.ScenarioChain): ChainDraft => ({
  id: chain.id,
  name: chain.name,
  entry: chain.entry,
  kind: chain.kind,
  condition: chain.condition ?? "",
  controlIds: chain.controlIds ?? [],
  steps: chain.steps.map(toStepInput),
  branches: (chain.branches ?? []).map((b) => ({
    condition: b.condition,
    targetChainId: b.targetChainId,
    rationale: b.rationale,
  })),
});

const toClaimDraft = (binding: T.ScenarioClaimBinding): ClaimBindingDraft => ({
  id: binding.id,
  statement: binding.statement,
  chainId: binding.chainId ?? "",
  controlIds: binding.controlIds ?? [],
  resource: binding.resource,
  revision: binding.revision ?? "",
  version: binding.version,
  environment: binding.environment ?? "",
});

const toSharedDraft = (dep: T.ScenarioSharedRef): SharedDepDraft => ({
  id: dep.id,
  kind: dep.kind,
  kbId: dep.kbId ?? "",
  page: dep.page,
  version: dep.version,
  role: dep.role,
  chainId: dep.chainId ?? "",
});

export function DomainEditor(p: EditorProps & { initial?: T.BusinessDomain }) {
  const { initial } = p;
  const [title, setTitle] = useState(initial?.title ?? "");
  const [owner, setOwner] = useState(initial?.owner ?? "");
  const [aliases, setAliases] = useState(initial?.aliases.join("，") ?? "");
  const [body, setBody] = useState(p.body);
  const [error, report] = useState("");
  const [busy, run] = Q.useBusy(report);
  const [discard, confirm] = useState(false);
  const draft = !initial || initial.state === "draft";
  const dirty =
    title !== (initial?.title ?? "") ||
    owner !== (initial?.owner ?? "") ||
    body !== p.body ||
    aliases !== (initial?.aliases.join("，") ?? "");
  useUnsavedChanges(dirty ? "业务域" : null);
  const close = () => (dirty ? confirm(true) : p.onClose());
  return (
    <Q.Modal
      open
      title={initial ? "编辑业务域" : "新建业务域"}
      desc="把由同一团队维护的场景归在一起，写清哪些问题由这个业务域负责。"
      cls="max-w-[570px]"
      onClose={close}
      closeLabel="关闭业务域编辑"
      busy={!!busy}
    >
      <form
        className="flex min-w-0 flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (discard) return;
          void run(
            "save",
            async () => {
              const res = await saveDomain(p.config, p.kbId, {
                title,
                owner,
                body,
                aliases: words(aliases),
                path: initial?.path,
                expectedVersionHash: initial?.versionHash,
              });
              p.onSaved(
                "proposal" in res ? res.proposal.path : res.page.path,
                "proposal" in res,
              );
            },
            "业务域保存失败",
          );
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <label className={label}>
            业务域名称
            <Input
              aria-label="业务域名称"
              value={title}
              onValueChange={setTitle}
              placeholder="售后履约"
            />
          </label>
          <label className={label}>
            负责人或团队
            <Input
              aria-label="负责人或团队"
              value={owner}
              onValueChange={setOwner}
              placeholder="履约运营组"
            />
          </label>
        </div>
        <label className={label}>
          业务边界
          <Textarea
            aria-label="业务边界"
            rows={5}
            value={body}
            onValueChange={setBody}
            placeholder="例如，负责退件交接、入库与验收。款项到账由结算团队负责。"
          />
        </label>
        <label className={label}>
          常用叫法（选填）
          <Input
            aria-label="业务域别名"
            value={aliases}
            onValueChange={setAliases}
            placeholder="用逗号分隔"
          />
        </label>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {discard ? (
            <>
              <span className="mr-auto text-[13px]">放弃未保存的修改？</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => confirm(false)}
              >
                继续编辑
              </Button>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                onClick={p.onClose}
              >
                放弃修改
              </Button>
            </>
          ) : (
            <>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={!!busy}
                onClick={close}
              >
                取消
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={
                  !dirty ||
                  !!busy ||
                  ![body, owner, title].every((s) => s.trim())
                }
              >
                {busy ? "保存中…" : draft ? "保存草稿" : "提交修订"}
              </Button>
            </>
          )}
        </div>
      </form>
    </Q.Modal>
  );
}

function CollapsibleSection(p: {
  title: string;
  subtitle: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-lg border border-border bg-[#FAFBFD]">
      <button
        type="button"
        aria-expanded={p.open}
        onClick={p.onToggle}
        className="flex w-full cursor-pointer items-center gap-2 px-3 py-2.5 text-left text-[13px] font-medium text-[#21334B] hover:bg-[#F2F6FC]"
      >
        {p.open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        <span className="text-[#4A6282]" aria-hidden>
          {p.icon}
        </span>
        <span>{p.title}</span>
        {p.count > 0 && (
          <Badge variant="accent" className="ml-0.5 px-1.5 py-0 text-[11px]">
            {p.count}
          </Badge>
        )}
        <span className="ml-auto truncate text-xs font-normal text-muted-foreground">
          {p.subtitle}
        </span>
      </button>
      {p.open && (
        <div className="space-y-3 border-t border-border bg-white p-3">
          {p.children}
        </div>
      )}
    </div>
  );
}

export function ScenarioEditor(
  p: EditorProps & {
    domains: T.BusinessDomain[];
    workspaceId?: string;
    initial?: T.ScenarioReport;
    domain?: string;
    compile?: boolean;
    onDocuments: () => void;
  },
) {
  const { initial, config, kbId, domains, workspaceId } = p;
  const context = { config, kbId };
  const [pages, , loading, failure] = Q.useLoad(
    context,
    [],
    async () =>
      (await listPages(config, kbId)).filter(
        (pg) => !isDomainPage(pg) && pg.path !== initial?.path,
      ),
    "暂时无法读取可关联的文档",
  );
  const [sources, , , sourceError] = Q.useLoad(
    context,
    [],
    () => listSources(config, kbId),
    "暂时无法加载原始资料",
  );
  const [workspaceKbs] = Q.useLoad(
    context,
    [] as T.KnowledgeBase[],
    () => (workspaceId ? listKbs(config, workspaceId) : Promise.resolve([])),
    "暂时无法读取工作区知识库",
    workspaceId ?? "",
  );
  const [crossKbPages, setCrossKbPages] = useState<
    Record<string, T.OkfPageSummary[]>
  >({});
  const requestedKbs = useRef(new Set<string>());

  const ensureKbPages = (targetKbId?: string) => {
    const id = targetKbId?.trim();
    if (!id || id === kbId || requestedKbs.current.has(id)) return;
    requestedKbs.current.add(id);
    void listPages(config, id)
      .then((list) =>
        setCrossKbPages((prev) => ({
          ...prev,
          [id]: list.filter((pg) => !isDomainPage(pg)),
        })),
      )
      .catch(() =>
        setCrossKbPages((prev) => ({ ...prev, [id]: prev[id] ?? [] })),
      );
  };

  const initialDomain =
    domains.find((d) => d.path === (initial?.domainPath ?? p.domain)) ??
    domains[0];
  const [form, set] = useState(() => ({
    title: initial?.title ?? "",
    owner: initial?.owner ?? initialDomain?.owner ?? "",
    domain: initial?.domainPath ?? initialDomain?.path ?? "",
    aliases: initial?.aliases.join("，") ?? "",
    questions: initial?.questions.join("\n") ?? "",
    body: p.body,
    steps:
      initial?.steps.map(toStepInput) ??
      ([{ action: "", page: "" }] as T.ScenarioStepInput[]),
    chains: (initial?.chains ?? []).map(toChainDraft),
    controls: (initial?.controls ?? []).map(toControlDraft),
    claimBindings: (initial?.claimBindings ?? []).map(toClaimDraft),
    sharedDependencies: (initial?.sharedDependencies ?? []).map(toSharedDraft),
    repoBaselines: (initial?.repoBaselines ?? []).map((b) => ({ ...b })),
    query: initial?.research?.query ?? "",
    environment: initial?.research?.environment ?? "",
    symbols: initial?.research?.symbols.join("，") ?? "",
    autoUpdate: initial?.research?.autoUpdate ?? false,
  }));

  useEffect(() => {
    const kbIdsToLoad = new Set<string>();
    for (const s of form.steps) if (s.refKbId) kbIdsToLoad.add(s.refKbId);
    for (const c of form.chains)
      for (const s of c.steps) if (s.refKbId) kbIdsToLoad.add(s.refKbId);
    for (const d of form.sharedDependencies)
      if (d.kbId) kbIdsToLoad.add(d.kbId);
    for (const id of kbIdsToLoad) {
      if (id !== kbId && !requestedKbs.current.has(id)) {
        requestedKbs.current.add(id);
        void listPages(config, id)
          .then((list) =>
            setCrossKbPages((prev) => ({
              ...prev,
              [id]: list.filter((pg) => !isDomainPage(pg)),
            })),
          )
          .catch(() =>
            setCrossKbPages((prev) => ({ ...prev, [id]: prev[id] ?? [] })),
          );
      }
    }
  }, [config, kbId, form.steps, form.chains, form.sharedDependencies]);

  const [research, showResearch] = useState(!!p.compile || !!initial?.research);
  const [sections, setSections] = useState(() => ({
    chains: (initial?.chains?.length ?? 0) > 0,
    controls: (initial?.controls?.length ?? 0) > 0,
    claims: (initial?.claimBindings?.length ?? 0) > 0,
    shared: (initial?.sharedDependencies?.length ?? 0) > 0,
  }));
  const [compileMode, setCompileMode] = useState<T.ScenarioCompileMode>("auto");
  const [escalateGaps, setEscalateGaps] = useState(false);
  const [includeCrossKbIds, setIncludeCrossKbIds] = useState<string[]>([]);
  const [sourceIds, pickSources] = useState<string[]>([]);
  const [plan, setPlan] = useState<T.ScenarioCompilation>();
  const [selectedPages, pickPages] = useState<string[]>([]);
  const [pinned, setPinned] = useState<Record<string, string>>();
  const [dirty, mark] = useState(false);
  const [discard, confirm] = useState(false);
  const [error, report] = useState("");
  const [busy, run] = Q.useBusy(report);
  useUnsavedChanges(dirty ? "业务场景" : null);

  const change = (v: Partial<typeof form>) => {
    set((s) => ({ ...s, ...v }));
    if (v.steps || v.title !== undefined || v.aliases !== undefined)
      setPlan(undefined);
    mark(true);
    confirm(false);
    report("");
  };

  const {
    steps,
    chains,
    controls,
    claimBindings,
    sharedDependencies,
    repoBaselines,
  } = form;
  const revise = !!initial && initial.state !== "draft";
  const choices = new Set(pages.map((pg) => pg.path));
  const otherKbs = workspaceKbs.filter((item) => item.id !== kbId);
  const kbNameMap = new Map(workspaceKbs.map((item) => [item.id, item.name]));
  const chainOptions: Array<readonly [string, string]> = [
    ["", "不绑定特定链路"],
    ...chains
      .filter((c) => c.id.trim())
      .map(
        (c) =>
          [c.id.trim(), c.name.trim() ? `${c.name} (${c.id})` : c.id] as const,
      ),
  ];

  const pagesForKb = (targetKbId?: string) => {
    const id = targetKbId?.trim();
    if (!id || id === kbId) return pages;
    return crossKbPages[id] ?? [];
  };

  const stepPageValid = (step: T.ScenarioStepInput) => {
    const pagePath = step.page.trim();
    if (!pagePath) return false;
    const targetKbId = opt(step.refKbId);
    if (!targetKbId || targetKbId === kbId) return choices.has(pagePath);
    const loadedCross = crossKbPages[targetKbId];
    return loadedCross ? loadedCross.some((pg) => pg.path === pagePath) : true;
  };

  const move = (i: number, delta: number) => {
    const order = steps.slice();
    order.splice(i + delta, 0, ...order.splice(i, 1));
    change({ steps: order });
  };

  const { domain, title, owner, body } = form;
  const query = form.query.trim() || title.trim();
  const compiler = {
    query,
    environment: form.environment.trim() || undefined,
    autoUpdate: form.autoUpdate,
    symbols: words(form.symbols),
  };
  const available = domains.some(
    (d) => d.path === domain && d.state !== "historical",
  );

  const investigate = () =>
    void run(
      "compile",
      async () => {
        report("");
        const preview = await compileScenario(config, kbId, {
          ...compiler,
          title,
          domain,
          owner,
          scenario: initial?.path,
          pages: steps.flatMap((s) =>
            !s.refKbId && s.page && choices.has(s.page) ? [s.page] : [],
          ),
          sourceIds,
          aliases: words(form.aliases),
          mode: compileMode,
          escalateGaps: escalateGaps || undefined,
          includeCrossKbIds: includeCrossKbIds.length
            ? includeCrossKbIds
            : undefined,
          repoBaselines: repoBaselines.length ? repoBaselines : undefined,
        });
        pickPages(preview.candidates.map((c) => c.page));
        setPlan(preview);
      },
      "无法编纂，请检查来源或业务词",
    );

  const adopt = () => {
    const draft = plan?.draft;
    if (!draft) return;
    const next = steps.filter((st) => selectedPages.includes(st.page));
    const selected = new Set(next.map((step) => step.page));
    const additions = draft.steps.filter(
      (st) => !selected.has(st.page) && selectedPages.includes(st.page),
    );
    const combined = [...next, ...additions];
    const adoptedChains = draft.chains?.length
      ? draft.chains.map(toChainDraft)
      : chains;
    const adoptedControls = draft.controls?.length
      ? draft.controls.map(toControlDraft)
      : plan?.detectedControls?.length && !controls.length
        ? plan.detectedControls.map(toControlDraft)
        : controls;
    const adoptedClaims = draft.claimBindings?.length
      ? draft.claimBindings.map(toClaimDraft)
      : claimBindings;
    const adoptedShared = draft.sharedDependencies?.length
      ? draft.sharedDependencies.map(toSharedDraft)
      : sharedDependencies;
    const adoptedBaselines = draft.repoBaselines?.length
      ? draft.repoBaselines.map((b) => ({ ...b }))
      : plan?.repoBaselines?.length
        ? plan.repoBaselines.map((b) => ({ ...b }))
        : repoBaselines;

    setPinned(draft.expectedDependencies);
    showResearch(false);
    setSections((prev) => ({
      chains: prev.chains || adoptedChains.length > 0,
      controls: prev.controls || adoptedControls.length > 0,
      claims: prev.claims || adoptedClaims.length > 0,
      shared: prev.shared || adoptedShared.length > 0,
    }));
    change({
      body: form.body.trim() ? form.body : draft.body,
      steps: combined.length ? combined : steps,
      chains: adoptedChains,
      controls: adoptedControls,
      claimBindings: adoptedClaims,
      sharedDependencies: adoptedShared,
      repoBaselines: adoptedBaselines,
      questions: [
        ...new Set([...names(form.questions), ...draft.questions]),
      ].join("\n"),
    });
    setPlan(undefined);
  };

  const chainsValid = chains.every(
    (c) =>
      c.id.trim() &&
      c.name.trim() &&
      c.entry.trim() &&
      c.steps.every((s) => s.action.trim() && stepPageValid(s)) &&
      c.branches.every((b) => b.condition.trim() && b.targetChainId.trim()),
  );
  const controlsValid = controls.every(
    (c) => c.id.trim() && c.key.trim() && c.condition.trim(),
  );
  const claimsValid = claimBindings.every(
    (c) =>
      c.id.trim() &&
      c.statement.trim() &&
      c.statement.trim().length <= 300 &&
      c.resource.trim(),
  );
  const sharedValid = sharedDependencies.every(
    (d) => d.id.trim() && d.page.trim() && d.role.trim(),
  );

  const valid =
    [form.title, form.owner, form.domain, form.body].every((v) => v.trim()) &&
    available &&
    steps.length > 0 &&
    steps.every((s) => s.action.trim() && stepPageValid(s)) &&
    chainsValid &&
    controlsValid &&
    claimsValid &&
    sharedValid;

  const fields = [
    ["owner", "负责人或团队", "例如 履约运营组"],
    ["title", "场景名称", "例如 跨店退货验收"],
    ["aliases", "常用叫法（选填）", "用逗号分隔，例如 异店退件，门店代收"],
  ] as const;

  const renderStepRow = (
    s: T.ScenarioStepInput,
    i: number,
    total: number,
    update: (v: Partial<T.ScenarioStepInput>) => void,
    onMove: (delta: number) => void,
    onRemove: () => void,
    allowRemoveLast: boolean,
    prefix: string,
  ) => {
    const targetKbId = opt(s.refKbId) ?? "";
    const kbPageList = pagesForKb(targetKbId);
    const kbPageSet = new Set(kbPageList.map((pg) => pg.path));
    const kbTitles = new Set(kbPageList.map((pg) => pg.title));
    const selectedTarget = kbPageList.find((pg) => pg.path === s.page);
    return (
      <div
        key={`${prefix}-${i}`}
        className="grid min-w-0 grid-cols-[20px_minmax(0,1fr)_minmax(0,1.15fr)_auto] items-center gap-2 max-[620px]:grid-cols-[20px_minmax(0,1fr)_auto] max-[620px]:border-b max-[620px]:border-border max-[620px]:pb-2"
      >
        <span className="text-center text-[13px] tabular-nums text-muted-foreground">
          {i + 1}
        </span>
        <Input
          aria-label={`${prefix}第 ${i + 1} 步核对内容`}
          value={s.action}
          placeholder="要核对什么"
          onValueChange={(action) => update({ action })}
        />
        <div className="min-w-0 max-[620px]:col-span-2 max-[620px]:col-start-2 max-[620px]:row-start-2">
          {Q.filterSelect(
            s.page,
            (page) => {
              const picked = kbPageList.find((pg) => pg.path === page);
              update({
                page,
                refKind: inferRefKind(picked) ?? s.refKind,
              });
            },
            [
              ["", "选择文档 / 场景 / 共享能力"],
              ...(s.page && !kbPageSet.has(s.page)
                ? [
                    [
                      s.page,
                      targetKbId && !crossKbPages[targetKbId]
                        ? `${s.page}（加载中…）`
                        : `${s.page}（文档已移除或未找到）`,
                    ] as const,
                  ]
                : []),
              ...kbPageList.map(
                (pg) =>
                  [
                    pg.path,
                    pageOptionLabel(pg, kbTitles.size === kbPageList.length),
                  ] as const,
              ),
            ],
            `${prefix}第 ${i + 1} 步关联目标`,
            "h-8 w-full bg-white",
          )}
        </div>
        <div className="flex gap-0.5">
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            disabled={!i}
            aria-label={`上移第 ${i + 1} 步`}
            onClick={() => onMove(-1)}
          >
            <ArrowUp size={14} />
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            disabled={i === total - 1}
            aria-label={`下移第 ${i + 1} 步`}
            onClick={() => onMove(1)}
          >
            <ArrowDown size={14} />
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            disabled={!allowRemoveLast && total === 1}
            aria-label={`移除第 ${i + 1} 步`}
            onClick={onRemove}
          >
            <Trash2 size={14} />
          </Button>
        </div>
        <details className="col-span-full col-start-2 text-xs text-muted-foreground">
          <summary className="cursor-pointer py-1">
            {s.kind ? kindLabel[s.kind] : "依赖类型与条件"}
            {s.refKind && s.refKind !== "page"
              ? ` · ${stepRefKindLabel[s.refKind]}`
              : selectedTarget?.scenario != null
                ? " · 业务场景"
                : selectedTarget?.tags.includes(SHARED_CAPABILITY_TAG)
                  ? " · 共享能力"
                  : ""}
            {s.direction ? ` · ${stepDirectionLabel[s.direction]}` : ""}
            {targetKbId && targetKbId !== kbId
              ? ` · 跨库:${kbNameMap.get(targetKbId) ?? targetKbId}`
              : ""}
            {s.chainId ? ` · 链路:${s.chainId}` : ""}
            {s.symbol ? ` · ${s.symbol}` : ""}
            {s.when ? ` · ${s.when}` : ""}
          </summary>
          <div className="grid min-w-0 gap-2 py-1 sm:grid-cols-3">
            {Q.filterSelect(
              s.kind ?? "rule",
              (kind) => update({ kind }),
              DEPENDENCY_KINDS.map((k) => [k, kindLabel[k]] as const),
              `${prefix}第 ${i + 1} 步依赖类型`,
              "h-8 w-full bg-white",
            )}
            <Input
              aria-label={`${prefix}第 ${i + 1} 步标识`}
              value={s.symbol ?? ""}
              onValueChange={(symbol) =>
                update({ symbol: symbol || undefined })
              }
              placeholder="事件、接口或配置标识"
            />
            <Input
              aria-label={`${prefix}第 ${i + 1} 步适用条件`}
              value={s.when ?? ""}
              onValueChange={(when) => update({ when: when || undefined })}
              placeholder="适用条件或例外"
            />
            {Q.filterSelect(
              s.refKind ?? "page",
              (refKind) => update({ refKind }),
              STEP_REF_KINDS.map((k) => [k, stepRefKindLabel[k]] as const),
              `${prefix}第 ${i + 1} 步引用类型`,
              "h-8 w-full bg-white",
            )}
            {Q.filterSelect(
              s.direction ?? "",
              (direction) =>
                update({
                  direction: direction
                    ? (direction as T.StepDirection)
                    : undefined,
                }),
              [
                ["", "交互方向（选填）"],
                ...STEP_DIRECTIONS.map(
                  (d) => [d, stepDirectionLabel[d]] as const,
                ),
              ],
              `${prefix}第 ${i + 1} 步交互方向`,
              "h-8 w-full bg-white",
            )}
            {otherKbs.length > 0 ? (
              Q.filterSelect(
                targetKbId,
                (nextKbId) => {
                  if (nextKbId) ensureKbPages(nextKbId);
                  update({
                    refKbId: nextKbId || undefined,
                    page: "",
                  });
                },
                [
                  ["", "当前知识库"],
                  ...otherKbs.map((item) => [item.id, item.name] as const),
                ],
                `${prefix}第 ${i + 1} 步目标知识库`,
                "h-8 w-full bg-white",
              )
            ) : (
              <Input
                aria-label={`${prefix}第 ${i + 1} 步跨库 ID`}
                value={s.refKbId ?? ""}
                onValueChange={(refKbId) => {
                  if (refKbId.trim()) ensureKbPages(refKbId.trim());
                  update({ refKbId: refKbId || undefined });
                }}
                placeholder="跨库 KB ID（选填）"
              />
            )}
            {prefix === "步骤" && chains.length > 0 && (
              <div className="sm:col-span-3">
                {Q.filterSelect(
                  s.chainId ?? "",
                  (chainId) => update({ chainId: chainId || undefined }),
                  chainOptions,
                  `第 ${i + 1} 步所属链路`,
                  "h-8 w-full bg-white",
                )}
              </div>
            )}
          </div>
        </details>
      </div>
    );
  };

  return (
    <Q.Modal
      open
      title={initial ? "编辑业务场景" : "新建业务场景"}
      desc={
        revise
          ? "提交后由维护者在「修订提案」核对差异，批准前保留原版本。"
          : "用本库或工作区内的文档、共享能力与关联场景说明业务流程。保存草稿后，可核对并发布。"
      }
      cls="max-w-[840px]"
      closeLabel="关闭场景编辑"
      busy={!!busy}
      onClose={() => (dirty ? confirm(true) : p.onClose())}
    >
      {loading ? (
        <PageLoading />
      ) : (
        failure ||
        (!pages.length && !otherKbs.length ? (
          <PageState
            title="先准备一篇 OKF 文档"
            description="场景中的每一步都要有一篇可核对的文档、场景或共享能力。"
          >
            <Button onClick={p.onDocuments} size="sm">
              打开 OKF 文档
            </Button>
          </PageState>
        ) : (
          <form
            className="flex min-w-0 flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!valid || discard || busy) return;
              void run(
                "save",
                async () => {
                  const cleanSteps = steps.map((s) => sanitizeStep(s, kbId));
                  const cleanChains: T.ScenarioChain[] | undefined =
                    chains.length
                      ? chains.map((c) => ({
                          id: c.id.trim(),
                          name: c.name.trim(),
                          entry: c.entry.trim(),
                          kind: c.kind,
                          ...(opt(c.condition)
                            ? { condition: opt(c.condition) }
                            : {}),
                          ...(c.controlIds.length
                            ? { controlIds: c.controlIds }
                            : {}),
                          steps: c.steps.map((s) => sanitizeStep(s, kbId)),
                          ...(c.branches.length
                            ? {
                                branches: c.branches.map((b) => ({
                                  condition: b.condition.trim(),
                                  targetChainId: b.targetChainId.trim(),
                                  ...(opt(b.rationale)
                                    ? { rationale: opt(b.rationale) }
                                    : {}),
                                })),
                              }
                            : {}),
                        }))
                      : undefined;
                  const cleanControls: T.ScenarioRuntimeControl[] | undefined =
                    controls.length
                      ? controls.map((c) => ({
                          id: c.id.trim(),
                          kind: c.kind,
                          key: c.key.trim(),
                          environments: words(c.environmentsText),
                          condition: c.condition.trim(),
                          ...(opt(c.resource)
                            ? { resource: opt(c.resource) }
                            : {}),
                          ...(opt(c.defaultValue)
                            ? { defaultValue: opt(c.defaultValue) }
                            : {}),
                        }))
                      : undefined;
                  const cleanClaims: T.ScenarioClaimBinding[] | undefined =
                    claimBindings.length
                      ? claimBindings.map((b) => ({
                          id: b.id.trim(),
                          statement: b.statement.trim().slice(0, 300),
                          ...(opt(b.chainId)
                            ? { chainId: opt(b.chainId) }
                            : {}),
                          ...(b.controlIds.length
                            ? { controlIds: b.controlIds }
                            : {}),
                          resource: b.resource.trim(),
                          ...(opt(b.revision)
                            ? { revision: opt(b.revision) }
                            : {}),
                          ...(opt(b.version)
                            ? { version: opt(b.version) }
                            : {}),
                          ...(opt(b.environment)
                            ? { environment: opt(b.environment) }
                            : {}),
                        }))
                      : undefined;
                  const cleanShared: T.ScenarioSharedRef[] | undefined =
                    sharedDependencies.length
                      ? sharedDependencies.map((d) => ({
                          id: d.id.trim(),
                          kind: d.kind,
                          ...(opt(d.kbId) && opt(d.kbId) !== kbId
                            ? { kbId: opt(d.kbId) }
                            : {}),
                          page: d.page.trim(),
                          ...(opt(d.version)
                            ? { version: opt(d.version) }
                            : {}),
                          role: d.role.trim(),
                          ...(opt(d.chainId)
                            ? { chainId: opt(d.chainId) }
                            : {}),
                        }))
                      : undefined;
                  const cleanBaselines: T.ScenarioRepoBaseline[] | undefined =
                    repoBaselines.length
                      ? repoBaselines.filter(
                          (b) => b.repository.trim() && b.commitSha.trim(),
                        )
                      : undefined;

                  const result = await saveScenario(config, kbId, {
                    title,
                    domain,
                    owner,
                    body,
                    steps: cleanSteps,
                    chains: cleanChains,
                    controls: cleanControls,
                    claimBindings: cleanClaims,
                    sharedDependencies: cleanShared,
                    repoBaselines: cleanBaselines,
                    research:
                      research ||
                      pinned ||
                      form.autoUpdate ||
                      form.query ||
                      form.environment ||
                      form.symbols
                        ? compiler
                        : undefined,
                    expectedDependencies: pinned,
                    aliases: words(form.aliases),
                    questions: names(form.questions),
                    ...(initial
                      ? {
                          path: initial.path,
                          expectedVersionHash: initial.versionHash,
                        }
                      : {}),
                  });
                  mark(false);
                  p.onSaved(
                    "proposal" in result
                      ? result.proposal.path
                      : result.page.path,
                    "proposal" in result,
                  );
                },
                "场景保存失败，输入内容已保留",
              );
            }}
          >
            <div className="grid grid-cols-2 gap-3 max-[560px]:grid-cols-1">
              <div className={label}>
                业务域
                {Q.filterSelect(
                  domain,
                  (domain) => {
                    const old = domains.find((d) => d.path === form.domain);
                    change({
                      domain,
                      ...(!form.owner || form.owner === old?.owner
                        ? {
                            owner:
                              domains.find((d) => d.path === domain)?.owner ??
                              "",
                          }
                        : {}),
                    });
                    setPlan(undefined);
                  },
                  domains.map(
                    (d) =>
                      [
                        d.path,
                        d.title + (d.state === "draft" ? " · 草稿" : ""),
                      ] as const,
                  ),
                  "所属业务域",
                  "h-8 w-full bg-white",
                )}
              </div>
              {fields.map(([key, name, placeholder]) => (
                <label key={key} className={label}>
                  {name}
                  <Input
                    aria-label={name}
                    value={form[key]}
                    placeholder={placeholder}
                    onValueChange={(v) => change({ [key]: v })}
                  />
                </label>
              ))}
            </div>
            <div className="border-y border-border py-3">
              <button
                type="button"
                className="flex w-full cursor-pointer items-center gap-1.5 text-left text-[13px] font-medium text-primary"
                aria-expanded={research}
                onClick={() => showResearch(!research)}
              >
                {research ? <ArrowUp size={14} /> : <Plus size={14} />}
                从资料编纂
                <span className="ml-1 text-xs font-normal text-muted-foreground">
                  {research
                    ? "收起检索条件"
                    : "按业务词、代码标识与多仓源码自动发现链路与依赖"}
                </span>
              </button>
              {research && (
                <div className="mt-3 flex min-w-0 flex-col gap-3">
                  <label className={label}>
                    业务任务
                    <Input
                      aria-label="业务任务"
                      placeholder={form.title || "例如 异店退件从何时开始计时"}
                      value={form.query}
                      onValueChange={(query) => {
                        change({ query });
                        setPlan(undefined);
                      }}
                    />
                  </label>
                  <div className="grid gap-3 sm:grid-cols-3">
                    <label className={label}>
                      接口、事件或配置标识
                      <Input
                        aria-label="关联标识"
                        placeholder="例如 receiveParcel，用逗号分隔"
                        value={form.symbols}
                        onValueChange={(symbols) => {
                          change({ symbols });
                          setPlan(undefined);
                        }}
                      />
                    </label>
                    <label className={label}>
                      适用环境
                      <Input
                        aria-label="适用环境"
                        placeholder="例如 prod-east"
                        value={form.environment}
                        onValueChange={(environment) => change({ environment })}
                      />
                    </label>
                    <div className={label}>
                      编纂模式
                      {Q.filterSelect(
                        compileMode,
                        (mode) => {
                          setCompileMode(mode);
                          setPlan(undefined);
                        },
                        SCENARIO_COMPILE_MODES.map(
                          (m) => [m, compileModeLabel[m]] as const,
                        ),
                        "编纂模式",
                        "h-8 w-full bg-white",
                      )}
                    </div>
                  </div>
                  <label className="flex cursor-pointer items-center gap-2 text-[13px] text-[#394B60]">
                    <Checkbox
                      aria-label="自动提交阻塞性缺口为知识需求"
                      checked={escalateGaps}
                      onCheckedChange={(checked) => setEscalateGaps(!!checked)}
                    />
                    <span>将阻塞性知识缺口自动提交为知识需求</span>
                  </label>
                  {otherKbs.length > 0 && (
                    <details>
                      <summary className="cursor-pointer text-[13px] font-medium text-[#394B60]">
                        跨知识库联查范围
                        {includeCrossKbIds.length
                          ? ` · 已选 ${includeCrossKbIds.length} 个库`
                          : "（选填）"}
                      </summary>
                      <div className="mt-2 flex flex-wrap gap-3">
                        {otherKbs.map((item) => (
                          <label
                            key={item.id}
                            className="flex cursor-pointer items-center gap-1.5 text-xs text-[#394B60]"
                          >
                            <Checkbox
                              aria-label={`包含知识库 ${item.name}`}
                              checked={includeCrossKbIds.includes(item.id)}
                              onCheckedChange={(checked) =>
                                setIncludeCrossKbIds(
                                  checked
                                    ? [...includeCrossKbIds, item.id]
                                    : includeCrossKbIds.filter(
                                        (id) => id !== item.id,
                                      ),
                                )
                              }
                            />
                            <span>{item.name}</span>
                          </label>
                        ))}
                      </div>
                    </details>
                  )}
                  {sourceError ||
                    (!!sources.length && (
                      <details>
                        <summary className="cursor-pointer text-[13px] font-medium text-[#394B60]">
                          指定入口资料
                          {sourceIds.length
                            ? ` · 已选 ${sourceIds.length} 份`
                            : "（选填）"}
                        </summary>
                        <div className="mt-2 max-h-36 overflow-y-auto">
                          {sources
                            .filter((s) => s.status === "ready")
                            .map((s) => (
                              <label
                                key={s.id}
                                className="flex cursor-pointer items-center gap-2 py-1.5 text-[13px]"
                              >
                                <Checkbox
                                  aria-label={s.name}
                                  checked={sourceIds.includes(s.id)}
                                  onCheckedChange={(checked) => {
                                    pickSources(
                                      checked
                                        ? [...sourceIds, s.id]
                                        : sourceIds.filter((id) => id !== s.id),
                                    );
                                    setPlan(undefined);
                                  }}
                                />
                                <span className="truncate" title={s.name}>
                                  {s.name}
                                </span>
                              </label>
                            ))}
                        </div>
                      </details>
                    ))}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={
                        !!busy ||
                        !query ||
                        !title.trim() ||
                        !owner.trim() ||
                        !available
                      }
                      onClick={investigate}
                    >
                      {busy === "compile" ? "正在编纂分析…" : "预览编纂结果"}
                    </Button>
                    <span className="text-xs text-muted-foreground">
                      {title.trim() && owner.trim()
                        ? escalateGaps
                          ? "仅生成草稿预览；阻塞缺口将记录到知识需求"
                          : "只查找关联，不会写入文档"
                        : "请先填写场景名称和负责人"}
                    </span>
                  </div>
                  {plan && (
                    <div className="space-y-3 rounded-lg border border-[#D6E1F2] bg-[#F6F9FE] p-3 text-[13px]">
                      <div
                        className="flex flex-wrap items-center justify-between gap-2"
                        aria-live="polite"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <strong className="font-medium">
                            匹配到 {plan.candidates.length} 篇文档
                            {plan.relations.length > 0
                              ? ` · ${plan.relations.length} 条关联`
                              : ""}
                          </strong>
                          {plan.synthesisMode && (
                            <Badge
                              variant={
                                plan.synthesisMode === "claude-agent-sdk"
                                  ? "accent"
                                  : "secondary"
                              }
                            >
                              {plan.synthesisMode === "claude-agent-sdk"
                                ? "LLM 综合"
                                : "离线结构化"}
                            </Badge>
                          )}
                          {!!plan.escalatedRequestIds?.length && (
                            <Badge variant="warning">
                              已升级 {plan.escalatedRequestIds.length}{" "}
                              条知识需求
                            </Badge>
                          )}
                        </div>
                        {plan.draft && (
                          <span className="text-xs text-[#52667D]">
                            已选 {selectedPages.length} 篇
                          </span>
                        )}
                      </div>
                      {((plan.callChains?.length ?? 0) > 0 ||
                        (plan.reverseCallers?.length ?? 0) > 0 ||
                        (plan.mqConsumers?.length ?? 0) > 0 ||
                        (plan.registrations?.length ?? 0) > 0 ||
                        (plan.compensations?.length ?? 0) > 0 ||
                        (plan.detectedControls?.length ?? 0) > 0) && (
                        <div className="space-y-2 rounded-md border border-[#DCE6F5] bg-white p-2.5 text-xs">
                          <div className="flex flex-wrap gap-1.5">
                            {!!plan.callChains?.length && (
                              <Badge variant="outline">
                                正向调用链 {plan.callChains.length}
                              </Badge>
                            )}
                            {!!plan.reverseCallers?.length && (
                              <Badge variant="outline">
                                反向调用方 {plan.reverseCallers.length}
                              </Badge>
                            )}
                            {!!plan.mqConsumers?.length && (
                              <Badge variant="outline">
                                MQ 消费/生产 {plan.mqConsumers.length}
                              </Badge>
                            )}
                            {!!plan.registrations?.length && (
                              <Badge variant="outline">
                                入口注册 {plan.registrations.length}
                              </Badge>
                            )}
                            {!!plan.compensations?.length && (
                              <Badge variant="outline">
                                补偿机制 {plan.compensations.length}
                              </Badge>
                            )}
                            {!!plan.detectedControls?.length && (
                              <Badge variant="outline">
                                运行时开关 {plan.detectedControls.length}
                              </Badge>
                            )}
                          </div>
                          {!!plan.callChains?.length && (
                            <details>
                              <summary className="cursor-pointer font-medium text-[#1C3453]">
                                正向调用链（{plan.callChains.length}）
                              </summary>
                              <ul className="mt-1 space-y-1 pl-3 font-mono text-[11px] text-[#394B60]">
                                {plan.callChains.map((item, idx) => (
                                  <li key={idx} className="wrap-anywhere">
                                    {item.from} → {item.to} ({item.symbol} ·{" "}
                                    {item.kind})
                                    {item.resource
                                      ? ` @ ${item.resource}${item.line ? `:${item.line}` : ""}`
                                      : ""}
                                  </li>
                                ))}
                              </ul>
                            </details>
                          )}
                          {!!plan.reverseCallers?.length && (
                            <details>
                              <summary className="cursor-pointer font-medium text-[#1C3453]">
                                反向调用方（{plan.reverseCallers.length}）
                              </summary>
                              <ul className="mt-1 space-y-1 pl-3 font-mono text-[11px] text-[#394B60]">
                                {plan.reverseCallers.map((item, idx) => (
                                  <li key={idx} className="wrap-anywhere">
                                    {item.caller} → {item.target}
                                    {item.resource
                                      ? ` @ ${item.resource}${item.line ? `:${item.line}` : ""}`
                                      : ""}
                                  </li>
                                ))}
                              </ul>
                            </details>
                          )}
                          {!!plan.mqConsumers?.length && (
                            <details>
                              <summary className="cursor-pointer font-medium text-[#1C3453]">
                                MQ 生产与消费（{plan.mqConsumers.length}）
                              </summary>
                              <ul className="mt-1 space-y-1 pl-3 font-mono text-[11px] text-[#394B60]">
                                {plan.mqConsumers.map((item, idx) => (
                                  <li key={idx} className="wrap-anywhere">
                                    [
                                    {item.role === "publisher"
                                      ? "发布"
                                      : "消费"}
                                    ] {item.topic} · {item.handler}
                                    {item.resource
                                      ? ` @ ${item.resource}${item.line ? `:${item.line}` : ""}`
                                      : ""}
                                  </li>
                                ))}
                              </ul>
                            </details>
                          )}
                          {!!plan.registrations?.length && (
                            <details>
                              <summary className="cursor-pointer font-medium text-[#1C3453]">
                                入口注册（{plan.registrations.length}）
                              </summary>
                              <ul className="mt-1 space-y-1 pl-3 font-mono text-[11px] text-[#394B60]">
                                {plan.registrations.map((item, idx) => (
                                  <li key={idx} className="wrap-anywhere">
                                    [{registrationKindLabel[item.kind]}]{" "}
                                    {item.target}
                                    {item.resource
                                      ? ` @ ${item.resource}${item.line ? `:${item.line}` : ""}`
                                      : ""}
                                  </li>
                                ))}
                              </ul>
                            </details>
                          )}
                          {!!plan.compensations?.length && (
                            <details>
                              <summary className="cursor-pointer font-medium text-[#1C3453]">
                                补偿与重试（{plan.compensations.length}）
                              </summary>
                              <ul className="mt-1 space-y-1 pl-3 font-mono text-[11px] text-[#394B60]">
                                {plan.compensations.map((item, idx) => (
                                  <li key={idx} className="wrap-anywhere">
                                    [{compensationKindLabel[item.kind]}]{" "}
                                    {item.symbol}
                                    {item.resource
                                      ? ` @ ${item.resource}${item.line ? `:${item.line}` : ""}`
                                      : ""}
                                  </li>
                                ))}
                              </ul>
                            </details>
                          )}
                          {!!plan.detectedControls?.length && (
                            <details>
                              <summary className="cursor-pointer font-medium text-[#1C3453]">
                                识别到的运行时开关（
                                {plan.detectedControls.length}）
                              </summary>
                              <ul className="mt-1 space-y-1 pl-3 text-[11px] text-[#394B60]">
                                {plan.detectedControls.map((ctrl) => (
                                  <li key={ctrl.id} className="wrap-anywhere">
                                    <span className="font-medium">
                                      [{controlKindLabel[ctrl.kind]}]
                                    </span>{" "}
                                    <code>{ctrl.key}</code>
                                    {ctrl.environments.length
                                      ? ` (${ctrl.environments.join(", ")})`
                                      : ""}{" "}
                                    — {ctrl.condition}
                                  </li>
                                ))}
                              </ul>
                            </details>
                          )}
                        </div>
                      )}
                      {!!plan.repoBaselines?.length && (
                        <div className="rounded-md border border-[#DCE6F5] bg-white p-2.5 text-xs">
                          <div className="mb-1 font-medium text-[#1C3453]">
                            锁定代码仓库基线（{plan.repoBaselines.length}）
                          </div>
                          <div className="space-y-1 font-mono text-[11px] text-[#455A74]">
                            {plan.repoBaselines.map((b, idx) => (
                              <div key={idx} className="wrap-anywhere">
                                {b.repository}
                                {b.branch ? ` @ ${b.branch}` : ""} ·{" "}
                                {b.commitSha.slice(0, 10)}
                                {b.environment ? ` · ${b.environment}` : ""}
                                {b.configUnit ? ` · ${b.configUnit}` : ""}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                      {!!plan.escalationCandidates?.length && (
                        <div className="rounded-md border border-amber-200 bg-amber-50/70 p-2.5 text-xs text-amber-950">
                          <div className="mb-1 font-medium">
                            待澄清缺口（{plan.escalationCandidates.length}）
                          </div>
                          <ul className="space-y-1">
                            {plan.escalationCandidates.map((cand, idx) => (
                              <li key={idx} className="wrap-anywhere">
                                <Badge
                                  variant={
                                    cand.blocking ? "destructive" : "warning"
                                  }
                                  className="mr-1.5 px-1.5 py-0 text-[10px]"
                                >
                                  {cand.blocking ? "阻塞" : "建议"}
                                </Badge>
                                <span className="font-mono text-[11px]">
                                  {cand.kind}
                                </span>
                                ：{cand.question}
                                {cand.evidenceRef
                                  ? ` (${cand.evidenceRef})`
                                  : ""}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {plan.candidates.map((c) => (
                        <div
                          key={c.page}
                          className="flex gap-2 border-t border-[#E0E7F0] pt-2"
                        >
                          {plan.draft && (
                            <Checkbox
                              className="mt-0.5"
                              aria-label={`采用${c.title}`}
                              checked={selectedPages.includes(c.page)}
                              onCheckedChange={(checked) =>
                                pickPages(
                                  checked
                                    ? [...selectedPages, c.page]
                                    : selectedPages.filter((p) => p !== c.page),
                                )
                              }
                            />
                          )}
                          <details className="min-w-0 flex-1">
                            <summary className="cursor-pointer wrap-anywhere">
                              <span className="font-medium text-[#1C3453]">
                                {c.title}
                              </span>
                              <span className="mt-1 block pl-3 text-xs text-[#52667D]">
                                {evidenceOrigin(c.resource)} ·{" "}
                                {matchLabel[c.match]} · {kindLabel[c.kind]}
                              </span>
                            </summary>
                            <div className="mt-1 pl-3 text-xs leading-6 wrap-anywhere text-[#52667D]">
                              <p>
                                {c.resource ?? c.page} · 第 {c.line} 行 · 版本{" "}
                                {(
                                  c.revision ??
                                  c.sourceVersion ??
                                  c.version
                                ).slice(0, 12)}
                              </p>
                              {plan.relations
                                .filter((r) => r.to === c.page)
                                .map((r) => (
                                  <div key={r.from + r.via}>
                                    {
                                      pages.find((p) => p.path === r.from)
                                        ?.title
                                    }{" "}
                                    ·{" "}
                                    {r.via === "markdown" ? "文档链接" : r.via}
                                  </div>
                                ))}
                              <p className="text-[#263B54]">
                                {displayExcerpt(c.excerpt)}
                              </p>
                            </div>
                          </details>
                        </div>
                      ))}
                      {[...plan.warnings, ...plan.unresolved].map((text) => (
                        <p key={text} className="text-xs text-[#615135]">
                          {text}
                        </p>
                      ))}
                      {plan.draft && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={!selectedPages.length}
                          onClick={adopt}
                        >
                          采用并核对步骤与结构
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
            <label className={label}>
              适用范围与规则
              <Textarea
                aria-label="适用范围与规则"
                rows={3}
                value={form.body}
                placeholder="写清触发条件、适用边界和例外。支持 Markdown。"
                onValueChange={(body) => change({ body })}
              />
            </label>
            <fieldset className="flex min-w-0 flex-col gap-2">
              <legend className="mb-1 text-[13px] font-medium text-[#394B60]">
                核验顺序（支持文档、子场景与共享能力）
              </legend>
              {steps.map((s, i) =>
                renderStepRow(
                  s,
                  i,
                  steps.length,
                  (v) =>
                    change({
                      steps: steps.map((x, j) =>
                        j === i ? { ...x, ...v } : x,
                      ),
                    }),
                  (delta) => move(i, delta),
                  () => change({ steps: steps.filter((_, j) => j !== i) }),
                  false,
                  "步骤",
                ),
              )}
              <Button
                type="button"
                variant="outline"
                className="self-start"
                size="sm"
                onClick={() =>
                  change({ steps: [...steps, { action: "", page: "" }] })
                }
              >
                <Plus size={14} />
                添加步骤
              </Button>
            </fieldset>

            <div className="space-y-2.5">
              <CollapsibleSection
                title="链路与分支"
                subtitle="多入口同步/异步/补偿链路与分支跳转"
                count={chains.length}
                open={sections.chains}
                onToggle={() =>
                  setSections((s) => ({ ...s, chains: !s.chains }))
                }
                icon={<GitBranch size={14} />}
              >
                {chains.map((chain, ci) => {
                  const updateChain = (patch: Partial<ChainDraft>) =>
                    change({
                      chains: chains.map((item, idx) =>
                        idx === ci ? { ...item, ...patch } : item,
                      ),
                    });
                  const moveChainStep = (si: number, delta: number) => {
                    const order = chain.steps.slice();
                    order.splice(si + delta, 0, ...order.splice(si, 1));
                    updateChain({ steps: order });
                  };
                  return (
                    <div
                      key={ci}
                      className="space-y-3 rounded-lg border border-border bg-[#FAFBFC] p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#1E324B]">
                          链路 #{ci + 1}
                          {chain.name ? ` · ${chain.name}` : ""}
                        </span>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          onClick={() =>
                            change({
                              chains: chains.filter((_, idx) => idx !== ci),
                            })
                          }
                        >
                          <Trash2 size={13} />
                          移除链路
                        </Button>
                      </div>
                      <div className="grid gap-2.5 sm:grid-cols-2">
                        <label className={label}>
                          链路 ID
                          <Input
                            aria-label={`链路 ${ci + 1} ID`}
                            value={chain.id}
                            placeholder="例如 callback-sync"
                            onValueChange={(id) => updateChain({ id })}
                          />
                        </label>
                        <label className={label}>
                          链路名称
                          <Input
                            aria-label={`链路 ${ci + 1} 名称`}
                            value={chain.name}
                            placeholder="例如 退款回调同步处理"
                            onValueChange={(name) => updateChain({ name })}
                          />
                        </label>
                        <label className={label}>
                          入口标识
                          <Input
                            aria-label={`链路 ${ci + 1} 入口`}
                            value={chain.entry}
                            placeholder="例如 POST /refund/callback 或 MQ topic"
                            onValueChange={(entry) => updateChain({ entry })}
                          />
                        </label>
                        <div className={label}>
                          链路类型
                          {Q.filterSelect(
                            chain.kind,
                            (kind) => updateChain({ kind }),
                            SCENARIO_CHAIN_KINDS.map(
                              (k) => [k, chainKindLabel[k]] as const,
                            ),
                            `链路 ${ci + 1} 类型`,
                            "h-8 w-full bg-white",
                          )}
                        </div>
                      </div>
                      <label className={label}>
                        触发条件（选填）
                        <Input
                          aria-label={`链路 ${ci + 1} 条件`}
                          value={chain.condition}
                          placeholder="例如 回调验签通过且订单状态为待退款"
                          onValueChange={(condition) =>
                            updateChain({ condition })
                          }
                        />
                      </label>
                      {controls.length > 0 && (
                        <div className="space-y-1">
                          <span className="text-xs font-medium text-[#394B60]">
                            关联运行时开关
                          </span>
                          <div className="flex flex-wrap gap-3">
                            {controls
                              .filter((ctrl) => ctrl.id.trim())
                              .map((ctrl) => (
                                <label
                                  key={ctrl.id}
                                  className="flex cursor-pointer items-center gap-1.5 text-xs text-[#394B60]"
                                >
                                  <Checkbox
                                    checked={chain.controlIds.includes(ctrl.id)}
                                    onCheckedChange={(checked) =>
                                      updateChain({
                                        controlIds: checked
                                          ? [...chain.controlIds, ctrl.id]
                                          : chain.controlIds.filter(
                                              (id) => id !== ctrl.id,
                                            ),
                                      })
                                    }
                                  />
                                  <span className="font-mono">{ctrl.id}</span>
                                  {ctrl.key && (
                                    <span className="text-muted-foreground">
                                      ({ctrl.key})
                                    </span>
                                  )}
                                </label>
                              ))}
                          </div>
                        </div>
                      )}
                      <div className="space-y-2 border-t border-border pt-2">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-medium text-[#394B60]">
                            链路步骤（{chain.steps.length}）
                          </span>
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            onClick={() =>
                              updateChain({
                                steps: [
                                  ...chain.steps,
                                  {
                                    action: "",
                                    page: "",
                                    chainId: chain.id.trim() || undefined,
                                  },
                                ],
                              })
                            }
                          >
                            <Plus size={12} />
                            添加链路步骤
                          </Button>
                        </div>
                        {chain.steps.map((st, si) =>
                          renderStepRow(
                            st,
                            si,
                            chain.steps.length,
                            (v) =>
                              updateChain({
                                steps: chain.steps.map((item, j) =>
                                  j === si ? { ...item, ...v } : item,
                                ),
                              }),
                            (delta) => moveChainStep(si, delta),
                            () =>
                              updateChain({
                                steps: chain.steps.filter((_, j) => j !== si),
                              }),
                            true,
                            `链路${ci + 1}`,
                          ),
                        )}
                      </div>
                      <div className="space-y-2 border-t border-border pt-2">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-medium text-[#394B60]">
                            分支跳转（{chain.branches.length}）
                          </span>
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            onClick={() =>
                              updateChain({
                                branches: [
                                  ...chain.branches,
                                  {
                                    condition: "",
                                    targetChainId: "",
                                    rationale: "",
                                  },
                                ],
                              })
                            }
                          >
                            <Plus size={12} />
                            添加分支
                          </Button>
                        </div>
                        {chain.branches.map((br, bi) => {
                          const updateBranch = (
                            patch: Partial<T.ScenarioBranch>,
                          ) =>
                            updateChain({
                              branches: chain.branches.map((item, j) =>
                                j === bi ? { ...item, ...patch } : item,
                              ),
                            });
                          const otherChains = chains.filter(
                            (other, idx) => idx !== ci && other.id.trim(),
                          );
                          return (
                            <div
                              key={bi}
                              className="grid gap-2 rounded border border-border bg-white p-2 sm:grid-cols-[1fr_150px_1fr_auto]"
                            >
                              <Input
                                aria-label={`链路 ${ci + 1} 分支 ${bi + 1} 条件`}
                                value={br.condition}
                                placeholder="分支条件"
                                onValueChange={(condition) =>
                                  updateBranch({ condition })
                                }
                              />
                              {otherChains.length > 0 ? (
                                Q.filterSelect(
                                  br.targetChainId,
                                  (targetChainId) =>
                                    updateBranch({ targetChainId }),
                                  [
                                    ["", "目标链路"],
                                    ...(br.targetChainId &&
                                    !otherChains.some(
                                      (oc) => oc.id === br.targetChainId,
                                    )
                                      ? [
                                          [
                                            br.targetChainId,
                                            br.targetChainId,
                                          ] as const,
                                        ]
                                      : []),
                                    ...otherChains.map(
                                      (oc) =>
                                        [
                                          oc.id,
                                          oc.name
                                            ? `${oc.name} (${oc.id})`
                                            : oc.id,
                                        ] as const,
                                    ),
                                  ],
                                  `链路 ${ci + 1} 分支 ${bi + 1} 目标链路`,
                                  "h-8 w-full bg-white",
                                )
                              ) : (
                                <Input
                                  aria-label={`链路 ${ci + 1} 分支 ${bi + 1} 目标链路`}
                                  value={br.targetChainId}
                                  placeholder="目标链路 ID"
                                  onValueChange={(targetChainId) =>
                                    updateBranch({ targetChainId })
                                  }
                                />
                              )}
                              <Input
                                aria-label={`链路 ${ci + 1} 分支 ${bi + 1} 说明`}
                                value={br.rationale ?? ""}
                                placeholder="说明（选填）"
                                onValueChange={(rationale) =>
                                  updateBranch({ rationale })
                                }
                              />
                              <Button
                                type="button"
                                size="icon-sm"
                                variant="ghost"
                                aria-label={`移除分支 ${bi + 1}`}
                                onClick={() =>
                                  updateChain({
                                    branches: chain.branches.filter(
                                      (_, j) => j !== bi,
                                    ),
                                  })
                                }
                              >
                                <Trash2 size={13} />
                              </Button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    change({
                      chains: [
                        ...chains,
                        {
                          id: `chain-${chains.length + 1}`,
                          name: "",
                          entry: "",
                          kind: "sync",
                          condition: "",
                          controlIds: [],
                          steps: [],
                          branches: [],
                        },
                      ],
                    })
                  }
                >
                  <Plus size={14} />
                  添加链路
                </Button>
              </CollapsibleSection>

              <CollapsibleSection
                title="运行时开关与环境控制"
                subtitle="功能开关、灰度发布、环境变量与配置项"
                count={controls.length}
                open={sections.controls}
                onToggle={() =>
                  setSections((s) => ({ ...s, controls: !s.controls }))
                }
                icon={<SlidersHorizontal size={14} />}
              >
                {controls.map((ctrl, idx) => {
                  const updateCtrl = (patch: Partial<ControlDraft>) =>
                    change({
                      controls: controls.map((item, j) =>
                        j === idx ? { ...item, ...patch } : item,
                      ),
                    });
                  return (
                    <div
                      key={idx}
                      className="space-y-2.5 rounded-lg border border-border bg-[#FAFBFC] p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#1E324B]">
                          控制项 #{idx + 1}
                        </span>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          onClick={() =>
                            change({
                              controls: controls.filter((_, j) => j !== idx),
                            })
                          }
                        >
                          <Trash2 size={13} />
                          移除
                        </Button>
                      </div>
                      <div className="grid gap-2.5 sm:grid-cols-3">
                        <label className={label}>
                          控制 ID
                          <Input
                            aria-label={`控制项 ${idx + 1} ID`}
                            value={ctrl.id}
                            placeholder="例如 gray-east"
                            onValueChange={(id) => updateCtrl({ id })}
                          />
                        </label>
                        <div className={label}>
                          类型
                          {Q.filterSelect(
                            ctrl.kind,
                            (kind) => updateCtrl({ kind }),
                            SCENARIO_CONTROL_KINDS.map(
                              (k) => [k, controlKindLabel[k]] as const,
                            ),
                            `控制项 ${idx + 1} 类型`,
                            "h-8 w-full bg-white",
                          )}
                        </div>
                        <label className={label}>
                          开关/配置 Key
                          <Input
                            aria-label={`控制项 ${idx + 1} Key`}
                            value={ctrl.key}
                            placeholder="例如 refund.gray_release"
                            onValueChange={(key) => updateCtrl({ key })}
                          />
                        </label>
                      </div>
                      <div className="grid gap-2.5 sm:grid-cols-2">
                        <label className={label}>
                          生效环境（逗号分隔）
                          <Input
                            aria-label={`控制项 ${idx + 1} 生效环境`}
                            value={ctrl.environmentsText}
                            placeholder="例如 prod-east, staging"
                            onValueChange={(environmentsText) =>
                              updateCtrl({ environmentsText })
                            }
                          />
                        </label>
                        <label className={label}>
                          生效条件
                          <Input
                            aria-label={`控制项 ${idx + 1} 条件`}
                            value={ctrl.condition}
                            placeholder="例如 白名单门店开启新回调路由"
                            onValueChange={(condition) =>
                              updateCtrl({ condition })
                            }
                          />
                        </label>
                        <label className={label}>
                          配置文件/来源（选填）
                          <Input
                            aria-label={`控制项 ${idx + 1} 来源`}
                            value={ctrl.resource}
                            placeholder="例如 repo://config/gray.json"
                            onValueChange={(resource) =>
                              updateCtrl({ resource })
                            }
                          />
                        </label>
                        <label className={label}>
                          默认值（选填）
                          <Input
                            aria-label={`控制项 ${idx + 1} 默认值`}
                            value={ctrl.defaultValue}
                            placeholder="例如 false"
                            onValueChange={(defaultValue) =>
                              updateCtrl({ defaultValue })
                            }
                          />
                        </label>
                      </div>
                    </div>
                  );
                })}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    change({
                      controls: [
                        ...controls,
                        {
                          id: `ctrl-${controls.length + 1}`,
                          kind: "feature_flag",
                          key: "",
                          environmentsText: "",
                          condition: "",
                          resource: "",
                          defaultValue: "",
                        },
                      ],
                    })
                  }
                >
                  <Plus size={14} />
                  添加运行时开关
                </Button>
              </CollapsibleSection>

              <CollapsibleSection
                title="逐断言依据绑定"
                subtitle="将关键业务结论精确绑定到代码/配置版本（每条 ≤ 300 字）"
                count={claimBindings.length}
                open={sections.claims}
                onToggle={() =>
                  setSections((s) => ({ ...s, claims: !s.claims }))
                }
                icon={<ShieldCheck size={14} />}
              >
                {claimBindings.map((binding, idx) => {
                  const updateBinding = (patch: Partial<ClaimBindingDraft>) =>
                    change({
                      claimBindings: claimBindings.map((item, j) =>
                        j === idx ? { ...item, ...patch } : item,
                      ),
                    });
                  return (
                    <div
                      key={idx}
                      className="space-y-2.5 rounded-lg border border-border bg-[#FAFBFC] p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#1E324B]">
                          断言 #{idx + 1}
                        </span>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          onClick={() =>
                            change({
                              claimBindings: claimBindings.filter(
                                (_, j) => j !== idx,
                              ),
                            })
                          }
                        >
                          <Trash2 size={13} />
                          移除
                        </Button>
                      </div>
                      <div className="grid gap-2.5 sm:grid-cols-3">
                        <label className={label}>
                          断言 ID
                          <Input
                            aria-label={`断言 ${idx + 1} ID`}
                            value={binding.id}
                            placeholder="例如 claim-1"
                            onValueChange={(id) => updateBinding({ id })}
                          />
                        </label>
                        <div className={label}>
                          所属链路（选填）
                          {chains.length > 0 ? (
                            Q.filterSelect(
                              binding.chainId,
                              (chainId) => updateBinding({ chainId }),
                              chainOptions,
                              `断言 ${idx + 1} 链路`,
                              "h-8 w-full bg-white",
                            )
                          ) : (
                            <Input
                              aria-label={`断言 ${idx + 1} 链路`}
                              value={binding.chainId}
                              placeholder="链路 ID"
                              onValueChange={(chainId) =>
                                updateBinding({ chainId })
                              }
                            />
                          )}
                        </div>
                        <label className={label}>
                          适用环境（选填）
                          <Input
                            aria-label={`断言 ${idx + 1} 环境`}
                            value={binding.environment}
                            placeholder="例如 prod-east"
                            onValueChange={(environment) =>
                              updateBinding({ environment })
                            }
                          />
                        </label>
                      </div>
                      <label className={label}>
                        <span className="flex items-center justify-between">
                          <span>业务断言结论</span>
                          <span className="text-xs font-normal tabular-nums text-muted-foreground">
                            {binding.statement.length} / 300
                          </span>
                        </span>
                        <Textarea
                          aria-label={`断言 ${idx + 1} 结论`}
                          rows={2}
                          maxLength={300}
                          value={binding.statement}
                          placeholder="一句话写清可验证的业务事实（不超过 300 字符）"
                          onValueChange={(statement) =>
                            updateBinding({
                              statement: statement.slice(0, 300),
                            })
                          }
                        />
                      </label>
                      <div className="grid gap-2.5 sm:grid-cols-2">
                        <label className={label}>
                          依据资源 URI
                          <Input
                            aria-label={`断言 ${idx + 1} 依据资源`}
                            value={binding.resource}
                            placeholder="例如 repo://src/refund.ts#L10-L30"
                            onValueChange={(resource) =>
                              updateBinding({ resource })
                            }
                          />
                        </label>
                        <label className={label}>
                          修订号 / Commit（选填）
                          <Input
                            aria-label={`断言 ${idx + 1} 修订号`}
                            value={binding.revision}
                            placeholder="例如 a1b2c3d"
                            onValueChange={(revision) =>
                              updateBinding({ revision })
                            }
                          />
                        </label>
                      </div>
                      {controls.length > 0 && (
                        <div className="flex flex-wrap items-center gap-3">
                          <span className="text-xs text-muted-foreground">
                            受控开关：
                          </span>
                          {controls
                            .filter((ctrl) => ctrl.id.trim())
                            .map((ctrl) => (
                              <label
                                key={ctrl.id}
                                className="flex cursor-pointer items-center gap-1.5 text-xs text-[#394B60]"
                              >
                                <Checkbox
                                  checked={binding.controlIds.includes(ctrl.id)}
                                  onCheckedChange={(checked) =>
                                    updateBinding({
                                      controlIds: checked
                                        ? [...binding.controlIds, ctrl.id]
                                        : binding.controlIds.filter(
                                            (id) => id !== ctrl.id,
                                          ),
                                    })
                                  }
                                />
                                <span className="font-mono">{ctrl.id}</span>
                              </label>
                            ))}
                        </div>
                      )}
                    </div>
                  );
                })}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    change({
                      claimBindings: [
                        ...claimBindings,
                        {
                          id: `claim-${claimBindings.length + 1}`,
                          statement: "",
                          chainId: "",
                          controlIds: [],
                          resource: "",
                          revision: "",
                          environment: "",
                        },
                      ],
                    })
                  }
                >
                  <Plus size={14} />
                  添加断言绑定
                </Button>
              </CollapsibleSection>

              <CollapsibleSection
                title="跨场景与跨库共享能力"
                subtitle="声明复用的其他场景或工作区共享能力页面"
                count={sharedDependencies.length}
                open={sections.shared}
                onToggle={() =>
                  setSections((s) => ({ ...s, shared: !s.shared }))
                }
                icon={<Link2 size={14} />}
              >
                {sharedDependencies.map((dep, idx) => {
                  const updateDep = (patch: Partial<SharedDepDraft>) =>
                    change({
                      sharedDependencies: sharedDependencies.map((item, j) =>
                        j === idx ? { ...item, ...patch } : item,
                      ),
                    });
                  const depPages = pagesForKb(dep.kbId);
                  const filteredDepPages = depPages.filter((pg) =>
                    dep.kind === "scenario"
                      ? pg.scenario != null
                      : pg.tags.includes(SHARED_CAPABILITY_TAG) ||
                        pg.scenario == null,
                  );
                  const displayList = filteredDepPages.length
                    ? filteredDepPages
                    : depPages;
                  const depSet = new Set(displayList.map((pg) => pg.path));
                  const depTitles = new Set(displayList.map((pg) => pg.title));
                  return (
                    <div
                      key={idx}
                      className="space-y-2.5 rounded-lg border border-border bg-[#FAFBFC] p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#1E324B]">
                          共享依赖 #{idx + 1}
                        </span>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          onClick={() =>
                            change({
                              sharedDependencies: sharedDependencies.filter(
                                (_, j) => j !== idx,
                              ),
                            })
                          }
                        >
                          <Trash2 size={13} />
                          移除
                        </Button>
                      </div>
                      <div className="grid gap-2.5 sm:grid-cols-3">
                        <label className={label}>
                          依赖 ID
                          <Input
                            aria-label={`共享依赖 ${idx + 1} ID`}
                            value={dep.id}
                            placeholder="例如 dep-idempotency"
                            onValueChange={(id) => updateDep({ id })}
                          />
                        </label>
                        <div className={label}>
                          依赖类型
                          {Q.filterSelect(
                            dep.kind,
                            (kind) => updateDep({ kind }),
                            SCENARIO_SHARED_REF_KINDS.map(
                              (k) => [k, sharedRefKindLabel[k]] as const,
                            ),
                            `共享依赖 ${idx + 1} 类型`,
                            "h-8 w-full bg-white",
                          )}
                        </div>
                        <div className={label}>
                          所属知识库
                          {otherKbs.length > 0 ? (
                            Q.filterSelect(
                              dep.kbId,
                              (nextKbId) => {
                                if (nextKbId) ensureKbPages(nextKbId);
                                updateDep({ kbId: nextKbId, page: "" });
                              },
                              [
                                ["", "当前知识库"],
                                ...otherKbs.map(
                                  (item) => [item.id, item.name] as const,
                                ),
                              ],
                              `共享依赖 ${idx + 1} 所属知识库`,
                              "h-8 w-full bg-white",
                            )
                          ) : (
                            <Input
                              aria-label={`共享依赖 ${idx + 1} 知识库 ID`}
                              value={dep.kbId}
                              placeholder="留空为当前库"
                              onValueChange={(nextKbId) => {
                                if (nextKbId.trim())
                                  ensureKbPages(nextKbId.trim());
                                updateDep({ kbId: nextKbId });
                              }}
                            />
                          )}
                        </div>
                      </div>
                      <div className="grid gap-2.5 sm:grid-cols-2">
                        <div className={label}>
                          目标页面
                          {displayList.length > 0 ? (
                            Q.filterSelect(
                              dep.page,
                              (page) => updateDep({ page }),
                              [
                                ["", "选择目标场景或共享能力"],
                                ...(dep.page && !depSet.has(dep.page)
                                  ? [[dep.page, dep.page] as const]
                                  : []),
                                ...displayList.map(
                                  (pg) =>
                                    [
                                      pg.path,
                                      pageOptionLabel(
                                        pg,
                                        depTitles.size === displayList.length,
                                      ),
                                    ] as const,
                                ),
                              ],
                              `共享依赖 ${idx + 1} 目标页面`,
                              "h-8 w-full bg-white",
                            )
                          ) : (
                            <Input
                              aria-label={`共享依赖 ${idx + 1} 页面路径`}
                              value={dep.page}
                              placeholder="例如 shared/idempotency-lock.md"
                              onValueChange={(page) => updateDep({ page })}
                            />
                          )}
                        </div>
                        <label className={label}>
                          依赖职责
                          <Input
                            aria-label={`共享依赖 ${idx + 1} 职责`}
                            value={dep.role}
                            placeholder="例如 分布式幂等锁与防重放"
                            onValueChange={(role) => updateDep({ role })}
                          />
                        </label>
                      </div>
                      {chains.length > 0 && (
                        <div className={label}>
                          绑定链路（选填）
                          {Q.filterSelect(
                            dep.chainId,
                            (chainId) => updateDep({ chainId }),
                            chainOptions,
                            `共享依赖 ${idx + 1} 链路`,
                            "h-8 w-full bg-white",
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    change({
                      sharedDependencies: [
                        ...sharedDependencies,
                        {
                          id: `shared-${sharedDependencies.length + 1}`,
                          kind: "shared_capability",
                          kbId: "",
                          page: "",
                          role: "",
                          chainId: "",
                        },
                      ],
                    })
                  }
                >
                  <Plus size={14} />
                  添加共享依赖
                </Button>
              </CollapsibleSection>
            </div>

            {repoBaselines.length > 0 && (
              <div className="rounded-lg border border-border bg-[#FAFBFD] p-3 text-xs">
                <div className="mb-2 flex items-center justify-between">
                  <span className="font-medium text-[#21334B]">
                    已锁定代码仓库基线（{repoBaselines.length}）
                  </span>
                </div>
                <div className="space-y-1.5">
                  {repoBaselines.map((b, idx) => (
                    <div
                      key={idx}
                      className="flex items-center justify-between gap-2 rounded bg-white px-2.5 py-1.5 font-mono text-[11px] text-[#394B60]"
                    >
                      <span className="min-w-0 truncate">
                        {b.repository}
                        {b.branch ? ` @ ${b.branch}` : ""} ·{" "}
                        {b.commitSha.slice(0, 10)}
                        {b.environment ? ` · ${b.environment}` : ""}
                      </span>
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`移除仓库基线 ${b.repository}`}
                        onClick={() =>
                          change({
                            repoBaselines: repoBaselines.filter(
                              (_, j) => j !== idx,
                            ),
                          })
                        }
                      >
                        <Trash2 size={12} />
                      </Button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <label className={label}>
              待确认问题（选填）
              <Textarea
                aria-label="待确认问题"
                rows={2}
                placeholder="每行一条。确认后将结论写入规则并移除问题，再核验发布。"
                value={form.questions}
                onValueChange={(questions) => change({ questions })}
              />
            </label>
            <label className="flex cursor-pointer items-start gap-2 text-[13px] leading-5">
              <Checkbox
                className="mt-0.5"
                checked={form.autoUpdate}
                onCheckedChange={(checked) => change({ autoUpdate: !!checked })}
                aria-label="自动生成修订提案"
              />
              <span>
                来源同步或编译后自动生成修订提案
                <span className="block text-xs text-muted-foreground">
                  新增依据或规则变动时，交给维护者审核。不会自动发布。
                </span>
              </span>
            </label>
            {(!chainsValid ||
              !controlsValid ||
              !claimsValid ||
              !sharedValid) && (
              <p className="text-xs text-amber-800">
                请补全已展开高级区块中的必填项（如链路 ID/名称/入口、开关
                Key/条件、断言结论/依据、共享依赖页面/职责）。
              </p>
            )}
            {error && (
              <p role="alert" className="text-[13px] text-destructive">
                {error}
              </p>
            )}
            <div className="sticky -bottom-6 flex flex-wrap items-center justify-end gap-2 border-t border-border bg-white pt-3 pb-1 max-[520px]:-bottom-4">
              {discard ? (
                <>
                  <span className="mr-auto text-[13px]">
                    放弃尚未保存的修改？
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => confirm(false)}
                  >
                    继续编辑
                  </Button>
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    onClick={p.onClose}
                  >
                    放弃修改
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={!!busy}
                    onClick={() => (dirty ? confirm(true) : p.onClose())}
                  >
                    取消
                  </Button>
                  <Button
                    type="submit"
                    size="sm"
                    disabled={!dirty || !valid || !!busy}
                  >
                    {busy ? "正在保存…" : revise ? "提交修订" : "保存草稿"}
                  </Button>
                </>
              )}
            </div>
          </form>
        ))
      )}
    </Q.Modal>
  );
}
