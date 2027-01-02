import { useChat } from "@ai-sdk/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { resizableStorageKey } from "@ui-sdk/core/resizable";
import { DefaultChatTransport } from "ai";
import {
  ArrowUp,
  AtSign,
  ChevronDown,
  Code2,
  FileText,
  FolderCode,
  GitCompare,
  Layers,
  Network,
  Plus,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as api from "@/api";
import * as Conv from "@/components/ai-elements/conversation";
import * as PI from "@/components/ai-elements/prompt-input";
import {
  PageHeader,
  PageLoading,
  PageState,
  PageShell,
} from "@/components/layout/PageShell";
import { KbAdaptiveEmptyHero } from "@/components/qa/KbAdaptiveEmptyHero";
import { KbAdaptiveHeaderBar } from "@/components/qa/KbAdaptiveHeaderBar";
import { KbMentionCommand } from "@/components/qa/KbMentionCommand";
import { OkfEvidenceInspector } from "@/components/qa/OkfEvidenceInspector";
import { QaCitationInspectorContext } from "@/components/qa/OkfInlineCitationTag";
import { QaMessageItem } from "@/components/qa/QaMessageItem";
import { QaSessionSidebar } from "@/components/qa/QaSessionSidebar";
import { QaShareView } from "@/components/qa/QaShareView";
import * as qa from "@/components/qa/qa-helpers";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import * as Pop from "@/components/ui/popover";
import * as R from "@/components/ui/resizable";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { usePermissions } from "@/lib/auth-context";
import {
  isTerminalAccessError,
  kbFaqsQuery,
  kbPagesQuery,
  kbQaProfileQuery,
  purgeKbCache,
  purgeQueryData,
  qk,
  recoverKbCache,
} from "@/lib/queries";
import { cn } from "@/lib/utils";
import type * as T from "@/types";

interface CrossKbChatViewProps {
  config: T.ApiConfig;
  workspace: T.Workspace | null;
  kbs: T.KnowledgeBase[];
  lockedKbId?: string;
  requestedKbId?: string;
  requestedSessionId?: string;
  kbAccessDenied?: boolean;
  onKbAccessDenied?: () => void;
  onRetryKbAccess?: () => void;
  shareToken?: string;
  compact?: boolean;
  externalDraft?: string;
  onExternalDraftChange?: (draft: string) => void;
  externalScopeKbIds?: string[];
  onExternalScopeKbIdsChange?: (kbIds: string[]) => void;
  externalPathHints?: string[];
  onExternalPathHintsChange?: (hints: string[]) => void;
  externalSessionId?: string | null;
  onExternalSessionIdChange?: (sessionId: string | null) => void;
  seedPrompt?: string | null;
  onSeedPromptConsumed?: () => void;
  contextHint?: { path: string; title: string } | null;
  onSyncChatRoute?: (
    next: { kbId?: string; sessionId?: string },
    replace?: boolean,
  ) => void;
  onExitSharedView?: () => void;
  onExpandToCrossKb?: (kbId: string) => void;
  onJumpToCitation: (kbId: string, page: string, section?: string) => void;
  onJumpToKbJobs?: (kbId: string, feedbackId?: string) => void;
  onJumpToKbSources?: (kbId: string) => void;
  onOpenLibrary?: () => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

type InnerProps = Omit<
  CrossKbChatViewProps,
  "workspace" | "shareToken" | "onExitSharedView"
> & {
  wsId: string;
  workspaceId?: string;
  canReadKb: boolean;
  canShare: boolean;
};
type ViewportMode = "desktop" | "compact";

const S = {
  input:
    "[&_[data-slot=input-group]]:rounded-[14px] [&_[data-slot=input-group]]:border [&_[data-slot=input-group]]:border-[var(--border-control)] [&_[data-slot=input-group]]:bg-surface [&_[data-slot=input-group]]:shadow-[0_4px_20px_-6px_rgba(15,39,92,0.07)] [&_[data-slot=input-group]]:transition-[border-color,box-shadow] [&_[data-slot=input-group]]:duration-[160ms] [&_[data-slot=input-group]]:ease-[var(--ease-out)] [&_[data-slot=input-group]:focus-within]:border-[var(--ring)] [&_[data-slot=input-group]:focus-within]:ring-0 [&_[data-slot=input-group]:focus-within]:shadow-[0_6px_24px_-6px_rgba(15,39,92,0.10),0_0_0_3px_rgba(55,130,255,0.16)] [&_[data-slot=input-group]:has([data-slot=input-group-control]:focus)]:border-[var(--ring)] [&_[data-slot=input-group]:has([data-slot=input-group-control]:focus)]:ring-0 [&_[data-slot=input-group]:has([data-slot=input-group-control]:focus)]:shadow-[0_6px_24px_-6px_rgba(15,39,92,0.10),0_0_0_3px_rgba(55,130,255,0.16)] [&_[data-slot=input-group]:has([data-input-group-control]:focus)]:border-[var(--ring)] [&_[data-slot=input-group]:has([data-input-group-control]:focus)]:ring-0 [&_[data-slot=input-group]:has([data-input-group-control]:focus)]:shadow-[0_6px_24px_-6px_rgba(15,39,92,0.10),0_0_0_3px_rgba(55,130,255,0.16)]",
  kbRow:
    "flex cursor-pointer items-center gap-2 rounded-[7px] px-2 py-1.5 text-[13px] text-text-secondary transition-colors duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
  tBtn: "size-7 rounded-[7px] text-muted-foreground transition-[background-color,color,transform,scale] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.97] motion-reduce:active:scale-100 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
  chipB:
    "inline-flex h-6 items-center gap-1 rounded-full border border-accent-border bg-accent px-2 text-[12px] font-medium text-accent-foreground",
  chipM:
    "inline-flex h-6 items-center gap-1 rounded-full border border-accent-border bg-accent px-2 font-mono text-[12px] font-medium text-accent-foreground",
  chipG:
    "inline-flex h-6 items-center gap-1 rounded-full border border-ok-border bg-ok-bg px-2 text-[12px] font-medium text-ok",
  xB: "cursor-pointer text-accent-foreground transition-[transform,scale,opacity] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.9] motion-reduce:active:scale-100 [@media(hover:hover)_and_(pointer:fine)]:hover:opacity-75",
  xG: "cursor-pointer text-ok transition-[transform,scale,opacity] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.9] motion-reduce:active:scale-100 [@media(hover:hover)_and_(pointer:fine)]:hover:opacity-75",
};
const PROFILE_META = {
  code: {
    Icon: Code2,
    tone: "text-muted-foreground",
    title: "代码库问答策略",
  },
  docs: {
    Icon: FileText,
    tone: "text-text-secondary",
    title: "业务文档问答策略",
  },
  "cross-kb": {
    Icon: Layers,
    tone: "text-muted-foreground",
    title: "跨库协同策略",
  },
} as const;
const STRAT_DEFS = [
  [
    "code",
    "mermaid",
    "附 Mermaid 架构图",
    "附架构图 (Mermaid)",
    "Mermaid",
    "关闭附 Mermaid 图",
    Network,
    false,
  ],
  [
    "docs",
    "strict",
    "严格引用",
    "严格引用",
    "严格引用",
    "关闭严格引用",
    null,
    false,
  ],
  [
    "docs",
    "verified",
    "优先已核验文档",
    "优先已核验文档",
    "优先已核验",
    "关闭优先已核验",
    ShieldCheck,
    true,
  ],
  [
    "cross-kb",
    "compare",
    "跨库对比视角",
    "跨库对比视角",
    "跨库对比",
    "关闭跨库对比视角",
    GitCompare,
    false,
  ],
] as const;

const QA_LAYOUT_ID = "okf_kb_qa_layout_v3";
const ENABLED_FAQS_PARAMS = { enabledOnly: true } as const;
const EMPTY_PAGES: T.OkfPageSummary[] = [];
const EMPTY_FAQS: T.KbFaq[] = [];
const LEGACY_LAYOUT_FLAT_KEY =
  "react-resizable-panels:okf_kb_qa_layout_v2:qa-sessions:qa-main";
const LEGACY_LAYOUT_KEYS = [
  LEGACY_LAYOUT_FLAT_KEY,
  "react-resizable-panels:okf_kb_qa_layout_v2",
] as const;

const migrateLegacyQaLayout = () => {
  if (typeof window === "undefined") return;
  try {
    const targetKey = resizableStorageKey(QA_LAYOUT_ID);
    if (window.localStorage.getItem(targetKey)) return;
    const pair = LEGACY_LAYOUT_KEYS.reduce<[number, number] | null>(
      (found, key) => {
        if (found) return found;
        const raw = window.localStorage.getItem(key);
        if (!raw) return null;
        try {
          const parsed: unknown = JSON.parse(raw);
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            return null;
          }
          const rec = parsed as Record<string, unknown>;
          let sidebar: unknown;
          let main: unknown;
          if (key === LEGACY_LAYOUT_FLAT_KEY) {
            sidebar = rec["qa-sessions"];
            main = rec["qa-main"];
          } else {
            const entry = rec["qa-main,qa-sessions"];
            if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
              return null;
            }
            const layout = (entry as Record<string, unknown>).layout;
            if (!Array.isArray(layout) || layout.length !== 2) return null;
            sidebar = layout[0];
            main = layout[1];
          }
          return typeof sidebar === "number" &&
            typeof main === "number" &&
            Number.isFinite(sidebar) &&
            Number.isFinite(main) &&
            sidebar >= 0 &&
            sidebar <= 100 &&
            main > 0 &&
            main <= 100 &&
            sidebar + main >= 98 &&
            sidebar + main <= 102
            ? [sidebar, main]
            : null;
        } catch {
          return null;
        }
      },
      null,
    );
    if (pair) {
      window.localStorage.setItem(
        targetKey,
        JSON.stringify({ "qa-sessions,qa-main": pair }),
      );
    }
  } catch {
    return;
  }
};

const getViewport = (): ViewportMode =>
  typeof window === "undefined" || window.innerWidth >= 1440
    ? "desktop"
    : "compact";

const isAccessDeniedError = (error: unknown) => {
  if (error instanceof api.ApiClientError) {
    return error.status === 401 || error.status === 403;
  }
  if (error && typeof error === "object" && "statusCode" in error) {
    const statusCode = (error as { statusCode?: unknown }).statusCode;
    return statusCode === 401 || statusCode === 403;
  }
  return false;
};

const isAbortError = (error: unknown) =>
  (error instanceof DOMException || error instanceof Error) &&
  error.name === "AbortError";

export function CrossKbChatView({
  workspace,
  shareToken,
  onExitSharedView,
  ...rest
}: CrossKbChatViewProps) {
  const wsId = workspace?.id ?? "ws-default";
  const { hasPermission } = usePermissions(wsId);
  if (shareToken) {
    return (
      <QaShareView
        config={rest.config}
        shareToken={shareToken}
        onBackToChat={() => onExitSharedView?.()}
        onJumpToCitation={rest.onJumpToCitation}
        onNotify={rest.onNotify}
      />
    );
  }
  return (
    <QaWorkbenchInner
      {...rest}
      wsId={wsId}
      workspaceId={workspace?.id}
      requestedKbId={rest.lockedKbId ?? rest.requestedKbId}
      onJumpToKbJobs={
        hasPermission("kb:read") ? rest.onJumpToKbJobs : undefined
      }
      onJumpToKbSources={
        hasPermission("kb:read") ? rest.onJumpToKbSources : undefined
      }
      canReadKb={hasPermission("kb:read")}
      canShare={hasPermission("page:write")}
    />
  );
}

function QaWorkbenchInner(p: InnerProps) {
  const {
    config,
    wsId,
    kbs,
    lockedKbId,
    requestedKbId,
    requestedSessionId,
    onKbAccessDenied,
    onRetryKbAccess,
    compact = false,
    externalDraft,
    onExternalDraftChange,
    externalScopeKbIds,
    onExternalScopeKbIdsChange,
    externalPathHints,
    onExternalPathHintsChange,
    externalSessionId,
    onExternalSessionIdChange,
    seedPrompt,
    onSeedPromptConsumed,
    contextHint,
    onSyncChatRoute,
    onNotify,
    canReadKb,
  } = p;
  const initialSessionId =
    externalSessionId !== undefined
      ? externalSessionId
      : (requestedSessionId ?? null);
  const [viewport, setViewport] = useState(getViewport);
  const [sessions, setSessions] = useState<T.ChatSession[]>([]);
  const [sessionId, setSessionIdState] = useState<string | null>(
    initialSessionId,
  );
  const [chatKey, setChatKey] = useState(
    () => initialSessionId ?? `draft-${Date.now()}`,
  );
  const [serverMsgs, setServerMsgs] = useState<T.ChatMessage[]>([]);
  const [branches, setBranches] = useState<Record<string, number>>({});
  const [internalScope, setInternalScope] = useState({
    all: lockedKbId ? false : !requestedKbId,
    ids: lockedKbId ? [lockedKbId] : requestedKbId ? [requestedKbId] : [],
  });
  const isScopeControlled = !lockedKbId && externalScopeKbIds !== undefined;
  const scope = isScopeControlled
    ? { all: externalScopeKbIds.length === 0, ids: externalScopeKbIds }
    : internalScope;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const onExternalScopeKbIdsChangeRef = useRef(onExternalScopeKbIdsChange);
  onExternalScopeKbIdsChangeRef.current = onExternalScopeKbIdsChange;
  const setScope = useCallback(
    (
      next:
        | { all: boolean; ids: string[] }
        | ((prev: { all: boolean; ids: string[] }) => {
            all: boolean;
            ids: string[];
          }),
    ) => {
      if (isScopeControlled) {
        const resolved =
          typeof next === "function" ? next(scopeRef.current) : next;
        const nextIds = resolved.all ? [] : resolved.ids;
        scopeRef.current = { all: nextIds.length === 0, ids: nextIds };
        onExternalScopeKbIdsChangeRef.current?.(nextIds);
      } else {
        setInternalScope((prev) => {
          const resolved = typeof next === "function" ? next(prev) : next;
          scopeRef.current = resolved;
          return resolved;
        });
      }
    },
    [isScopeControlled],
  );

  const [strat, setStrat] = useState({
    hints: [] as string[],
    draft: "",
    mermaid: false,
    strict: false,
    verified: false,
    compare: false,
  });
  const isHintsControlled = externalPathHints !== undefined;
  const pathHints = isHintsControlled ? externalPathHints : strat.hints;
  const pathHintsRef = useRef(pathHints);
  pathHintsRef.current = pathHints;
  const onExternalPathHintsChangeRef = useRef(onExternalPathHintsChange);
  onExternalPathHintsChangeRef.current = onExternalPathHintsChange;
  const setPathHints = useCallback(
    (next: string[] | ((prev: string[]) => string[])) => {
      if (isHintsControlled) {
        const resolved =
          typeof next === "function" ? next(pathHintsRef.current) : next;
        pathHintsRef.current = resolved;
        onExternalPathHintsChangeRef.current?.(resolved);
      } else {
        setStrat((s) => {
          const resolved = typeof next === "function" ? next(s.hints) : next;
          pathHintsRef.current = resolved;
          return { ...s, hints: resolved };
        });
      }
    },
    [isHintsControlled],
  );
  const [ui, setUi] = useState({
    search: "",
    debounced: "",
    input: "",
    mention: false,
    collapsed: false,
    inspector: false,
    inspectedMsgId: null as string | null,
    inspectedIdx: 0,
    importing: false,
    loading: false,
    listFailed: false,
    nextPage: 0,
    detailPending: !!initialSessionId,
    detailError: "",
    retryDetail: 0,
  });
  const [legacyCount, setLegacyCount] = useState(
    () => qa.detectLegacyLocalSessions(wsId).length,
  );

  const patchUi = useCallback(
    (n: Partial<typeof ui>) => setUi((s) => ({ ...s, ...n })),
    [],
  );
  const onExternalSessionIdChangeRef = useRef(onExternalSessionIdChange);
  onExternalSessionIdChangeRef.current = onExternalSessionIdChange;
  const setSessionId = useCallback((next: string | null) => {
    setSessionIdState(next);
    onExternalSessionIdChangeRef.current?.(next);
  }, []);
  const isDraftControlled = externalDraft !== undefined;
  const draft = isDraftControlled ? externalDraft : ui.input;
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const onExternalDraftChangeRef = useRef(onExternalDraftChange);
  onExternalDraftChangeRef.current = onExternalDraftChange;
  const setDraft = useCallback(
    (next: string | ((prev: string) => string)) => {
      if (isDraftControlled) {
        const resolved =
          typeof next === "function" ? next(draftRef.current) : next;
        draftRef.current = resolved;
        onExternalDraftChangeRef.current?.(resolved);
      } else {
        setUi((s) => {
          const resolved = typeof next === "function" ? next(s.input) : next;
          draftRef.current = resolved;
          return s.input === resolved ? s : { ...s, input: resolved };
        });
      }
    },
    [isDraftControlled],
  );
  const patchStrat = (n: Partial<typeof strat>) =>
    setStrat((s) => ({ ...s, ...n }));
  const patchSession = (id: string, u: Partial<T.ChatSession>) =>
    setSessions((prev) => prev.map((s) => (s.id === id ? { ...s, ...u } : s)));

  const [sidebarController] = useState(() => {
    migrateLegacyQaLayout();
    return R.createResizableController();
  });
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const pendingParentRef = useRef<string | null | undefined>(undefined);
  const skipDetailRef = useRef(false);
  const lastRouteKbRef = useRef(requestedKbId);
  const listRequest = useRef(0);
  const detailRequest = useRef(0);
  const listAbortRef = useRef<AbortController | null>(null);
  const detailAbortRef = useRef<AbortController | null>(null);
  const keyFnRef = useRef<(e: KeyboardEvent) => void>(() => {});
  const [sessionAccessDenied, setSessionAccessDenied] = useState(false);
  const disposedRef = useRef(false);
  const guardEpochRef = useRef(0);
  const canReadKbRef = useRef(canReadKb);
  canReadKbRef.current = canReadKb;

  const syncSidebarCollapsed = useCallback(() => {
    const collapsed = sidebarController.isCollapsed("qa-sessions");
    setUi((s) => (s.collapsed === collapsed ? s : { ...s, collapsed }));
  }, [sidebarController]);

  useEffect(() => {
    syncSidebarCollapsed();
  }, [syncSidebarCollapsed]);
  const syncRoute = useCallback(
    (kbId: string | undefined, sid: string | undefined, replace = false) =>
      onSyncChatRoute?.({ kbId, sessionId: sid }, replace),
    [onSyncChatRoute],
  );
  const runAction = async <V,>(
    fn: () => Promise<V>,
    err: string,
  ): Promise<V | null> => {
    try {
      return await fn();
    } catch (e) {
      onNotify(e instanceof Error ? e.message : err, "error");
      return null;
    }
  };
  const runVoid = async (fn: () => Promise<void>, err: string) => {
    await runAction(fn, err);
  };

  useEffect(() => {
    const onResize = () => setViewport(getViewport());
    const onKey = (e: KeyboardEvent) => keyFnRef.current(e);
    window.addEventListener("resize", onResize);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  useEffect(() => {
    const t = window.setTimeout(
      () => patchUi({ debounced: ui.search.trim() }),
      220,
    );
    return () => window.clearTimeout(t);
  }, [ui.search, patchUi]);

  const effectiveAll = lockedKbId ? false : scope.all;
  const effectiveIds = lockedKbId ? [lockedKbId] : scope.ids;
  const selectedKbs =
    effectiveAll || !effectiveIds.length
      ? kbs
      : kbs.filter((kb) => effectiveIds.includes(kb.id));
  const effectiveKbIds = lockedKbId
    ? [lockedKbId]
    : selectedKbs.map((kb) => kb.id);
  const singleKbId = lockedKbId
    ? lockedKbId
    : !effectiveAll && effectiveIds.length === 1
      ? (effectiveIds[0] ?? null)
      : effectiveAll && kbs.length === 1
        ? (kbs[0]?.id ?? null)
        : null;
  const singleKb = singleKbId
    ? (kbs.find((k) => k.id === singleKbId) ?? null)
    : null;

  const queryClient = useQueryClient();
  const shellLockedKbDenied = Boolean(lockedKbId && p.kbAccessDenied);
  const kbMetaEnabled =
    Boolean(singleKbId) && canReadKb && !shellLockedKbDenied;
  const qaProfileQuery = useQuery({
    ...kbQaProfileQuery(config, singleKbId ?? ""),
    enabled: kbMetaEnabled,
  });
  const kbPagesQueryRes = useQuery({
    ...kbPagesQuery(config, singleKbId ?? ""),
    enabled: kbMetaEnabled,
  });
  const kbFaqsQueryRes = useQuery({
    ...kbFaqsQuery(config, singleKbId ?? "", ENABLED_FAQS_PARAMS),
    enabled: kbMetaEnabled,
  });
  const metaAccessForbidden =
    Boolean(singleKbId) &&
    [qaProfileQuery, kbPagesQueryRes, kbFaqsQueryRes].some(
      (q) => !q.isFetching && isAccessDeniedError(q.error),
    );
  const lockedKbDenied = Boolean(
    lockedKbId &&
    (p.kbAccessDenied || metaAccessForbidden || sessionAccessDenied),
  );
  const lockedKbDeniedRef = useRef(lockedKbDenied);
  lockedKbDeniedRef.current = lockedKbDenied;
  const accessRevoked = Boolean(
    !canReadKb || lockedKbDenied || sessionAccessDenied,
  );
  const accessRevokedRef = useRef(accessRevoked);
  accessRevokedRef.current = accessRevoked;
  const isAccessBlocked = useCallback(
    () =>
      disposedRef.current ||
      !canReadKbRef.current ||
      lockedKbDeniedRef.current ||
      accessRevokedRef.current,
    [],
  );

  const metaDeniedParts: string[] = [];
  if (
    lockedKbId &&
    !qaProfileQuery.isFetching &&
    isAccessDeniedError(qaProfileQuery.error)
  ) {
    metaDeniedParts.push(
      `profile:${qaProfileQuery.errorUpdatedAt}:${qaProfileQuery.errorUpdateCount}`,
    );
  }
  if (
    lockedKbId &&
    !kbPagesQueryRes.isFetching &&
    isAccessDeniedError(kbPagesQueryRes.error)
  ) {
    metaDeniedParts.push(
      `pages:${kbPagesQueryRes.errorUpdatedAt}:${kbPagesQueryRes.errorUpdateCount}`,
    );
  }
  if (
    lockedKbId &&
    !kbFaqsQueryRes.isFetching &&
    isAccessDeniedError(kbFaqsQueryRes.error)
  ) {
    metaDeniedParts.push(
      `faqs:${kbFaqsQueryRes.errorUpdatedAt}:${kbFaqsQueryRes.errorUpdateCount}`,
    );
  }
  const metaDeniedSig = metaDeniedParts.join("|");
  const lastMetaDeniedSigRef = useRef("");
  const prevShellLockedKbDeniedRef = useRef(shellLockedKbDenied);

  useEffect(() => {
    lastMetaDeniedSigRef.current = "";
    setSessionAccessDenied(false);
  }, [config, lockedKbId]);

  useEffect(() => {
    const wasShellDenied = prevShellLockedKbDeniedRef.current;
    prevShellLockedKbDeniedRef.current = shellLockedKbDenied;
    if (wasShellDenied && !shellLockedKbDenied) {
      setSessionAccessDenied(false);
      lastMetaDeniedSigRef.current = "";
    }
  }, [shellLockedKbDenied]);

  useEffect(() => {
    if (
      !lockedKbId ||
      !metaDeniedSig ||
      metaDeniedSig === lastMetaDeniedSigRef.current
    ) {
      return;
    }
    lastMetaDeniedSigRef.current = metaDeniedSig;
    purgeKbCache(queryClient, config, lockedKbId);
    onKbAccessDenied?.();
  }, [lockedKbId, metaDeniedSig, queryClient, config, onKbAccessDenied]);
  const qaProfileBlocked =
    lockedKbDenied ||
    (Boolean(singleKbId) && isTerminalAccessError(qaProfileQuery.error));
  const pagesBlocked =
    lockedKbDenied ||
    (Boolean(singleKbId) && isTerminalAccessError(kbPagesQueryRes.error));
  const faqsBlocked =
    lockedKbDenied ||
    (Boolean(singleKbId) && isTerminalAccessError(kbFaqsQueryRes.error));
  const kbAccessForbidden = lockedKbDenied || metaAccessForbidden;

  const prevExternalSessionIdRef = useRef(externalSessionId);
  useEffect(() => {
    if (accessRevoked) return;
    if (lockedKbId) setScope({ all: false, ids: [lockedKbId] });
    else if (requestedKbId && requestedKbId !== lastRouteKbRef.current) {
      setScope({ all: false, ids: [requestedKbId] });
    }
    lastRouteKbRef.current = requestedKbId;
    let targetSessionId: string | null;
    if (externalSessionId !== undefined) {
      if (externalSessionId === prevExternalSessionIdRef.current) return;
      prevExternalSessionIdRef.current = externalSessionId;
      targetSessionId = externalSessionId;
    } else {
      prevExternalSessionIdRef.current = undefined;
      targetSessionId = requestedSessionId ?? null;
    }
    if (targetSessionId !== sessionId) {
      setSessionIdState(targetSessionId);
      setChatKey(targetSessionId ?? `draft-${Date.now()}`);
      setServerMsgs([]);
      setBranches({});
      patchUi({
        inspectedMsgId: null,
        inspectedIdx: 0,
        inspector: false,
        detailError: "",
      });
      if (
        !targetSessionId &&
        !requestedKbId &&
        !lockedKbId &&
        !isScopeControlled
      )
        setScope({ all: true, ids: [] });
    }
  }, [
    accessRevoked,
    lockedKbId,
    requestedKbId,
    requestedSessionId,
    externalSessionId,
    sessionId,
    isScopeControlled,
    setScope,
    patchUi,
  ]);
  useEffect(() => {
    if (!singleKbId) return;
    if (
      (kbAccessForbidden || qaProfileBlocked) &&
      qaProfileQuery.data !== undefined
    ) {
      purgeQueryData(queryClient, qk.kbQaProfile(config, singleKbId));
    }
    if (
      (kbAccessForbidden || pagesBlocked) &&
      kbPagesQueryRes.data !== undefined
    ) {
      purgeQueryData(queryClient, qk.kbPages(config, singleKbId));
    }
    if (
      (kbAccessForbidden || faqsBlocked) &&
      kbFaqsQueryRes.data !== undefined
    ) {
      purgeQueryData(
        queryClient,
        qk.kbFaqs(config, singleKbId, ENABLED_FAQS_PARAMS),
      );
    }
  }, [
    queryClient,
    config,
    singleKbId,
    kbAccessForbidden,
    qaProfileBlocked,
    qaProfileQuery.data,
    pagesBlocked,
    kbPagesQueryRes.data,
    faqsBlocked,
    kbFaqsQueryRes.data,
  ]);
  const kbProfile =
    singleKbId && !kbAccessForbidden && !qaProfileBlocked
      ? (qaProfileQuery.data ?? null)
      : null;
  const kbPages =
    singleKbId && !kbAccessForbidden && !pagesBlocked
      ? (kbPagesQueryRes.data ?? EMPTY_PAGES)
      : EMPTY_PAGES;
  const kbFaqs =
    singleKbId && !kbAccessForbidden && !faqsBlocked
      ? (kbFaqsQueryRes.data?.items ?? EMPTY_FAQS)
      : EMPTY_FAQS;

  const activeProfile: T.EffectiveQaProfile =
    singleKbId && kbProfile?.kbId === singleKbId
      ? kbProfile.effectiveProfile
      : singleKb?.mode === "code"
        ? "code"
        : singleKb?.mode === "docs"
          ? "docs"
          : "cross-kb";

  const defaultStrictCitation = kbProfile?.qaConfig.defaultStrictCitation;
  useEffect(() => {
    if (defaultStrictCitation === undefined) return;
    setStrat((s) => ({ ...s, strict: defaultStrictCitation }));
  }, [singleKbId, defaultStrictCitation]);

  const loadSessions = useCallback(
    async (page = 1) => {
      if (isAccessBlocked()) {
        listRequest.current += 1;
        listAbortRef.current?.abort();
        listAbortRef.current = null;
        if (!disposedRef.current) {
          patchUi({ loading: false });
        }
        return;
      }
      const epoch = guardEpochRef.current;
      listAbortRef.current?.abort();
      const controller = new AbortController();
      listAbortRef.current = controller;
      const request = ++listRequest.current;
      patchUi({ loading: true, listFailed: false });
      try {
        const res = await api.listChatSessions(
          config,
          wsId,
          {
            q: ui.debounced || undefined,
            kbId: lockedKbId,
            page,
            pageSize: 50,
          },
          { signal: controller.signal },
        );
        if (
          request !== listRequest.current ||
          epoch !== guardEpochRef.current ||
          controller.signal.aborted ||
          isAccessBlocked()
        )
          return;
        setSessions((old) =>
          page === 1 ? res.sessions : [...old, ...res.sessions],
        );
        patchUi({
          loading: false,
          nextPage: res.pagination?.hasNext ? page + 1 : 0,
        });
      } catch (e) {
        if (
          request !== listRequest.current ||
          epoch !== guardEpochRef.current ||
          controller.signal.aborted ||
          isAbortError(e) ||
          isAccessBlocked()
        ) {
          return;
        }
        if (isAccessDeniedError(e)) {
          guardEpochRef.current += 1;
          setSessionAccessDenied(true);
          if (lockedKbId) purgeKbCache(queryClient, config, lockedKbId);
          onKbAccessDenied?.();
          return;
        }
        patchUi({ loading: false, listFailed: true, nextPage: page });
      } finally {
        if (listAbortRef.current === controller) {
          listAbortRef.current = null;
        }
      }
    },
    [
      config,
      wsId,
      ui.debounced,
      lockedKbId,
      isAccessBlocked,
      patchUi,
      queryClient,
      onKbAccessDenied,
    ],
  );

  useEffect(() => {
    disposedRef.current = false;
    return () => {
      disposedRef.current = true;
      guardEpochRef.current += 1;
      listRequest.current += 1;
      detailRequest.current += 1;
      listAbortRef.current?.abort();
      listAbortRef.current = null;
      detailAbortRef.current?.abort();
      detailAbortRef.current = null;
      pendingParentRef.current = undefined;
      skipDetailRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (accessRevoked) return;
    void loadSessions();
  }, [loadSessions, accessRevoked]);
  useEffect(() => {
    setLegacyCount(qa.detectLegacyLocalSessions(wsId).length);
  }, [wsId]);

  const activeSession = sessions.find((s) => s.id === sessionId) ?? null;

  const combinedHints = useMemo(() => {
    const base = pathHints;
    if (contextHint?.path && !base.includes(contextHint.path)) {
      return [contextHint.path, ...base];
    }
    return base;
  }, [pathHints, contextHint?.path]);

  const consumedSeedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!seedPrompt) {
      consumedSeedRef.current = null;
      return;
    }
    if (consumedSeedRef.current === seedPrompt) return;
    consumedSeedRef.current = seedPrompt;
    setDraft((prev) => {
      if (!prev.trim()) return seedPrompt;
      if (prev.trim() === seedPrompt.trim()) return prev;
      return `${prev.trimEnd()}\n${seedPrompt}`;
    });
    onSeedPromptConsumed?.();
    window.requestAnimationFrame(() => textareaRef.current?.focus());
  }, [seedPrompt, setDraft, onSeedPromptConsumed]);

  const reqBodyRef = useRef<Record<string, unknown>>({});
  reqBodyRef.current = {
    workspaceId: wsId,
    ...(sessionId ? { sessionId } : {}),
    ...(pendingParentRef.current !== undefined
      ? { parentMessageId: pendingParentRef.current }
      : {}),
    kbIds: effectiveKbIds,
    ...(effectiveKbIds.length === 1 ? { kbId: effectiveKbIds[0] } : {}),
    ...(combinedHints.length > 0 ? { pathHints: combinedHints } : {}),
    ...(activeProfile === "code"
      ? {
          includeMermaid: strat.mermaid,
        }
      : activeProfile === "docs"
        ? { strictCitation: strat.strict, verifiedOnly: strat.verified }
        : { compareMode: strat.compare }),
  };

  const configRef = useRef(config);
  configRef.current = config;
  const chatApiUrl = useMemo(
    () => api.getChatEndpointConfig(config).api,
    [config],
  );
  const transport = useMemo(
    () =>
      new DefaultChatTransport<qa.OkfChatUIMessage>({
        api: chatApiUrl,
        credentials: "include",
        headers: () => api.getChatEndpointConfig(configRef.current).headers,
        body: () => reqBodyRef.current,
      }),
    [chatApiUrl],
  );

  const hydrateSession = useCallback(
    async (sid: string, syncScope: boolean, opening = false) => {
      if (isAccessBlocked()) {
        detailRequest.current += 1;
        detailAbortRef.current?.abort();
        detailAbortRef.current = null;
        return null;
      }
      const epoch = guardEpochRef.current;
      detailAbortRef.current?.abort();
      const controller = new AbortController();
      detailAbortRef.current = controller;
      const request = ++detailRequest.current;
      try {
        const detail = await api.getChatSession(config, sid, {
          signal: controller.signal,
        });
        if (
          request !== detailRequest.current ||
          epoch !== guardEpochRef.current ||
          controller.signal.aborted ||
          isAccessBlocked()
        )
          return null;
        if (
          detail.session.workspaceId !== wsId ||
          (lockedKbId && !detail.session.kbIds.includes(lockedKbId))
        ) {
          patchUi({
            detailError: "会话不属于当前范围。请从当前工作区的会话列表中选择。",
            detailPending: false,
          });
          return null;
        }
        patchUi({ detailPending: false, detailError: "" });
        setServerMsgs(detail.messages);
        if (
          syncScope &&
          !(isScopeControlled && scopeRef.current.ids.length > 0)
        ) {
          const empty = detail.session.kbIds.length === 0;
          setScope({ all: empty, ids: empty ? [] : detail.session.kbIds });
        }
        return detail;
      } catch (e) {
        if (
          request !== detailRequest.current ||
          epoch !== guardEpochRef.current ||
          controller.signal.aborted ||
          isAbortError(e) ||
          isAccessBlocked()
        ) {
          return null;
        }
        if (isAccessDeniedError(e)) {
          guardEpochRef.current += 1;
          setSessionAccessDenied(true);
          if (lockedKbId) purgeKbCache(queryClient, config, lockedKbId);
          onKbAccessDenied?.();
          return null;
        }
        if (opening)
          patchUi({
            detailPending: false,
            detailError: e instanceof Error ? e.message : "请检查网络后重试。",
          });
        else {
          patchUi({ detailPending: false });
          onNotify("历史记录未能同步，请重新加载会话。", "error");
        }
        return null;
      } finally {
        if (detailAbortRef.current === controller) {
          detailAbortRef.current = null;
        }
      }
    },
    [
      config,
      wsId,
      lockedKbId,
      isScopeControlled,
      isAccessBlocked,
      setScope,
      patchUi,
      queryClient,
      onKbAccessDenied,
      onNotify,
    ],
  );

  const { messages, status, error, sendMessage, stop, setMessages } =
    useChat<qa.OkfChatUIMessage>({
      id: chatKey,
      transport,
      onFinish: async ({ message, isAbort, isError, isDisconnect }) => {
        const finishEpoch = guardEpochRef.current;
        pendingParentRef.current = undefined;
        if (
          isAbort ||
          isError ||
          isDisconnect ||
          isAccessBlocked() ||
          finishEpoch !== guardEpochRef.current
        ) {
          return;
        }
        const resolvedId =
          qa.extractSessionData(message)?.sessionId ?? sessionId;
        if (resolvedId) {
          if (resolvedId !== sessionId) {
            skipDetailRef.current = true;
            setSessionId(resolvedId);
            syncRoute(singleKbId ?? undefined, resolvedId, true);
          }
          const detail = await hydrateSession(resolvedId, false);
          if (
            detail &&
            !isAccessBlocked() &&
            finishEpoch === guardEpochRef.current
          )
            setMessages(
              qa
                .buildBranchPath(detail.messages, branches)
                .map((n) => n.uiMessage),
            );
        }
        if (!isAccessBlocked() && finishEpoch === guardEpochRef.current) {
          void loadSessions();
        }
      },
      onError: (err) => {
        pendingParentRef.current = undefined;
        if (isAccessBlocked()) return;
        if (isAccessDeniedError(err)) {
          guardEpochRef.current += 1;
          listRequest.current += 1;
          detailRequest.current += 1;
          listAbortRef.current?.abort();
          listAbortRef.current = null;
          detailAbortRef.current?.abort();
          detailAbortRef.current = null;
          setSessionAccessDenied(true);
          if (lockedKbId) purgeKbCache(queryClient, config, lockedKbId);
          onKbAccessDenied?.();
          return;
        }
        onNotify(err.message || "知识问答请求失败", "error");
      },
    });

  const prevAccessRevokedRef = useRef(false);
  const chatActionsRef = useRef({ stop, setMessages });
  chatActionsRef.current = { stop, setMessages };

  useEffect(
    () => () => {
      void chatActionsRef.current.stop();
    },
    [],
  );

  useEffect(() => {
    const wasRevoked = prevAccessRevokedRef.current;
    prevAccessRevokedRef.current = accessRevoked;
    if (!accessRevoked || wasRevoked) return;
    guardEpochRef.current += 1;
    listRequest.current += 1;
    detailRequest.current += 1;
    listAbortRef.current?.abort();
    listAbortRef.current = null;
    detailAbortRef.current?.abort();
    detailAbortRef.current = null;
    pendingParentRef.current = undefined;
    skipDetailRef.current = false;
    void chatActionsRef.current.stop();
    setSessions([]);
    setSessionId(null);
    setChatKey(`draft-${Date.now()}`);
    setServerMsgs([]);
    setBranches({});
    chatActionsRef.current.setMessages([]);
    patchUi({
      loading: false,
      listFailed: false,
      nextPage: 0,
      detailPending: false,
      detailError: "",
      inspector: false,
      inspectedMsgId: null,
      inspectedIdx: 0,
      mention: false,
    });
  }, [accessRevoked, patchUi, setSessionId]);

  const isBusy = status === "submitted" || status === "streaming";

  useEffect(() => {
    if (accessRevoked || !isBusy || sessionId) return;
    const latest = messages.findLast((m) => m.role === "assistant");
    const sid = latest ? qa.extractSessionData(latest)?.sessionId : null;
    if (!sid) return;
    skipDetailRef.current = true;
    setSessionId(sid);
    syncRoute(singleKbId ?? undefined, sid, true);
  }, [
    accessRevoked,
    isBusy,
    sessionId,
    messages,
    syncRoute,
    singleKbId,
    setSessionId,
  ]);

  useEffect(() => {
    if (accessRevoked) {
      detailRequest.current += 1;
      detailAbortRef.current?.abort();
      detailAbortRef.current = null;
      patchUi({ detailError: "", detailPending: false });
      return;
    }
    if (!sessionId) {
      detailRequest.current++;
      detailAbortRef.current?.abort();
      detailAbortRef.current = null;
      patchUi({ detailError: "", detailPending: false });
      setServerMsgs([]);
      setBranches({});
      return;
    }
    if (skipDetailRef.current) {
      skipDetailRef.current = false;
      return;
    }
    let off = false;
    const epoch = guardEpochRef.current;
    patchUi({ detailPending: true, detailError: "" });
    void hydrateSession(sessionId, !lockedKbId && !requestedKbId, true).then(
      (detail) => {
        if (
          off ||
          !detail ||
          isAccessBlocked() ||
          epoch !== guardEpochRef.current
        )
          return;
        setBranches({});
        setMessages(
          qa.buildBranchPath(detail.messages, {}).map((n) => n.uiMessage),
        );
      },
    );
    return () => {
      off = true;
      detailAbortRef.current?.abort();
      detailAbortRef.current = null;
    };
  }, [
    accessRevoked,
    sessionId,
    hydrateSession,
    isAccessBlocked,
    lockedKbId,
    requestedKbId,
    setMessages,
    patchUi,
    ui.retryDetail,
  ]);

  const branchNodes = useMemo(
    () => qa.buildBranchPath(serverMsgs, branches),
    [serverMsgs, branches],
  );
  const branchByMsgId = useMemo(
    () => new Map(branchNodes.map((n) => [n.message.id, n])),
    [branchNodes],
  );
  const lastAssistant =
    messages.findLast((m) => m.role === "assistant") ?? null;
  const inspectedMsg =
    (ui.inspectedMsgId
      ? messages.find((m) => m.id === ui.inspectedMsgId)
      : null) ?? lastAssistant;
  const inspectedCites = inspectedMsg ? qa.extractCitations(inspectedMsg) : [];
  const inspectedHits = inspectedMsg ? qa.extractAllToolHits(inspectedMsg) : [];
  const inspectedMeta = inspectedMsg ? qa.extractMeta(inspectedMsg) : null;
  const latestCiteCount = lastAssistant
    ? qa.extractCitations(lastAssistant).length
    : 0;

  const newSession = () => {
    if (isBusy) return;
    setSessionId(null);
    setChatKey(`draft-${Date.now()}`);
    setServerMsgs([]);
    setBranches({});
    setMessages([]);
    setDraft("");
    if (isScopeControlled) setScope({ all: true, ids: [] });
    setPathHints([]);
    patchUi({ inspectedMsgId: null, inspectedIdx: 0 });
    syncRoute(singleKbId ?? undefined, undefined, false);
  };

  keyFnRef.current = (e) => {
    if (isAccessBlocked()) return;
    const t = e.target as HTMLElement | null;
    const editable =
      /^(INPUT|TEXTAREA)$/.test(t?.tagName ?? "") ||
      Boolean(t?.isContentEditable);
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "o") {
      e.preventDefault();
      newSession();
    } else if ((e.metaKey || e.ctrlKey) && e.key === "/") {
      e.preventDefault();
      textareaRef.current?.focus();
    } else if (e.key === "Escape") {
      if (e.isComposing || e.defaultPrevented) return;
      if (ui.mention) {
        e.preventDefault();
        patchUi({ mention: false });
      } else if (isBusy) {
        e.preventDefault();
        void stop();
      } else if (ui.inspector) {
        e.preventDefault();
        patchUi({ inspector: false });
      }
    } else if (
      !editable &&
      ui.inspector &&
      inspectedCites.length > 1 &&
      (e.key === "[" || e.key === "]")
    ) {
      e.preventDefault();
      const len = inspectedCites.length;
      patchUi({
        inspectedIdx: (ui.inspectedIdx + (e.key === "]" ? 1 : len - 1)) % len,
      });
    }
  };

  const sendText = (
    raw: string,
    parentId?: string | null,
    branchFromParent = false,
  ) => {
    const text = raw.trim();
    if (isAccessBlocked() || !text || isBusy) return;
    if (!branchFromParent && !kbs.length) {
      onNotify(
        "当前工作区暂无知识库，请先前往知识库列表创建知识库或导入文档",
        "error",
      );
      return;
    }
    const nextParentId = branchFromParent
      ? (parentId ?? null)
      : (branchNodes.at(-1)?.message.id ?? undefined);
    const sendBody: Record<string, unknown> = {
      workspaceId: wsId,
      ...(sessionId ? { sessionId } : {}),
      ...(nextParentId !== undefined ? { parentMessageId: nextParentId } : {}),
      kbIds: effectiveKbIds,
      kbId: effectiveKbIds.length === 1 ? effectiveKbIds[0] : undefined,
      pathHints: combinedHints.length > 0 ? combinedHints : undefined,
      ...(activeProfile === "code"
        ? { includeMermaid: strat.mermaid }
        : activeProfile === "docs"
          ? { strictCitation: strat.strict, verifiedOnly: strat.verified }
          : { compareMode: strat.compare }),
    };
    if (branchFromParent) {
      const prefix: qa.OkfChatUIMessage[] = [];
      if (parentId)
        for (const n of branchNodes) {
          prefix.push(n.uiMessage);
          if (n.message.id === parentId) break;
        }
      setMessages(prefix);
      pendingParentRef.current = parentId ?? null;
    } else {
      pendingParentRef.current = nextParentId;
      setDraft("");
      if (isScopeControlled) setScope({ all: true, ids: [] });
      if (isHintsControlled) setPathHints([]);
      patchUi({ mention: false });
    }
    void sendMessage({ text }, { body: sendBody });
  };

  const regenerateAt = (idx: number) => {
    if (isBusy) return;
    const u = messages.slice(0, idx).findLast((m) => m.role === "user");
    const text = u?.parts
      .filter((pt) => pt.type === "text")
      .map((pt) => pt.text)
      .join("")
      .trim();
    if (u && text)
      sendText(
        text,
        branchByMsgId.get(u.id)?.message.parentMessageId ?? null,
        true,
      );
  };

  const toggleKb = (kbId: string, checked: boolean) => {
    const base = scope.all ? [] : scope.ids;
    const next = checked
      ? base.includes(kbId)
        ? base
        : [...base, kbId]
      : base.filter((id) => id !== kbId);
    const empty = !next.length;
    syncRoute(
      empty || next.length !== 1 ? undefined : next[0],
      sessionId ?? undefined,
      true,
    );
    setScope({ all: empty, ids: next });
  };

  const addPathHint = () => {
    const t = strat.draft.trim();
    if (t) {
      setPathHints((prev) => (prev.includes(t) ? prev : [...prev, t]));
      patchStrat({ draft: "" });
    }
  };

  const appendMention = (token: string) => {
    setDraft(
      (prev) => `${prev.endsWith("@") ? prev.slice(0, -1) : prev}${token} `,
    );
    textareaRef.current?.focus();
  };

  const selectBranch = (key: string, nextIdx: number) => {
    if (isBusy) return;
    const next = { ...branches, [key]: nextIdx };
    setBranches(next);
    setMessages(qa.buildBranchPath(serverMsgs, next).map((n) => n.uiMessage));
  };

  const inspectCite = (
    msgId: string,
    cites: T.KbCitation[],
    target: T.KbCitation,
  ) => {
    const idx = cites.findIndex(
      (c) => c.ref === target.ref && c.kbId === target.kbId,
    );
    patchUi({
      inspectedMsgId: msgId,
      inspectedIdx: idx >= 0 ? idx : 0,
      inspector: true,
    });
  };

  const updateSess = (
    s: T.ChatSession,
    data: T.UpdateChatSessionInput,
    okMsg: string,
    errMsg: string,
  ) =>
    runVoid(async () => {
      patchSession(s.id, await api.updateChatSession(config, s.id, data));
      onNotify(okMsg, "success");
    }, errMsg);

  const onExportMd = () => {
    if (!messages.length) return;
    const title = activeSession?.title ?? "知识问答";
    const url = URL.createObjectURL(
      new Blob([qa.formatConversationMarkdown(title, messages)], {
        type: "text/markdown;charset=utf-8",
      }),
    );
    Object.assign(document.createElement("a"), {
      href: url,
      download: `${title.slice(0, 40) || "okf-qa"}.md`,
    }).click();
    URL.revokeObjectURL(url);
    onNotify("已导出 Markdown 对话文件", "success");
  };

  const onImportLegacy = async () => {
    const legacy = qa.detectLegacyLocalSessions(wsId);
    if (!legacy.length) return;
    patchUi({ importing: true });
    await runAction(async () => {
      const payload = qa.buildLegacyImportPayload(legacy);
      if (payload.sessions.length > 0) {
        const res = await api.importChatSessions(config, wsId, payload);
        await loadSessions();
        onNotify(
          `已成功导入 ${res.importedCount} 条历史会话至服务端`,
          "success",
        );
      }
      qa.clearLegacyLocalSessions(wsId);
      setLegacyCount(0);
    }, "导入本地历史会话失败");
    patchUi({ importing: false });
  };

  const onCreateShare = () =>
    sessionId
      ? runAction(async () => {
          const res = await api.createChatShare(config, sessionId, {});
          patchSession(sessionId, {
            hasShareLink: true,
            shareToken: res.shareToken,
            shareExpiresAt: res.shareExpiresAt,
          });
          onNotify("已生成只读分享链接并复制到剪贴板", "success");
          return res.shareToken;
        }, "生成分享链接失败")
      : Promise.resolve(null);

  const onRevokeShare = () =>
    runVoid(async () => {
      if (!sessionId) return;
      await api.revokeChatShare(config, sessionId);
      patchSession(sessionId, {
        hasShareLink: false,
        shareToken: null,
        shareExpiresAt: null,
      });
      onNotify("已吊销只读分享链接", "info");
    }, "吊销分享链接失败");

  const onToggleSidebar = () => {
    if (sidebarController.isCollapsed("qa-sessions")) {
      sidebarController.expand("qa-sessions");
    } else {
      sidebarController.collapse("qa-sessions");
    }
    syncSidebarCollapsed();
  };

  const {
    Icon: ScopeIcon,
    tone: scopeTone,
    title: stratTitle,
  } = PROFILE_META[activeProfile];
  const scopeLabel =
    effectiveAll || !effectiveIds.length
      ? "全部知识库"
      : selectedKbs.length === 1
        ? (selectedKbs[0]?.name ?? "单库")
        : `已选 ${selectedKbs.length} 个库`;
  const stratDefs = STRAT_DEFS.filter((d) => d[0] === activeProfile);
  const chips = [
    ...(compact && !lockedKbId && !effectiveAll
      ? selectedKbs.map((kb) => ({
          key: `kb:${kb.id}`,
          label: `@${kb.name}`,
          aria: `移除知识库范围 ${kb.name}`,
          cls: S.chipB,
          xCls: S.xB,
          onRemove: () => toggleKb(kb.id, false),
        }))
      : []),
    ...stratDefs
      .filter((d) => strat[d[1]])
      .map((d) => ({
        key: d[1] as string,
        label: d[4] as string,
        aria: d[5] as string,
        cls: d[7] ? S.chipG : S.chipB,
        xCls: d[7] ? S.xG : S.xB,
        onRemove: () => patchStrat({ [d[1]]: false }),
      })),
    ...pathHints.map((h) => ({
      key: `h:${h}`,
      label: h,
      aria: `移除路径提示 ${h}`,
      cls: S.chipM,
      xCls: S.xB,
      onRemove: () => setPathHints((prev) => prev.filter((x) => x !== h)),
    })),
  ];

  const scopePop = lockedKbId ? (
    <span className="inline-flex h-7 items-center gap-1.5 rounded-[8px] border border-border-subtle bg-surface-subtle/80 px-2.5 text-[12px] font-medium text-foreground">
      <ScopeIcon size={12} className={scopeTone} aria-hidden />
      <span className="max-w-[160px] truncate">{scopeLabel}</span>
    </span>
  ) : (
    <Pop.Popover>
      <Pop.PopoverTrigger
        render={
          <PI.PromptInputButton
            aria-label="选择检索知识库范围"
            className="h-7 gap-1.5 rounded-[8px] border border-border-subtle bg-surface-subtle/80 px-2.5 text-[12px] font-medium text-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:border-border [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
          >
            <ScopeIcon size={12} className={scopeTone} aria-hidden />
            <span className="max-w-[150px] truncate">{scopeLabel}</span>
            <ChevronDown
              size={11}
              className="text-muted-foreground"
              aria-hidden
            />
          </PI.PromptInputButton>
        }
      />
      <Pop.PopoverContent align="start" side="top" className="w-[300px] p-3">
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <Pop.PopoverTitle>检索知识库范围</Pop.PopoverTitle>
            <span className="font-mono text-[12px] tabular-nums text-muted-foreground">
              {selectedKbs.length}/{kbs.length}
            </span>
          </div>
          <Pop.PopoverDescription>
            选择回答时可以引用的知识库。
          </Pop.PopoverDescription>
          {!kbs.length ? (
            <p className="m-0 py-2 text-[12px] text-muted-foreground">
              当前工作区暂无知识库。
            </p>
          ) : (
            <div className="flex max-h-[240px] flex-col gap-1 overflow-y-auto pt-1">
              <label className={cn(S.kbRow, "font-medium text-foreground")}>
                <Checkbox
                  checked={scope.all || !scope.ids.length}
                  onCheckedChange={(c) => {
                    if (c) {
                      setScope({ all: true, ids: [] });
                      syncRoute(undefined, sessionId ?? undefined, true);
                    } else if (kbs[0]) toggleKb(kbs[0].id, true);
                  }}
                />
                <span>全部知识库 ({kbs.length})</span>
              </label>
              {kbs.map((kb) => (
                <label key={kb.id} className={S.kbRow}>
                  <Checkbox
                    checked={!scope.all && scope.ids.includes(kb.id)}
                    onCheckedChange={(n) => toggleKb(kb.id, Boolean(n))}
                  />
                  <span className="min-w-0 flex-1 truncate">{kb.name}</span>
                  <span className="shrink-0 font-mono text-[12px] tabular-nums text-muted-foreground">
                    {kb.pageCount ?? 0} 篇
                  </span>
                </label>
              ))}
            </div>
          )}
        </div>
      </Pop.PopoverContent>
    </Pop.Popover>
  );

  const stratPop = (
    <Pop.Popover>
      <Pop.PopoverTrigger
        render={
          <PI.PromptInputButton
            tooltip="问答策略与检索选项"
            aria-label="问答策略与检索选项"
            className={cn(
              S.tBtn,
              chips.length > 0 &&
                "bg-accent text-accent-foreground shadow-[inset_0_0_0_1px_var(--accent-border)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent",
            )}
          >
            <SlidersHorizontal size={13.5} aria-hidden />
          </PI.PromptInputButton>
        }
      />
      <Pop.PopoverContent align="start" side="top" className="w-[310px] p-3.5">
        <div className="flex flex-col gap-3">
          <div>
            <Pop.PopoverTitle>{stratTitle}</Pop.PopoverTitle>
            <Pop.PopoverDescription>
              选择需要的引用和输出格式。
            </Pop.PopoverDescription>
          </div>
          <div className="flex flex-col gap-2">
            {stratDefs.map(([, k, label, aria, , , Icon, green]) => (
              <label
                key={k}
                className="flex cursor-pointer items-center justify-between gap-3 rounded-[6px] px-1.5 py-1 text-[13px] text-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-subtle"
              >
                {Icon ? (
                  <span className="inline-flex items-center gap-2">
                    <Icon
                      size={13.5}
                      className={
                        green && strat[k] ? "text-ok" : "text-muted-foreground"
                      }
                      aria-hidden
                    />
                    <span>{label}</span>
                  </span>
                ) : (
                  <span>{label}</span>
                )}
                <Switch
                  size="sm"
                  checked={strat[k]}
                  onCheckedChange={(v) => patchStrat({ [k]: v })}
                  aria-label={aria}
                />
              </label>
            ))}
          </div>
          {activeProfile === "code" && (
            <div className="flex flex-col gap-2 border-t border-border-subtle pt-2.5">
              <div className="flex items-center gap-1.5 text-[12px] font-medium text-text-secondary">
                <FolderCode
                  size={12.5}
                  className="text-muted-foreground"
                  aria-hidden
                />
                <span>优先检索源码路径</span>
              </div>
              <div className="flex items-center gap-1.5">
                <Input
                  aria-label="新增路径提示"
                  value={strat.draft}
                  onValueChange={(draft) => patchStrat({ draft })}
                  placeholder="如 packages/agent-runtime"
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addPathHint();
                    }
                  }}
                />
                <Button size="sm" variant="outline" onClick={addPathHint}>
                  <Plus size={13} aria-hidden />
                  添加
                </Button>
              </div>
            </div>
          )}
        </div>
      </Pop.PopoverContent>
    </Pop.Popover>
  );

  const composerNode = (
    <div
      className={cn(
        "relative z-10 w-full shrink-0 bg-surface",
        messages.length > 0 &&
          (compact ? "border-t border-border-subtle/70 py-3" : "py-4"),
      )}
    >
      <div
        className={cn(
          "mx-auto w-full",
          compact ? "px-3.5" : "max-w-[740px] px-6",
        )}
      >
        <div className="relative">
          <KbMentionCommand
            open={ui.mention}
            kbs={lockedKbId ? selectedKbs : kbs}
            pages={kbPages}
            onClose={() => patchUi({ mention: false })}
            onSelectKb={(kb) => {
              if (!lockedKbId)
                setScope((s) => ({
                  all: false,
                  ids: s.ids.includes(kb.id) ? s.ids : [...s.ids, kb.id],
                }));
              appendMention(`@${kb.name}`);
            }}
            onSelectPage={(pg) => {
              setPathHints((prev) =>
                prev.includes(pg.path) ? prev : [...prev, pg.path],
              );
              appendMention(`「${pg.title}」`);
            }}
          />
          <PI.PromptInput
            onSubmit={(m) => sendText(m.text)}
            className={S.input}
          >
            <PI.PromptInputTextarea
              ref={textareaRef}
              value={draft}
              disabled={isBusy}
              className={cn(
                "text-foreground placeholder:text-[var(--text-placeholder)]",
                compact
                  ? "min-h-[42px] max-h-[140px] px-3 pt-2.5 pb-1.5 text-[13px] leading-relaxed"
                  : "min-h-[48px] max-h-[180px] px-4 pt-3.5 pb-2 text-[15px] leading-relaxed",
              )}
              aria-label="输入问题"
              onChange={(e) => {
                const v = e.target.value;
                setDraft(v);
                if (v.endsWith("@") && !ui.mention) {
                  patchUi({ mention: true });
                }
              }}
              placeholder={
                contextHint
                  ? lockedKbId
                    ? "输入问题…"
                    : "输入问题，或 @ 指定知识库…"
                  : singleKb
                    ? `向「${singleKb.name}」提问，用 @ 指定文档`
                    : "输入问题，或用 @ 指定知识库"
              }
            />
            <PI.PromptInputFooter className="border-0 bg-transparent px-3 pt-1 pb-2.5">
              <PI.PromptInputTools className="flex-wrap items-center gap-1.5">
                {!compact && scopePop}
                <PI.PromptInputButton
                  tooltip={{ content: "提及知识库或文档页面", shortcut: "@" }}
                  aria-label="提及知识库或文档页面"
                  onClick={() => patchUi({ mention: !ui.mention })}
                  className={cn(
                    S.tBtn,
                    ui.mention &&
                      "bg-accent text-accent-foreground shadow-[inset_0_0_0_1px_var(--accent-border)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent",
                  )}
                >
                  <AtSign size={14} aria-hidden />
                </PI.PromptInputButton>
                {stratPop}
                {chips.map((c) => (
                  <span key={c.key} className={c.cls}>
                    <span
                      className={
                        c.cls === S.chipM ? "max-w-[120px] truncate" : undefined
                      }
                    >
                      {c.label}
                    </span>
                    <button
                      type="button"
                      aria-label={c.aria}
                      className={c.xCls}
                      onClick={c.onRemove}
                    >
                      <X size={11} aria-hidden />
                    </button>
                  </span>
                ))}
              </PI.PromptInputTools>
              <PI.PromptInputSubmit
                status={status}
                disabled={!isBusy && !draft.trim()}
                onStop={() => void stop()}
                className={cn(
                  "size-8 rounded-full transition-[transform,scale,background-color,color,opacity,box-shadow] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.97] motion-reduce:active:scale-100",
                  isBusy || draft.trim()
                    ? "bg-[var(--primary)] text-primary-foreground shadow-[0_1px_2px_rgba(15,39,92,0.18),inset_0_1px_0_rgba(255,255,255,0.14)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-[var(--primary-hover)] active:bg-[var(--primary-active)]"
                    : "bg-surface-muted text-muted-foreground disabled:opacity-100 disabled:active:scale-100",
                )}
              >
                {isBusy ? (
                  <Square size={11} className="fill-current" aria-hidden />
                ) : (
                  <ArrowUp size={15} aria-hidden />
                )}
              </PI.PromptInputSubmit>
            </PI.PromptInputFooter>
          </PI.PromptInput>
        </div>
      </div>
    </div>
  );

  const sidebarNode = (
    <QaSessionSidebar
      sessions={sessions}
      loading={ui.loading}
      failed={ui.listFailed}
      onLoadNext={
        ui.nextPage ? () => void loadSessions(ui.nextPage) : undefined
      }
      activeSessionId={sessionId}
      searchQuery={ui.search}
      kbs={kbs}
      legacySessionCount={legacyCount}
      importingLegacy={ui.importing}
      busy={isBusy}
      onSearchChange={(search) => patchUi({ search })}
      onSelectSession={(s) => {
        if (isBusy) return;
        setSessionId(s.id);
        setChatKey(s.id);
        patchUi({ inspectedMsgId: null, inspectedIdx: 0 });
        syncRoute(s.kbIds.length === 1 ? s.kbIds[0] : undefined, s.id, false);
      }}
      onNewSession={newSession}
      onTogglePin={(s) =>
        updateSess(
          s,
          { pinned: !s.pinned },
          !s.pinned ? "已置顶该会话" : "已取消置顶",
          "更新置顶状态失败",
        )
      }
      onRenameSession={(s, title) =>
        updateSess(s, { title }, "已重命名会话", "重命名失败")
      }
      onDeleteSession={(s) =>
        runVoid(async () => {
          await api.deleteChatSession(config, s.id);
          setSessions((prev) => prev.filter((x) => x.id !== s.id));
          if (sessionId === s.id) newSession();
          onNotify("已删除会话", "info");
        }, "删除会话失败")
      }
      onImportLegacy={onImportLegacy}
    />
  );

  const inspectorNode = (
    <OkfEvidenceInspector
      config={config}
      citations={inspectedCites}
      activeIndex={ui.inspectedIdx}
      profile={activeProfile}
      toolHits={inspectedHits}
      meta={inspectedMeta}
      fallbackKbId={singleKbId ?? effectiveKbIds[0]}
      onSelectIndex={(inspectedIdx) => patchUi({ inspectedIdx })}
      onClose={() => patchUi({ inspector: false })}
      onOpenInWiki={p.onJumpToCitation}
    />
  );

  const centerNode = (
    <section className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-surface">
      {ui.detailPending ? (
        <PageLoading label="正在加载会话" />
      ) : ui.detailError ? (
        <PageState
          title="无法打开会话"
          description={ui.detailError}
          retry={() => patchUi({ retryDetail: ui.retryDetail + 1 })}
        >
          <Button size="sm" variant="outline" onClick={newSession}>
            新建会话
          </Button>
        </PageState>
      ) : !messages.length ? (
        compact ? (
          <div className="flex min-h-0 flex-1 flex-col justify-between">
            <div className="flex flex-1 flex-col items-start justify-end gap-3 overflow-y-auto px-4 pb-4">
              {!contextHint && (
                <div className="text-[13px] leading-relaxed text-muted-foreground">
                  {singleKb
                    ? `围绕「${singleKb.name}」提问，回答附原文引用。`
                    : "在全部知识库中检索并附原文引用。"}
                </div>
              )}
              <div className="flex w-full flex-col gap-1.5">
                {(contextHint
                  ? [
                      [
                        "总结核心要点与注意事项",
                        `总结「${contextHint.title}」的核心要点与注意事项`,
                      ],
                      [
                        "梳理依赖的上游配置与接口",
                        `「${contextHint.title}」依赖了哪些上游配置或接口？`,
                      ],
                    ]
                  : (
                      kbProfile?.starterQuestions?.slice(0, 3) ?? [
                        "这个知识库的核心架构和关键流程是什么？",
                        "有哪些需要特别注意的规则或异常补偿机制？",
                      ]
                    ).map((q) => [q, q])
                ).map(([label, prompt]) => (
                  <button
                    key={label}
                    type="button"
                    onClick={() => sendText(prompt)}
                    className="w-full cursor-pointer rounded-[8px] bg-surface-subtle/80 px-3 py-2 text-left text-[13px] leading-snug text-text-secondary transition-[background-color,color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent/70 [@media(hover:hover)_and_(pointer:fine)]:hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring"
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="border-t border-border-subtle pt-2.5 pb-3">
              {composerNode}
            </div>
          </div>
        ) : (
          <KbAdaptiveEmptyHero
            workspaceId={p.workspaceId}
            kbs={selectedKbs}
            singleKb={singleKb}
            profile={kbProfile}
            faqs={kbFaqs}
            onClearScope={
              !lockedKbId && !effectiveAll
                ? () => {
                    setScope({ all: true, ids: [] });
                    syncRoute(undefined, undefined, true);
                  }
                : undefined
            }
            onSelectPrompt={(input) => {
              setDraft(input);
              textareaRef.current?.focus();
            }}
            onOpenPage={p.onJumpToCitation}
            onOpenKbSources={p.onJumpToKbSources}
            onOpenKbJobs={p.onJumpToKbJobs}
            onOpenLibrary={p.onOpenLibrary}
            onFocusKb={(id) => {
              setScope({ all: false, ids: [id] });
              syncRoute(id, undefined, true);
            }}
          >
            {composerNode}
          </KbAdaptiveEmptyHero>
        )
      ) : (
        <>
          {compact && (
            <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border-subtle px-3.5 text-[12px]">
              <Button
                variant="ghost"
                size="xs"
                className="h-6 px-1.5 text-[12px] text-muted-foreground"
                disabled={isBusy}
                onClick={newSession}
              >
                <Plus size={12} aria-hidden />
                新对话
              </Button>
              {latestCiteCount > 0 && (
                <Button
                  variant={ui.inspector ? "secondary" : "ghost"}
                  size="xs"
                  className="h-6 px-2 text-[12px] text-accent-foreground"
                  onClick={() => patchUi({ inspector: !ui.inspector })}
                >
                  引用依据 ({latestCiteCount})
                </Button>
              )}
            </div>
          )}
          <Conv.Conversation>
            <Conv.ConversationContent
              className={cn(
                "mx-auto w-full",
                compact
                  ? "gap-5 px-3.5 pt-4 pb-6"
                  : "max-w-[740px] gap-8 px-6 pt-6 pb-12",
              )}
            >
              {messages.map((msg, i) => {
                const b = branchByMsgId.get(msg.id);
                const activeRef =
                  ui.inspector && inspectedMsg?.id === msg.id
                    ? (inspectedCites[ui.inspectedIdx]?.ref ?? null)
                    : null;
                return (
                  <QaMessageItem
                    key={msg.id}
                    config={config}
                    message={msg}
                    serverMessage={b?.message}
                    profile={activeProfile}
                    isStreaming={
                      i === messages.length - 1 &&
                      msg.role === "assistant" &&
                      isBusy
                    }
                    isLatestAssistant={msg.id === lastAssistant?.id}
                    isBusy={isBusy}
                    canGovern={p.canShare}
                    branchInfo={
                      b && {
                        branchKey: b.branchKey,
                        siblings: b.siblings,
                        currentIndex: b.currentIndex,
                      }
                    }
                    inspectedMessageId={ui.inspector ? ui.inspectedMsgId : null}
                    inspectedCitationRef={activeRef}
                    onSelectBranch={selectBranch}
                    onInspectCitation={inspectCite}
                    onRegenerate={
                      msg.role === "assistant"
                        ? () => regenerateAt(i)
                        : undefined
                    }
                    onEditAndBranch={
                      msg.role === "user"
                        ? (pid, txt) => sendText(txt, pid, true)
                        : undefined
                    }
                    onFeedbackSaved={(id, fb) =>
                      setServerMsgs((prev) =>
                        prev.map((m) =>
                          m.id === id ? { ...m, feedback: fb } : m,
                        ),
                      )
                    }
                    onOpenKbJobs={(kbId: string, fid?: string) =>
                      p.onJumpToKbJobs?.(kbId, fid)
                    }
                    onOpenWikiPage={p.onJumpToCitation}
                    onNotify={onNotify}
                  />
                );
              })}
              {error && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-err-border bg-err-bg px-4 py-3 text-[13px] text-err">
                  <span className="min-w-0 flex-1">
                    {error.message || "对话请求失败，请检查服务连接或重试。"}
                  </span>
                  <Button
                    variant="outline"
                    size="xs"
                    className="border-err-border bg-surface text-err [@media(hover:hover)_and_(pointer:fine)]:hover:bg-err-bg"
                    onClick={() =>
                      messages.length > 0 && regenerateAt(messages.length - 1)
                    }
                  >
                    <RotateCcw size={12} aria-hidden />
                    重试本轮
                  </Button>
                </div>
              )}
            </Conv.ConversationContent>
            <Conv.ConversationScrollButton className="apple-glass bottom-3 size-8 border-border-subtle text-text-secondary shadow-[var(--shadow-popover)] [@media(hover:hover)_and_(pointer:fine)]:hover:border-border-strong [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground" />
          </Conv.Conversation>
          {composerNode}
        </>
      )}
    </section>
  );

  const inspectedRef = inspectedCites[ui.inspectedIdx]?.ref ?? null;
  const inspectorCtx = useMemo(
    () => ({
      messageId: ui.inspector ? (inspectedMsg?.id ?? null) : null,
      citationRef: ui.inspector ? inspectedRef : null,
    }),
    [ui.inspector, inspectedMsg?.id, inspectedRef],
  );

  const retryLockedKbAccess = useCallback(() => {
    setSessionAccessDenied(false);
    lastMetaDeniedSigRef.current = "";
    onRetryKbAccess?.();
    if (lockedKbId) {
      void recoverKbCache(queryClient, config, lockedKbId);
    } else if (singleKbId) {
      void recoverKbCache(queryClient, config, singleKbId);
    }
  }, [onRetryKbAccess, lockedKbId, singleKbId, queryClient, config]);

  if (accessRevoked) {
    const deniedState = (
      <PageState
        title="没有访问权限"
        description="当前账号没有查看此知识库问答内容的权限，请联系工作区管理员或重试。"
        retry={
          canReadKb && (onRetryKbAccess || !p.kbAccessDenied)
            ? retryLockedKbAccess
            : undefined
        }
      />
    );
    if (compact) {
      return (
        <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-surface">
          {deniedState}
        </div>
      );
    }
    return (
      <PageShell>
        <PageHeader title="知识问答" meta={singleKb?.name} />
        {deniedState}
      </PageShell>
    );
  }

  if (compact) {
    return (
      <QaCitationInspectorContext.Provider value={inspectorCtx}>
        <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-surface">
          {centerNode}
          <Sheet
            open={ui.inspector}
            onOpenChange={(inspector) => patchUi({ inspector })}
          >
            <SheetContent
              side="right"
              showCloseButton={false}
              className="w-[400px] p-0"
            >
              <SheetTitle className="sr-only">证据与溯源检查器</SheetTitle>
              {inspectorNode}
            </SheetContent>
          </Sheet>
        </div>
      </QaCitationInspectorContext.Provider>
    );
  }

  return (
    <QaCitationInspectorContext.Provider value={inspectorCtx}>
      <PageShell>
        <KbAdaptiveHeaderBar
          workspaceId={wsId}
          lockedKbId={lockedKbId}
          activeSession={activeSession}
          hasMessages={messages.length > 0}
          isBusy={isBusy}
          canShare={p.canShare}
          sidebarCollapsed={ui.collapsed}
          inspectorOpen={ui.inspector}
          citationCount={latestCiteCount}
          onNewSession={newSession}
          onExportMarkdown={onExportMd}
          onCreateShare={onCreateShare}
          onRevokeShare={onRevokeShare}
          onToggleSidebar={onToggleSidebar}
          onToggleInspector={() => patchUi({ inspector: !ui.inspector })}
          onExpandToCrossKb={p.onExpandToCrossKb}
          onNotify={onNotify}
        />
        <div className="flex min-h-0 flex-1 overflow-hidden bg-surface">
          <R.ResizablePanelGroup
            orientation="horizontal"
            autoSaveId={QA_LAYOUT_ID}
            controller={sidebarController}
            onLayoutChange={(nextLayout) => {
              if (nextLayout.length === 0) return;
              const collapsed = (nextLayout[0] ?? 0) <= 0.5;
              setUi((s) =>
                s.collapsed === collapsed ? s : { ...s, collapsed },
              );
            }}
            className="min-w-0 flex-1"
          >
            <R.ResizablePanel
              id="qa-sessions"
              defaultSize="248px"
              minSize="210px"
              maxSize="320px"
              collapsible
              collapsedSize="0px"
            >
              {sidebarNode}
            </R.ResizablePanel>
            <R.ResizableHandle
              aria-label="调整会话列表宽度"
              className={cn(
                "-ml-px",
                ui.collapsed && "ml-0 w-0 bg-transparent",
              )}
            />
            <R.ResizablePanel id="qa-main" minSize="400px">
              {centerNode}
            </R.ResizablePanel>
          </R.ResizablePanelGroup>
          {viewport === "desktop" && ui.inspector && (
            <aside className="flex h-full w-[400px] shrink-0 flex-col border-l border-border-subtle/70 bg-surface-subtle/50">
              {inspectorNode}
            </aside>
          )}
          {viewport !== "desktop" && (
            <Sheet
              open={ui.inspector}
              onOpenChange={(inspector) => patchUi({ inspector })}
            >
              <SheetContent
                side="right"
                showCloseButton={false}
                className="w-[400px] p-0"
              >
                <SheetTitle className="sr-only">证据与溯源检查器</SheetTitle>
                {inspectorNode}
              </SheetContent>
            </Sheet>
          )}
        </div>
      </PageShell>
    </QaCitationInspectorContext.Provider>
  );
}
