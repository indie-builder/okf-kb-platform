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
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

type InnerProps = Omit<
  CrossKbChatViewProps,
  "workspace" | "shareToken" | "onExitSharedView"
> & { wsId: string; workspaceId?: string; canShare: boolean };
type ViewportMode = "desktop" | "tablet" | "mobile";

const S = {
  input:
    "[&_[data-slot=input-group]]:rounded-[10px] [&_[data-slot=input-group]]:border-[var(--border-control)] [&_[data-slot=input-group]]:bg-surface [&_[data-slot=input-group]]:shadow-[0_2px_8px_-2px_rgba(20,21,23,0.06)] [&_[data-slot=input-group]]:transition-[border-color,box-shadow] [&_[data-slot=input-group]]:duration-150 [&_[data-slot=input-group]:hover]:border-[var(--border-hover)] [&_[data-slot=input-group]:focus-within]:border-primary [&_[data-slot=input-group]:focus-within]:ring-0 [&_[data-slot=input-group]:focus-within]:shadow-[0_0_0_1px_var(--ring)] [&_[data-slot=input-group]:has([data-input-group-control]:focus)]:border-primary [&_[data-slot=input-group]:has([data-input-group-control]:focus)]:ring-0 [&_[data-slot=input-group]:has([data-input-group-control]:focus)]:shadow-[0_0_0_1px_var(--ring)]",
  kbRow:
    "flex cursor-pointer items-center gap-2 rounded-[6px] px-2 py-1.5 text-[13px] text-text-secondary hover:bg-surface-subtle hover:text-foreground",
  tBtn: "size-7 rounded-[7px] text-muted-foreground hover:bg-surface-hover hover:text-foreground",
  chipB:
    "inline-flex h-6 items-center gap-1 rounded-full border border-accent-border bg-accent px-2 text-xs font-medium text-accent-foreground",
  chipM:
    "inline-flex h-6 items-center gap-1 rounded-full border border-accent-border bg-accent px-2 font-mono text-xs font-medium text-accent-foreground",
  chipG:
    "inline-flex h-6 items-center gap-1 rounded-full border border-ok-border bg-ok-bg px-2 text-xs font-medium text-ok",
  xB: "cursor-pointer text-accent-foreground hover:opacity-80",
  xG: "cursor-pointer text-ok hover:opacity-80",
};
const PROFILE_META = {
  code: {
    Icon: Code2,
    tone: "text-accent-foreground",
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
  typeof window === "undefined" || window.innerWidth >= 1280
    ? "desktop"
    : window.innerWidth >= 960
      ? "tablet"
      : "mobile";

const isAccessDeniedError = (error: unknown) =>
  error instanceof api.ApiClientError &&
  (error.status === 401 || error.status === 403);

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
    seedPrompt,
    onSeedPromptConsumed,
    contextHint,
    onSyncChatRoute,
    onNotify,
  } = p;
  const [viewport, setViewport] = useState(getViewport);
  const [sessions, setSessions] = useState<T.ChatSession[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(
    requestedSessionId ?? null,
  );
  const [chatKey, setChatKey] = useState(
    () => requestedSessionId ?? `draft-${Date.now()}`,
  );
  const [serverMsgs, setServerMsgs] = useState<T.ChatMessage[]>([]);
  const [branches, setBranches] = useState<Record<string, number>>({});
  const [scope, setScope] = useState({
    all: lockedKbId ? false : !requestedKbId,
    ids: lockedKbId ? [lockedKbId] : requestedKbId ? [requestedKbId] : [],
  });
  const [strat, setStrat] = useState({
    hints: [] as string[],
    draft: "",
    mermaid: false,
    strict: false,
    verified: false,
    compare: false,
  });
  const [ui, setUi] = useState({
    search: "",
    debounced: "",
    input: "",
    mention: false,
    sheet: false,
    collapsed: false,
    inspector: false,
    inspectedMsgId: null as string | null,
    inspectedIdx: 0,
    importing: false,
    loading: false,
    listFailed: false,
    nextPage: 0,
    detailPending: !!requestedSessionId,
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

  useEffect(() => {
    return () => {
      listAbortRef.current?.abort();
      listAbortRef.current = null;
      detailAbortRef.current?.abort();
      detailAbortRef.current = null;
    };
  }, []);

  const syncSidebarCollapsed = useCallback(() => {
    const collapsed = sidebarController.isCollapsed("qa-sessions");
    setUi((s) => (s.collapsed === collapsed ? s : { ...s, collapsed }));
  }, [sidebarController]);

  useEffect(() => {
    if (viewport !== "mobile") syncSidebarCollapsed();
  }, [viewport, syncSidebarCollapsed]);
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
  const kbMetaEnabled = Boolean(singleKbId) && !shellLockedKbDenied;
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

  useEffect(() => {
    if (lockedKbDenied) return;
    if (lockedKbId) setScope({ all: false, ids: [lockedKbId] });
    else if (requestedKbId && requestedKbId !== lastRouteKbRef.current) {
      setScope({ all: false, ids: [requestedKbId] });
    }
    lastRouteKbRef.current = requestedKbId;
    if ((requestedSessionId ?? null) !== sessionId) {
      setSessionId(requestedSessionId ?? null);
      setChatKey(requestedSessionId ?? `draft-${Date.now()}`);
      setServerMsgs([]);
      setBranches({});
      patchUi({
        inspectedMsgId: null,
        inspectedIdx: 0,
        inspector: false,
        detailError: "",
      });
      if (!requestedSessionId && !requestedKbId && !lockedKbId)
        setScope({ all: true, ids: [] });
    }
  }, [
    lockedKbDenied,
    lockedKbId,
    requestedKbId,
    requestedSessionId,
    sessionId,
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
      if (lockedKbDeniedRef.current) {
        listRequest.current += 1;
        listAbortRef.current?.abort();
        listAbortRef.current = null;
        return;
      }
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
          { signal: controller.signal, skipLegacyCache: true },
        );
        if (
          request !== listRequest.current ||
          controller.signal.aborted ||
          lockedKbDeniedRef.current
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
          controller.signal.aborted ||
          isAbortError(e) ||
          lockedKbDeniedRef.current
        ) {
          return;
        }
        if (lockedKbId && isAccessDeniedError(e)) {
          setSessionAccessDenied(true);
          purgeKbCache(queryClient, config, lockedKbId);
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
      patchUi,
      queryClient,
      onKbAccessDenied,
    ],
  );

  useEffect(() => {
    if (lockedKbDenied) return;
    void loadSessions();
  }, [loadSessions, lockedKbDenied]);
  useEffect(() => {
    setLegacyCount(qa.detectLegacyLocalSessions(wsId).length);
  }, [wsId]);

  const activeSession = sessions.find((s) => s.id === sessionId) ?? null;

  const combinedHints = useMemo(() => {
    const base = strat.hints;
    if (contextHint?.path && !base.includes(contextHint.path)) {
      return [contextHint.path, ...base];
    }
    return base;
  }, [strat.hints, contextHint?.path]);

  useEffect(() => {
    if (!seedPrompt) return;
    patchUi({ input: seedPrompt });
    onSeedPromptConsumed?.();
    window.requestAnimationFrame(() => textareaRef.current?.focus());
  }, [seedPrompt, patchUi, onSeedPromptConsumed]);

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
      if (lockedKbDeniedRef.current) {
        detailRequest.current += 1;
        detailAbortRef.current?.abort();
        detailAbortRef.current = null;
        return null;
      }
      detailAbortRef.current?.abort();
      const controller = new AbortController();
      detailAbortRef.current = controller;
      const request = ++detailRequest.current;
      try {
        const detail = await api.getChatSession(config, sid, {
          signal: controller.signal,
          skipLegacyCache: true,
        });
        if (
          request !== detailRequest.current ||
          controller.signal.aborted ||
          lockedKbDeniedRef.current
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
        if (syncScope) {
          const empty = detail.session.kbIds.length === 0;
          setScope({ all: empty, ids: empty ? [] : detail.session.kbIds });
        }
        return detail;
      } catch (e) {
        if (
          request !== detailRequest.current ||
          controller.signal.aborted ||
          isAbortError(e) ||
          lockedKbDeniedRef.current
        ) {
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
    [config, wsId, lockedKbId, patchUi, onNotify],
  );

  const { messages, status, error, sendMessage, stop, setMessages } =
    useChat<qa.OkfChatUIMessage>({
      id: chatKey,
      transport,
      onFinish: async ({ message }) => {
        pendingParentRef.current = undefined;
        if (lockedKbDeniedRef.current) return;
        const resolvedId =
          qa.extractSessionData(message)?.sessionId ?? sessionId;
        if (resolvedId) {
          if (resolvedId !== sessionId) {
            skipDetailRef.current = true;
            setSessionId(resolvedId);
            syncRoute(singleKbId ?? undefined, resolvedId, true);
          }
          const detail = await hydrateSession(resolvedId, false);
          if (detail && !lockedKbDeniedRef.current)
            setMessages(
              qa
                .buildBranchPath(detail.messages, branches)
                .map((n) => n.uiMessage),
            );
        }
        if (!lockedKbDeniedRef.current) void loadSessions();
      },
      onError: (err) => {
        pendingParentRef.current = undefined;
        if (lockedKbDeniedRef.current) return;
        onNotify(err.message || "智能问答请求失败", "error");
      },
    });

  const prevLockedKbDeniedRef = useRef(false);
  const chatActionsRef = useRef({ stop, setMessages });
  chatActionsRef.current = { stop, setMessages };

  useEffect(() => {
    const wasDenied = prevLockedKbDeniedRef.current;
    prevLockedKbDeniedRef.current = lockedKbDenied;
    if (!lockedKbDenied || wasDenied) return;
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
      sheet: false,
    });
  }, [lockedKbDenied, patchUi]);

  const isBusy = status === "submitted" || status === "streaming";

  useEffect(() => {
    if (lockedKbDenied || !isBusy || sessionId) return;
    const latest = messages.findLast((m) => m.role === "assistant");
    const sid = latest ? qa.extractSessionData(latest)?.sessionId : null;
    if (!sid) return;
    skipDetailRef.current = true;
    setSessionId(sid);
    syncRoute(singleKbId ?? undefined, sid, true);
  }, [lockedKbDenied, isBusy, sessionId, messages, syncRoute, singleKbId]);

  useEffect(() => {
    if (lockedKbDenied) {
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
    patchUi({ detailPending: true, detailError: "" });
    void hydrateSession(sessionId, !lockedKbId && !requestedKbId, true).then(
      (detail) => {
        if (off || !detail || lockedKbDeniedRef.current) return;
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
    lockedKbDenied,
    sessionId,
    hydrateSession,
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
    patchUi({ input: "", inspectedMsgId: null, inspectedIdx: 0, sheet: false });
    syncRoute(singleKbId ?? undefined, undefined, false);
  };

  keyFnRef.current = (e) => {
    if (lockedKbDeniedRef.current) return;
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
      if (ui.mention) patchUi({ mention: false });
      else if (isBusy) void stop();
      else if (ui.inspector) patchUi({ inspector: false });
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
    if (lockedKbDeniedRef.current || !text || isBusy) return;
    if (!branchFromParent && !kbs.length) {
      onNotify(
        "当前工作区暂无知识库，请先通过 CLI 或 MCP 自动同步接入",
        "error",
      );
      return;
    }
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
      pendingParentRef.current = branchNodes.at(-1)?.message.id ?? undefined;
      patchUi({ input: "", mention: false });
    }
    void sendMessage({ text });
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
    if (t)
      patchStrat({
        hints: strat.hints.includes(t) ? strat.hints : [...strat.hints, t],
        draft: "",
      });
  };

  const appendMention = (token: string) => {
    setUi((s) => ({
      ...s,
      input: `${s.input.endsWith("@") ? s.input.slice(0, -1) : s.input}${token} `,
    }));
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
    const title = activeSession?.title ?? "OKF-KB 智能问答";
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
      patchSession(sessionId, { shareToken: null, shareExpiresAt: null });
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
    ...(activeProfile === "code"
      ? strat.hints.map((h) => ({
          key: `h:${h}`,
          label: h,
          aria: `移除路径提权 ${h}`,
          cls: S.chipM,
          xCls: S.xB,
          onRemove: () =>
            patchStrat({ hints: strat.hints.filter((x) => x !== h) }),
        }))
      : []),
  ];

  const scopePop = lockedKbId ? (
    <span className="inline-flex h-7 items-center gap-1.5 rounded-[7px] border border-border bg-surface-subtle px-2.5 text-[12px] font-medium text-foreground">
      <ScopeIcon size={12} className={scopeTone} aria-hidden />
      <span className="max-w-[160px] truncate">{scopeLabel}</span>
    </span>
  ) : (
    <Pop.Popover>
      <Pop.PopoverTrigger
        render={
          <PI.PromptInputButton
            aria-label="选择检索知识库范围"
            className="h-7 gap-1.5 rounded-[7px] border border-border bg-surface-subtle px-2.5 text-[12px] font-medium text-foreground hover:border-border-strong hover:bg-surface-hover hover:text-foreground"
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
            <span className="font-mono text-xs tabular-nums text-muted-foreground">
              {selectedKbs.length}/{kbs.length}
            </span>
          </div>
          <Pop.PopoverDescription>
            选择回答时可以引用的知识库。
          </Pop.PopoverDescription>
          {!kbs.length ? (
            <p className="m-0 py-2 text-xs text-muted-foreground">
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
                  <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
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
                "bg-accent text-accent-foreground shadow-[inset_0_0_0_1px_var(--accent-border)] hover:bg-accent",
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
                className="flex cursor-pointer items-center justify-between gap-3 rounded-[6px] px-1.5 py-1 text-[13px] text-foreground hover:bg-surface-subtle"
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
              <div className="flex items-center gap-1.5 text-xs font-medium text-text-secondary">
                <FolderCode
                  size={12.5}
                  className="text-muted-foreground"
                  aria-hidden
                />
                <span>源码路径提权 (1.45x)</span>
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
          (compact ? "border-t border-border-subtle py-3" : "py-4"),
      )}
    >
      <div
        className={cn(
          "mx-auto w-full",
          compact ? "px-3.5" : "max-w-[740px] px-6 max-[860px]:px-4",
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
              if (!strat.hints.includes(pg.path))
                patchStrat({ hints: [...strat.hints, pg.path] });
              appendMention(`「${pg.title}」`);
            }}
          />
          <PI.PromptInput
            onSubmit={(m) => sendText(m.text)}
            className={S.input}
          >
            <PI.PromptInputTextarea
              ref={textareaRef}
              value={ui.input}
              disabled={isBusy}
              className={cn(
                "text-foreground placeholder:text-[var(--text-placeholder)]",
                compact
                  ? "min-h-[42px] max-h-[140px] px-3 pt-2.5 pb-1.5 text-[13.5px] leading-relaxed"
                  : "min-h-[48px] max-h-[180px] px-4 pt-3.5 pb-2 text-[14.5px] leading-relaxed",
              )}
              aria-label="输入问题"
              onChange={(e) => {
                const v = e.target.value;
                patchUi({
                  input: v,
                  ...(v.endsWith("@") && !ui.mention ? { mention: true } : {}),
                });
              }}
              placeholder={
                contextHint
                  ? `围绕「${contextHint.title}」提问…`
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
                      "bg-accent text-accent-foreground shadow-[inset_0_0_0_1px_var(--accent-border)] hover:bg-accent",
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
                disabled={!isBusy && !ui.input.trim()}
                onStop={() => void stop()}
                className={cn(
                  "size-8 rounded-full transition-colors duration-150",
                  isBusy
                    ? "bg-foreground text-surface hover:opacity-90"
                    : ui.input.trim()
                      ? "bg-primary text-primary-foreground hover:bg-[var(--primary-hover)]"
                      : "bg-surface-hover text-muted-foreground disabled:opacity-100",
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
        patchUi({ inspectedMsgId: null, inspectedIdx: 0, sheet: false });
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
              <div className="text-[13px] leading-relaxed text-muted-foreground">
                {contextHint
                  ? `已关联「${contextHint.title}」，回答将严格基于已编译文档并附带原文溯源。`
                  : singleKb
                    ? `直接提问关于「${singleKb.name}」的架构、规则或实现细节，所有回答附带原文依据。`
                    : "在当前工作区的所有知识库中检索并生成带引用的回答。"}
              </div>
              <div className="flex w-full flex-col gap-1.5">
                {(contextHint
                  ? [
                      `总结「${contextHint.title}」的核心要点与注意事项`,
                      `「${contextHint.title}」依赖了哪些上游配置或接口？`,
                    ]
                  : (kbProfile?.starterQuestions?.slice(0, 3) ?? [
                      "这个知识库的核心架构和关键流程是什么？",
                      "有哪些需要特别注意的规则或异常补偿机制？",
                    ])
                ).map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => sendText(q)}
                    className="w-full cursor-pointer rounded-[8px] border border-border bg-surface-subtle px-3 py-2 text-left text-[12.5px] leading-snug text-foreground transition-colors hover:border-accent-border hover:bg-accent hover:text-accent-foreground"
                  >
                    {q}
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
              patchUi({ input });
              textareaRef.current?.focus();
            }}
            onOpenPage={p.onJumpToCitation}
            onOpenKbSources={p.onJumpToKbSources}
            onOpenKbJobs={p.onJumpToKbJobs}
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
            <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border-subtle px-3.5 text-xs">
              <Button
                variant="ghost"
                size="xs"
                className="h-6 px-1.5 text-xs text-muted-foreground"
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
                  className="h-6 px-2 text-xs text-accent-foreground"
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
                  : "max-w-[740px] gap-8 px-6 pt-6 pb-12 max-[860px]:px-4",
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
                    className="border-err-border bg-surface text-err hover:bg-err-bg"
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
            <Conv.ConversationScrollButton className="bottom-3 size-8 border-border bg-surface/95 text-text-secondary shadow-[0_2px_8px_-2px_rgba(20,21,23,0.08)] backdrop-blur-xs hover:border-border-strong hover:bg-surface-subtle hover:text-foreground" />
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

  if (lockedKbDenied) {
    const deniedState = (
      <PageState
        title="没有访问权限"
        description="当前账号没有查看此知识库问答内容的权限，请联系工作区管理员或重试。"
        retry={
          onRetryKbAccess || !p.kbAccessDenied ? retryLockedKbAccess : undefined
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
        <PageHeader title="智能问答" meta={singleKb?.name} />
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
              className="w-[400px] max-w-[92vw] p-0"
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
          isMobile={viewport === "mobile"}
          sidebarCollapsed={ui.collapsed}
          inspectorOpen={ui.inspector}
          citationCount={latestCiteCount}
          onNewSession={newSession}
          onExportMarkdown={onExportMd}
          onCreateShare={onCreateShare}
          onRevokeShare={onRevokeShare}
          onToggleSidebar={onToggleSidebar}
          onOpenSessionsSheet={() => patchUi({ sheet: true })}
          onToggleInspector={() => patchUi({ inspector: !ui.inspector })}
          onExpandToCrossKb={p.onExpandToCrossKb}
          onNotify={onNotify}
        />
        <div className="flex min-h-0 flex-1 overflow-hidden bg-surface">
          {viewport !== "mobile" ? (
            <>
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
                <aside className="flex h-full w-[400px] shrink-0 flex-col border-l border-border bg-surface-subtle">
                  {inspectorNode}
                </aside>
              )}
            </>
          ) : (
            <>
              {centerNode}
              <Sheet
                open={ui.sheet}
                onOpenChange={(sheet) => patchUi({ sheet })}
              >
                <SheetContent
                  side="left"
                  showCloseButton={false}
                  className="w-[290px] max-w-[85vw] p-0"
                >
                  <SheetTitle className="sr-only">历史问答会话列表</SheetTitle>
                  {sidebarNode}
                </SheetContent>
              </Sheet>
            </>
          )}
          {viewport !== "desktop" && (
            <Sheet
              open={ui.inspector}
              onOpenChange={(inspector) => patchUi({ inspector })}
            >
              <SheetContent
                side="right"
                showCloseButton={false}
                className="w-[400px] max-w-[92vw] p-0"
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
