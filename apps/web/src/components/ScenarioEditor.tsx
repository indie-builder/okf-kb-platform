import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Eye,
  FileText,
  GitBranch,
  Link2,
  PanelRight,
  Plus,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Star,
  Trash2,
  X,
} from "lucide-react";
import {
  ApiClientError,
  clearApiCaches,
  compileScenario,
  getPageContent,
  listKbs,
  listPages,
  listScenarios,
  listSources,
  readScenarioEvidence,
  saveDomain,
  saveScenario,
} from "@/api";
import {
  DEPENDENCY_KINDS,
  DOMAIN_TAG,
  SCENARIO_CHAIN_KINDS,
  SCENARIO_COMPILE_MODES,
  SCENARIO_CONTROL_KINDS,
  SCENARIO_SHARED_REF_KINDS,
  SHARED_CAPABILITY_TAG,
  STEP_DIRECTIONS,
  STEP_REF_KINDS,
  scenarioBody,
} from "@okf-kb/shared";
import * as AD from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import * as Q from "@/components/quality/QualitySectionShell";
import {
  PageHeader,
  PageLoading,
  PageShell,
  PageState,
} from "@/components/layout/PageShell";
import { cn, middleTruncate } from "@/lib/utils";
import { evidenceOrigin, stripFrontmatter } from "@/utils/markdown";
import { useUnsavedChanges } from "@/lib/unsaved";
import type * as T from "@/types";

type EditorProps = {
  config: T.ApiConfig;
  kbId: string;
  body: string;
  onSaved: (path: string, proposal: boolean, proposalId?: string) => void;
  onClose: () => void;
};

type StepShapeMode = "legacy-single" | "dual-layer" | "chain-derived";

type StepDraft = T.ScenarioStepInput & { _key: string };

type BranchDraft = T.ScenarioBranch & { _key: string };

type ControlDraft = {
  _key: string;
  id: string;
  kind: T.ScenarioControlKind;
  key: string;
  environmentsText: string;
  condition: string;
  resource: string;
  defaultValue: string;
};

type ChainDraft = {
  _key: string;
  id: string;
  name: string;
  entry: string;
  kind: T.ScenarioChainKind;
  condition: string;
  controlIds: string[];
  steps: StepDraft[];
  branches: BranchDraft[];
};

type ClaimBindingDraft = {
  _key: string;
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
  _key: string;
  id: string;
  kind: T.ScenarioSharedRefKind;
  kbId: string;
  page: string;
  version?: string;
  role: string;
  chainId: string;
};

type ScenarioFormState = {
  title: string;
  owner: string;
  domain: string;
  aliases: string;
  questions: string;
  body: string;
  stepMode: StepShapeMode;
  defaultChainKey: string;
  steps: StepDraft[];
  chains: ChainDraft[];
  controls: ControlDraft[];
  claimBindings: ClaimBindingDraft[];
  sharedDependencies: SharedDepDraft[];
  repoBaselines: T.ScenarioRepoBaseline[];
  query: string;
  environment: string;
  symbols: string;
  autoUpdate: boolean;
};

type EvidenceInspectTarget =
  | {
      kind: "evidence";
      id: string;
      resource: string;
      title: string;
      scenarioPath: string;
      startLine?: number;
      subtitle?: string;
    }
  | {
      kind: "page";
      id: string;
      kbId: string;
      pagePath: string;
      title: string;
      subtitle?: string;
    };

type ConflictState = {
  message: string;
  canReload: boolean;
};

let draftKeySeq = 0;
const nextDraftKey = (prefix: string) => `${prefix}-${++draftKeySeq}`;

const label =
  "flex min-w-0 flex-col gap-1.5 text-[13px] font-medium text-[#474B54]";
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

const escalationKindLabel: Record<string, string> = {
  scenario: "业务场景",
  shared_capability: "共享能力",
  domain: "业务域",
  page: "文档页",
  repo: "代码仓库",
  symbol: "代码符号",
  event: "消息事件",
  config_flag: "配置开关",
  uncompiled_source: "未编译来源",
  conflicting_docs: "文档冲突",
  unresolved_evidence: "未决依据",
  unregistered_consumer: "未登记消费者",
  missing_compensation: "缺失补偿机制",
  ambiguous_control: "开关环境不明确",
  ambiguous_environment: "目标环境不明确",
  missing_doc: "文档缺失",
  conflicting_rules: "规则冲突",
  unverified_runtime: "运行时未核验",
  missing_evidence: "依据缺失",
};

const localizeEscalationKind = (kind: string) =>
  escalationKindLabel[kind.trim().toLowerCase()] ?? kind;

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

const createEmptyStep = (chainId?: string): StepDraft => ({
  _key: nextDraftKey("step"),
  action: "",
  page: "",
  ...(opt(chainId) ? { chainId: opt(chainId) } : {}),
});

const toStepDraft = (step: T.ScenarioStepInput): StepDraft => ({
  _key: nextDraftKey("step"),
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

const createDefaultChainDraft = (
  steps?: StepDraft[],
  index = 1,
): ChainDraft => {
  const id = index === 1 ? "main-sync" : `chain-${index}`;
  return {
    _key: nextDraftKey("chain"),
    id,
    name: index === 1 ? "主流程链路" : "",
    entry: "",
    kind: "sync",
    condition: "",
    controlIds: [],
    steps: steps?.length ? steps : [createEmptyStep(id)],
    branches: [],
  };
};

const toControlDraft = (ctrl: T.ScenarioRuntimeControl): ControlDraft => ({
  _key: nextDraftKey("ctrl"),
  id: ctrl.id,
  kind: ctrl.kind,
  key: ctrl.key,
  environmentsText: ctrl.environments.join("，"),
  condition: ctrl.condition,
  resource: ctrl.resource ?? "",
  defaultValue: ctrl.defaultValue ?? "",
});

const toChainDraft = (chain: T.ScenarioChain): ChainDraft => ({
  _key: nextDraftKey("chain"),
  id: chain.id,
  name: chain.name,
  entry: chain.entry,
  kind: chain.kind,
  condition: chain.condition ?? "",
  controlIds: chain.controlIds ?? [],
  steps: chain.steps.map(toStepDraft),
  branches: (chain.branches ?? []).map((b) => ({
    _key: nextDraftKey("branch"),
    condition: b.condition,
    targetChainId: b.targetChainId,
    rationale: b.rationale,
  })),
});

const toClaimDraft = (binding: T.ScenarioClaimBinding): ClaimBindingDraft => ({
  _key: nextDraftKey("claim"),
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
  _key: nextDraftKey("shared"),
  id: dep.id,
  kind: dep.kind,
  kbId: dep.kbId ?? "",
  page: dep.page,
  version: dep.version,
  role: dep.role,
  chainId: dep.chainId ?? "",
});

const normalizeStepSignature = (
  step: T.ScenarioStepInput,
  currentKbId: string,
  fallbackChainId?: string,
) => {
  const s = sanitizeStep(step, currentKbId);
  return JSON.stringify([
    s.action,
    s.page,
    s.kind ?? "",
    s.when ?? "",
    s.symbol ?? "",
    s.refKind ?? "",
    s.refKbId ?? "",
    s.direction ?? "",
    s.chainId ?? fallbackChainId ?? "",
  ]);
};

const stepsMatchChain = (
  topSteps: readonly T.ScenarioStepInput[],
  chainSteps: readonly T.ScenarioStepInput[],
  currentKbId: string,
  chainId: string,
) =>
  topSteps.length > 0 &&
  topSteps.length === chainSteps.length &&
  topSteps.every(
    (step, idx) =>
      normalizeStepSignature(step, currentKbId, chainId) ===
      normalizeStepSignature(chainSteps[idx]!, currentKbId, chainId),
  );

const resolveStepDraftShape = (params: {
  isExisting: boolean;
  topSteps: readonly T.ScenarioStepInput[];
  chains?: readonly T.ScenarioChain[];
  currentKbId: string;
  preferChainDerivedWhenNoChains?: boolean;
  preferDualLayer?: boolean;
  existingDefaultChain?: ChainDraft;
}): {
  stepMode: StepShapeMode;
  steps: StepDraft[];
  chains: ChainDraft[];
  defaultChainKey: string;
} => {
  const {
    isExisting,
    topSteps,
    chains,
    currentKbId,
    preferChainDerivedWhenNoChains,
    preferDualLayer,
    existingDefaultChain,
  } = params;

  if (chains && chains.length > 0) {
    const chainDrafts = chains.map(toChainDraft);
    if (
      !isExisting &&
      !preferDualLayer &&
      chainDrafts.every((c) => c.steps.length > 0)
    ) {
      const matched = chainDrafts.find((c) =>
        stepsMatchChain(topSteps, c.steps, currentKbId, c.id),
      );
      if (matched) {
        return {
          stepMode: "chain-derived",
          steps: [],
          chains: chainDrafts,
          defaultChainKey: matched._key,
        };
      }
    }
    return {
      stepMode: "dual-layer",
      steps: topSteps.length
        ? topSteps.map(toStepDraft)
        : [createEmptyStep(chainDrafts[0]?.id)],
      chains: chainDrafts,
      defaultChainKey: chainDrafts[0]!._key,
    };
  }

  if (isExisting && !preferChainDerivedWhenNoChains) {
    return {
      stepMode: "legacy-single",
      steps: topSteps.length ? topSteps.map(toStepDraft) : [createEmptyStep()],
      chains: [],
      defaultChainKey: "",
    };
  }

  const baseChain = existingDefaultChain
    ? {
        ...existingDefaultChain,
        steps: topSteps.length
          ? topSteps.map((st) =>
              toStepDraft({
                ...st,
                chainId: opt(st.chainId) ?? opt(existingDefaultChain.id),
              }),
            )
          : existingDefaultChain.steps.length
            ? existingDefaultChain.steps
            : [createEmptyStep(existingDefaultChain.id)],
      }
    : createDefaultChainDraft(
        topSteps.length
          ? topSteps.map((st) =>
              toStepDraft({
                ...st,
                chainId: opt(st.chainId) ?? "main-sync",
              }),
            )
          : undefined,
      );

  return {
    stepMode: "chain-derived",
    steps: [],
    chains: [baseChain],
    defaultChainKey: baseChain._key,
  };
};

const buildFormState = (params: {
  initial?: T.ScenarioReport;
  body: string;
  domains: T.BusinessDomain[];
  domain?: string;
  kbId: string;
}): ScenarioFormState => {
  const { initial, body, domains, domain, kbId } = params;
  const initialDomain =
    domains.find((d) => d.path === (initial?.domainPath ?? domain)) ??
    domains[0];
  const shape = resolveStepDraftShape({
    isExisting: Boolean(initial),
    topSteps: initial?.steps ?? [],
    chains: initial?.chains,
    currentKbId: kbId,
  });

  return {
    title: initial?.title ?? "",
    owner: initial?.owner ?? initialDomain?.owner ?? "",
    domain: initial?.domainPath ?? initialDomain?.path ?? "",
    aliases: initial?.aliases.join("，") ?? "",
    questions: initial?.questions.join("\n") ?? "",
    body,
    stepMode: shape.stepMode,
    defaultChainKey: shape.defaultChainKey,
    steps: shape.steps,
    chains: shape.chains,
    controls: (initial?.controls ?? []).map(toControlDraft),
    claimBindings: (initial?.claimBindings ?? []).map(toClaimDraft),
    sharedDependencies: (initial?.sharedDependencies ?? []).map(toSharedDraft),
    repoBaselines: (initial?.repoBaselines ?? []).map((b) => ({ ...b })),
    query: initial?.research?.query ?? "",
    environment: initial?.research?.environment ?? "",
    symbols: initial?.research?.symbols.join("，") ?? "",
    autoUpdate: initial?.research?.autoUpdate ?? false,
  };
};

const stripLineAnchor = (resource: string) =>
  resource.replace(/#L\d+(?:-L\d+)?$/u, "");

const parseLineAnchor = (resource: string): number | undefined => {
  const matched = /#L(\d+)/u.exec(resource);
  return matched ? Number(matched[1]) : undefined;
};

const matchScenarioEvidence = (
  report: T.ScenarioReport | undefined,
  resource: string,
): { evidence: T.ScenarioEvidence; matchedResource: string } | undefined => {
  if (!report) return undefined;
  const clean = resource.trim();
  const base = stripLineAnchor(clean);
  for (const ev of report.evidence) {
    if (!ev.currentVersion) continue;
    if (ev.resource === clean || stripLineAnchor(ev.resource) === base) {
      return { evidence: ev, matchedResource: ev.resource };
    }
    const cited = ev.citations.find(
      (c) => c.resource === clean || stripLineAnchor(c.resource) === base,
    );
    if (cited) {
      return { evidence: ev, matchedResource: cited.resource };
    }
  }
  return undefined;
};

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
              if ("proposal" in res) {
                p.onSaved(res.proposal.path, true, res.proposal.id);
              } else {
                p.onSaved(res.page.path, false);
              }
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
        <div className="min-h-5 text-sm leading-5" aria-live="polite">
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
        </div>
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
                className="min-w-[104px]"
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
    <div className="overflow-hidden rounded-[10px] border border-[#E4E6EB] bg-[#FAFBFD]">
      <Button
        type="button"
        variant="ghost"
        aria-expanded={p.open}
        onClick={p.onToggle}
        className="h-auto w-full justify-start gap-2 rounded-none px-3.5 py-2.5 text-left text-[13px] font-medium text-[#0F0F10] hover:bg-[#ECEEF2]/65 active:scale-100"
      >
        {p.open ? (
          <ChevronDown size={14} aria-hidden />
        ) : (
          <ChevronRight size={14} aria-hidden />
        )}
        <span className="text-[#5C626E]" aria-hidden>
          {p.icon}
        </span>
        <span>{p.title}</span>
        {p.count > 0 && (
          <Badge
            variant="accent"
            className="ml-0.5 px-1.5 py-0 text-[11px] tabular-nums"
          >
            {p.count}
          </Badge>
        )}
        <span className="ml-auto truncate text-xs font-normal text-[#5C626E] max-[560px]:hidden">
          {p.subtitle}
        </span>
      </Button>
      {p.open && (
        <div className="space-y-3 border-t border-[#E4E6EB] bg-white p-3.5">
          {p.children}
        </div>
      )}
    </div>
  );
}

function StepListEditor(p: {
  steps: StepDraft[];
  prefix: string;
  kbId: string;
  pagesForKb: (targetKbId?: string) => T.OkfPageSummary[];
  crossKbPages: Record<string, T.OkfPageSummary[]>;
  ensureKbPages: (targetKbId?: string) => void;
  otherKbs: T.KnowledgeBase[];
  kbNameMap: Map<string, string>;
  chainOptions?: Array<readonly [string, string]>;
  showChainSelect?: boolean;
  allowRemoveLast: boolean;
  addLabel: string;
  emptyHint?: string;
  onUpdateStep: (key: string, patch: Partial<T.ScenarioStepInput>) => void;
  onMoveStep: (index: number, delta: -1 | 1) => void;
  onRemoveStep: (key: string) => void;
  onAddStep: () => void;
  onInspectPage?: (targetKbId: string, pagePath: string, title: string) => void;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {!p.steps.length && p.emptyHint && (
        <p className="rounded-[8px] border border-dashed border-[#E4E6EB] bg-[#FAFBFD] px-3 py-2 text-xs text-[#5C626E]">
          {p.emptyHint}
        </p>
      )}
      {p.steps.map((s, i) => {
        const targetKbId = opt(s.refKbId) ?? "";
        const kbPageList = p.pagesForKb(targetKbId);
        const kbPageSet = new Set(kbPageList.map((pg) => pg.path));
        const kbTitles = new Set(kbPageList.map((pg) => pg.title));
        const selectedTarget = kbPageList.find((pg) => pg.path === s.page);
        const update = (patch: Partial<T.ScenarioStepInput>) =>
          p.onUpdateStep(s._key, patch);
        return (
          <div
            key={s._key}
            className="grid min-w-0 grid-cols-[24px_minmax(0,1fr)_minmax(0,1.15fr)_auto] items-center gap-2 rounded-[8px] border border-transparent py-0.5 max-[620px]:grid-cols-[24px_minmax(0,1fr)_auto] max-[620px]:rounded-none max-[620px]:border-b max-[620px]:border-[#ECEEF2] max-[620px]:pb-2"
          >
            <span className="grid size-5 shrink-0 place-items-center rounded-full border border-[#C9DDFE] bg-[#EEF4FF] text-[11px] font-semibold tabular-nums text-[#1D63DF]">
              {i + 1}
            </span>
            <Input
              aria-label={`${p.prefix}第 ${i + 1} 步核对内容`}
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
                          targetKbId && !p.crossKbPages[targetKbId]
                            ? `${middleTruncate(s.page, 34)}（加载中…）`
                            : `${middleTruncate(s.page, 34)}（文档已移除或未找到）`,
                        ] as const,
                      ]
                    : []),
                  ...kbPageList.map(
                    (pg) =>
                      [
                        pg.path,
                        pageOptionLabel(
                          pg,
                          kbTitles.size === kbPageList.length,
                        ),
                      ] as const,
                  ),
                ],
                `${p.prefix}第 ${i + 1} 步关联目标`,
                "h-8 w-full bg-white",
              )}
            </div>
            <div className="flex gap-0.5">
              {p.onInspectPage && s.page.trim() && (
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`预览${p.prefix}第 ${i + 1} 步依据`}
                  title={`在证据预览中查看 ${s.page}`}
                  onClick={() =>
                    p.onInspectPage?.(
                      targetKbId || p.kbId,
                      s.page.trim(),
                      selectedTarget?.title ?? s.page.trim(),
                    )
                  }
                >
                  <Eye size={14} aria-hidden />
                </Button>
              )}
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                disabled={i === 0}
                aria-label={`上移${p.prefix}第 ${i + 1} 步`}
                title="上移"
                onClick={() => p.onMoveStep(i, -1)}
              >
                <ArrowUp size={14} aria-hidden />
              </Button>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                disabled={i === p.steps.length - 1}
                aria-label={`下移${p.prefix}第 ${i + 1} 步`}
                title="下移"
                onClick={() => p.onMoveStep(i, 1)}
              >
                <ArrowDown size={14} aria-hidden />
              </Button>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                disabled={!p.allowRemoveLast && p.steps.length === 1}
                aria-label={`移除${p.prefix}第 ${i + 1} 步`}
                title="移除"
                onClick={() => p.onRemoveStep(s._key)}
              >
                <Trash2 size={14} aria-hidden />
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
                {targetKbId && targetKbId !== p.kbId
                  ? ` · 跨库:${p.kbNameMap.get(targetKbId) ?? targetKbId}`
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
                  `${p.prefix}第 ${i + 1} 步依赖类型`,
                  "h-8 w-full bg-white",
                )}
                <Input
                  aria-label={`${p.prefix}第 ${i + 1} 步标识`}
                  value={s.symbol ?? ""}
                  onValueChange={(symbol) =>
                    update({ symbol: symbol || undefined })
                  }
                  placeholder="事件、接口或配置标识"
                />
                <Input
                  aria-label={`${p.prefix}第 ${i + 1} 步适用条件`}
                  value={s.when ?? ""}
                  onValueChange={(when) => update({ when: when || undefined })}
                  placeholder="适用条件或例外"
                />
                {Q.filterSelect(
                  s.refKind ?? "page",
                  (refKind) => update({ refKind }),
                  STEP_REF_KINDS.map((k) => [k, stepRefKindLabel[k]] as const),
                  `${p.prefix}第 ${i + 1} 步引用类型`,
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
                  `${p.prefix}第 ${i + 1} 步交互方向`,
                  "h-8 w-full bg-white",
                )}
                {p.otherKbs.length > 0 ? (
                  Q.filterSelect(
                    targetKbId,
                    (nextKbId) => {
                      if (nextKbId) p.ensureKbPages(nextKbId);
                      update({
                        refKbId: nextKbId || undefined,
                        page: "",
                      });
                    },
                    [
                      ["", "当前知识库"],
                      ...p.otherKbs.map(
                        (item) => [item.id, item.name] as const,
                      ),
                    ],
                    `${p.prefix}第 ${i + 1} 步目标知识库`,
                    "h-8 w-full bg-white",
                  )
                ) : (
                  <Input
                    aria-label={`${p.prefix}第 ${i + 1} 步跨库 ID`}
                    value={s.refKbId ?? ""}
                    onValueChange={(refKbId) => {
                      if (refKbId.trim()) p.ensureKbPages(refKbId.trim());
                      update({ refKbId: refKbId || undefined });
                    }}
                    placeholder="跨库 KB ID（选填）"
                  />
                )}
                {p.showChainSelect && p.chainOptions && (
                  <div className="sm:col-span-3">
                    {Q.filterSelect(
                      s.chainId ?? "",
                      (chainId) => update({ chainId: chainId || undefined }),
                      p.chainOptions,
                      `${p.prefix}第 ${i + 1} 步所属链路`,
                      "h-8 w-full bg-white",
                    )}
                  </div>
                )}
              </div>
            </details>
          </div>
        );
      })}
      <Button
        type="button"
        variant="outline"
        className="self-start"
        size="sm"
        onClick={p.onAddStep}
      >
        <Plus size={14} aria-hidden />
        {p.addLabel}
      </Button>
    </div>
  );
}

function LiveEvidenceInspector(p: {
  config: T.ApiConfig;
  kbId: string;
  items: EvidenceInspectTarget[];
  selected: EvidenceInspectTarget | null;
  onSelect: (target: EvidenceInspectTarget) => void;
  onClose: () => void;
}) {
  const { config, kbId, selected, onClose } = p;
  const [evidenceStartLine, setEvidenceStartLine] = useState<
    number | undefined
  >(selected?.kind === "evidence" ? selected.startLine : undefined);
  const [pageStartLine, setPageStartLine] = useState(1);
  const [reloadTick, setReloadTick] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [evidenceData, setEvidenceData] =
    useState<T.ScenarioEvidenceResult | null>(null);
  const [pageData, setPageData] = useState<T.PageContentResponse | null>(null);

  const selectedId = selected?.id ?? "";
  const selectedStart =
    selected?.kind === "evidence" ? selected.startLine : undefined;
  const activeEvidenceStartLine =
    selected?.kind === "evidence" ? evidenceStartLine : undefined;

  useEffect(() => {
    setEvidenceStartLine(selectedStart);
    setPageStartLine(1);
  }, [selectedId, selectedStart]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  useEffect(() => {
    if (!selected) {
      setEvidenceData(null);
      setPageData(null);
      setError("");
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError("");
    const runFetch = async () => {
      try {
        if (selected.kind === "evidence") {
          const res = await readScenarioEvidence(config, kbId, {
            scenario: selected.scenarioPath,
            resource: selected.resource,
            startLine: activeEvidenceStartLine,
          });
          if (!cancelled) {
            setEvidenceData(res);
            setPageData(null);
          }
        } else {
          const res = await getPageContent(
            config,
            selected.kbId,
            selected.pagePath,
          );
          if (!cancelled) {
            setPageData(res);
            setEvidenceData(null);
          }
        }
      } catch (err) {
        if (!cancelled) {
          setEvidenceData(null);
          setPageData(null);
          setError(
            err instanceof Error
              ? err.message
              : "读取依据失败，请确认来源仍然存在。",
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void runFetch();
    return () => {
      cancelled = true;
    };
  }, [config, kbId, selected, activeEvidenceStartLine, reloadTick]);

  const pageLines = useMemo(() => {
    if (!pageData) return null;
    const raw = stripFrontmatter(pageData.page.markdown);
    const allLines = raw.split(/\r?\n/u);
    const begin = Math.max(1, pageStartLine);
    const end = Math.min(allLines.length, begin + 199);
    return {
      lines: allLines.slice(begin - 1, end),
      startLine: begin,
      endLine: end,
      totalLines: allLines.length,
    };
  }, [pageData, pageStartLine]);

  return (
    <aside
      aria-label="证据预览"
      className="flex h-full min-h-0 w-[390px] shrink-0 flex-col border-l border-[#E4E6EB] bg-[#FAFBFD] xl:w-[430px] max-[1023px]:fixed max-[1023px]:inset-y-0 max-[1023px]:right-0 max-[1023px]:z-40 max-[1023px]:w-full max-[1023px]:max-w-[420px] max-[1023px]:shadow-[0_8px_24px_rgba(15,15,16,0.12)]"
    >
      <div className="flex min-h-[48px] shrink-0 items-center justify-between gap-2 border-b border-[#E4E6EB] bg-white px-4 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <FileText size={14} className="shrink-0 text-[#5C626E]" aria-hidden />
          <h2 className="m-0 truncate text-[13.5px] font-semibold text-[#0F0F10]">
            证据预览
          </h2>
          <Badge
            variant="secondary"
            className="px-1.5 py-0 text-[11px] tabular-nums"
          >
            {p.items.length}
          </Badge>
        </div>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label="关闭证据预览"
          onClick={p.onClose}
        >
          <X size={15} aria-hidden />
        </Button>
      </div>

      <div className="max-h-44 shrink-0 overflow-y-auto overscroll-contain border-b border-[#E4E6EB] bg-[#FAFBFD] p-2.5">
        {!p.items.length ? (
          <p className="px-1 py-2 text-xs text-[#5C626E]">
            在左侧选择步骤文档、填写断言依据或保存场景后，可在此实时对照原文行号。
          </p>
        ) : (
          <div className="flex flex-col gap-1">
            {p.items.map((item) => {
              const active = selected?.id === item.id;
              const rawRef =
                item.kind === "evidence" ? item.resource : item.pagePath;
              return (
                <Button
                  key={item.id}
                  type="button"
                  variant="ghost"
                  onClick={() => p.onSelect(item)}
                  className={cn(
                    "h-auto w-full flex-col items-start gap-0.5 rounded-[7px] border border-transparent px-2.5 py-1.5 text-left active:scale-100",
                    active
                      ? "border-[#C9DDFE] bg-[#EEF4FF] text-[#0F0F10] hover:bg-[#EEF4FF]"
                      : "text-[#474B54] hover:bg-[#ECEEF2]/70 hover:text-[#0F0F10]",
                  )}
                >
                  <div className="flex w-full min-w-0 items-center justify-between gap-2">
                    <span className="truncate text-xs font-medium text-[#0F0F10]">
                      {item.title}
                    </span>
                    <Badge
                      variant={item.kind === "evidence" ? "accent" : "outline"}
                      className="shrink-0 px-1.5 py-0 text-[10px]"
                    >
                      {item.kind === "evidence" ? "原始依据" : "知识文档"}
                    </Badge>
                  </div>
                  <span
                    className="w-full truncate font-mono text-[11px] font-normal text-[#5C626E]"
                    title={rawRef}
                  >
                    {middleTruncate(rawRef, 42)}
                    {item.subtitle ? ` · ${item.subtitle}` : ""}
                  </span>
                </Button>
              );
            })}
          </div>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {!selected ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-1.5 px-6 text-center text-xs text-[#5C626E]">
            <Eye size={18} className="text-[#5C626E]" aria-hidden />
            <p className="m-0 font-medium text-[#0F0F10]">
              点击上方依据或左侧行内预览按钮
            </p>
            <p className="m-0">
              编辑步骤、链路与断言时可并排核对实时代码与文档行号。
            </p>
          </div>
        ) : (
          <>
            <div className="flex shrink-0 flex-col gap-1 border-b border-[#ECEEF2] bg-[#FAFBFD] px-4 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-xs font-semibold text-[#0F0F10]">
                  {selected.title}
                </span>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label="刷新依据内容"
                  disabled={loading}
                  onClick={() => setReloadTick((n) => n + 1)}
                >
                  <RefreshCw
                    size={13}
                    className={loading ? "animate-spin" : undefined}
                    aria-hidden
                  />
                </Button>
              </div>
              <div
                className="truncate font-mono text-[11px] text-[#5C626E]"
                title={
                  selected.kind === "evidence"
                    ? selected.resource
                    : selected.pagePath
                }
              >
                {middleTruncate(
                  selected.kind === "evidence"
                    ? selected.resource
                    : selected.pagePath,
                  48,
                )}
              </div>
              {evidenceData && (
                <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums text-[#5C626E]">
                  <span>
                    {evidenceOrigin(
                      selected.kind === "evidence"
                        ? selected.resource
                        : undefined,
                    )}{" "}
                    · 原始快照
                  </span>
                  <span>
                    第 {evidenceData.startLine}–{evidenceData.endLine} 行 · 共{" "}
                    {evidenceData.totalLines} 行
                  </span>
                </div>
              )}
              {pageData && pageLines && (
                <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums text-[#5C626E]">
                  <span>版本 {pageData.page.versionHash.slice(0, 8)}</span>
                  <span>
                    第 {pageLines.startLine}–{pageLines.endLine} 行 · 共{" "}
                    {pageLines.totalLines} 行
                  </span>
                </div>
              )}
            </div>

            <div className="min-h-0 flex-1 overflow-auto overscroll-contain bg-white p-3">
              {loading ? (
                <PageLoading label="正在读取依据原文" />
              ) : error ? (
                <div className="space-y-2.5 rounded-[8px] border border-[#FECDCA] bg-[#FEF3F2] p-3 text-xs text-[#B42318]">
                  <p role="alert" className="m-0 leading-relaxed">
                    {error}
                  </p>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    className="bg-white"
                    onClick={() => setReloadTick((n) => n + 1)}
                  >
                    <RefreshCw size={12} aria-hidden />
                    重试读取
                  </Button>
                </div>
              ) : evidenceData ? (
                <pre className="m-0 font-mono text-[12px] leading-6 whitespace-pre-wrap wrap-anywhere text-[#0F0F10]">
                  {displayExcerpt(evidenceData.text)
                    .split("\n")
                    .map((line, index) => (
                      <span
                        className="flex"
                        key={evidenceData.startLine + index}
                      >
                        <span
                          aria-hidden="true"
                          className="mr-3 w-9 shrink-0 border-r border-[#ECEEF2] pr-2 text-right text-[#5C626E] tabular-nums select-none"
                        >
                          {evidenceData.startLine + index}
                        </span>
                        <span className="min-w-0 flex-1">{line}</span>
                      </span>
                    ))}
                </pre>
              ) : pageLines ? (
                <pre className="m-0 font-mono text-[12px] leading-6 whitespace-pre-wrap wrap-anywhere text-[#0F0F10]">
                  {pageLines.lines.map((line, index) => (
                    <span className="flex" key={pageLines.startLine + index}>
                      <span
                        aria-hidden="true"
                        className="mr-3 w-9 shrink-0 border-r border-[#ECEEF2] pr-2 text-right text-[#5C626E] tabular-nums select-none"
                      >
                        {pageLines.startLine + index}
                      </span>
                      <span className="min-w-0 flex-1">{line}</span>
                    </span>
                  ))}
                </pre>
              ) : null}
            </div>

            {((evidenceData &&
              (evidenceData.startLine > 1 ||
                evidenceData.endLine < evidenceData.totalLines)) ||
              (pageLines &&
                (pageLines.startLine > 1 ||
                  pageLines.endLine < pageLines.totalLines))) && (
              <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[#E4E6EB] bg-[#FAFBFD] px-4 py-2">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={
                    loading ||
                    (evidenceData
                      ? evidenceData.startLine <= 1
                      : (pageLines?.startLine ?? 1) <= 1)
                  }
                  onClick={() => {
                    if (evidenceData) {
                      setEvidenceStartLine(
                        Math.max(1, evidenceData.startLine - 200),
                      );
                    } else if (pageLines) {
                      setPageStartLine(Math.max(1, pageLines.startLine - 200));
                    }
                  }}
                >
                  上一段
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={
                    loading ||
                    (evidenceData
                      ? evidenceData.endLine >= evidenceData.totalLines
                      : (pageLines?.endLine ?? 0) >=
                        (pageLines?.totalLines ?? 0))
                  }
                  onClick={() => {
                    if (evidenceData) {
                      setEvidenceStartLine(evidenceData.endLine + 1);
                    } else if (pageLines) {
                      setPageStartLine(pageLines.endLine + 1);
                    }
                  }}
                >
                  下一段
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  );
}

export function ScenarioEditor(
  p: EditorProps & {
    domains: T.BusinessDomain[];
    workspaceId?: string;
    initial?: T.ScenarioReport;
    domain?: string;
    compile?: boolean;
    layout?: "page" | "dialog";
    onDocuments: () => void;
  },
) {
  const { config, kbId, domains, workspaceId } = p;
  const layout = p.layout ?? "dialog";
  const formId = useId();
  const [activeInitial, setActiveInitial] = useState<
    T.ScenarioReport | undefined
  >(p.initial);
  const [reloadNotice, setReloadNotice] = useState("");
  const context = { config, kbId };

  const [pages, , loading, failure] = Q.useLoad(
    context,
    [],
    async () =>
      (await listPages(config, kbId)).filter(
        (pg) => !isDomainPage(pg) && pg.path !== activeInitial?.path,
      ),
    "暂时无法读取可关联的文档",
    activeInitial?.path ?? "",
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

  const [form, set] = useState<ScenarioFormState>(() =>
    buildFormState({
      initial: p.initial,
      body: p.body,
      domains,
      domain: p.domain,
      kbId,
    }),
  );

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

  const [research, showResearch] = useState(
    !!p.compile || !!activeInitial?.research,
  );
  const [sections, setSections] = useState(() => ({
    chains:
      form.stepMode === "chain-derived" || (p.initial?.chains?.length ?? 0) > 0,
    controls: (p.initial?.controls?.length ?? 0) > 0,
    claims: (p.initial?.claimBindings?.length ?? 0) > 0,
    shared: (p.initial?.sharedDependencies?.length ?? 0) > 0,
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
  const [confirmReload, setConfirmReload] = useState(false);
  const [error, report] = useState("");
  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const [busy, run, setBusy] = Q.useBusy(report);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectTarget, setInspectTarget] =
    useState<EvidenceInspectTarget | null>(null);
  useUnsavedChanges(dirty ? "业务场景" : null);

  const change = (v: Partial<ScenarioFormState>) => {
    set((s) => ({ ...s, ...v }));
    if (v.steps || v.title !== undefined || v.aliases !== undefined)
      setPlan(undefined);
    mark(true);
    confirm(false);
    report("");
    setReloadNotice("");
  };

  const {
    stepMode,
    defaultChainKey,
    steps,
    chains,
    controls,
    claimBindings,
    sharedDependencies,
    repoBaselines,
  } = form;

  const effectiveDefaultChain = useMemo(
    () => chains.find((c) => c._key === defaultChainKey) ?? chains[0],
    [chains, defaultChainKey],
  );
  const defaultChainId = effectiveDefaultChain?.id.trim() ?? "";

  const revise = !!activeInitial && activeInitial.state !== "draft";
  const choices = useMemo(() => new Set(pages.map((pg) => pg.path)), [pages]);
  const otherKbs = useMemo(
    () => workspaceKbs.filter((item) => item.id !== kbId),
    [workspaceKbs, kbId],
  );
  const kbNameMap = useMemo(
    () => new Map(workspaceKbs.map((item) => [item.id, item.name])),
    [workspaceKbs],
  );
  const chainOptions: Array<readonly [string, string]> = useMemo(
    () => [
      ["", "不绑定特定链路"],
      ...chains
        .filter((c) => c.id.trim())
        .map(
          (c) =>
            [
              c.id.trim(),
              c.name.trim() ? `${c.name} (${c.id})` : c.id,
            ] as const,
        ),
    ],
    [chains],
  );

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

  const propInitialKeyRef = useRef(
    `${p.initial?.path ?? ""}:${p.initial?.versionHash ?? ""}:${p.body}`,
  );
  useEffect(() => {
    const nextKey = `${p.initial?.path ?? ""}:${p.initial?.versionHash ?? ""}:${p.body}`;
    if (nextKey === propInitialKeyRef.current) return;
    propInitialKeyRef.current = nextKey;
    const nextForm = buildFormState({
      initial: p.initial,
      body: p.body,
      domains,
      domain: p.domain,
      kbId,
    });
    setActiveInitial(p.initial);
    set(nextForm);
    setSections({
      chains:
        nextForm.stepMode === "chain-derived" || nextForm.chains.length > 0,
      controls: nextForm.controls.length > 0,
      claims: nextForm.claimBindings.length > 0,
      shared: nextForm.sharedDependencies.length > 0,
    });
    setPlan(undefined);
    setPinned(undefined);
    setConflict(null);
    setConfirmReload(false);
    setReloadNotice("");
    mark(false);
    confirm(false);
    report("");
  }, [p.initial, p.body, p.domain, domains, kbId]);

  const evidenceItems = useMemo<EvidenceInspectTarget[]>(() => {
    const list: EvidenceInspectTarget[] = [];
    const seen = new Set<string>();
    const push = (item: EvidenceInspectTarget) => {
      if (seen.has(item.id)) return;
      seen.add(item.id);
      list.push(item);
    };

    if (activeInitial?.path) {
      for (const ev of activeInitial.evidence) {
        if (!ev.currentVersion) continue;
        push({
          kind: "evidence",
          id: `ev:${ev.resource}`,
          resource: ev.resource,
          title: ev.title ?? evidenceOrigin(ev.resource),
          scenarioPath: activeInitial.path,
          subtitle: evidenceOrigin(ev.resource),
        });
      }
      for (const binding of claimBindings) {
        const res = binding.resource.trim();
        if (!res) continue;
        const matched = matchScenarioEvidence(activeInitial, res);
        if (matched) {
          push({
            kind: "evidence",
            id: `ev:${matched.matchedResource}`,
            resource: matched.matchedResource,
            title: binding.id.trim() || matched.evidence.title || "断言依据",
            scenarioPath: activeInitial.path,
            startLine: parseLineAnchor(res),
            subtitle: evidenceOrigin(res),
          });
        }
      }
    }

    const allSteps = [
      ...(stepMode === "chain-derived" ? [] : steps),
      ...chains.flatMap((c) => c.steps),
    ];
    for (const st of allSteps) {
      const pagePath = st.page.trim();
      if (!pagePath) continue;
      const targetKbId = opt(st.refKbId) ?? kbId;
      const pg = (
        targetKbId === kbId ? pages : (crossKbPages[targetKbId] ?? [])
      ).find((item) => item.path === pagePath);
      push({
        kind: "page",
        id: `page:${targetKbId}:${pagePath}`,
        kbId: targetKbId,
        pagePath,
        title: pg?.title ?? pagePath,
        subtitle:
          targetKbId !== kbId
            ? `跨库 ${kbNameMap.get(targetKbId) ?? targetKbId}`
            : st.action.trim() || "步骤关联文档",
      });
    }

    for (const dep of sharedDependencies) {
      const pagePath = dep.page.trim();
      if (!pagePath) continue;
      const targetKbId = opt(dep.kbId) ?? kbId;
      const pg = (
        targetKbId === kbId ? pages : (crossKbPages[targetKbId] ?? [])
      ).find((item) => item.path === pagePath);
      push({
        kind: "page",
        id: `page:${targetKbId}:${pagePath}`,
        kbId: targetKbId,
        pagePath,
        title: pg?.title ?? pagePath,
        subtitle: dep.role.trim() || sharedRefKindLabel[dep.kind],
      });
    }

    if (plan) {
      for (const cand of plan.candidates) {
        const matchedEv = cand.resource
          ? matchScenarioEvidence(activeInitial, cand.resource)
          : undefined;
        if (matchedEv && activeInitial?.path) {
          push({
            kind: "evidence",
            id: `ev:${matchedEv.matchedResource}`,
            resource: matchedEv.matchedResource,
            title: cand.title,
            scenarioPath: activeInitial.path,
            startLine: cand.line,
            subtitle: `编纂候选 · 第 ${cand.line} 行`,
          });
        } else {
          push({
            kind: "page",
            id: `page:${kbId}:${cand.page}`,
            kbId,
            pagePath: cand.page,
            title: cand.title,
            subtitle: `编纂候选 · 第 ${cand.line} 行`,
          });
        }
      }
    }

    return list;
  }, [
    activeInitial,
    claimBindings,
    stepMode,
    steps,
    chains,
    sharedDependencies,
    plan,
    kbId,
    pages,
    crossKbPages,
    kbNameMap,
  ]);

  const openInspect = (target: EvidenceInspectTarget) => {
    setInspectTarget(target);
    setInspectorOpen(true);
  };

  const inspectPageRef = (
    targetKbId: string,
    pagePath: string,
    title: string,
  ) => {
    openInspect({
      kind: "page",
      id: `page:${targetKbId}:${pagePath}`,
      kbId: targetKbId,
      pagePath,
      title,
      subtitle:
        targetKbId !== kbId
          ? `跨库 ${kbNameMap.get(targetKbId) ?? targetKbId}`
          : undefined,
    });
  };

  const canInspectResource = (resource: string) => {
    const clean = resource.trim();
    if (!clean) return false;
    if (activeInitial?.path) return true;
    return choices.has(stripLineAnchor(clean));
  };

  const inspectResourceRef = (resource: string, title: string) => {
    const clean = resource.trim();
    if (!clean) return;
    const matched = matchScenarioEvidence(activeInitial, clean);
    if (matched && activeInitial?.path) {
      openInspect({
        kind: "evidence",
        id: `ev:${matched.matchedResource}`,
        resource: matched.matchedResource,
        title: title || matched.evidence.title || evidenceOrigin(clean),
        scenarioPath: activeInitial.path,
        startLine: parseLineAnchor(clean),
        subtitle: evidenceOrigin(clean),
      });
      return;
    }
    const base = stripLineAnchor(clean);
    const localPage = pages.find((pg) => pg.path === base);
    if (localPage) {
      inspectPageRef(kbId, localPage.path, localPage.title);
      return;
    }
    if (activeInitial?.path) {
      openInspect({
        kind: "evidence",
        id: `ev:${clean}`,
        resource: clean,
        title: title || evidenceOrigin(clean),
        scenarioPath: activeInitial.path,
        startLine: parseLineAnchor(clean),
        subtitle: evidenceOrigin(clean),
      });
    }
  };

  const toggleInspector = () => {
    setInspectorOpen((prev) => {
      const next = !prev;
      if (next && !inspectTarget && evidenceItems.length > 0) {
        setInspectTarget(evidenceItems[0]!);
      }
      return next;
    });
  };

  const moveTopStep = (i: number, delta: -1 | 1) => {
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
        const currentStepsForCompile =
          stepMode === "chain-derived"
            ? chains.flatMap((c) => c.steps)
            : [...steps, ...chains.flatMap((c) => c.steps)];
        const compilePages = [
          ...new Set(
            currentStepsForCompile.flatMap((s) =>
              !s.refKbId && s.page && choices.has(s.page) ? [s.page] : [],
            ),
          ),
        ];
        const preview = await compileScenario(config, kbId, {
          ...compiler,
          title,
          domain,
          owner,
          scenario: activeInitial?.path,
          pages: compilePages,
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
    if (!draft || !plan) return;
    const candidatePageSet = new Set(plan.candidates.map((c) => c.page));
    const selectedSet = new Set(selectedPages);
    const keepStep = (st: T.ScenarioStepInput) => {
      const refKb = opt(st.refKbId);
      if (refKb && refKb !== kbId) return true;
      return !candidatePageSet.has(st.page) || selectedSet.has(st.page);
    };
    const stepIdentity = (st: T.ScenarioStepInput) =>
      `${opt(st.refKbId) ?? kbId}:${st.page.trim()}:${opt(st.chainId) ?? ""}`;

    const existingActiveSteps = (
      stepMode === "chain-derived"
        ? (effectiveDefaultChain?.steps ?? [])
        : steps
    ).filter((st) => st.page.trim() && keepStep(st));

    const seenStepIds = new Set(existingActiveSteps.map(stepIdentity));
    const additions = draft.steps.filter(
      (st) => keepStep(st) && !seenStepIds.has(stepIdentity(st)),
    );
    const combinedTopSteps: T.ScenarioStepInput[] = [
      ...existingActiveSteps.map((st) => sanitizeStep(st, kbId)),
      ...additions.map((st) => sanitizeStep(st, kbId)),
    ];

    const toExistingChainInput = (c: ChainDraft): T.ScenarioChain => ({
      id: c.id.trim(),
      name: c.name.trim(),
      entry: c.entry.trim(),
      kind: c.kind,
      ...(opt(c.condition) ? { condition: opt(c.condition) } : {}),
      ...(c.controlIds.length ? { controlIds: c.controlIds } : {}),
      steps: c.steps
        .filter((st) => st.page.trim() && keepStep(st))
        .map((st) => sanitizeStep(st, kbId)),
      ...(c.branches.length
        ? {
            branches: c.branches.map((b) => ({
              condition: b.condition,
              targetChainId: b.targetChainId,
              ...(opt(b.rationale) ? { rationale: opt(b.rationale) } : {}),
            })),
          }
        : {}),
    });

    const existingEmptyFallbackChains = chains
      .filter((c) => c.steps.length === 0)
      .map(toExistingChainInput);
    const existingEmptyFallbackIds = new Set(
      existingEmptyFallbackChains.map((c) => c.id).filter(Boolean),
    );

    const filteredDraftChains = draft.chains?.length
      ? draft.chains.flatMap((ch) => {
          if (existingEmptyFallbackIds.has(ch.id.trim())) {
            return [{ ...ch, steps: [] }];
          }
          const hadSteps = ch.steps.length > 0;
          const nextSteps = ch.steps.filter(keepStep);
          return !hadSteps || nextSteps.length > 0
            ? [{ ...ch, steps: nextSteps }]
            : [];
        })
      : undefined;

    const existingChainsInput: T.ScenarioChain[] | undefined = chains.length
      ? chains.flatMap((c) => {
          const isFallback = c.steps.length === 0;
          const mapped = toExistingChainInput(c);
          return isFallback || mapped.steps.length > 0 ? [mapped] : [];
        })
      : undefined;

    const adoptedChainIds = new Set(
      (filteredDraftChains ?? []).map((ch) => ch.id.trim()),
    );
    const preservedFallbackChains = existingEmptyFallbackChains.filter(
      (c) => !c.id || !adoptedChainIds.has(c.id),
    );

    const nextChainsSource =
      filteredDraftChains && filteredDraftChains.length > 0
        ? [...filteredDraftChains, ...preservedFallbackChains]
        : stepMode === "legacy-single"
          ? undefined
          : existingChainsInput?.length
            ? existingChainsInput
            : undefined;

    const adoptBaseChain =
      stepMode === "chain-derived" && effectiveDefaultChain
        ? {
            ...effectiveDefaultChain,
            entry:
              opt(effectiveDefaultChain.entry) ??
              words(form.symbols)[0] ??
              opt(form.query) ??
              opt(form.title) ??
              "",
          }
        : undefined;

    const nextShape = resolveStepDraftShape({
      isExisting: Boolean(activeInitial),
      topSteps: combinedTopSteps,
      chains: nextChainsSource,
      currentKbId: kbId,
      preferChainDerivedWhenNoChains: stepMode === "chain-derived",
      preferDualLayer: stepMode === "dual-layer",
      existingDefaultChain: adoptBaseChain,
    });

    const adoptedControls = draft.controls?.length
      ? draft.controls.map(toControlDraft)
      : plan.detectedControls?.length && !controls.length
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
      : plan.repoBaselines?.length
        ? plan.repoBaselines.map((b) => ({ ...b }))
        : repoBaselines;

    setPinned(draft.expectedDependencies);
    showResearch(false);
    setSections((prev) => ({
      chains:
        prev.chains ||
        nextShape.stepMode === "chain-derived" ||
        nextShape.chains.length > 0,
      controls: prev.controls || adoptedControls.length > 0,
      claims: prev.claims || adoptedClaims.length > 0,
      shared: prev.shared || adoptedShared.length > 0,
    }));
    change({
      body: form.body.trim() ? form.body : draft.body,
      stepMode: nextShape.stepMode,
      defaultChainKey: nextShape.defaultChainKey,
      steps: nextShape.steps,
      chains: nextShape.chains,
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
      Boolean(c.id.trim()) &&
      Boolean(c.name.trim()) &&
      Boolean(c.entry.trim()) &&
      c.steps.every((s) => Boolean(s.action.trim()) && stepPageValid(s)) &&
      c.branches.every(
        (b) => Boolean(b.condition.trim()) && Boolean(b.targetChainId.trim()),
      ),
  );
  const controlsValid = controls.every(
    (c) =>
      Boolean(c.id.trim()) &&
      Boolean(c.key.trim()) &&
      Boolean(c.condition.trim()),
  );
  const claimsValid = claimBindings.every(
    (c) =>
      Boolean(c.id.trim()) &&
      Boolean(c.statement.trim()) &&
      c.statement.trim().length <= 300 &&
      Boolean(c.resource.trim()),
  );
  const sharedValid = sharedDependencies.every(
    (d) =>
      Boolean(d.id.trim()) && Boolean(d.page.trim()) && Boolean(d.role.trim()),
  );

  const stepsSectionValid =
    stepMode === "chain-derived"
      ? chains.length > 0 &&
        Boolean(effectiveDefaultChain) &&
        (effectiveDefaultChain?.steps.length ?? 0) > 0
      : steps.length > 0 &&
        steps.every((s) => Boolean(s.action.trim()) && stepPageValid(s));

  const valid =
    [form.title, form.owner, form.domain, form.body].every((v) => v.trim()) &&
    available &&
    stepsSectionValid &&
    chainsValid &&
    controlsValid &&
    claimsValid &&
    sharedValid;

  const validationHint = useMemo(() => {
    if (!dirty || valid) return "";
    if (!available) return "请选择一个有效的未归档业务域。";
    if (
      ![form.title, form.owner, form.domain, form.body].every((v) => v.trim())
    )
      return "请补全场景名称、负责人、业务域与适用范围规则。";
    if (!stepsSectionValid) {
      return stepMode === "chain-derived"
        ? "默认链路至少需要 1 个有效步骤（核对内容与关联文档）。"
        : "请补全概览步骤的核对内容与关联文档。";
    }
    if (!chainsValid)
      return "请补全链路中的必填项（链路 ID、名称、入口标识、步骤及分支目标）。";
    if (!controlsValid)
      return "请补全运行时开关的必填项（控制 ID、Key 与生效条件）。";
    if (!claimsValid)
      return "请补全逐断言依据绑定的必填项（断言 ID、结论与依据资源 URI）。";
    if (!sharedValid)
      return "请补全共享依赖的必填项（依赖 ID、目标页面与依赖职责）。";
    return "请检查必填项后再保存。";
  }, [
    dirty,
    valid,
    available,
    form.title,
    form.owner,
    form.domain,
    form.body,
    stepsSectionValid,
    stepMode,
    chainsValid,
    controlsValid,
    claimsValid,
    sharedValid,
  ]);

  const reloadLatest = async () => {
    if (!activeInitial?.path || busy) return;
    setBusy("reload");
    report("");
    try {
      clearApiCaches();
      const [catalog, pageRes] = await Promise.all([
        listScenarios(config, kbId),
        getPageContent(config, kbId, activeInitial.path),
      ]);
      const latest = catalog.items.find(
        (item) => item.path === activeInitial.path,
      );
      if (!latest) {
        report(
          "未找到该场景的最新版本，可能已被删除或移动；当前编辑内容已保留。",
        );
        return;
      }
      const latestBody = scenarioBody(stripFrontmatter(pageRes.page.markdown));
      const nextForm = buildFormState({
        initial: latest,
        body: latestBody,
        domains: catalog.domains.length ? catalog.domains : domains,
        domain: latest.domainPath,
        kbId,
      });
      setActiveInitial(latest);
      set(nextForm);
      setSections({
        chains:
          nextForm.stepMode === "chain-derived" || nextForm.chains.length > 0,
        controls: nextForm.controls.length > 0,
        claims: nextForm.claimBindings.length > 0,
        shared: nextForm.sharedDependencies.length > 0,
      });
      setPinned(undefined);
      setPlan(undefined);
      setConflict(null);
      setConfirmReload(false);
      mark(false);
      confirm(false);
      setReloadNotice(
        `已重新加载最新版本（${latest.versionHash.slice(0, 8)}）`,
      );
    } catch (err) {
      report(
        err instanceof Error
          ? `重新加载失败：${err.message}`
          : "重新加载最新版本失败，当前编辑内容已保留。",
      );
    } finally {
      setBusy(null);
    }
  };

  const handleSave = async () => {
    if (!valid || discard || busy) return;
    setBusy("save");
    report("");
    setConflict(null);
    try {
      const cleanChains: T.ScenarioChain[] | undefined = chains.length
        ? chains.map((c) => {
            const cId = c.id.trim();
            return {
              id: cId,
              name: c.name.trim(),
              entry: c.entry.trim(),
              kind: c.kind,
              ...(opt(c.condition) ? { condition: opt(c.condition) } : {}),
              ...(c.controlIds.length ? { controlIds: c.controlIds } : {}),
              steps: c.steps.map((s) =>
                sanitizeStep(
                  { ...s, chainId: opt(s.chainId) ?? opt(cId) },
                  kbId,
                ),
              ),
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
            };
          })
        : undefined;

      const cleanSteps: T.ScenarioStepInput[] =
        stepMode === "chain-derived" && effectiveDefaultChain
          ? effectiveDefaultChain.steps.map((s) =>
              sanitizeStep(
                {
                  ...s,
                  chainId: opt(s.chainId) ?? opt(effectiveDefaultChain.id),
                },
                kbId,
              ),
            )
          : steps.map((s) => sanitizeStep(s, kbId));

      const cleanControls: T.ScenarioRuntimeControl[] | undefined =
        controls.length
          ? controls.map((c) => ({
              id: c.id.trim(),
              kind: c.kind,
              key: c.key.trim(),
              environments: words(c.environmentsText),
              condition: c.condition.trim(),
              ...(opt(c.resource) ? { resource: opt(c.resource) } : {}),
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
              ...(opt(b.chainId) ? { chainId: opt(b.chainId) } : {}),
              ...(b.controlIds.length ? { controlIds: b.controlIds } : {}),
              resource: b.resource.trim(),
              ...(opt(b.revision) ? { revision: opt(b.revision) } : {}),
              ...(opt(b.version) ? { version: opt(b.version) } : {}),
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
              ...(opt(d.version) ? { version: opt(d.version) } : {}),
              role: d.role.trim(),
              ...(opt(d.chainId) ? { chainId: opt(d.chainId) } : {}),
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
        ...(activeInitial
          ? {
              path: activeInitial.path,
              expectedVersionHash: activeInitial.versionHash,
            }
          : {}),
      });
      mark(false);
      if ("proposal" in result) {
        p.onSaved(result.proposal.path, true, result.proposal.id);
      } else {
        p.onSaved(result.page.path, false);
      }
    } catch (err) {
      const isConflict =
        err instanceof ApiClientError &&
        (err.status === 409 ||
          err.status === 412 ||
          err.code === "version_conflict");
      if (isConflict) {
        setConflict({
          message: err.message,
          canReload: Boolean(activeInitial?.path),
        });
      } else {
        report(
          err instanceof Error ? err.message : "场景保存失败，输入内容已保留",
        );
      }
    } finally {
      setBusy(null);
    }
  };

  const fields = [
    ["owner", "负责人或团队", "例如 履约运营组"],
    ["title", "场景名称", "例如 跨店退货验收"],
    ["aliases", "常用叫法（选填）", "用逗号分隔，例如 异店退件，门店代收"],
  ] as const;

  const requestClose = () => (dirty ? confirm(true) : p.onClose());
  const saveButtonLabel =
    busy === "save" ? "正在保存…" : revise ? "提交修订提案" : "保存场景";
  const saveAgentConfirm = revise
    ? `提交业务场景「${form.title.trim() || activeInitial?.title || "未命名场景"}」的修订提案`
    : `保存业务场景「${form.title.trim() || "未命名场景"}」`;

  const totalStepCount =
    stepMode === "chain-derived"
      ? (effectiveDefaultChain?.steps.length ?? 0)
      : steps.length;

  const switchToDualLayer = () => {
    const derivedSteps = effectiveDefaultChain?.steps.length
      ? effectiveDefaultChain.steps.map((st) =>
          toStepDraft({
            ...st,
            chainId: opt(st.chainId) ?? opt(effectiveDefaultChain.id),
          }),
        )
      : [createEmptyStep(defaultChainId)];
    change({
      stepMode: "dual-layer",
      steps: derivedSteps,
    });
  };

  const switchToChainDerived = () => {
    const targetChain =
      chains.find((c) => c._key === defaultChainKey && c.steps.length > 0) ??
      chains.find((c) => c.steps.length > 0) ??
      chains[0];
    if (!targetChain) return;
    const seededSteps =
      targetChain.steps.length > 0
        ? targetChain.steps
        : steps.some((st) => st.action.trim() || st.page.trim())
          ? steps.map((st) =>
              toStepDraft({
                ...st,
                chainId: opt(st.chainId) ?? opt(targetChain.id),
              }),
            )
          : [createEmptyStep(targetChain.id)];
    const nextChains = chains.map((c) =>
      c._key === targetChain._key ? { ...c, steps: seededSteps } : c,
    );
    setSections((s) => ({ ...s, chains: true }));
    change({
      stepMode: "chain-derived",
      defaultChainKey: targetChain._key,
      steps: [],
      chains: nextChains,
    });
  };

  const conflictBanner = conflict && (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-2.5 rounded-[8px] border border-[#FCD99B] bg-[#FFF7E6] px-3.5 py-2.5 text-xs text-[#9A4A00]"
    >
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden />
        <div className="min-w-0 space-y-0.5">
          <div className="font-semibold">版本冲突 · 当前输入内容已完整保留</div>
          <p className="m-0 leading-relaxed wrap-anywhere">
            {conflict.message}
          </p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {conflict.canReload && (
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="bg-white"
            disabled={!!busy}
            data-agent-confirm={
              dirty ? "放弃当前未保存修改并重新加载最新场景版本" : undefined
            }
            onClick={() => {
              if (dirty) setConfirmReload(true);
              else void reloadLatest();
            }}
          >
            <RefreshCw
              size={12}
              className={busy === "reload" ? "animate-spin" : undefined}
              aria-hidden
            />
            {busy === "reload" ? "正在加载…" : "重新加载最新版本"}
          </Button>
        )}
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={!!busy}
          onClick={() => setConflict(null)}
        >
          继续保留当前编辑
        </Button>
      </div>
    </div>
  );

  const reloadConfirmDialog = (
    <AD.AlertDialog
      open={confirmReload}
      onOpenChange={(open) => {
        if (!open && busy !== "reload") setConfirmReload(false);
      }}
    >
      <AD.AlertDialogBackdrop />
      <AD.AlertDialogContent>
        <AD.AlertDialogTitle>放弃当前修改并重新加载？</AD.AlertDialogTitle>
        <AD.AlertDialogDescription>
          重新加载将覆盖当前所有未保存修改，确定继续？
        </AD.AlertDialogDescription>
        <div className="flex justify-end gap-2">
          <AD.AlertDialogClose disabled={busy === "reload"}>
            取消
          </AD.AlertDialogClose>
          <AD.AlertDialogClose
            value="confirm"
            destructive
            disabled={busy === "reload"}
            data-agent-confirm="放弃当前未保存修改并重新加载最新场景版本"
            onClick={() => {
              setConfirmReload(false);
              void reloadLatest();
            }}
          >
            放弃修改并重新加载
          </AD.AlertDialogClose>
        </div>
      </AD.AlertDialogContent>
    </AD.AlertDialog>
  );

  const formContent = (
    <form
      id={formId}
      className="flex min-w-0 flex-col gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        void handleSave();
      }}
    >
      {conflictBanner}
      {reloadNotice && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 rounded-[8px] border border-[#A7F3C4] bg-[#ECFDF3] px-3.5 py-2 text-xs text-[#007A33]"
        >
          <span>{reloadNotice}</span>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label="关闭刷新提示"
            onClick={() => setReloadNotice("")}
          >
            <X size={13} aria-hidden />
          </Button>
        </div>
      )}

      <section className="space-y-4">
        <div className="grid grid-cols-2 gap-3 max-[560px]:grid-cols-1">
          <div className={label}>
            业务域
            {Q.filterSelect(
              domain,
              (nextDomain) => {
                const old = domains.find((d) => d.path === form.domain);
                change({
                  domain: nextDomain,
                  ...(!form.owner || form.owner === old?.owner
                    ? {
                        owner:
                          domains.find((d) => d.path === nextDomain)?.owner ??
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

        <div className="rounded-[10px] border border-[#E4E6EB] bg-[#FAFBFD] px-3.5 py-2.5">
          <Button
            type="button"
            variant="ghost"
            className="h-auto w-full justify-start gap-1.5 rounded-[6px] px-0 py-0.5 text-left text-[13px] font-medium text-[#1D63DF] hover:bg-transparent hover:text-[#174EB5] active:scale-100"
            aria-expanded={research}
            onClick={() => showResearch(!research)}
          >
            {research ? (
              <ArrowUp size={14} aria-hidden />
            ) : (
              <Plus size={14} aria-hidden />
            )}
            <span>从资料编纂</span>
            <span className="ml-1 truncate text-xs font-normal text-[#5C626E] max-[560px]:hidden">
              {research
                ? "收起检索条件"
                : "按业务词、代码标识与多仓源码自动发现链路与依赖"}
            </span>
          </Button>
          {research && (
            <div className="mt-3 flex min-w-0 flex-col gap-3 border-t border-[#ECEEF2] pt-3">
              <label className={label}>
                业务任务
                <Input
                  aria-label="业务任务"
                  placeholder={form.title || "例如 异店退件从何时开始计时"}
                  value={form.query}
                  onValueChange={(nextQuery) => {
                    change({ query: nextQuery });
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
              <label className="flex cursor-pointer items-center gap-2 text-[13px] text-[#474B54]">
                <Checkbox
                  aria-label="自动提交阻塞性缺口为知识需求"
                  checked={escalateGaps}
                  onCheckedChange={(checked) => setEscalateGaps(!!checked)}
                />
                <span>将阻塞性知识缺口自动提交为知识需求</span>
              </label>
              {otherKbs.length > 0 && (
                <details>
                  <summary className="cursor-pointer text-[13px] font-medium text-[#474B54]">
                    跨知识库联查范围
                    {includeCrossKbIds.length
                      ? ` · 已选 ${includeCrossKbIds.length} 个库`
                      : "（选填）"}
                  </summary>
                  <div className="mt-2 flex flex-wrap gap-3">
                    {otherKbs.map((item) => (
                      <label
                        key={item.id}
                        className="flex cursor-pointer items-center gap-1.5 text-xs text-[#474B54]"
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
                    <summary className="cursor-pointer text-[13px] font-medium text-[#474B54]">
                      指定入口资料
                      {sourceIds.length
                        ? ` · 已选 ${sourceIds.length} 份`
                        : "（选填）"}
                    </summary>
                    <div className="mt-2 max-h-36 overflow-y-auto overscroll-contain">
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
                <div className="space-y-3 rounded-[8px] border border-[#C9DDFE] bg-[#EEF4FF]/55 p-3 text-[13px]">
                  <div
                    className="flex flex-wrap items-center justify-between gap-2"
                    aria-live="polite"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <strong className="font-medium tabular-nums text-[#0F0F10]">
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
                        <Badge variant="warning" className="tabular-nums">
                          已升级 {plan.escalatedRequestIds.length} 条知识需求
                        </Badge>
                      )}
                    </div>
                    {plan.draft && (
                      <span className="text-xs tabular-nums text-[#5C626E]">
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
                    <div className="space-y-2 rounded-[6px] border border-[#E4E6EB] bg-white p-2.5 text-xs">
                      <div className="flex flex-wrap gap-1.5 tabular-nums">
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
                          <summary className="cursor-pointer font-medium text-[#0F0F10] tabular-nums">
                            正向调用链（{plan.callChains.length}）
                          </summary>
                          <ul className="mt-1 space-y-1 pl-3 font-mono text-[11px] text-[#474B54]">
                            {plan.callChains.map((item, idx) => (
                              <li
                                key={`${item.from}-${item.to}-${item.symbol}-${idx}`}
                                className="wrap-anywhere"
                              >
                                {item.from} → {item.to} ({item.symbol} ·{" "}
                                {item.kind})
                                {item.resource
                                  ? ` @ ${middleTruncate(item.resource, 42)}${item.line ? `:${item.line}` : ""}`
                                  : ""}
                              </li>
                            ))}
                          </ul>
                        </details>
                      )}
                      {!!plan.reverseCallers?.length && (
                        <details>
                          <summary className="cursor-pointer font-medium text-[#0F0F10] tabular-nums">
                            反向调用方（{plan.reverseCallers.length}）
                          </summary>
                          <ul className="mt-1 space-y-1 pl-3 font-mono text-[11px] text-[#474B54]">
                            {plan.reverseCallers.map((item, idx) => (
                              <li
                                key={`${item.caller}-${item.target}-${idx}`}
                                className="wrap-anywhere"
                              >
                                {item.caller} → {item.target}
                                {item.resource
                                  ? ` @ ${middleTruncate(item.resource, 42)}${item.line ? `:${item.line}` : ""}`
                                  : ""}
                              </li>
                            ))}
                          </ul>
                        </details>
                      )}
                      {!!plan.mqConsumers?.length && (
                        <details>
                          <summary className="cursor-pointer font-medium text-[#0F0F10] tabular-nums">
                            MQ 生产与消费（{plan.mqConsumers.length}）
                          </summary>
                          <ul className="mt-1 space-y-1 pl-3 font-mono text-[11px] text-[#474B54]">
                            {plan.mqConsumers.map((item, idx) => (
                              <li
                                key={`${item.topic}-${item.handler}-${idx}`}
                                className="wrap-anywhere"
                              >
                                [{item.role === "publisher" ? "发布" : "消费"}]{" "}
                                {item.topic} · {item.handler}
                                {item.resource
                                  ? ` @ ${middleTruncate(item.resource, 42)}${item.line ? `:${item.line}` : ""}`
                                  : ""}
                              </li>
                            ))}
                          </ul>
                        </details>
                      )}
                      {!!plan.registrations?.length && (
                        <details>
                          <summary className="cursor-pointer font-medium text-[#0F0F10] tabular-nums">
                            入口注册（{plan.registrations.length}）
                          </summary>
                          <ul className="mt-1 space-y-1 pl-3 font-mono text-[11px] text-[#474B54]">
                            {plan.registrations.map((item, idx) => (
                              <li
                                key={`${item.kind}-${item.target}-${idx}`}
                                className="wrap-anywhere"
                              >
                                [{registrationKindLabel[item.kind]}]{" "}
                                {item.target}
                                {item.resource
                                  ? ` @ ${middleTruncate(item.resource, 42)}${item.line ? `:${item.line}` : ""}`
                                  : ""}
                              </li>
                            ))}
                          </ul>
                        </details>
                      )}
                      {!!plan.compensations?.length && (
                        <details>
                          <summary className="cursor-pointer font-medium text-[#0F0F10] tabular-nums">
                            补偿与重试（{plan.compensations.length}）
                          </summary>
                          <ul className="mt-1 space-y-1 pl-3 font-mono text-[11px] text-[#474B54]">
                            {plan.compensations.map((item, idx) => (
                              <li
                                key={`${item.kind}-${item.symbol}-${idx}`}
                                className="wrap-anywhere"
                              >
                                [{compensationKindLabel[item.kind]}]{" "}
                                {item.symbol}
                                {item.resource
                                  ? ` @ ${middleTruncate(item.resource, 42)}${item.line ? `:${item.line}` : ""}`
                                  : ""}
                              </li>
                            ))}
                          </ul>
                        </details>
                      )}
                      {!!plan.detectedControls?.length && (
                        <details>
                          <summary className="cursor-pointer font-medium text-[#0F0F10] tabular-nums">
                            识别到的运行时开关（{plan.detectedControls.length}）
                          </summary>
                          <ul className="mt-1 space-y-1 pl-3 text-[11px] text-[#474B54]">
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
                    <div className="rounded-[6px] border border-[#E4E6EB] bg-white p-2.5 text-xs">
                      <div className="mb-1 font-medium text-[#0F0F10] tabular-nums">
                        锁定代码仓库基线（{plan.repoBaselines.length}）
                      </div>
                      <div className="space-y-1 font-mono text-[11px] text-[#474B54]">
                        {plan.repoBaselines.map((b, idx) => (
                          <div
                            key={`${b.repository}-${b.commitSha}-${idx}`}
                            className="truncate"
                            title={b.repository}
                          >
                            {middleTruncate(b.repository, 42)}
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
                    <div className="rounded-[6px] border border-[#FCD99B] bg-[#FFF7E6] p-2.5 text-xs text-[#9A4A00]">
                      <div className="mb-1 font-medium tabular-nums">
                        待澄清缺口（{plan.escalationCandidates.length}）
                      </div>
                      <ul className="space-y-1.5">
                        {plan.escalationCandidates.map((cand, idx) => (
                          <li
                            key={`${cand.kind}-${cand.question}-${idx}`}
                            className="wrap-anywhere"
                          >
                            <Badge
                              variant={
                                cand.blocking ? "destructive" : "warning"
                              }
                              className="mr-1.5 px-1.5 py-0 text-[10px]"
                            >
                              {cand.blocking ? "阻塞" : "建议"}
                            </Badge>
                            <Badge
                              variant="outline"
                              title={cand.kind}
                              className="mr-1.5 bg-white px-1.5 py-0 text-[10px] text-[#474B54]"
                            >
                              {localizeEscalationKind(cand.kind)}
                            </Badge>
                            <span>{cand.question}</span>
                            {cand.evidenceRef && (
                              <span
                                className="ml-1 font-mono text-[11px] text-[#9A4A00]"
                                title={cand.evidenceRef}
                              >
                                ({middleTruncate(cand.evidenceRef, 40)})
                              </span>
                            )}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {plan.candidates.map((c) => (
                    <div
                      key={c.page}
                      className="flex gap-2 border-t border-[#C9DDFE]/80 pt-2"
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
                                : selectedPages.filter(
                                    (item) => item !== c.page,
                                  ),
                            )
                          }
                        />
                      )}
                      <details className="min-w-0 flex-1">
                        <summary className="cursor-pointer wrap-anywhere">
                          <span className="font-medium text-[#0F0F10]">
                            {c.title}
                          </span>
                          <span className="mt-1 block pl-3 text-xs text-[#5C626E]">
                            {evidenceOrigin(c.resource)} · {matchLabel[c.match]}{" "}
                            · {kindLabel[c.kind]}
                          </span>
                        </summary>
                        <div className="mt-1 pl-3 text-xs leading-6 wrap-anywhere text-[#5C626E]">
                          <p title={c.resource ?? c.page}>
                            {middleTruncate(c.resource ?? c.page, 48)} · 第{" "}
                            <span className="tabular-nums">{c.line}</span> 行 ·
                            版本{" "}
                            {(c.revision ?? c.sourceVersion ?? c.version).slice(
                              0,
                              12,
                            )}
                          </p>
                          {plan.relations
                            .filter((r) => r.to === c.page)
                            .map((r) => (
                              <div key={r.from + r.via}>
                                {pages.find((pg) => pg.path === r.from)?.title}{" "}
                                · {r.via === "markdown" ? "文档链接" : r.via}
                              </div>
                            ))}
                          <p className="text-[#474B54]">
                            {displayExcerpt(c.excerpt)}
                          </p>
                        </div>
                      </details>
                      {layout === "page" && (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          className="shrink-0 self-start"
                          aria-label={`预览候选文档 ${c.title}`}
                          onClick={() =>
                            c.resource &&
                            matchScenarioEvidence(activeInitial, c.resource)
                              ? inspectResourceRef(c.resource, c.title)
                              : inspectPageRef(kbId, c.page, c.title)
                          }
                        >
                          <Eye size={13} aria-hidden />
                          预览
                        </Button>
                      )}
                    </div>
                  ))}
                  {[...plan.warnings, ...plan.unresolved].map((text) => (
                    <p key={text} className="text-xs text-[#9A4A00]">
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
            rows={4}
            value={form.body}
            placeholder="写清触发条件、适用边界和例外。支持 Markdown。"
            onValueChange={(nextBody) => change({ body: nextBody })}
          />
        </label>
      </section>

      {stepMode === "chain-derived" ? (
        <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-[10px] border border-[#C9DDFE] bg-[#EEF4FF]/60 px-3.5 py-3">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <span className="text-[13px] font-semibold text-[#0F0F10]">
              场景概览步骤
            </span>
            <Badge variant="accent" className="text-[11px]">
              由默认链路派生概览步骤
            </Badge>
            <span className="text-xs text-[#474B54] tabular-nums">
              {defaultChainId ? `默认链路 ${defaultChainId}` : "默认链路"} ·{" "}
              {effectiveDefaultChain?.steps.length ?? 0} 步
            </span>
          </div>
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="bg-white"
            onClick={switchToDualLayer}
          >
            自定义独立概览步骤
          </Button>
        </div>
      ) : (
        <fieldset className="flex min-w-0 flex-col gap-2.5 rounded-[10px] border border-[#E4E6EB] bg-[#FAFBFD] p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <legend className="text-[13px] font-semibold text-[#0F0F10]">
                {stepMode === "dual-layer" ? "概览与回退步骤" : "场景概览步骤"}
              </legend>
              <Badge
                variant="accent"
                className="px-1.5 py-0 text-[11px] tabular-nums"
              >
                {steps.length}
              </Badge>
              {stepMode === "dual-layer" && (
                <Badge variant="secondary" className="text-[11px] font-normal">
                  独立概览步骤 · 保留既有回退语义
                </Badge>
              )}
            </div>
            {stepMode === "dual-layer" && chains.length > 0 && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                className="bg-white"
                onClick={switchToChainDerived}
              >
                改为由默认链路派生
              </Button>
            )}
          </div>
          <div className="rounded-[8px] border border-[#E4E6EB] bg-white p-3">
            <StepListEditor
              steps={steps}
              prefix="步骤"
              kbId={kbId}
              pagesForKb={pagesForKb}
              crossKbPages={crossKbPages}
              ensureKbPages={ensureKbPages}
              otherKbs={otherKbs}
              kbNameMap={kbNameMap}
              chainOptions={chainOptions}
              showChainSelect={chains.length > 0}
              allowRemoveLast={false}
              addLabel="添加步骤"
              onUpdateStep={(key, patch) =>
                change({
                  steps: steps.map((x) =>
                    x._key === key ? { ...x, ...patch } : x,
                  ),
                })
              }
              onMoveStep={moveTopStep}
              onRemoveStep={(key) =>
                change({ steps: steps.filter((x) => x._key !== key) })
              }
              onAddStep={() => change({ steps: [...steps, createEmptyStep()] })}
              onInspectPage={layout === "page" ? inspectPageRef : undefined}
            />
          </div>
        </fieldset>
      )}

      <div className="space-y-3">
        <CollapsibleSection
          title="链路与分支"
          subtitle={
            stepMode === "chain-derived"
              ? "默认链路自动同步为场景顶层步骤，支持多入口与分支跳转"
              : "多入口同步/异步/补偿链路与分支跳转"
          }
          count={chains.length}
          open={sections.chains}
          onToggle={() => setSections((s) => ({ ...s, chains: !s.chains }))}
          icon={<GitBranch size={14} />}
        >
          {stepMode === "chain-derived" && defaultChainId && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-[#C9DDFE] bg-[#EEF4FF]/60 px-3 py-2 text-xs text-[#0F0F10]">
              <span>
                当前由默认链路{" "}
                <code className="font-mono font-medium text-[#1D63DF]">
                  {defaultChainId}
                </code>{" "}
                派生场景顶层步骤，无需重复维护两份步骤列表。
              </span>
              <span className="tabular-nums text-[#5C626E]">
                默认链路步骤 {effectiveDefaultChain?.steps.length ?? 0}
              </span>
            </div>
          )}
          {chains.map((chain, ci) => {
            const isDefaultChain =
              stepMode === "chain-derived" &&
              effectiveDefaultChain?._key === chain._key;
            const updateChain = (patch: Partial<ChainDraft>) => {
              const prevId = chain.id.trim();
              const nextId = patch.id !== undefined ? patch.id.trim() : prevId;
              change({
                chains: chains.map((item) => {
                  if (item._key !== chain._key) return item;
                  const nextSteps =
                    patch.steps ??
                    (patch.id !== undefined && prevId !== nextId
                      ? item.steps.map((st) =>
                          st.chainId === prevId
                            ? { ...st, chainId: nextId || undefined }
                            : st,
                        )
                      : item.steps);
                  return { ...item, ...patch, steps: nextSteps };
                }),
              });
            };
            const moveChainStep = (si: number, delta: -1 | 1) => {
              const order = chain.steps.slice();
              order.splice(si + delta, 0, ...order.splice(si, 1));
              updateChain({ steps: order });
            };
            const removeChain = () => {
              const remaining = chains.filter(
                (item) => item._key !== chain._key,
              );
              if (stepMode === "chain-derived") {
                if (!remaining.length) return;
                change({
                  chains: remaining,
                  defaultChainKey: isDefaultChain
                    ? remaining[0]!._key
                    : defaultChainKey,
                });
                return;
              }
              change({
                chains: remaining,
                stepMode: remaining.length === 0 ? "legacy-single" : stepMode,
                defaultChainKey: remaining[0]?._key ?? "",
              });
            };
            return (
              <div
                key={chain._key}
                className={cn(
                  "space-y-3 rounded-[8px] border p-3",
                  isDefaultChain
                    ? "border-[#C9DDFE] bg-[#EEF4FF]/40"
                    : "border-[#E4E6EB] bg-[#FAFBFD]",
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold tabular-nums text-[#0F0F10]">
                      链路 #{ci + 1}
                      {chain.name ? ` · ${chain.name}` : ""}
                    </span>
                    {stepMode === "chain-derived" &&
                      (isDefaultChain ? (
                        <Badge variant="accent" className="gap-1 text-[11px]">
                          <Star size={11} aria-hidden />
                          默认链路
                        </Badge>
                      ) : (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          onClick={() =>
                            change({
                              defaultChainKey: chain._key,
                              chains: chains.map((item) =>
                                item._key === chain._key && !item.steps.length
                                  ? {
                                      ...item,
                                      steps: [createEmptyStep(item.id)],
                                    }
                                  : item,
                              ),
                            })
                          }
                        >
                          设为默认链路
                        </Button>
                      ))}
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={
                      stepMode === "chain-derived" && chains.length === 1
                    }
                    title={
                      stepMode === "chain-derived" && chains.length === 1
                        ? "至少保留一条默认链路"
                        : "移除链路"
                    }
                    onClick={removeChain}
                  >
                    <Trash2 size={13} aria-hidden />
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
                    onValueChange={(condition) => updateChain({ condition })}
                  />
                </label>
                {controls.length > 0 && (
                  <div className="space-y-1">
                    <span className="text-xs font-medium text-[#474B54]">
                      关联运行时开关
                    </span>
                    <div className="flex flex-wrap gap-3">
                      {controls
                        .filter((ctrl) => ctrl.id.trim())
                        .map((ctrl) => (
                          <label
                            key={ctrl._key}
                            className="flex cursor-pointer items-center gap-1.5 text-xs text-[#474B54]"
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
                              <span className="text-[#5C626E]">
                                ({ctrl.key})
                              </span>
                            )}
                          </label>
                        ))}
                    </div>
                  </div>
                )}
                <div className="space-y-2 border-t border-[#ECEEF2] pt-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium tabular-nums text-[#474B54]">
                      链路步骤（{chain.steps.length}）
                    </span>
                  </div>
                  <StepListEditor
                    steps={chain.steps}
                    prefix={`链路${ci + 1}`}
                    kbId={kbId}
                    pagesForKb={pagesForKb}
                    crossKbPages={crossKbPages}
                    ensureKbPages={ensureKbPages}
                    otherKbs={otherKbs}
                    kbNameMap={kbNameMap}
                    allowRemoveLast={!isDefaultChain}
                    addLabel="添加链路步骤"
                    emptyHint="暂无链路步骤，可点击下方按钮添加。"
                    onUpdateStep={(key, patch) =>
                      updateChain({
                        steps: chain.steps.map((item) =>
                          item._key === key ? { ...item, ...patch } : item,
                        ),
                      })
                    }
                    onMoveStep={moveChainStep}
                    onRemoveStep={(key) =>
                      updateChain({
                        steps: chain.steps.filter((item) => item._key !== key),
                      })
                    }
                    onAddStep={() =>
                      updateChain({
                        steps: [...chain.steps, createEmptyStep(chain.id)],
                      })
                    }
                    onInspectPage={
                      layout === "page" ? inspectPageRef : undefined
                    }
                  />
                </div>
                <div className="space-y-2 border-t border-[#ECEEF2] pt-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium tabular-nums text-[#474B54]">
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
                              _key: nextDraftKey("branch"),
                              condition: "",
                              targetChainId: "",
                              rationale: "",
                            },
                          ],
                        })
                      }
                    >
                      <Plus size={12} aria-hidden />
                      添加分支
                    </Button>
                  </div>
                  {chain.branches.map((br, bi) => {
                    const updateBranch = (patch: Partial<T.ScenarioBranch>) =>
                      updateChain({
                        branches: chain.branches.map((item) =>
                          item._key === br._key ? { ...item, ...patch } : item,
                        ),
                      });
                    const otherChains = chains.filter(
                      (other) => other._key !== chain._key && other.id.trim(),
                    );
                    return (
                      <div
                        key={br._key}
                        className="grid gap-2 rounded-[6px] border border-[#E4E6EB] bg-white p-2 sm:grid-cols-[1fr_150px_1fr_auto]"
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
                            (targetChainId) => updateBranch({ targetChainId }),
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
                                    oc.name ? `${oc.name} (${oc.id})` : oc.id,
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
                                (item) => item._key !== br._key,
                              ),
                            })
                          }
                        >
                          <Trash2 size={13} aria-hidden />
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
            onClick={() => {
              const newChain: ChainDraft = {
                _key: nextDraftKey("chain"),
                id: `chain-${chains.length + 1}`,
                name: "",
                entry: "",
                kind: "sync",
                condition: "",
                controlIds: [],
                steps: [],
                branches: [],
              };
              const nextMode: StepShapeMode =
                stepMode === "legacy-single" ? "dual-layer" : stepMode;
              change({
                stepMode: nextMode,
                chains: [...chains, newChain],
                defaultChainKey: defaultChainKey || newChain._key,
              });
            }}
          >
            <Plus size={14} aria-hidden />
            添加链路
          </Button>
        </CollapsibleSection>

        <CollapsibleSection
          title="运行时开关与环境控制"
          subtitle="功能开关、灰度发布、环境变量与配置项"
          count={controls.length}
          open={sections.controls}
          onToggle={() => setSections((s) => ({ ...s, controls: !s.controls }))}
          icon={<SlidersHorizontal size={14} />}
        >
          {controls.map((ctrl, idx) => {
            const updateCtrl = (patch: Partial<ControlDraft>) =>
              change({
                controls: controls.map((item) =>
                  item._key === ctrl._key ? { ...item, ...patch } : item,
                ),
              });
            return (
              <div
                key={ctrl._key}
                className="space-y-2.5 rounded-[8px] border border-[#E4E6EB] bg-[#FAFBFD] p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold tabular-nums text-[#0F0F10]">
                    控制项 #{idx + 1}
                  </span>
                  <div className="flex items-center gap-1">
                    {layout === "page" && canInspectResource(ctrl.resource) && (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        onClick={() =>
                          inspectResourceRef(
                            ctrl.resource,
                            ctrl.key.trim() || ctrl.id.trim() || "运行时开关",
                          )
                        }
                      >
                        <Eye size={12} aria-hidden />
                        预览配置
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() =>
                        change({
                          controls: controls.filter(
                            (item) => item._key !== ctrl._key,
                          ),
                        })
                      }
                    >
                      <Trash2 size={13} aria-hidden />
                      移除
                    </Button>
                  </div>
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
                      onValueChange={(condition) => updateCtrl({ condition })}
                    />
                  </label>
                  <label className={label}>
                    配置文件/来源（选填）
                    <Input
                      aria-label={`控制项 ${idx + 1} 来源`}
                      value={ctrl.resource}
                      placeholder="例如 repo://config/gray.json"
                      onValueChange={(resource) => updateCtrl({ resource })}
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
                    _key: nextDraftKey("ctrl"),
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
            <Plus size={14} aria-hidden />
            添加运行时开关
          </Button>
        </CollapsibleSection>

        <CollapsibleSection
          title="逐断言依据绑定"
          subtitle="将关键业务结论精确绑定到代码/配置版本（每条 ≤ 300 字）"
          count={claimBindings.length}
          open={sections.claims}
          onToggle={() => setSections((s) => ({ ...s, claims: !s.claims }))}
          icon={<ShieldCheck size={14} />}
        >
          {claimBindings.map((binding, idx) => {
            const updateBinding = (patch: Partial<ClaimBindingDraft>) =>
              change({
                claimBindings: claimBindings.map((item) =>
                  item._key === binding._key ? { ...item, ...patch } : item,
                ),
              });
            return (
              <div
                key={binding._key}
                className="space-y-2.5 rounded-[8px] border border-[#E4E6EB] bg-[#FAFBFD] p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold tabular-nums text-[#0F0F10]">
                    断言 #{idx + 1}
                  </span>
                  <div className="flex items-center gap-1">
                    {layout === "page" &&
                      canInspectResource(binding.resource) && (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          onClick={() =>
                            inspectResourceRef(
                              binding.resource,
                              binding.id.trim() || `断言 #${idx + 1}`,
                            )
                          }
                        >
                          <Eye size={12} aria-hidden />
                          预览依据
                        </Button>
                      )}
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() =>
                        change({
                          claimBindings: claimBindings.filter(
                            (item) => item._key !== binding._key,
                          ),
                        })
                      }
                    >
                      <Trash2 size={13} aria-hidden />
                      移除
                    </Button>
                  </div>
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
                        onValueChange={(chainId) => updateBinding({ chainId })}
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
                      updateBinding({ statement: statement.slice(0, 300) })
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
                      onValueChange={(resource) => updateBinding({ resource })}
                    />
                  </label>
                  <label className={label}>
                    修订号 / Commit（选填）
                    <Input
                      aria-label={`断言 ${idx + 1} 修订号`}
                      value={binding.revision}
                      placeholder="例如 a1b2c3d"
                      onValueChange={(revision) => updateBinding({ revision })}
                    />
                  </label>
                </div>
                {controls.length > 0 && (
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="text-xs text-[#5C626E]">受控开关：</span>
                    {controls
                      .filter((ctrl) => ctrl.id.trim())
                      .map((ctrl) => (
                        <label
                          key={ctrl._key}
                          className="flex cursor-pointer items-center gap-1.5 text-xs text-[#474B54]"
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
                    _key: nextDraftKey("claim"),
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
            <Plus size={14} aria-hidden />
            添加断言绑定
          </Button>
        </CollapsibleSection>

        <CollapsibleSection
          title="跨场景与跨库共享能力"
          subtitle="声明复用的其他场景或工作区共享能力页面"
          count={sharedDependencies.length}
          open={sections.shared}
          onToggle={() => setSections((s) => ({ ...s, shared: !s.shared }))}
          icon={<Link2 size={14} />}
        >
          {sharedDependencies.map((dep, idx) => {
            const updateDep = (patch: Partial<SharedDepDraft>) =>
              change({
                sharedDependencies: sharedDependencies.map((item) =>
                  item._key === dep._key ? { ...item, ...patch } : item,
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
            const selectedDepPage = displayList.find(
              (pg) => pg.path === dep.page,
            );
            return (
              <div
                key={dep._key}
                className="space-y-2.5 rounded-[8px] border border-[#E4E6EB] bg-[#FAFBFD] p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold tabular-nums text-[#0F0F10]">
                    共享依赖 #{idx + 1}
                  </span>
                  <div className="flex items-center gap-1">
                    {layout === "page" && dep.page.trim() && (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        onClick={() =>
                          inspectPageRef(
                            opt(dep.kbId) ?? kbId,
                            dep.page.trim(),
                            selectedDepPage?.title ?? dep.page.trim(),
                          )
                        }
                      >
                        <Eye size={12} aria-hidden />
                        预览页面
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() =>
                        change({
                          sharedDependencies: sharedDependencies.filter(
                            (item) => item._key !== dep._key,
                          ),
                        })
                      }
                    >
                      <Trash2 size={13} aria-hidden />
                      移除
                    </Button>
                  </div>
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
                          if (nextKbId.trim()) ensureKbPages(nextKbId.trim());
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
                            ? [
                                [
                                  dep.page,
                                  middleTruncate(dep.page, 38),
                                ] as const,
                              ]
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
                    _key: nextDraftKey("shared"),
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
            <Plus size={14} aria-hidden />
            添加共享依赖
          </Button>
        </CollapsibleSection>
      </div>

      {repoBaselines.length > 0 && (
        <div className="rounded-[10px] border border-[#E4E6EB] bg-[#FAFBFD] p-3.5 text-xs">
          <div className="mb-2 flex items-center justify-between">
            <span className="font-medium tabular-nums text-[#0F0F10]">
              已锁定代码仓库基线（{repoBaselines.length}）
            </span>
          </div>
          <div className="space-y-1.5">
            {repoBaselines.map((b, idx) => (
              <div
                key={`${b.repository}-${b.commitSha}-${idx}`}
                className="flex items-center justify-between gap-2 rounded-[6px] border border-[#ECEEF2] bg-white px-2.5 py-1.5 font-mono text-[11px] text-[#474B54]"
              >
                <span className="min-w-0 truncate" title={b.repository}>
                  {middleTruncate(b.repository, 44)}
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
                      repoBaselines: repoBaselines.filter((_, j) => j !== idx),
                    })
                  }
                >
                  <Trash2 size={12} aria-hidden />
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

      {layout === "dialog" && (
        <div className="sticky -bottom-6 flex flex-col gap-2 border-t border-[#E4E6EB] bg-white pt-2.5 pb-1 max-[520px]:-bottom-4">
          <div className="min-h-5 text-xs leading-5" aria-live="polite">
            {error ? (
              <span role="alert" className="text-destructive">
                {error}
              </span>
            ) : validationHint ? (
              <span className="text-[#9A4A00]">{validationHint}</span>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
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
                  data-agent-confirm="放弃当前业务场景的未保存修改"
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
                  onClick={requestClose}
                >
                  取消
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  className="min-w-[116px]"
                  disabled={!dirty || !valid || !!busy}
                  data-agent-confirm={saveAgentConfirm}
                >
                  {saveButtonLabel}
                </Button>
              </>
            )}
          </div>
        </div>
      )}
    </form>
  );

  const emptyOrForm = loading ? (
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
      formContent
    ))
  );

  if (layout === "page") {
    return (
      <PageShell>
        <PageHeader
          title={activeInitial ? "编辑业务场景" : "新建业务场景"}
          count={dirty ? "有未保存修改" : undefined}
          meta={
            activeInitial ? (
              <span
                className="truncate font-mono text-xs text-[#5C626E]"
                title={activeInitial.path}
              >
                {middleTruncate(activeInitial.path, 42)}
              </span>
            ) : undefined
          }
          actions={
            <>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={!!busy}
                onClick={requestClose}
              >
                <ArrowLeft size={14} aria-hidden />
                返回业务场景
              </Button>
              <Button
                type="button"
                variant={inspectorOpen ? "secondary" : "outline"}
                size="sm"
                aria-pressed={inspectorOpen}
                onClick={toggleInspector}
              >
                <PanelRight size={14} aria-hidden />
                证据预览
                {evidenceItems.length > 0 && (
                  <span className="rounded-[5px] border border-[#E4E6EB] bg-[#F7F8FA] px-1.5 py-0.5 text-[11px] leading-none tabular-nums text-[#474B54]">
                    {evidenceItems.length}
                  </span>
                )}
              </Button>
              <Button
                type="submit"
                form={formId}
                size="sm"
                className="hidden min-w-[116px] min-[1024px]:inline-flex"
                disabled={!dirty || !valid || !!busy}
                data-agent-confirm={saveAgentConfirm}
              >
                {saveButtonLabel}
              </Button>
            </>
          }
        />

        {discard && (
          <div
            role="alert"
            className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#FCD99B] bg-[#FFF7E6] px-7 py-2 text-[13px] text-[#9A4A00] max-[860px]:px-4"
          >
            <span className="font-medium">
              当前场景有尚未保存的修改，确认离开吗？
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="bg-white"
                onClick={() => confirm(false)}
              >
                继续编辑
              </Button>
              <Button
                type="button"
                variant="destructive"
                size="xs"
                data-agent-confirm="放弃当前业务场景的未保存修改"
                onClick={p.onClose}
              >
                放弃修改
              </Button>
            </div>
          </div>
        )}

        <div className="relative flex min-h-0 flex-1 overflow-hidden bg-white">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
              <div className="mx-auto w-full max-w-[920px] px-7 py-6 max-[860px]:px-4 max-[860px]:py-4">
                {emptyOrForm}
              </div>
            </div>

            {!loading &&
              !failure &&
              (pages.length > 0 || otherKbs.length > 0) && (
                <div className="shrink-0 border-t border-[#E4E6EB] bg-[#FAFBFD] px-7 py-2.5 max-[860px]:px-4">
                  <div className="mx-auto flex w-full max-w-[920px] flex-col gap-2">
                    <div
                      className="min-h-5 text-xs leading-5"
                      aria-live="polite"
                    >
                      {error ? (
                        <span role="alert" className="text-destructive">
                          {error}
                        </span>
                      ) : validationHint ? (
                        <span className="text-[#9A4A00]">{validationHint}</span>
                      ) : (
                        <span className="hidden text-[#5C626E] tabular-nums min-[1024px]:inline">
                          步骤 {totalStepCount} · 链路 {chains.length} · 开关{" "}
                          {controls.length} · 断言 {claimBindings.length} ·
                          共享依赖 {sharedDependencies.length}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center justify-end gap-2 min-[1024px]:hidden">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={!!busy}
                        onClick={requestClose}
                      >
                        取消
                      </Button>
                      <Button
                        type="submit"
                        form={formId}
                        size="sm"
                        className="min-w-[116px]"
                        disabled={!dirty || !valid || !!busy}
                        data-agent-confirm={saveAgentConfirm}
                      >
                        {saveButtonLabel}
                      </Button>
                    </div>
                  </div>
                </div>
              )}
          </div>

          {inspectorOpen && (
            <>
              <div
                aria-hidden="true"
                onClick={() => setInspectorOpen(false)}
                className="fixed inset-0 z-30 bg-[#0F0F10]/35 min-[1024px]:hidden"
              />
              <LiveEvidenceInspector
                config={config}
                kbId={kbId}
                items={evidenceItems}
                selected={inspectTarget}
                onSelect={setInspectTarget}
                onClose={() => setInspectorOpen(false)}
              />
            </>
          )}
        </div>
        {reloadConfirmDialog}
      </PageShell>
    );
  }

  return (
    <>
      <Q.Modal
        open
        title={activeInitial ? "编辑业务场景" : "新建业务场景"}
        desc={
          revise
            ? "提交后由维护者在「修订提案」核对差异，批准前保留原版本。"
            : "用本库或工作区内的文档、共享能力与关联场景说明业务流程。保存草稿后，可核对并发布。"
        }
        cls="max-w-[880px]"
        closeLabel="关闭场景编辑"
        busy={!!busy}
        onClose={requestClose}
      >
        {emptyOrForm}
      </Q.Modal>
      {reloadConfirmDialog}
    </>
  );
}
