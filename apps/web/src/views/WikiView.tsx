import { publicationState, DOMAIN_TAG } from "@okf-kb/shared";
import { KnowledgeRequestButton } from "@/components/KnowledgeRequestButton";
import { useUnsavedChanges } from "@/lib/unsaved";
import * as I from "lucide-react";
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import * as api from "@/api";
import {
  PageHeader,
  PageLoading,
  PageShell,
  PageState,
} from "@/components/layout/PageShell";
import { MarkdownView } from "@/components/MarkdownView";
import {
  parseEvidenceLineRange,
  SourceChunkDrawer,
  type SourceChunkHighlight,
} from "@/components/SourceChunkDrawer";
import * as AlertDlg from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import * as Col from "@/components/ui/collapsible";
import * as Dlg from "@/components/ui/dialog";
import * as Menu from "@/components/ui/dropdown-menu";
import { Field, FieldLabel } from "@/components/ui/field";
import * as Inp from "@/components/ui/input";
import * as Resiz from "@/components/ui/resizable";
import { ScrollArea } from "@/components/ui/scroll-area";
import * as Seg from "@/components/ui/segmented-control";
import * as Sel from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import * as Sht from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import * as Tab from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import * as Tip from "@/components/ui/tooltip";
import * as Tr from "@/components/ui/tree";
import { WikiHistoryDrawer } from "@/components/WikiHistoryDrawer";
import { useAuth, usePermissions } from "@/lib/auth-context";
import { lintOkfClientDraft } from "@/lib/okf-client-lint";
import { cn } from "@/lib/utils";
import type * as T from "@/types";
import * as md from "@/utils/markdown";
import { readPageCommand } from "@/utils/cli";

interface WikiViewProps {
  config: T.ApiConfig;
  kb: T.KnowledgeBase;
  requestedPath?: string;
  requestedSection?: string;
  initialCreatePath?: string | null;
  onInitialCreatePathConsumed?: () => void;
  openProvenance?: boolean;
  immersive?: boolean;
  onToggleImmersive?: () => void;
  onPathChange?: (path: string, title?: string) => void;
  onPagesChanged: () => Promise<void>;
  onSearchFullText?: (query: string) => void;
  onAddContent: (
    view: "exchange" | "sources" | "requests" | "scenarios",
    target?: string,
  ) => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

interface TreeFolder {
  name: string;
  fullPath: string;
  folders: TreeFolder[];
  pages: T.OkfPageSummary[];
}

interface ConfirmState {
  title: string;
  description: string;
  cancelLabel: string;
  confirmLabel: string;
  agentConfirm?: string;
  onConfirm: () => void;
}

type EditLayout = "edit" | "split" | "preview";
type IconComp = typeof I.Plus;

const patch = <S extends object>(s: S, p: Partial<S>): S => ({ ...s, ...p });
const norm = md.normalizeWikiPath;
const ensureMd = (p: string) => (p.endsWith(".md") ? p : `${p}.md`);
const isBundleFile = (path: string) =>
  md.isRawPath(path) ||
  /(^|\/)(?:index|log|instructions)\.md$|^(?:purpose|gemini)\.md$/i.test(path);
const reservedPathMessage = "原始资料和知识包管理文件为只读，请选择其他路径。";
const errMsg = (e: unknown, fb: string) =>
  e instanceof Error ? e.message : fb;

const PAGE_TYPES = [
  "Reference",
  "Guide",
  "Overview",
  "Architecture",
  "Concept",
  "Runbook",
].map((t) => ({ value: t, label: md.localizeOkfType(t) }));
const DEFAULT_DIRS = [
  "wiki/concepts",
  "wiki/guides",
  "wiki/entities",
  "wiki/patterns",
  "wiki/synthesis",
];
const isGuide = (path: string) =>
  path === "wiki/quickstart.md" ||
  path === "quickstart.md" ||
  path === "index.md";
const COMMIT_PRESETS = ["更新文档内容", "补充架构说明", "修正细节错误"];
const EMPTY_TOC: md.MarkdownTocItem[] = [];
const STATUS_MAP: Record<string, string> = {
  draft: "草稿",
  deprecated: "已废弃",
  stable: "正式版",
};
const TRUST_META: Record<
  T.OkfTrustTier,
  [string, "success" | "accent" | "secondary"]
> = {
  "human-reviewed": ["人工核验", "success"],
  "machine-confirmed": ["机器确认", "accent"],
  unverified: ["未核验", "secondary"],
};
const SAFETY_META: Record<
  T.DuplicateCreateSafety,
  [string, "destructive" | "warning" | "success", string]
> = {
  exists: [
    "exists · 已存在高度重合文档",
    "destructive",
    "建议直接编辑现有文档，避免重复创建",
  ],
  probable: [
    "probable · 检测到疑似重复文档",
    "warning",
    "建议先核对相似文档再决定是否新建",
  ],
  unknown: ["unknown · 未发现重复文档", "success", "可安全创建新文档"],
};
const EDIT_MODES: [EditLayout, string, IconComp][] = [
  ["edit", "编辑", I.FileCode2],
  ["split", "分屏", I.Columns2],
  ["preview", "预览", I.Eye],
];

const C = {
  blueG: "h-6 gap-1 px-2 text-xs text-[#1D63DF] hover:bg-[#EEF4FF]",
  blueSm: "h-6 px-1.5 text-xs text-[#1D63DF] hover:bg-[#EEF4FF]",
  toc: "h-auto w-full justify-start rounded-[6px] border border-transparent px-2 py-1.5 text-left text-[12px] leading-snug font-normal whitespace-normal text-[#474B54] hover:bg-[#ECEEF2]/70 hover:text-[#0F0F10]",
  tocOn:
    "border-[#C9DDFE] bg-[#EEF4FF] font-medium text-[#1D63DF] hover:bg-[#EEF4FF] hover:text-[#1D63DF]",
  rel: "h-auto w-full justify-start rounded-[6px] px-2 py-1 text-left text-[12px] font-normal text-[#474B54] hover:bg-[#ECEEF2]/70 hover:text-[#1D63DF]",
  ver: "h-6 px-1.5 text-xs font-medium text-[#474B54] hover:bg-[#ECEEF2] hover:text-[#0F0F10]",
  cAct: "okf-hover-reveal flex shrink-0 items-center gap-0.5 [@media(hover:hover)_and_(pointer:fine)]:pointer-events-none group-hover:pointer-events-auto group-focus-within:pointer-events-auto",
  nav: "h-auto flex-col gap-1 rounded-[10px] border-[#E4E6EB] bg-white px-4 py-3 hover:border-[#C9DDFE] hover:bg-[#FAFBFD]",
  ta: "min-h-0 flex-1 resize-none rounded-none border-0 font-mono text-[13px] leading-relaxed shadow-none focus:border-0 focus:shadow-none",
  xBtn: "inline-flex size-7 cursor-pointer items-center justify-center rounded-[6px] text-[#5C626E] hover:bg-[#ECEEF2] hover:text-[#0F0F10]",
  paneH:
    "border-b border-[#E4E6EB] bg-[#FAFBFD] px-4 py-2 text-xs font-medium text-[#5C626E]",
  row: "flex items-center gap-2 py-2 text-[12px]",
  rowC: "w-full cursor-pointer text-left text-[#1D63DF] transition-colors hover:text-[#256FE8]",
  chip: "inline-flex max-w-full items-center gap-1 rounded-[6px] border border-[#E4E6EB] bg-white px-1.5 py-0.5 text-xs",
  chipC:
    "cursor-pointer text-[#1D63DF] transition-colors hover:border-[#C9DDFE] hover:bg-[#EEF4FF]",
  fullS:
    "h-auto w-full justify-between gap-1.5 rounded-[6px] px-2.5 py-2 text-left text-[12px] font-medium text-[#1D63DF] hover:bg-[#EEF4FF]",
  lintT:
    "justify-between px-4 py-1.5 text-[12px] font-normal text-[#9A4A00] hover:bg-[#FFF7E6]",
  cBar: "flex flex-wrap items-center justify-between gap-3 border-b border-[#FECDCA] bg-[#FEF3F2] px-4 py-2.5 text-[12.5px] text-[#B42318]",
  mLnk: "cursor-pointer bg-transparent p-0 text-[12px] text-[#5C626E] transition-colors hover:text-[#1D63DF]",
  dLnk: "inline-flex cursor-pointer items-center gap-1 bg-transparent p-0 text-[12px] font-medium text-[#9A4A00] hover:underline",
  okBtn: "h-5 px-1.5 text-xs text-[#007A33] hover:bg-[#ECFDF3]",
  rmBtn: "h-5 px-1.5 text-xs text-[#B42318] hover:bg-[#FEF3F2]",
};

const INIT_S = {
  pages: [] as T.OkfPageSummary[],
  sources: [] as T.DataSource[],
  graphNodes: new Map<
    string,
    Pick<T.WikiNode, "title" | "links" | "backlinks">
  >(),
  issues: [] as T.GroundingIssue[],
  loadingPages: true,
  listError: "",
  missingPage: false,
  tree: true,
  inspector: true,
  mobileTree: false,
  mobileInspector: false,
  tab: "outline" as "outline" | "provenance",
  filter: "",
  expandedDirs: [] as string[],
  path: "",
  scrollTarget: undefined as string | undefined,
  spy: undefined as string | undefined,
  page: null as T.OkfPage | null,
  claims: undefined as T.PageClaims | T.InspectedClaim[] | undefined,
  validation: undefined as T.OkfValidationResult | undefined,
  loadingPage: false,
  pageError: null as string | null,
  mode: "read" as "read" | "edit",
  layout: "split" as EditLayout,
  draft: "",
  debounced: "",
  lintOpen: false,
  commitMsg: "",
  saving: false,
  conflict: null as { message: string; currentVersionHash?: string } | null,
  verifying: false,
  claimBusy: null as string | null,
  claimOpen: false,
  claimStmt: "",
  claimRes: "",
  confirm: null as ConfirmState | null,
  chunk: null as {
    sourceId: string;
    highlightLines: SourceChunkHighlight | null;
  } | null,
};

const INIT_D = {
  cOpen: false,
  cTitle: "",
  cDir: "wiki/concepts",
  cCustomPath: "",
  cUseCustom: false,
  cType: "Reference",
  dups: [] as T.DuplicatePageCandidate[],
  dupSafety: undefined as T.DuplicateCreateSafety | undefined,
  vOpen: false,
  vAfter: "",
  vPublish: false,
  vConflict: false,
  vError: "",
  vHumanId: "",
  vNote: "",
  vCommitMsg: "",
  mOpen: false,
  mTarget: "",
  mRewrite: true,
  mBusy: false,
  hOpen: false,
  revisions: [] as T.PageRevision[],
  hLoading: false,
  fromSha: "",
  toSha: "",
  diff: null as T.PageDiff | null,
  diffError: null as string | null,
  loadingDiff: false,
  rollingBack: false,
};

const slugFile = (t: string) =>
  t
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || `page-${Date.now().toString(36).slice(-5)}`;
const newPageTpl = (title: string, type: string) =>
  `---\ntype: ${type}\ntitle: ${JSON.stringify(title)}\ntags:\n  - ${type.toLowerCase()}\nstatus: draft\n---\n\n# ${title}\n\n`;

function buildPageTree(pages: T.OkfPageSummary[]): TreeFolder {
  const root: TreeFolder = { name: "", fullPath: "", folders: [], pages: [] };
  const map = new Map([["", root]]);
  const ensure = (dir: string): TreeFolder => {
    const hit = map.get(dir);
    if (hit) return hit;
    const parts = dir.split("/");
    const node: TreeFolder = {
      name: parts[parts.length - 1],
      fullPath: dir,
      folders: [],
      pages: [],
    };
    ensure(parts.slice(0, -1).join("/")).folders.push(node);
    map.set(dir, node);
    return node;
  };
  for (const p of pages) {
    const c = norm(p.path);
    const i = c.lastIndexOf("/");
    ensure(i === -1 ? "" : c.slice(0, i)).pages.push(p);
  }
  const sort = (n: TreeFolder) => {
    n.folders.sort((a, b) => a.name.localeCompare(b.name));
    n.pages.sort((a, b) => {
      const r = (x: T.OkfPageSummary) => (isGuide(x.path) ? 0 : 1);
      return r(a) - r(b) || a.path.localeCompare(b.path);
    });
    n.folders.forEach(sort);
  };
  sort(root);
  return root;
}

const collectDirs = (f: TreeFolder): string[] =>
  f.folders.flatMap((s) => [`dir:${s.fullPath}`, ...collectDirs(s)]);
const flattenTree = (f: TreeFolder): T.OkfPageSummary[] => [
  ...f.pages,
  ...f.folders.flatMap(flattenTree),
];
const normText = (v: string) =>
  v
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[`*_~[\]()]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

function isDescDupInBody(markdown: string, title: string, desc?: string) {
  const d = normText(desc ?? "");
  if (!d) return false;
  let s = md.stripFrontmatter(markdown).replace(/^\n+/, "");
  const h1 = /^#\s+([^\n]+)\n*/.exec(s);
  if (h1 && normText(h1[1]) === normText(title))
    s = s.slice(h1[0].length).replace(/^\n+/, "");
  const hit = (txt: string) => {
    const m = /^([^\n#>`*|-][^\n]*(?:\n[^\n#>`*|-][^\n]*)*)/.exec(txt);
    const p = m ? normText(m[1]) : "";
    return Boolean(
      p &&
      (p === d ||
        (d.length >= 12 &&
          p.length >= 12 &&
          (p.startsWith(d) || d.startsWith(p)))),
    );
  };
  if (hit(s)) return true;
  const h2 = /^#{2,3}\s+[^\n]+\n+/.exec(s);
  return h2 ? hit(s.slice(h2[0].length).replace(/^\n+/, "")) : false;
}

function normalizeClaims(
  raw: T.PageClaims | T.InspectedClaim[] | undefined,
  issues: T.GroundingIssue[],
  pagePath: string,
) {
  if (!raw) return [];
  const target = norm(pagePath);
  const byId = new Map(
    issues.filter((i) => norm(i.page) === target).map((i) => [i.claimId, i]),
  );
  if (Array.isArray(raw)) {
    return raw.map((c) => ({
      id: c.id,
      statement: c.statement,
      evidence: c.evidence,
      issue:
        byId.get(c.id) ??
        (c.issue ? { page: target, claimId: c.id, ...c.issue } : undefined),
    }));
  }
  return (raw.claims ?? []).map((c: T.Claim) => ({
    id: c.id,
    statement: c.statement,
    evidence: c.evidence.map((ev) => ev.resource),
    issue: byId.get(c.id),
  }));
}

function IconBtn(p: {
  icon?: IconComp;
  sz?: number;
  label?: ReactNode;
  v?: "ghost" | "outline" | "secondary" | "destructive";
  s?: "xs" | "sm" | "icon-sm";
  cls?: string;
  aria?: string;
  dis?: boolean;
  type?: "button" | "submit";
  onClick?: () => void;
}) {
  const Ic = p.icon;
  return (
    <Button
      type={p.type}
      variant={p.v}
      size={p.s ?? "xs"}
      className={p.cls}
      aria-label={p.aria}
      disabled={p.dis}
      onClick={p.onClick}
    >
      {Ic && <Ic size={p.sz ?? 12} aria-hidden />}
      {p.label}
    </Button>
  );
}

function SourceRef(p: {
  resource: string;
  label?: string;
  sourceMap: Map<string, md.SourceDisplayInfo>;
  onOpen: (r: string) => void;
  row?: boolean;
}) {
  const r = md.resolveSourceReference(p.resource, p.sourceMap, p.label);
  const click = Boolean(r.sourceId) || /^doc:\/\/src_/i.test(p.resource);
  const body = (
    <>
      <I.FileText
        size={p.row ? 12 : 10.5}
        className={cn("shrink-0", click ? "text-[#1D63DF]" : "text-[#5C626E]")}
        aria-hidden
      />
      <span
        title={p.row ? r.name : undefined}
        className={cn(
          "truncate font-medium",
          p.row && "min-w-0 flex-1",
          !click && "text-[#0F0F10]",
        )}
      >
        {r.name}
      </span>
      {r.detail && (
        <span className="shrink-0 text-xs text-[#5C626E]">
          {p.row ? r.detail : `· ${r.detail}`}
        </span>
      )}
    </>
  );
  const cls = p.row
    ? cn(C.row, click ? C.rowC : "text-[#474B54]")
    : cn(C.chip, click ? C.chipC : "text-[#474B54]");
  return click ? (
    <button
      type="button"
      onClick={() => p.onOpen(p.resource)}
      title={
        p.row
          ? undefined
          : `查看原文：${r.name}${r.detail ? ` (${r.detail})` : ""}`
      }
      className={cls}
    >
      {body}
    </button>
  ) : (
    <span className={cls}>{body}</span>
  );
}

function ToggleTip(p: {
  active: boolean;
  onClick: () => void;
  label: string;
  tip: string;
  Icon: IconComp;
}) {
  return (
    <Tip.Tooltip>
      <Tip.TooltipTrigger
        render={
          <Button
            variant={p.active ? "secondary" : "ghost"}
            size="icon-sm"
            onClick={p.onClick}
            aria-pressed={p.active}
            aria-label={p.label}
          >
            <p.Icon size={14} aria-hidden />
          </Button>
        }
      />
      <Tip.TooltipContent>{p.tip}</Tip.TooltipContent>
    </Tip.Tooltip>
  );
}

function SelectField(p: {
  name: string;
  label: string;
  items: { value: string; label: string }[];
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <Field name={p.name}>
      <FieldLabel>{p.label}</FieldLabel>
      <Sel.Select
        items={p.items}
        value={p.value}
        onValueChange={(v) => typeof v === "string" && v && p.onChange(v)}
      >
        <Sel.SelectTrigger>
          <Sel.SelectValue />
        </Sel.SelectTrigger>
        <Sel.SelectContent>
          {p.items.map((o) => (
            <Sel.SelectItem key={o.value} value={o.value}>
              {o.label}
            </Sel.SelectItem>
          ))}
        </Sel.SelectContent>
      </Sel.Select>
    </Field>
  );
}

function MobileSheet(p: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  side: "left" | "right";
  cls: string;
  title: string;
  desc: string;
  children: ReactNode;
}) {
  return (
    <Sht.Sheet open={p.open} onOpenChange={p.onOpenChange}>
      <Sht.SheetContent side={p.side} showCloseButton={false} className={p.cls}>
        <Sht.SheetHeader className="sr-only">
          <Sht.SheetTitle>{p.title}</Sht.SheetTitle>
          <Sht.SheetDescription>{p.desc}</Sht.SheetDescription>
        </Sht.SheetHeader>
        {p.children}
      </Sht.SheetContent>
    </Sht.Sheet>
  );
}

function ModalForm(p: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  maxW: string;
  title: string;
  desc: string;
  closeAria: string;
  onSubmit: (e: FormEvent) => void;
  cancelDis?: boolean;
  subDis?: boolean;
  subLabel: string;
  onCancel: () => void;
  children: ReactNode;
}) {
  return (
    <Dlg.Dialog open={p.open} onOpenChange={p.onOpenChange}>
      <Dlg.DialogBackdrop />
      <Dlg.DialogContent className={p.maxW}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <Dlg.DialogTitle>{p.title}</Dlg.DialogTitle>
            <Dlg.DialogDescription className="mt-1">
              {p.desc}
            </Dlg.DialogDescription>
          </div>
          <Dlg.DialogClose aria-label={p.closeAria} className={C.xBtn}>
            <I.X size={15} aria-hidden />
          </Dlg.DialogClose>
        </div>
        <form className="flex flex-col gap-4" onSubmit={p.onSubmit}>
          {p.children}
          <div className="flex justify-end gap-2 pt-1">
            <IconBtn
              type="button"
              v="outline"
              s="sm"
              dis={p.cancelDis}
              onClick={p.onCancel}
              label="取消"
            />
            <IconBtn type="submit" s="sm" dis={p.subDis} label={p.subLabel} />
          </div>
        </form>
      </Dlg.DialogContent>
    </Dlg.Dialog>
  );
}

export function WikiView({
  config,
  kb,
  requestedPath,
  requestedSection,
  initialCreatePath,
  onInitialCreatePathConsumed,
  openProvenance = false,
  immersive = false,
  onToggleImmersive,
  onPathChange,
  onPagesChanged,
  onSearchFullText,
  onAddContent,
  onNotify,
}: WikiViewProps) {
  const { user } = useAuth();
  const { hasPermission } = usePermissions(kb.workspaceId);
  const stageRef = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(1);
  const isDesktop = columns >= 2;
  const [s, set] = useReducer(patch<typeof INIT_S>, INIT_S);
  const inlineInspector = columns === 3 || (isDesktop && !s.tree);
  const [d, setD] = useReducer(patch<typeof INIT_D>, INIT_D);

  const readerRef = useRef<HTMLDivElement | null>(null);
  const reqPathRef = useRef(requestedPath);
  reqPathRef.current = requestedPath;
  const curPathRef = useRef(s.path);
  curPathRef.current = s.path;

  const runNotify = async (fn: () => Promise<void>, fb: string) => {
    try {
      await fn();
    } catch (e) {
      onNotify(errMsg(e, fb), "error");
    }
  };

  useLayoutEffect(() => {
    const root = stageRef.current;
    if (!root) return;
    const resize = () =>
      setColumns(
        root.clientWidth >= 1080 ? 3 : root.clientWidth >= 780 ? 2 : 1,
      );
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(root);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (isDesktop) set({ mobileTree: false });
    if (inlineInspector) set({ mobileInspector: false });
  }, [isDesktop, inlineInspector]);

  const pg = s.page?.path === s.path ? s.page : null;
  const stage = pg && publicationState(pg);
  const auxiliary = pg && isBundleFile(pg.path);
  const canWrite = hasPermission("page:write") && !auxiliary;
  const canVerify =
    hasPermission("kb:update") &&
    !auxiliary &&
    pg?.scenario === undefined &&
    s.mode !== "edit";
  const aliases =
    pg?.aliases?.filter((alias) => alias.trim() !== pg.title.trim()) ?? [];
  const isEditing = s.mode === "edit";
  const draftWarnings = useMemo(
    () => (isEditing ? lintOkfClientDraft(s.draft) : []),
    [isEditing, s.draft],
  );
  const isDirty = isEditing && pg !== null && s.draft !== pg.markdown;

  const withDirtyGuard = (action: () => void) => {
    if (!isDirty) return action();
    set({
      confirm: {
        title: "放弃未保存的文档修改？",
        description: `当前正在编辑「${pg?.title ?? ""}」，继续操作将丢失尚未提交的 Markdown 变更。`,
        cancelLabel: "继续编辑",
        confirmLabel: "放弃修改",
        onConfirm: action,
      },
    });
  };

  useEffect(() => {
    if (!isEditing) return set({ debounced: s.draft });
    const t = window.setTimeout(() => set({ debounced: s.draft }), 200);
    return () => window.clearTimeout(t);
  }, [s.draft, isEditing]);

  useUnsavedChanges(isDirty ? `「${pg.title}」` : null);

  const loadPagesList = useCallback(async () => {
    set({ loadingPages: true, listError: "" });
    try {
      const [pages, claimsData, graphData, sources] = await Promise.all([
        api.listPages(config, kb.id),
        api.getClaimIssues(config, kb.id).catch(() => ({ issues: [] })),
        api.getPageLinks(config, kb.id).catch(() => null),
        api.listSources(config, kb.id).catch((): T.DataSource[] => []),
      ]);
      const req = reqPathRef.current;
      const cur = curPathRef.current;
      const hit = req
        ? pages.find((p) => norm(p.path) === norm(req))
        : undefined;
      const nextPath =
        hit?.path ??
        (req || undefined) ??
        (cur && pages.some((p) => p.path === cur)
          ? cur
          : (pages.find((p) => isGuide(p.path))?.path ?? pages[0]?.path ?? ""));
      set({
        pages,
        sources,
        issues: claimsData.issues ?? [],
        graphNodes: new Map((graphData?.nodes ?? []).map((n) => [n.id, n])),
        expandedDirs: collectDirs(buildPageTree(pages)),
        loadingPages: false,
        ...(nextPath !== cur ? { path: nextPath } : {}),
      });
    } catch (e) {
      set({ loadingPages: false, listError: errMsg(e, "请稍后重试。") });
    }
  }, [config, kb.id]);

  useEffect(() => {
    void loadPagesList();
  }, [loadPagesList]);

  useEffect(() => {
    if (!requestedPath) return;
    const target = norm(requestedPath);
    const next =
      s.pages.find((p) => norm(p.path) === target)?.path ?? requestedPath;
    set({
      path: next,
      scrollTarget: requestedSection,
      spy: requestedSection,
      ...(next !== curPathRef.current ? { mode: "read" } : {}),
    });
  }, [requestedPath, requestedSection, s.pages]);

  useEffect(() => {
    if (openProvenance)
      set(
        inlineInspector
          ? { tab: "provenance", inspector: true }
          : { tab: "provenance", mobileInspector: true },
      );
  }, [openProvenance, requestedPath, inlineInspector]);

  const onPathRef = useRef(onPathChange);
  onPathRef.current = onPathChange;
  const detailRequest = useRef(0);
  const loadPageDetail = useCallback(
    async (pagePath: string) => {
      const request = ++detailRequest.current;
      if (!pagePath)
        return set({
          page: null,
          claims: undefined,
          pageError: null,
          loadingPage: false,
        });
      set({
        loadingPage: true,
        pageError: null,
        missingPage: false,
        conflict: null,
      });
      try {
        const res = await api.getPageContent(config, kb.id, pagePath);
        if (request !== detailRequest.current) return;
        set({
          path: res.page.path,
          page: res.page,
          claims: res.claims,
          validation: res.validation,
          draft: res.page.markdown,
          debounced: res.page.markdown,
          conflict: null,
          loadingPage: false,
        });
        onPathRef.current?.(res.page.path, res.page.title);
      } catch (e) {
        if (request !== detailRequest.current) return;
        set({
          missingPage: e instanceof api.ApiClientError && e.status === 404,
          pageError: errMsg(e, "加载文档内容失败"),
          page: null,
          loadingPage: false,
        });
      }
    },
    [config, kb.id],
  );

  const detailPath = pg ? null : s.path;
  useEffect(() => {
    if (detailPath === null) return;
    set({ page: null });
    void loadPageDetail(detailPath);
    return () => {
      detailRequest.current += 1;
    };
  }, [loadPageDetail, detailPath]);

  const landing = s.pages.find((p) => isGuide(p.path)) ?? s.pages[0];
  const qFilter = s.filter.trim().toLowerCase();
  const filteredPages = qFilter
    ? s.pages.filter((p) =>
        `${p.title} ${p.path} ${p.type} ${p.tags.join(" ")}`
          .toLowerCase()
          .includes(qFilter),
      )
    : s.pages;
  const tree = buildPageTree(filteredPages);
  const orderedPages = flattenTree(buildPageTree(s.pages));
  const sourceMap = useMemo(
    () => md.buildSourceDisplayMap(s.sources),
    [s.sources],
  );

  const curIdx = pg ? orderedPages.findIndex((p) => p.path === pg.path) : -1;
  const prevPage = curIdx > 0 ? orderedPages[curIdx - 1] : null;
  const nextPage =
    curIdx >= 0 && curIdx < orderedPages.length - 1
      ? orderedPages[curIdx + 1]
      : null;
  const tocPath = pg && !auxiliary ? pg.path : "";
  const tocPathRef = useRef(tocPath);
  tocPathRef.current = tocPath;
  const [tocState, setTocState] = useState<{
    path: string;
    items: md.MarkdownTocItem[];
  }>({ path: "", items: EMPTY_TOC });
  const tocItems = useMemo(
    () => (tocPath && tocState.path === tocPath ? tocState.items : EMPTY_TOC),
    [tocPath, tocState],
  );
  const handleHeadingsChange = useCallback(
    (items: md.MarkdownTocItem[]) => {
      if (!tocPath || tocPathRef.current !== tocPath) return;
      setTocState((prev) =>
        prev.path === tocPath &&
        prev.items.length === items.length &&
        prev.items.every(
          (item, i) =>
            item.depth === items[i].depth &&
            item.text === items[i].text &&
            item.slug === items[i].slug,
        )
          ? prev
          : { path: tocPath, items },
      );
    },
    [tocPath],
  );
  const hideDupDesc = pg
    ? isDescDupInBody(pg.markdown, pg.title, pg.description)
    : false;

  const pgPath = pg?.path;
  useEffect(() => {
    if (pgPath && !s.scrollTarget) readerRef.current?.scrollTo({ top: 0 });
  }, [pgPath, s.scrollTarget]);

  useEffect(() => {
    if (isEditing || !pg || !tocItems.length) return set({ spy: undefined });
    const root = readerRef.current;
    if (!root) return;
    const getEls = () =>
      tocItems
        .map((i) =>
          root.querySelector<HTMLElement>(`[id="${CSS.escape(i.slug)}"]`),
        )
        .filter((el): el is HTMLElement => el !== null);
    let raf: number | null = null;
    const update = () => {
      raf = null;
      const els = getEls();
      if (!els.length) return;
      const rr = root.getBoundingClientRect();
      if (root.scrollTop <= 16 || !rr.height) return set({ spy: els[0].id });
      let active = els[0].id;
      for (const el of els) {
        const r = el.getBoundingClientRect();
        if (!r.height && !r.top) continue;
        if (r.top - rr.top <= 108) active = el.id;
        else break;
      }
      set({ spy: active });
    };
    const schedule = () => {
      if (raf === null) raf = window.requestAnimationFrame(update);
    };
    const init = getEls();
    const targetSlug = s.scrollTarget
      ? (tocItems.find((i) => i.slug === s.scrollTarget)?.slug ??
        tocItems.find((i) => i.slug === md.slugifyHeading(s.scrollTarget ?? ""))
          ?.slug)
      : undefined;
    set({
      spy: targetSlug ?? init[0]?.id ?? tocItems[0]?.slug,
    });
    schedule();
    root.addEventListener("scroll", schedule, { passive: true });
    const obs = new IntersectionObserver(schedule, { root, threshold: 0 });
    init.forEach((el) => obs.observe(el));
    return () => {
      if (raf !== null) window.cancelAnimationFrame(raf);
      root.removeEventListener("scroll", schedule);
      obs.disconnect();
    };
  }, [isEditing, pg, tocItems, isDesktop, s.scrollTarget]);

  const driftPaths = new Set(s.issues.map((i) => norm(i.page)));
  const displayClaims = pg ? normalizeClaims(s.claims, s.issues, pg.path) : [];
  const pageDriftCount = pg
    ? s.issues.filter((i) => norm(i.page) === norm(pg.path)).length
    : 0;

  const curNode = pg
    ? s.graphNodes.get(norm(pg.path).replace(/\.md$/i, ""))
    : undefined;
  const toRel = (id: string) => ({
    id,
    title: s.graphNodes.get(id)?.title ?? id,
    path: ensureMd(id),
  });
  const relatedGroups = curNode
    ? [
        [
          "links",
          "关联文档",
          curNode.links.map(toRel),
          <I.ArrowUpRight
            key="l"
            size={12}
            className="text-[#1D63DF]"
            aria-hidden
          />,
        ] as const,
        [
          "backlinks",
          "反向引用",
          curNode.backlinks.map(toRel),
          <I.ArrowDownLeft
            key="b"
            size={12}
            className="text-[#007A33]"
            aria-hidden
          />,
        ] as const,
      ].filter((g) => g[2].length > 0)
    : [];

  const scrollToHeading = (slug: string) => {
    set({ spy: slug, scrollTarget: slug, mobileInspector: false });
    const el = readerRef.current?.querySelector<HTMLElement>(
      `[id="${CSS.escape(slug)}"]`,
    );
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "start" });
    el.classList.add("md-anchor-highlight");
    window.setTimeout(() => el.classList.remove("md-anchor-highlight"), 1800);
  };

  const openProv = () =>
    set(
      inlineInspector
        ? { tab: "provenance", inspector: true }
        : { tab: "provenance", mobileInspector: true },
    );
  const nav = (targetPath: string, section?: string) =>
    withDirtyGuard(() => {
      const clean = norm(targetPath);
      if (md.isRawPath(clean)) {
        set({ chunk: { sourceId: clean, highlightLines: null } });
        return;
      }
      const found = s.pages.find((p) => norm(p.path) === clean);
      set({
        path: found ? found.path : clean,
        scrollTarget: section,
        spy: section,
        mode: "read",
        conflict: null,
        mobileTree: false,
        mobileInspector: false,
      });
      if (!section) readerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    });

  const openEvidence = useCallback(
    (resource: string) => {
      const r = md.resolveSourceReference(resource, sourceMap);
      const id =
        r.sourceId ??
        /^doc:\/\/(src_[a-zA-Z0-9_-]+)/.exec(resource.split("#")[0] ?? "")?.[1];
      if (id)
        set({
          chunk: {
            sourceId: id,
            highlightLines: parseEvidenceLineRange(resource),
          },
        });
    },
    [sourceMap],
  );

  const handleSave = useCallback(
    async (force = false) => {
      if (!pg || s.saving) return;
      set({ saving: true, conflict: null });
      try {
        const res = await api.savePageContent(config, kb.id, {
          path: pg.path,
          markdown: s.draft,
          commitMessage: s.commitMsg.trim() || `Update ${pg.path}`,
          ...(force ? {} : { expectedVersionHash: pg.versionHash }),
        });
        set({
          page: res.page,
          validation: res.validation,
          draft: res.page.markdown,
          debounced: res.page.markdown,
          commitMsg: "",
          mode: "read",
          conflict: null,
        });
        onNotify(
          res.repaired ? "已保存并自动修正文档格式" : "文档已保存",
          "success",
        );
        await loadPagesList();
      } catch (e) {
        if (
          e instanceof api.ApiClientError &&
          (e.status === 409 ||
            e.status === 412 ||
            e.code === "version_conflict")
        ) {
          const det =
            e.details && typeof e.details === "object"
              ? (e.details as Record<string, unknown>)
              : null;
          const n =
            det?.error && typeof det.error === "object"
              ? (det.error as Record<string, unknown>)
              : det;
          set({
            conflict: {
              message:
                e.message ||
                "该文档在你编辑期间已被其他协作方或自动编译更新，请重新加载最新版本或强制覆盖保存。",
              currentVersionHash:
                typeof n?.currentVersionHash === "string"
                  ? n.currentVersionHash
                  : undefined,
            },
          });
        } else {
          onNotify(errMsg(e, "保存文档失败"), "error");
        }
      } finally {
        set({ saving: false });
      }
    },
    [
      config,
      kb.id,
      pg,
      s.saving,
      s.draft,
      s.commitMsg,
      loadPagesList,
      onNotify,
    ],
  );

  useEffect(() => {
    if (!isEditing) return;
    const h = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void handleSave(false);
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [isEditing, handleSave]);

  const openVerifyDialog = () => {
    if (!pg) return;
    const defaultHuman =
      user?.email?.trim() || user?.name?.trim() || user?.id?.trim() || "";
    setD({
      vOpen: true,
      vAfter: "",
      vPublish: false,
      vConflict: false,
      vError: "",
      vHumanId: defaultHuman,
      vNote: "",
      vCommitMsg: "",
    });
  };

  const handleVerifySubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!pg || s.verifying) return;
    if (d.vConflict) {
      setD({ vOpen: false });
      await Promise.all([loadPageDetail(pg.path), loadPagesList()]);
      return;
    }
    set({ verifying: true });
    setD({ vError: "" });
    try {
      const res = await api.verifyPage(config, kb.id, {
        page: pg.path,
        expectedVersionHash: pg.versionHash,
        publish: d.vPublish || undefined,
        staleAfter: d.vAfter || undefined,
        ...(d.vHumanId.trim() ? { humanId: d.vHumanId.trim() } : {}),
        ...(d.vNote.trim() ? { note: d.vNote.trim() } : {}),
        ...(d.vCommitMsg.trim() ? { commitMessage: d.vCommitMsg.trim() } : {}),
      });
      setD({ vOpen: false, vNote: "", vCommitMsg: "" });
      onNotify(
        `${res.published ? "已核验并发布" : "已核验"}「${pg.title}」（${res.verifiedBy}）`,
        "success",
      );
      await Promise.all([
        loadPageDetail(pg.path),
        loadPagesList(),
        onPagesChanged(),
      ]);
    } catch (e) {
      const vConflict = e instanceof api.ApiError && e.status === 409;
      setD({
        vConflict,
        vError: vConflict
          ? "文档已更新，本次核验没有提交。请先核对最新内容。"
          : errMsg(e, "核验文档失败"),
      });
    } finally {
      set({ verifying: false });
    }
  };

  const mutateClaims = async (
    claimBusy: string,
    operations: Parameters<typeof api.reconcilePageClaims>[2]["operations"],
    okMsg: string,
    failMsg: string,
    tone: "info" | "success" = "success",
    onOk?: () => void,
  ) => {
    if (!pg) return;
    set({ claimBusy });
    await runNotify(async () => {
      await api.reconcilePageClaims(config, kb.id, {
        path: pg.path,
        operations,
      });
      onOk?.();
      onNotify(okMsg, tone);
      await Promise.all([loadPageDetail(pg.path), loadPagesList()]);
    }, failMsg);
    set({ claimBusy: null });
  };

  const dirSet = new Set<string>(DEFAULT_DIRS);
  for (const p of s.pages) {
    const idx = p.path.lastIndexOf("/");
    if (idx > 0) dirSet.add(p.path.slice(0, idx));
  }
  const dirOptions = [
    { value: "__root__", label: "根目录" },
    ...Array.from(dirSet)
      .sort()
      .map((x) => ({ value: x, label: x })),
  ];
  const computedPath =
    d.cUseCustom && d.cCustomPath.trim()
      ? ensureMd(norm(d.cCustomPath.trim()))
      : d.cTitle.trim()
        ? `${d.cDir === "__root__" ? "" : `${d.cDir}/`}${slugFile(d.cTitle)}.md`
        : "";

  const reservedPath = isBundleFile(computedPath);
  const moveTarget = d.mTarget.trim() ? ensureMd(norm(d.mTarget.trim())) : "";
  const reservedMove = isBundleFile(moveTarget);
  const existingPage = s.pages.find((page) => norm(page.path) === computedPath);
  useEffect(() => {
    if (!initialCreatePath || !canWrite) return;
    const clean = norm(initialCreatePath.trim());
    if (clean) {
      const fp = ensureMd(clean);
      const base = fp.split("/").pop()?.replace(/\.md$/iu, "") ?? fp;
      setD({
        cOpen: true,
        cTitle: base.replace(/[-_]+/g, " "),
        cCustomPath: fp,
        cUseCustom: true,
      });
    }
    onInitialCreatePathConsumed?.();
  }, [initialCreatePath, canWrite, onInitialCreatePathConsumed]);

  useEffect(() => {
    const trimmed = d.cTitle.trim();
    if (!d.cOpen || trimmed.length < 3 || reservedPath)
      return setD({ dups: [], dupSafety: undefined });
    const ctrl = new AbortController();
    const t = window.setTimeout(() => {
      void api
        .checkDuplicatePages(
          config,
          kb.id,
          {
            ...(computedPath ? { path: computedPath } : {}),
            title: trimmed,
            markdown: newPageTpl(trimmed, d.cType),
            limit: 3,
          },
          ctrl.signal,
        )
        .then(
          (r) =>
            !ctrl.signal.aborted &&
            setD({ dups: r.candidates, dupSafety: r.createSafety }),
        )
        .catch(
          () =>
            !ctrl.signal.aborted && setD({ dups: [], dupSafety: undefined }),
        );
    }, 400);
    return () => {
      window.clearTimeout(t);
      ctrl.abort();
    };
  }, [d.cOpen, d.cTitle, d.cType, computedPath, reservedPath, config, kb.id]);

  const handleMove = async (e: FormEvent) => {
    e.preventDefault();
    if (!pg || d.mBusy || !moveTarget || reservedMove) return;
    const toPath = moveTarget;
    if (toPath === norm(pg.path))
      return onNotify("目标路径与当前路径相同", "info");
    setD({ mBusy: true });
    await runNotify(async () => {
      const res = await api.moveOkfPage(config, kb.id, {
        fromPath: pg.path,
        toPath,
        rewriteLinks: d.mRewrite,
      });
      setD({ mOpen: false });
      set({ path: res.toPath });
      onPathChange?.(res.toPath);
      await loadPagesList();
      onNotify(
        res.rewrittenPages.length
          ? `已移动至 ${res.toPath}，同步更新 ${res.rewrittenPages.length} 篇文档的引用链接`
          : `已移动至 ${res.toPath}`,
        "success",
      );
    }, "移动或重命名文档失败");
    setD({ mBusy: false });
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    const title = d.cTitle.trim();
    if (!title || !computedPath || reservedPath || existingPage) return;
    const finalPath = computedPath;
    set({ saving: true });
    await runNotify(async () => {
      const res = await api.savePageContent(config, kb.id, {
        path: finalPath,
        markdown: newPageTpl(title, d.cType),
        commitMessage: `Create ${finalPath}`,
      });
      setD({ cOpen: false, cTitle: "", cCustomPath: "", cUseCustom: false });
      set({
        path: res.page.path,
        page: res.page,
        validation: res.validation,
        claims: undefined,
        pageError: null,
        loadingPage: false,
        conflict: null,
        draft: res.page.markdown,
        debounced: res.page.markdown,
        commitMsg: "",
        layout: isDesktop ? "split" : "edit",
        mode: "edit",
        mobileTree: false,
      });
      onPathChange?.(res.page.path, res.page.title);
      await Promise.all([loadPagesList(), onPagesChanged()]);
      onNotify(`已新建文档 ${res.page.path}`, "success");
    }, "创建页面失败");
    set({ saving: false });
  };

  const openHistory = async () => {
    if (!pg) return;
    setD({ hOpen: true, hLoading: true, diff: null, diffError: null });
    await runNotify(async () => {
      const list = await api.getPageHistory(config, kb.id, pg.path);
      setD({
        revisions: list,
        toSha: list[0]?.sha ?? "",
        fromSha:
          list.length >= 2
            ? list[1].sha
            : (list[0]?.parentSha ?? list[0]?.sha ?? ""),
      });
    }, "加载 Git 历史失败");
    setD({ hLoading: false });
  };

  useEffect(() => {
    if (!d.hOpen || !pg || !d.fromSha || !d.toSha) return;
    let live = true;
    setD({ loadingDiff: true, diffError: null });
    api
      .getPageDiff(config, kb.id, pg.path, d.fromSha, d.toSha)
      .then((diff) => live && setD({ diff, diffError: null }))
      .catch(
        (e) =>
          live &&
          setD({
            diff: null,
            diffError: errMsg(e, "获取版本差异失败，请重试"),
          }),
      )
      .finally(() => live && setD({ loadingDiff: false }));
    return () => {
      live = false;
    };
  }, [config, kb.id, pg, d.hOpen, d.fromSha, d.toSha]);

  const handleRollback = async (sha: string) => {
    if (!pg) return;
    setD({ rollingBack: true });
    await runNotify(async () => {
      const restored = await api.rollbackPage(
        config,
        kb.id,
        pg.path,
        sha,
        `Rollback ${pg.path} to ${sha.slice(0, 8)}`,
      );
      set({ page: restored, draft: restored.markdown, mode: "read" });
      onNotify(`已回滚至版本 ${sha.slice(0, 8)}`, "success");
      await loadPagesList();
      await openHistory();
    }, "回滚版本失败");
    setD({ rollingBack: false });
  };

  const renderTree = (folder: TreeFolder): ReactNode => (
    <>
      {folder.pages.map((p) => {
        const Icon =
          isGuide(p.path) ||
          ["orientation-guide", "overview"].includes(p.type.toLowerCase())
            ? I.BookOpen
            : I.FileText;
        const drift = driftPaths.has(norm(p.path));
        return (
          <Tr.TreeItem key={p.path} value={p.path}>
            <Tr.TreeItemLabel>
              <Icon
                size={14}
                className={cn(
                  "shrink-0",
                  p.path === s.path ? "text-[#1D63DF]" : "text-[#5C626E]",
                )}
                aria-hidden
              />
              <span className="min-w-0 flex-1 truncate" title={p.title}>
                {p.title}
              </span>
              {p.status === "deprecated" ? (
                <span className="shrink-0 rounded-[5px] border border-[#FECDCA] bg-[#FEF3F2] px-1.5 py-0.5 text-xs font-medium text-[#B42318]">
                  已废弃
                </span>
              ) : drift || p.status === "draft" ? (
                <span
                  className="size-1.5 shrink-0 rounded-full bg-[#F59E0B]"
                  title={drift ? "来源已变更" : "草稿"}
                  aria-hidden
                />
              ) : null}
            </Tr.TreeItemLabel>
          </Tr.TreeItem>
        );
      })}
      {folder.folders.map((sub) => (
        <Tr.TreeItem key={`dir:${sub.fullPath}`} value={`dir:${sub.fullPath}`}>
          <Tr.TreeItemLabel className="font-semibold text-[#474B54]">
            <Tr.TreeItemIndicator>
              <I.ChevronRight size={13} aria-hidden />
            </Tr.TreeItemIndicator>
            <I.Folder
              size={14}
              className="shrink-0 text-[#5C626E]"
              aria-hidden
            />
            <span className="truncate" title={sub.fullPath || sub.name}>
              {sub.name}
            </span>
          </Tr.TreeItemLabel>
          <Tr.TreeGroup>{renderTree(sub)}</Tr.TreeGroup>
        </Tr.TreeItem>
      ))}
    </>
  );

  const treePanel = (
    <div className="flex h-full min-h-0 flex-col bg-[#F7F8FA]">
      <div className="flex flex-col gap-2 border-b border-[#E4E6EB] px-3 pt-3 pb-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12px] font-semibold tabular-nums text-[#474B54]">
            全部文档 ({s.pages.length})
          </span>
          {canWrite && (
            <IconBtn
              v="ghost"
              cls={C.blueG}
              icon={I.Plus}
              label="新建"
              aria="新建知识文档"
              onClick={() =>
                withDirtyGuard(() => {
                  set({ mode: "read" });
                  setD({ cOpen: true });
                })
              }
            />
          )}
        </div>
        <Inp.InputGroup className="h-8 bg-white">
          <I.Search size={13} className="shrink-0 text-[#5C626E]" aria-hidden />
          <Inp.Input
            aria-label="筛选知识文档"
            value={s.filter}
            onValueChange={(filter) => set({ filter })}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Escape") set({ filter: "" });
              if (event.key === "Enter" && qFilter && filteredPages.length) {
                event.preventDefault();
                nav(filteredPages[0].path);
              }
            }}
            placeholder="按标题、标签或路径查找"
          />
          <Inp.InputClear aria-label="清空文档筛选">
            <I.X size={12} aria-hidden />
          </Inp.InputClear>
        </Inp.InputGroup>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="px-1.5 pt-2 pb-5">
          {s.loadingPages ? (
            <div className="flex flex-col gap-2 px-2 py-2">
              {["w-4/5", "w-3/4", "w-5/6", "w-2/3", "w-4/5"].map((w, i) => (
                <Skeleton key={i} className={`h-6 ${w}`} />
              ))}
            </div>
          ) : s.listError ? (
            <PageState
              title="目录加载失败"
              retry={() => void loadPagesList()}
            />
          ) : !filteredPages.length ? (
            <div className="flex flex-col items-center gap-2 px-4 py-8 text-center text-[#5C626E]">
              <I.FileText size={20} aria-hidden />
              <p className="m-0 text-[13px]">
                {qFilter ? "未匹配到相关文档" : "当前知识库尚无文档"}
              </p>
              {!qFilter && canWrite && (
                <IconBtn
                  v="outline"
                  icon={I.Plus}
                  label="新建页面"
                  onClick={() => setD({ cOpen: true })}
                />
              )}
            </div>
          ) : (
            <Tr.Tree
              aria-label="知识文档目录树"
              value={s.path || null}
              expanded={qFilter ? collectDirs(tree) : s.expandedDirs}
              onExpandedChange={(expandedDirs) => set({ expandedDirs })}
              onValueChange={(v) =>
                typeof v === "string" &&
                v &&
                !v.startsWith("dir:") &&
                v !== s.path &&
                nav(v)
              }
            >
              {renderTree(tree)}
            </Tr.Tree>
          )}
        </div>
      </ScrollArea>
      {qFilter && onSearchFullText && (
        <div className="shrink-0 border-t border-[#E4E6EB] bg-[#FAFBFD] p-2">
          <Button
            variant="ghost"
            size="xs"
            className={C.fullS}
            onClick={() => {
              const q = s.filter.trim();
              set({ mobileTree: false });
              withDirtyGuard(() => onSearchFullText(q));
            }}
          >
            <span className="truncate">
              在全文章节中精准搜索「{s.filter.trim()}」
            </span>
            <I.ArrowRight size={12} className="shrink-0" aria-hidden />
          </Button>
        </div>
      )}
    </div>
  );

  const [provDot, provTxt, provLabel] = pageDriftCount
    ? [
        "bg-[#F59E0B]",
        "font-medium text-[#9A4A00]",
        `${pageDriftCount} 项待更新`,
      ]
    : stage === "expired"
      ? [
          "bg-[#F59E0B]",
          "text-[#9A4A00]",
          pg?.scenario ? "场景待复核" : "到期待复核",
        ]
      : pg?.trustTier === "human-reviewed"
        ? ["bg-[#00C352]", "font-medium text-[#007A33]", "已核验"]
        : ["bg-[#8C93A1]", "text-[#5C626E]", "待核验"];

  const inspectorPanel = pg ? (
    <Tab.Tabs
      value={s.tab}
      onValueChange={(v) =>
        (v === "outline" || v === "provenance") && set({ tab: v })
      }
      className="flex h-full min-h-0 flex-col border-l border-[#E4E6EB] bg-[#FAFBFD]"
    >
      <div className="flex h-12 shrink-0 items-center border-b border-[#E4E6EB] px-3">
        <Tab.TabsList variant="underline" className="gap-1">
          <Tab.TabsTab
            variant="underline"
            value="outline"
            className="px-2 text-[13px]"
          >
            <I.ListTree size={12} aria-hidden />
            大纲
          </Tab.TabsTab>
          <Tab.TabsTab
            variant="underline"
            value="provenance"
            className="px-2 text-[13px]"
          >
            <I.ShieldCheck size={12} aria-hidden />
            <span>依据</span>
            {(displayClaims.length > 0 || pg.sources.length > 0) && (
              <span className="font-mono text-xs tabular-nums text-[#5C626E]">
                {displayClaims.length || pg.sources.length}
              </span>
            )}
            {pageDriftCount > 0 && (
              <span
                className="size-1.5 rounded-full bg-[#F59E0B]"
                aria-hidden
              />
            )}
          </Tab.TabsTab>
        </Tab.TabsList>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <Tab.TabsPanel
          value="outline"
          className="flex flex-col gap-5 px-4 py-4"
        >
          <div className="flex flex-col gap-1.5">
            <div className="text-xs font-semibold text-[#474B54]">本页目录</div>
            {!tocItems.length ? (
              <p className="m-0 text-xs text-[#5C626E]">暂无章节标题</p>
            ) : (
              <nav aria-label="文档章节大纲" className="flex flex-col gap-0.5">
                {tocItems.map((item) => (
                  <Button
                    key={item.slug}
                    variant="ghost"
                    className={cn(
                      C.toc,
                      item.depth === 3 && "pl-4 text-xs",
                      s.spy === item.slug && C.tocOn,
                    )}
                    onClick={() => scrollToHeading(item.slug)}
                  >
                    <span className="line-clamp-2">{item.text}</span>
                  </Button>
                ))}
              </nav>
            )}
          </div>
          {relatedGroups.length > 0 && (
            <>
              <Separator />
              <div className="flex flex-col gap-3">
                {relatedGroups.map(([key, label, items, icon]) => (
                  <div key={key} className="flex flex-col gap-1">
                    <div className="flex items-center gap-1 text-xs font-semibold text-[#474B54]">
                      {icon}
                      <span>
                        {label} ({items.length})
                      </span>
                    </div>
                    <div className="flex flex-col gap-0.5">
                      {items.map((item) => (
                        <Button
                          key={item.id}
                          variant="ghost"
                          className={C.rel}
                          onClick={() => nav(item.path)}
                        >
                          <span className="truncate" title={item.title}>
                            {item.title}
                          </span>
                        </Button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
          <Separator />
          <div className="flex flex-col gap-2 text-[12px]">
            {[
              ["整理方式", md.humanizeGenerator(pg.generated?.by)],
              [
                "最近更新",
                md.formatRelativeTime(pg.generated?.at ?? pg.verified[0]?.at),
              ],
            ].map(([k, v]) => (
              <div
                key={k}
                className="flex items-center justify-between text-[#5C626E]"
              >
                <span>{k}</span>
                <span className="font-medium text-[#0F0F10]">{v}</span>
              </div>
            ))}
            {pg.tags.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1.5">
                {pg.tags.map((tag) => (
                  <span
                    key={tag}
                    className="rounded-[5px] border border-[#E4E6EB] bg-white px-1.5 py-0.5 text-xs text-[#474B54]"
                  >
                    #{tag}
                  </span>
                ))}
              </div>
            )}
          </div>
        </Tab.TabsPanel>

        <Tab.TabsPanel
          value="provenance"
          className="flex flex-col gap-4 px-4 py-4"
        >
          <div className="flex items-center justify-between gap-2 border-b border-[#ECEEF2] pb-3">
            <div className="flex items-center gap-1.5 text-[12px]">
              <span
                className={cn("size-1.5 shrink-0 rounded-full", provDot)}
                aria-hidden
              />
              <span className={provTxt}>{provLabel}</span>
            </div>
            {canVerify && (
              <IconBtn
                v="ghost"
                cls={C.ver}
                dis={s.verifying}
                onClick={openVerifyDialog}
                label={s.verifying ? "核验中…" : "核验文档"}
              />
            )}
          </div>
          {pg.sources.length > 0 && (
            <div className="flex flex-col gap-2 border-b border-[#ECEEF2] pb-3.5">
              <div className="flex items-center gap-1.5 text-[12px] font-semibold tabular-nums text-[#0F0F10]">
                <I.Link2 size={12} className="text-[#1D63DF]" aria-hidden />
                <span>引用原始资料 ({pg.sources.length})</span>
              </div>
              <div className="flex flex-col divide-y divide-[#ECEEF2]">
                {pg.sources.map((src) => (
                  <SourceRef
                    key={`${src.id ?? ""}-${src.resource}`}
                    resource={src.resource}
                    label={src.label}
                    sourceMap={sourceMap}
                    onOpen={openEvidence}
                    row
                  />
                ))}
              </div>
            </div>
          )}
          <div className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold tabular-nums text-[#0F0F10]">
                引用依据 ({displayClaims.length})
              </span>
              {canWrite && (
                <IconBtn
                  v="ghost"
                  cls={C.blueSm}
                  icon={I.Plus}
                  sz={11}
                  label="新增"
                  onClick={() => set({ claimOpen: !s.claimOpen })}
                />
              )}
            </div>
            {canWrite && s.claimOpen && (
              <form
                className="flex flex-col gap-2 rounded-[8px] border border-[#E4E6EB] bg-white p-2.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!s.claimStmt.trim() || !s.claimRes.trim()) return;
                  void mutateClaims(
                    "__add__",
                    [
                      {
                        op: "add",
                        statement: s.claimStmt.trim(),
                        evidence: [{ resource: s.claimRes.trim() }],
                      },
                    ],
                    "已新增引用依据",
                    "新增依据失败",
                    "success",
                    () =>
                      set({ claimStmt: "", claimRes: "", claimOpen: false }),
                  );
                }}
              >
                <Inp.Input
                  aria-label="依据内容"
                  className="text-[12px]"
                  value={s.claimStmt}
                  onValueChange={(claimStmt) => set({ claimStmt })}
                  placeholder="输入可核验的要点内容..."
                  required
                />
                <Inp.Input
                  aria-label="来源定位"
                  className="font-mono text-xs"
                  value={s.claimRes}
                  onValueChange={(claimRes) => set({ claimRes })}
                  placeholder="输入来源链接或定位标识"
                  required
                />
                <div className="flex justify-end gap-1.5">
                  <IconBtn
                    type="button"
                    v="ghost"
                    onClick={() => set({ claimOpen: false })}
                    label="取消"
                  />
                  <IconBtn
                    type="submit"
                    dis={s.claimBusy === "__add__"}
                    label={s.claimBusy === "__add__" ? "提交中..." : "保存"}
                  />
                </div>
              </form>
            )}
            {!displayClaims.length ? (
              <p className="m-0 text-[12px] leading-relaxed text-[#5C626E]">
                当前文档尚无引用依据，可点击右上角新增或通过更新文档自动生成。
              </p>
            ) : (
              <div className="flex flex-col divide-y divide-[#ECEEF2]">
                {displayClaims.map((c) => (
                  <div
                    key={c.id}
                    className="group flex flex-col gap-2 py-3 first:pt-1"
                  >
                    <p className="m-0 text-[12.5px] leading-relaxed text-[#0F0F10]">
                      {c.statement
                        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
                        .replace(/[*_`~]+/g, "")
                        .replace(/\s+/g, " ")
                        .trim()}
                    </p>
                    {c.issue && (
                      <div>
                        <Badge
                          variant={
                            c.issue.kind === "unresolved"
                              ? "destructive"
                              : "warning"
                          }
                        >
                          {c.issue.kind === "unresolved"
                            ? "引用失效"
                            : "来源已变更"}
                        </Badge>
                      </div>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <div className="flex min-w-0 flex-wrap gap-1.5">
                        {c.evidence.map((ref) => (
                          <SourceRef
                            key={ref}
                            resource={ref}
                            sourceMap={sourceMap}
                            onOpen={openEvidence}
                          />
                        ))}
                      </div>
                      {canWrite && (
                        <div className={C.cAct}>
                          <IconBtn
                            v="ghost"
                            cls={C.okBtn}
                            icon={I.Check}
                            sz={10.5}
                            label="确认"
                            dis={s.claimBusy === c.id}
                            onClick={() =>
                              void mutateClaims(
                                c.id,
                                [{ op: "confirm", id: c.id }],
                                "已确认该条依据",
                                "确认依据失败",
                              )
                            }
                          />
                          <IconBtn
                            v="ghost"
                            cls={C.rmBtn}
                            label="撤回"
                            dis={s.claimBusy === c.id}
                            onClick={() =>
                              void mutateClaims(
                                c.id,
                                [{ op: "retract", id: c.id }],
                                "已撤回该条依据",
                                "撤回依据失败",
                                "info",
                              )
                            }
                          />
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Tab.TabsPanel>
      </ScrollArea>
    </Tab.Tabs>
  ) : null;

  const valMsgs = s.validation
    ? [
        ...(s.validation.issues?.map((i) =>
          i.line ? `L${i.line}: ${i.message}` : i.message,
        ) ?? []),
        ...(s.validation.errors ?? []),
        ...(s.validation.warnings ?? []),
      ]
    : [];

  const readerArticle = (
    <div
      ref={readerRef}
      className="@container h-full min-h-0 min-w-0 flex-1 overflow-y-auto bg-white px-8 pt-8 pb-20 max-[860px]:px-5 max-[640px]:pt-6"
    >
      {pg && auxiliary ? (
        <article className="mx-auto max-w-[74ch]">
          <div className="mb-5 flex flex-wrap items-center gap-2 border-b border-[#ECEEF2] pb-4">
            <Badge variant="secondary">
              {md.isRawPath(pg.path) ? "知识包原文" : "知识包文件"} · 只读
            </Badge>
            <span className="break-all font-mono text-xs text-[#5C626E]">
              {pg.path}
            </span>
          </div>
          <pre className="whitespace-pre-wrap font-mono text-[13px] leading-6 text-[#0F0F10] [overflow-wrap:anywhere]">
            {pg.markdown}
          </pre>
        </article>
      ) : (
        pg && (
          <article className="mx-auto max-w-[74ch]">
            <header className="mb-7 border-b border-[#ECEEF2] pb-5">
              <h1 className="m-0 text-[28px] font-bold leading-[1.3] wrap-anywhere @max-[400px]:text-2xl tracking-[-0.025em] text-[#0F0F10]">
                {pg.title}
              </h1>
              {pg.description && !hideDupDesc && (
                <p className="m-0 mt-2.5 text-[15px] leading-relaxed text-[#474B54]">
                  {pg.description}
                </p>
              )}
              <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px] text-[#5C626E]">
                {(() => {
                  const tier: T.OkfTrustTier = pg.trustTier ?? "unverified";
                  const [lbl, variant] = TRUST_META[tier];
                  return (
                    <Badge variant={variant} className="px-2 py-0 text-xs">
                      {lbl}
                    </Badge>
                  );
                })()}
                {stage === "expired" && (
                  <Badge variant="warning" className="px-2 py-0 text-xs">
                    <I.AlertTriangle size={11} aria-hidden />
                    已到期，需复核
                  </Badge>
                )}
                {stage !== "expired" && pg.staleAfterMs !== undefined && (
                  <time title={new Date(pg.staleAfterMs).toISOString()}>
                    复核日期{" "}
                    {new Date(pg.staleAfterMs).toISOString().slice(0, 10)}
                  </time>
                )}
                {pg.scenario || pg.tags.includes(DOMAIN_TAG) ? (
                  <Button
                    variant="link"
                    size="xs"
                    className="h-auto p-0"
                    onClick={() => onAddContent("scenarios", pg.path)}
                  >
                    <I.Route size={13} aria-hidden />
                    {pg.scenario ? "查看场景与依据" : "查看业务域"}
                  </Button>
                ) : (
                  <span>{md.localizeOkfType(pg.type)}</span>
                )}
                {pg.status && pg.status !== "stable" && (
                  <>
                    <span className="text-[#C8CDD8]">·</span>
                    <span
                      className={
                        pg.status === "deprecated"
                          ? "text-[#B42318]"
                          : "text-[#9A4A00]"
                      }
                    >
                      {STATUS_MAP[pg.status.trim().toLowerCase()] ?? pg.status}
                    </span>
                  </>
                )}
                {(pg.generated?.at || pg.verified[0]?.at) && (
                  <>
                    <span className="text-[#C8CDD8]">·</span>
                    <span>
                      更新于{" "}
                      {md.formatRelativeTime(
                        pg.generated?.at ?? pg.verified[0]?.at,
                      )}
                    </span>
                  </>
                )}
                {(displayClaims.length > 0 || pg.sources.length > 0) && (
                  <>
                    <span className="text-[#C8CDD8]">·</span>
                    <button type="button" onClick={openProv} className={C.mLnk}>
                      {displayClaims.length
                        ? `${displayClaims.length} 条依据`
                        : `${pg.sources.length} 份参考资料`}
                    </button>
                  </>
                )}
                {pageDriftCount > 0 && (
                  <>
                    <span className="text-[#C8CDD8]">·</span>
                    <button type="button" onClick={openProv} className={C.dLnk}>
                      <span
                        className="size-1.5 rounded-full bg-[#F59E0B]"
                        aria-hidden
                      />
                      {pageDriftCount} 项待更新
                    </button>
                  </>
                )}
                {canVerify && (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={s.verifying}
                    onClick={openVerifyDialog}
                    className="shrink-0 bg-white @min-[440px]:ml-auto"
                  >
                    <I.ShieldCheck size={12} aria-hidden />
                    {stage === "expired"
                      ? "复核文档"
                      : stage === "draft"
                        ? "核验与发布"
                        : "核验文档"}
                  </Button>
                )}
              </div>
              {pg.supersededBy && (
                <div className="mt-3 flex flex-wrap items-center gap-1.5 rounded-[8px] border border-[#FCD99B] bg-[#FFF7E6] px-3 py-2 text-[12px] text-[#9A4A00]">
                  <I.AlertTriangle size={12} className="shrink-0" aria-hidden />
                  <span>该文档已被替代，推荐查看最新权威页：</span>
                  <button
                    type="button"
                    onClick={() => nav(pg.supersededBy ?? "")}
                    className="cursor-pointer font-mono font-medium text-[#1D63DF] hover:underline"
                  >
                    {pg.supersededBy}
                  </button>
                </div>
              )}
              {aliases.length > 0 && (
                <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-[#5C626E]">别名</span>
                  {aliases.map((al) => (
                    <span
                      key={al}
                      className="rounded-[5px] border border-[#E4E6EB] bg-[#FAFBFD] px-2 py-0.5 text-xs text-[#474B54]"
                    >
                      {al}
                    </span>
                  ))}
                </div>
              )}
            </header>
            {valMsgs.length > 0 && (
              <div className="mb-5 rounded-[8px] border border-[#FCD99B] bg-[#FFF7E6] px-4 py-2.5 text-[13px] text-[#9A4A00]">
                <strong>格式校验提示：</strong> {valMsgs.join(" | ")}
              </div>
            )}
            <MarkdownView
              markdown={pg.markdown}
              currentPath={pg.path}
              activeSection={s.scrollTarget}
              omitLeadingTitle={pg.title}
              omitLeadingDescription={hideDupDesc ? undefined : pg.description}
              sourceMap={sourceMap}
              sources={pg.sources}
              onOpenSource={openEvidence}
              onNavigateWiki={nav}
              onHeadingsChange={handleHeadingsChange}
            />
            {(prevPage || nextPage) && (
              <nav
                aria-label="上下篇文档导航"
                className="mt-12 grid grid-cols-2 gap-3 border-t border-[#ECEEF2] pt-6 max-[640px]:grid-cols-1"
              >
                {[prevPage, nextPage].map((page, i) =>
                  page ? (
                    <Button
                      key={i}
                      variant="outline"
                      className={cn(
                        C.nav,
                        i === 0
                          ? "items-start text-left"
                          : "items-end text-right",
                      )}
                      onClick={() => nav(page.path)}
                    >
                      <span className="inline-flex items-center gap-1 text-xs font-normal text-[#5C626E]">
                        {i === 0 && <I.ArrowLeft size={12} aria-hidden />}
                        {i === 0 ? "上一篇" : "下一篇"}
                        {i === 1 && <I.ArrowRight size={12} aria-hidden />}
                      </span>
                      <span
                        className="w-full truncate text-[13.5px] font-semibold text-[#0F0F10]"
                        title={page.title}
                      >
                        {page.title}
                      </span>
                    </Button>
                  ) : (
                    <div key={i} />
                  ),
                )}
              </nav>
            )}
          </article>
        )
      )}
    </div>
  );

  const editorArea = (pad: string) => (
    <Textarea
      aria-label="Markdown 源码"
      className={cn(C.ta, pad)}
      value={s.draft}
      onValueChange={(draft) => set({ draft })}
      spellCheck={false}
    />
  );
  const editorPreview = pg && (
    <div className="mx-auto max-w-[74ch]">
      <MarkdownView
        markdown={s.debounced}
        currentPath={pg.path}
        sourceMap={sourceMap}
        sources={pg.sources}
        onOpenSource={openEvidence}
      />
    </div>
  );

  const editorBody = pg && (
    <div className="flex min-h-0 flex-1 flex-col">
      {s.conflict && (
        <div className={C.cBar}>
          <div className="flex min-w-0 items-center gap-2">
            <I.AlertTriangle size={14} className="shrink-0" aria-hidden />
            <span className="truncate">
              版本冲突：{s.conflict.message}
              {s.conflict.currentVersionHash
                ? `（最新哈希 ${s.conflict.currentVersionHash.slice(0, 7)}）`
                : ""}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <IconBtn
              v="outline"
              cls="bg-white"
              icon={I.RefreshCw}
              sz={11}
              label="重新加载最新版本"
              onClick={() => {
                set({ conflict: null, mode: "read" });
                void loadPageDetail(pg.path);
              }}
            />
            <IconBtn
              v="destructive"
              dis={s.saving}
              label="强制覆盖保存"
              onClick={() => void handleSave(true)}
            />
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E4E6EB] bg-[#FAFBFD] px-4 py-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5">
            {COMMIT_PRESETS.map((p) => (
              <IconBtn
                key={p}
                v={s.commitMsg === p ? "secondary" : "outline"}
                cls="h-6 rounded-full px-2.5 text-xs font-normal"
                label={p}
                onClick={() => set({ commitMsg: p })}
              />
            ))}
          </div>
          <Inp.Input
            aria-label="版本变更说明"
            className="h-7 min-w-[200px] flex-1 bg-white text-[12.5px]"
            value={s.commitMsg}
            onValueChange={(commitMsg) => set({ commitMsg })}
            placeholder={`输入本次变更说明（留空默认记录：更新 ${pg.title}）`}
          />
        </div>
        <Seg.SegmentedControl
          aria-label="编辑器视图模式"
          value={s.layout}
          onValueChange={(v) =>
            (v === "edit" || v === "split" || v === "preview") &&
            set({ layout: v })
          }
        >
          {EDIT_MODES.map(([val, label, Icon]) => (
            <Seg.SegmentedControlItem key={val} value={val}>
              <Icon size={12} aria-hidden />
              {label}
            </Seg.SegmentedControlItem>
          ))}
        </Seg.SegmentedControl>
      </div>
      {draftWarnings.length > 0 && (
        <Col.Collapsible
          open={s.lintOpen}
          onOpenChange={(lintOpen) => set({ lintOpen })}
          className="shrink-0 rounded-none border-x-0 border-t-0 border-b border-[#E4E6EB] bg-[#FFF7E6]/75"
        >
          <Col.CollapsibleTrigger className={C.lintT}>
            <span className="flex min-w-0 items-center gap-1.5">
              <I.AlertTriangle
                size={12}
                className="shrink-0 text-[#9A4A00]"
                aria-hidden
              />
              <span className="truncate">
                保存前校验：发现 {draftWarnings.length} 项待处理（DLP / Mermaid
                / 格式）
              </span>
            </span>
            <I.ChevronRight
              size={13}
              className={cn(
                "shrink-0 text-[#9A4A00] transition-transform duration-150",
                s.lintOpen && "rotate-90",
              )}
              aria-hidden
            />
          </Col.CollapsibleTrigger>
          <Col.CollapsiblePanel className="max-h-[160px] overflow-y-auto border-t border-[#FCD99B]/60 bg-white px-4 py-2">
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {draftWarnings.map((w, i) => (
                <li
                  key={`${w.code}-${i}`}
                  className="flex items-start gap-2 text-[12px] leading-snug text-[#474B54]"
                >
                  <span className="mt-0.5 shrink-0 rounded-[5px] border border-[#FCD99B] bg-[#FFF7E6] px-1.5 py-0.5 font-mono text-xs text-[#9A4A00]">
                    {w.code}
                  </span>
                  <span>{w.message}</span>
                </li>
              ))}
            </ul>
          </Col.CollapsiblePanel>
        </Col.Collapsible>
      )}
      {s.layout === "split" ? (
        <Resiz.ResizablePanelGroup
          orientation="horizontal"
          className="min-h-0 flex-1"
        >
          <Resiz.ResizablePanel
            id="wiki-editor-source"
            defaultSize="50%"
            minSize="28%"
          >
            <div className="flex h-full min-h-0 flex-col bg-white">
              <div className={C.paneH}>Markdown 源码</div>
              {editorArea("p-4")}
            </div>
          </Resiz.ResizablePanel>
          <Resiz.ResizableHandle
            withHandle
            aria-label="调整源码与预览面板宽度"
          />
          <Resiz.ResizablePanel
            id="wiki-editor-preview"
            defaultSize="50%"
            minSize="28%"
          >
            <div className="flex h-full min-h-0 flex-col bg-white">
              <div className={C.paneH}>实时渲染预览</div>
              <div className="min-h-0 flex-1 overflow-y-auto px-7 py-5">
                {editorPreview}
              </div>
            </div>
          </Resiz.ResizablePanel>
        </Resiz.ResizablePanelGroup>
      ) : s.layout === "edit" ? (
        <div className="flex min-h-0 flex-1 flex-col bg-white">
          {editorArea("p-5")}
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto bg-white px-8 py-6">
          {editorPreview}
        </div>
      )}
    </div>
  );

  const treeVis = isDesktop ? s.tree : s.mobileTree;
  const inspVis = inlineInspector ? s.inspector : s.mobileInspector;

  const menuActions: [boolean, IconComp, string, () => void, boolean?][] = pg
    ? [
        [canWrite, I.FilePlus2, "新建文档", () => setD({ cOpen: true })],
        [
          canWrite,
          I.FolderInput,
          "移动 / 重命名",
          () =>
            setD({
              mOpen: true,
              mTarget: pg.path,
              mRewrite: true,
              mBusy: false,
            }),
        ],
        [
          Boolean(onToggleImmersive),
          immersive ? I.Minimize2 : I.Maximize2,
          immersive ? "退出沉浸阅读" : "沉浸阅读",
          () => onToggleImmersive?.(),
        ],
        [canVerify, I.ShieldCheck, "核验文档", openVerifyDialog, s.verifying],
        [
          !auxiliary,
          I.Link2,
          `查看引用依据 (${displayClaims.length})`,
          openProv,
        ],
        [
          true,
          I.Terminal,
          "复制 CLI 读取命令",
          () =>
            void navigator.clipboard
              .writeText(readPageCommand(pg.path, kb.id))
              .then(() => onNotify("已复制 CLI 读取命令", "success"))
              .catch(() => onNotify("复制失败，请检查剪贴板权限", "error")),
        ],
        [
          true,
          I.Copy,
          "复制文档路径",
          () =>
            void navigator.clipboard
              .writeText(pg.path)
              .then(() => onNotify(`已复制文档路径：${pg.path}`, "success"))
              .catch(() => onNotify("复制失败，请检查剪贴板权限", "error")),
        ],
        [
          true,
          I.Download,
          "导出知识包",
          () =>
            void runNotify(async () => {
              const b = await api.exportOkf(config, kb.id);
              const u = URL.createObjectURL(
                new Blob([JSON.stringify(b, null, 2)], {
                  type: "application/json",
                }),
              );
              const a = document.createElement("a");
              a.href = u;
              a.download = `${kb.slug || kb.id}-knowledge-bundle.json`;
              a.click();
              URL.revokeObjectURL(u);
              onNotify(
                `已导出知识包（共 ${b.files.length} 个文件）`,
                "success",
              );
            }, "导出知识包失败"),
        ],
      ]
    : [];

  return (
    <PageShell>
      <PageHeader
        icon={<I.BookOpen size={16} />}
        title={immersive ? kb.name : auxiliary ? "知识包文件" : "OKF 文档"}
        meta={
          <>
            {pg && (!treeVis || immersive) ? (
              <>
                <span className="text-[#C8CDD8]">/</span>
                <span
                  className="max-w-[260px] truncate text-[12.5px] text-[#5C626E]"
                  title={pg.path}
                >
                  {pg.path}
                </span>
              </>
            ) : !pg ? (
              <span
                className="truncate text-[12px] text-[#5C626E]"
                title={kb.name}
              >
                {kb.name}
              </span>
            ) : null}
          </>
        }
        actions={
          isEditing && pg ? (
            <>
              {isDirty && <Badge variant="warning">有未保存修改</Badge>}
              <IconBtn
                v="outline"
                label="取消编辑"
                onClick={() =>
                  withDirtyGuard(() =>
                    set({
                      draft: pg.markdown,
                      debounced: pg.markdown,
                      conflict: null,
                      mode: "read",
                    }),
                  )
                }
              />
              <IconBtn
                icon={I.Save}
                dis={s.saving}
                label={s.saving ? "保存中..." : "保存 (⌘S)"}
                onClick={() => void handleSave(false)}
              />
            </>
          ) : (
            <>
              {canWrite && pg && (
                <IconBtn
                  v="outline"
                  icon={I.Edit3}
                  label="编辑"
                  onClick={() =>
                    set({
                      draft: pg.markdown,
                      debounced: pg.markdown,
                      conflict: null,
                      layout: isDesktop ? "split" : "edit",
                      mode: "edit",
                    })
                  }
                />
              )}
              {pg && (
                <IconBtn
                  v="ghost"
                  cls="text-[#474B54]"
                  icon={I.History}
                  sz={13}
                  aria="查看历史版本"
                  label={<span className="max-[640px]:hidden">历史</span>}
                  onClick={() => void openHistory()}
                />
              )}
              <ToggleTip
                active={treeVis}
                onClick={() =>
                  set(
                    isDesktop
                      ? { tree: !s.tree }
                      : { mobileTree: !s.mobileTree },
                  )
                }
                label={treeVis ? "收起文档目录" : "展开文档目录"}
                tip={treeVis ? "收起目录" : "展开目录"}
                Icon={treeVis ? I.PanelLeftClose : I.PanelLeftOpen}
              />
              {pg && (
                <ToggleTip
                  active={inspVis}
                  onClick={() =>
                    set(
                      inlineInspector
                        ? { inspector: !s.inspector }
                        : { mobileInspector: !s.mobileInspector },
                    )
                  }
                  label={inspVis ? "收起大纲与依据" : "展开大纲与依据"}
                  tip={inspVis ? "收起大纲与依据" : "展开大纲与依据"}
                  Icon={inspVis ? I.PanelRightClose : I.PanelRightOpen}
                />
              )}
              {immersive && onToggleImmersive && (
                <IconBtn
                  v="outline"
                  icon={I.Minimize2}
                  label="退出沉浸"
                  aria="退出沉浸阅读"
                  onClick={onToggleImmersive}
                />
              )}
              {pg && (
                <Menu.DropdownMenu>
                  <Menu.DropdownMenuTrigger
                    aria-label={`更多文档操作 ${pg.title}`}
                  >
                    <I.MoreHorizontal size={15} aria-hidden />
                  </Menu.DropdownMenuTrigger>
                  <Menu.DropdownMenuContent>
                    {menuActions
                      .filter((x) => x[0])
                      .map(([, Icon, label, onSelect, disabled]) => (
                        <Menu.DropdownMenuItem
                          key={label}
                          disabled={disabled}
                          onSelect={onSelect}
                        >
                          <Icon size={13} aria-hidden />
                          {label}
                        </Menu.DropdownMenuItem>
                      ))}
                    {canWrite && (
                      <>
                        <Menu.DropdownMenuSeparator />
                        <Menu.DropdownMenuItem
                          destructive
                          onSelect={() =>
                            set({
                              confirm: {
                                title: `确认删除文档「${pg.path}」？`,
                                description: `将从「${kb.name}」删除这篇文档并记录到 Git 历史。知识需求、标准问答和反馈会保留，移除指向这篇文档的链接。`,
                                cancelLabel: "取消",
                                confirmLabel: "确认删除文档",
                                agentConfirm: `删除知识库 ${kb.name} 中的页面 ${pg.path}`,
                                onConfirm: () =>
                                  void runNotify(async () => {
                                    await api.deletePage(
                                      config,
                                      kb.id,
                                      pg.path,
                                    );
                                    onNotify(`已删除页面 ${pg.path}`, "info");
                                    onPathChange?.("");
                                    set({ path: "", page: null });
                                    await Promise.all([
                                      loadPagesList(),
                                      onPagesChanged(),
                                    ]);
                                  }, "删除页面失败"),
                              },
                            })
                          }
                        >
                          <I.Trash2 size={13} aria-hidden />
                          删除文档
                        </Menu.DropdownMenuItem>
                      </>
                    )}
                  </Menu.DropdownMenuContent>
                </Menu.DropdownMenu>
              )}
            </>
          )
        }
      />

      <div
        ref={stageRef}
        className="flex min-h-0 min-w-0 flex-1 overflow-hidden bg-white"
      >
        {s.loadingPages && !s.pages.length && !pg ? (
          <PageLoading variant="wiki" label="正在加载文档" />
        ) : (
          <>
            {isDesktop && s.tree && (
              <aside className="flex w-[256px] shrink-0 flex-col border-r border-[#E4E6EB] bg-[#F7F8FA]">
                {treePanel}
              </aside>
            )}

            <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-white">
              {s.loadingPage ? (
                <div className="mx-auto flex w-full max-w-[74ch] flex-1 flex-col gap-4 px-10 py-10 max-[860px]:px-5">
                  <Skeleton className="h-8 w-2/3" />
                  <Skeleton className="h-4 w-5/6" />
                  <div className="flex gap-2 pb-4">
                    <Skeleton className="h-5 w-16 rounded-full" />
                    <Skeleton className="h-5 w-24 rounded-full" />
                  </div>
                  {["w-full", "w-11/12", "w-4/5"].map((w) => (
                    <Skeleton key={w} className={`h-4 ${w}`} />
                  ))}
                  <Skeleton className="mt-4 h-36 w-full rounded-xl" />
                </div>
              ) : s.pageError ? (
                <PageState
                  title={s.missingPage ? "找不到这篇文档" : "未能加载文档"}
                  icon={
                    s.missingPage ? <I.FileQuestion size={20} /> : undefined
                  }
                  description={
                    s.missingPage ? (
                      <span className="wrap-anywhere">
                        {s.path} 可能已被移动或删除。
                      </span>
                    ) : (
                      s.pageError
                    )
                  }
                  retry={
                    s.missingPage
                      ? undefined
                      : () => void loadPageDetail(s.path)
                  }
                >
                  {landing && landing.path !== s.path && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => nav(landing.path)}
                    >
                      返回首篇文档
                    </Button>
                  )}
                  {s.missingPage && onSearchFullText && (
                    <Button
                      size="sm"
                      onClick={() =>
                        onSearchFullText(
                          s.path.split("/").at(-1)?.replace(/\.md$/i, "") ?? "",
                        )
                      }
                    >
                      搜索相关内容
                    </Button>
                  )}
                </PageState>
              ) : s.listError && !pg ? (
                <PageState
                  title="未能加载文档目录"
                  description={s.listError}
                  retry={() => void loadPagesList()}
                />
              ) : !pg ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center text-[#5C626E]">
                  <I.FileText size={28} aria-hidden />
                  <h3 className="m-0 text-[15px] font-semibold text-[#0F0F10]">
                    {s.loadingPages
                      ? "正在加载文档…"
                      : s.pages.length
                        ? "选择一篇文档"
                        : "库中还没有文档"}
                  </h3>
                  {!s.loadingPages &&
                    (canWrite ? (
                      <div className="flex flex-wrap items-center justify-center gap-2">
                        <IconBtn
                          s="sm"
                          icon={I.FilePlus2}
                          sz={14}
                          label="新建文档"
                          onClick={() => setD({ cOpen: true })}
                        />
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => onAddContent("exchange")}
                        >
                          导入知识包
                        </Button>
                        {hasPermission("source:write") && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => onAddContent("sources")}
                          >
                            接入资料
                          </Button>
                        )}
                      </div>
                    ) : (
                      !s.pages.length && (
                        <>
                          <p className="m-0 max-w-md text-[13px]">
                            可以请本库维护者补充内容，或切换到其他知识库。
                          </p>
                          <KnowledgeRequestButton
                            config={config}
                            kbs={[kb]}
                            onNotify={onNotify}
                            onCreated={() => onAddContent("requests")}
                          />
                        </>
                      )
                    ))}
                </div>
              ) : !isEditing ? (
                <Resiz.ResizablePanelGroup
                  orientation="horizontal"
                  className="min-h-0 flex-1"
                >
                  <Resiz.ResizablePanel id="wiki-article" minSize="60%">
                    {readerArticle}
                  </Resiz.ResizablePanel>
                  {inlineInspector && s.inspector && (
                    <>
                      <Resiz.ResizableHandle
                        aria-label="调整正文与侧边检查器宽度"
                        className="-mr-px bg-transparent"
                      />
                      <Resiz.ResizablePanel
                        id="wiki-inspector"
                        defaultSize="284px"
                        minSize="240px"
                        maxSize="420px"
                      >
                        {inspectorPanel}
                      </Resiz.ResizablePanel>
                    </>
                  )}
                </Resiz.ResizablePanelGroup>
              ) : (
                editorBody
              )}
            </section>
          </>
        )}

        {!isDesktop && (
          <MobileSheet
            open={s.mobileTree}
            onOpenChange={(mobileTree) => set({ mobileTree })}
            side="left"
            cls="w-[290px] max-w-[85vw] gap-0 p-0"
            title="文档目录树"
            desc="选择或筛选当前知识库的文档"
          >
            {treePanel}
          </MobileSheet>
        )}
        {!inlineInspector && pg && (
          <MobileSheet
            open={s.mobileInspector}
            onOpenChange={(mobileInspector) => set({ mobileInspector })}
            side="right"
            cls="w-[340px] max-w-[90vw] gap-0 p-0"
            title="大纲与依据"
            desc="查看本页章节目录、关联文档与引用依据"
          >
            {inspectorPanel}
          </MobileSheet>
        )}

        <ModalForm
          open={d.cOpen}
          onOpenChange={(cOpen) => setD({ cOpen })}
          maxW="max-w-lg"
          title="新建知识文档"
          desc="创建新的 Markdown 文档并自动保存版本记录。"
          closeAria="关闭新建文档弹窗"
          onSubmit={handleCreate}
          onCancel={() => setD({ cOpen: false })}
          subDis={
            s.saving || !d.cTitle.trim() || reservedPath || !!existingPage
          }
          subLabel={s.saving ? "创建中..." : "创建并编辑"}
        >
          <Field name="newPageTitle">
            <FieldLabel>页面标题</FieldLabel>
            <Inp.Input
              value={d.cTitle}
              onValueChange={(cTitle) => setD({ cTitle })}
              placeholder="例如：认证与鉴权架构"
              required
            />
          </Field>
          <div className="grid grid-cols-2 gap-3 max-[480px]:grid-cols-1">
            <SelectField
              name="newPageDir"
              label="所属目录"
              items={dirOptions}
              value={d.cDir}
              onChange={(cDir) => setD({ cDir })}
            />
            <SelectField
              name="newPageType"
              label="文档类型"
              items={PAGE_TYPES}
              value={d.cType}
              onChange={(cType) => setD({ cType })}
            />
          </div>
          {d.cUseCustom ? (
            <Field name="newPageCustomPath">
              <div className="flex items-center justify-between">
                <FieldLabel>自定义文件路径</FieldLabel>
                <IconBtn
                  type="button"
                  v="ghost"
                  cls="h-5 px-1.5 text-xs text-[#5C626E]"
                  label="恢复自动生成"
                  onClick={() => setD({ cUseCustom: false, cCustomPath: "" })}
                />
              </div>
              <Inp.Input
                className="font-mono text-xs"
                value={d.cCustomPath}
                onValueChange={(cCustomPath) => setD({ cCustomPath })}
                placeholder="architecture/auth.md"
              />
            </Field>
          ) : (
            <div className="flex items-center justify-between gap-2 rounded-[8px] border border-[#E4E6EB] bg-[#FAFBFD] px-3 py-2 text-[12px] text-[#5C626E]">
              <span
                className="truncate font-mono"
                title={computedPath || undefined}
              >
                {computedPath
                  ? `目标路径：${computedPath}`
                  : "输入标题后将自动生成路径"}
              </span>
              <IconBtn
                type="button"
                v="ghost"
                cls="h-6 shrink-0 px-2 text-xs text-[#1D63DF]"
                label="自定义路径"
                onClick={() =>
                  setD({ cCustomPath: computedPath, cUseCustom: true })
                }
              />
            </div>
          )}
          {reservedPath ? (
            <p role="alert" className="text-[13px] text-[#9A4A00]">
              {reservedPathMessage}
            </p>
          ) : existingPage ? (
            <div className="flex flex-wrap items-center gap-2 text-[13px] text-[#9A4A00]">
              此路径已有文档。可修改路径，或
              <Button
                type="button"
                variant="link"
                size="xs"
                className="px-0"
                onClick={() => {
                  setD({ cOpen: false });
                  nav(existingPage.path);
                }}
              >
                打开已有文档
              </Button>
            </div>
          ) : (
            (d.dups.length > 0 || d.dupSafety) && (
              <div className="flex flex-col gap-1.5 rounded-[8px] border border-[#E4E6EB] bg-[#FAFBFD] px-3 py-2 text-[12px] text-[#474B54]">
                {d.dupSafety && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge
                      variant={SAFETY_META[d.dupSafety][1]}
                      className="px-1.5 py-0 font-mono text-xs"
                    >
                      {SAFETY_META[d.dupSafety][0]}
                    </Badge>
                    <span className="text-xs text-[#5C626E]">
                      {SAFETY_META[d.dupSafety][2]}
                    </span>
                  </div>
                )}
                {d.dups.length > 0 && (
                  <div className="flex flex-wrap items-center gap-x-1 gap-y-0.5">
                    <span>相似文档：</span>
                    {d.dups.map((cand, idx) => (
                      <span
                        key={cand.path}
                        className="inline-flex items-center gap-1"
                      >
                        {idx > 0 && <span className="text-[#C8CDD8]">·</span>}
                        <button
                          type="button"
                          onClick={() => {
                            setD({
                              cOpen: false,
                              dups: [],
                              dupSafety: undefined,
                            });
                            nav(cand.path);
                          }}
                          className="cursor-pointer font-mono text-xs text-[#1D63DF] hover:underline"
                        >
                          {cand.path}
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )
          )}
        </ModalForm>

        <ModalForm
          open={d.vOpen}
          onOpenChange={(vOpen) => !s.verifying && setD({ vOpen })}
          maxW="max-w-md"
          title="核验文档"
          desc={`为文档「${pg?.title ?? ""}」记录核验人和时间，保存至版本历史。`}
          closeAria="关闭核验文档弹窗"
          onSubmit={handleVerifySubmit}
          cancelDis={s.verifying}
          onCancel={() => setD({ vOpen: false })}
          subDis={
            s.verifying || (!d.vConflict && stage === "expired" && !d.vAfter)
          }
          subLabel={
            d.vConflict
              ? "加载最新版本"
              : s.verifying
                ? "核验中…"
                : d.vPublish
                  ? "核验并发布"
                  : "确认核验"
          }
        >
          <Field name="verifyHumanId">
            <FieldLabel>核验人（可选）</FieldLabel>
            <Inp.Input
              className="font-mono text-xs"
              value={d.vHumanId}
              disabled={s.verifying}
              onValueChange={(vHumanId) => setD({ vHumanId })}
              placeholder="例如：alice@company.com（留空默认当前登录账号）"
            />
          </Field>
          <Field name="verifyStaleAfter">
            <FieldLabel>
              下次复核日期{stage === "expired" ? "" : "（可选）"}
            </FieldLabel>
            <Inp.Input
              type="date"
              min={new Date(Date.now() + 86400000).toISOString().slice(0, 10)}
              value={d.vAfter}
              onValueChange={(vAfter) => setD({ vAfter })}
              disabled={s.verifying}
            />
            <p className="text-xs leading-relaxed text-[#5C626E]">
              {stage === "expired"
                ? "原复核日期已过，请设置新的日期。"
                : pg?.staleAfterMs !== undefined
                  ? `留空保留 ${new Date(pg.staleAfterMs).toISOString().slice(0, 10)} 的复核日期。`
                  : "留空不设期限。"}
              到期日零时（UTC）起进入待办，暂停出现在现行文档和人工核验检索中。
            </p>
          </Field>
          {stage === "draft" && (
            <label className="flex cursor-pointer items-start gap-2 text-[13px] text-[#0F0F10]">
              <Checkbox
                checked={d.vPublish}
                disabled={s.verifying}
                onCheckedChange={(v) => setD({ vPublish: Boolean(v) })}
              />
              <span>
                核验后发布为正式文档
                <span className="mt-1 block text-xs leading-relaxed text-[#5C626E]">
                  不勾选时仍保留草稿状态。
                </span>
              </span>
            </label>
          )}
          {pageDriftCount > 0 && (
            <p className="text-[13px] text-[#9A4A00]">
              还有 {pageDriftCount} 项引用问题。核验不会自动修复引用。
            </p>
          )}
          {d.vError && (
            <p
              role="alert"
              className="text-[13px] wrap-anywhere text-[#B42318]"
            >
              {d.vError}
            </p>
          )}
          <Field name="verifyNote">
            <FieldLabel>核验备注（可选）</FieldLabel>
            <Textarea
              rows={2}
              value={d.vNote}
              disabled={s.verifying}
              onValueChange={(vNote) => setD({ vNote })}
              placeholder="例如：已核对最新生产配置与接口契约"
            />
          </Field>
          <Field name="verifyCommitMsg">
            <FieldLabel>提交说明（可选）</FieldLabel>
            <Inp.Input
              value={d.vCommitMsg}
              disabled={s.verifying}
              onValueChange={(vCommitMsg) => setD({ vCommitMsg })}
              placeholder="留空则自动生成核验提交记录"
            />
          </Field>
        </ModalForm>

        <ModalForm
          open={d.mOpen}
          onOpenChange={(mOpen) => !d.mBusy && setD({ mOpen })}
          maxW="max-w-md"
          title="移动 / 重命名文档"
          desc={`当前路径：${pg?.path ?? ""}`}
          closeAria="关闭移动文档弹窗"
          onSubmit={handleMove}
          cancelDis={d.mBusy}
          onCancel={() => setD({ mOpen: false })}
          subDis={
            d.mBusy ||
            !moveTarget ||
            reservedMove ||
            moveTarget === norm(pg?.path ?? "")
          }
          subLabel={d.mBusy ? "移动中..." : "确认移动"}
        >
          <Field name="moveTargetPath">
            <FieldLabel>目标路径</FieldLabel>
            <Inp.Input
              className="font-mono text-xs"
              value={d.mTarget}
              disabled={d.mBusy}
              onValueChange={(mTarget) => setD({ mTarget })}
              placeholder="例如：wiki/guides/getting-started.md"
              required
            />
            {reservedMove && (
              <p role="alert" className="text-[13px] text-[#9A4A00]">
                {reservedPathMessage}
              </p>
            )}
          </Field>
          <label className="flex cursor-pointer items-center gap-2.5 text-[12.5px] text-[#474B54]">
            <Checkbox
              checked={d.mRewrite}
              disabled={d.mBusy}
              onCheckedChange={(c) => setD({ mRewrite: Boolean(c) })}
            />
            <span>自动更新其他文档的引用链接</span>
          </label>
          <p className="text-xs leading-5 text-[#5C626E]">
            知识需求、标准问答和反馈中的关联文档会随路径一起更新。
          </p>
        </ModalForm>

        <WikiHistoryDrawer
          open={d.hOpen}
          pagePath={pg?.path ?? ""}
          revisions={d.revisions}
          loadingHistory={d.hLoading}
          fromSha={d.fromSha}
          toSha={d.toSha}
          diff={d.diff}
          diffError={d.diffError}
          loadingDiff={d.loadingDiff}
          rollingBack={d.rollingBack}
          canWrite={canWrite}
          onOpenChange={(hOpen) => setD({ hOpen })}
          onSelectFromSha={(fromSha) => setD({ fromSha })}
          onSelectToSha={(toSha) => setD({ toSha })}
          onRequestRollback={(rev) => {
            if (!canWrite) return;
            const sha = rev.sha.slice(0, 8);
            set({
              confirm: {
                title: `确认回滚至版本 ${sha}？`,
                description: `将把 ${pg?.path ?? ""} 恢复为提交 ${sha}（${rev.message}）的内容，并生成一条新的 Git 提交记录。`,
                cancelLabel: "取消",
                confirmLabel: "确认回滚",
                agentConfirm: `将页面 ${pg?.path ?? ""} 回滚至版本 ${sha}`,
                onConfirm: () => void handleRollback(rev.sha),
              },
            });
          }}
        />

        <SourceChunkDrawer
          config={config}
          kbId={kb.id}
          sourceId={s.chunk?.sourceId ?? null}
          initialSource={
            s.chunk
              ? (s.sources.find((x) => x.id === s.chunk?.sourceId) ?? null)
              : null
          }
          highlightLines={s.chunk?.highlightLines}
          onClose={() => set({ chunk: null })}
        />

        <AlertDlg.AlertDialog
          open={s.confirm !== null}
          onOpenChange={(o) => !o && set({ confirm: null })}
        >
          <AlertDlg.AlertDialogBackdrop />
          <AlertDlg.AlertDialogContent>
            <AlertDlg.AlertDialogTitle>
              {s.confirm?.title ?? ""}
            </AlertDlg.AlertDialogTitle>
            <AlertDlg.AlertDialogDescription>
              {s.confirm?.description ?? ""}
            </AlertDlg.AlertDialogDescription>
            <div className="flex justify-end gap-2">
              <AlertDlg.AlertDialogClose>
                {s.confirm?.cancelLabel ?? "取消"}
              </AlertDlg.AlertDialogClose>
              <AlertDlg.AlertDialogClose
                value="confirm"
                destructive
                data-agent-confirm={s.confirm?.agentConfirm}
                onClick={() => {
                  const fn = s.confirm?.onConfirm;
                  set({ confirm: null });
                  fn?.();
                }}
              >
                {s.confirm?.confirmLabel ?? "确认"}
              </AlertDlg.AlertDialogClose>
            </div>
          </AlertDlg.AlertDialogContent>
        </AlertDlg.AlertDialog>
      </div>
    </PageShell>
  );
}
