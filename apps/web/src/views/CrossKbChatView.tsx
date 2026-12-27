import { useChat } from "@ai-sdk/react";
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
import { useDefaultLayout, usePanelRef } from "react-resizable-panels";
import {
  createChatShare,
  deleteChatSession,
  getChatEndpointConfig,
  getChatSession,
  getKbQaProfile,
  importChatSessions,
  listChatSessions,
  listPages,
  revokeChatShare,
  updateChatSession,
} from "@/api";
import {
  Conversation,
  ConversationContent,
  ConversationScrollButton,
  PromptInput,
  PromptInputButton,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
} from "@/components/ai-elements";
import { PageShell } from "@/components/layout/PageShell";
import { KbAdaptiveEmptyHero } from "@/components/qa/KbAdaptiveEmptyHero";
import { KbAdaptiveHeaderBar } from "@/components/qa/KbAdaptiveHeaderBar";
import { KbMentionCommand } from "@/components/qa/KbMentionCommand";
import { OkfEvidenceInspector } from "@/components/qa/OkfEvidenceInspector";
import { QaCitationInspectorContext } from "@/components/qa/OkfInlineCitationTag";
import { QaMessageItem } from "@/components/qa/QaMessageItem";
import { QaSessionSidebar } from "@/components/qa/QaSessionSidebar";
import { QaShareView } from "@/components/qa/QaShareView";
import {
  buildBranchPath,
  buildLegacyImportPayload,
  clearLegacyLocalSessions,
  detectLegacyLocalSessions,
  extractAllToolHits,
  extractCitations,
  extractMeta,
  extractSessionData,
  formatConversationMarkdown,
  type OkfChatUIMessage,
} from "@/components/qa/qa-helpers";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { usePermissions } from "@/lib/auth-context";
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  ChatFeedback,
  ChatMessage,
  ChatSession,
  EffectiveQaProfile,
  KbCitation,
  KbQaProfileResponse,
  KnowledgeBase,
  OkfPageSummary,
  Workspace,
} from "@/types";

interface CrossKbChatViewProps {
  config: ApiConfig;
  workspace: Workspace | null;
  kbs: KnowledgeBase[];
  lockedKbId?: string;
  requestedKbId?: string;
  requestedSessionId?: string;
  shareToken?: string;
  onSyncChatRoute?: (
    next: { kbId?: string; sessionId?: string },
    replace?: boolean,
  ) => void;
  onExitSharedView?: () => void;
  onExpandToCrossKb?: (kbId: string) => void;
  onJumpToCitation: (kbId: string, page: string, section?: string) => void;
  onJumpToKbJobs?: (kbId: string, feedbackId?: string) => void;
  onJumpToKbSources?: (kbId: string) => void;
  onOpenCreateKb?: () => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

type ViewportMode = "desktop" | "tablet" | "mobile";

function getViewportMode(): ViewportMode {
  if (typeof window === "undefined") return "desktop";
  if (window.innerWidth >= 1280) return "desktop";
  if (window.innerWidth >= 960) return "tablet";
  return "mobile";
}

export function CrossKbChatView({
  config,
  workspace,
  kbs,
  lockedKbId,
  requestedKbId,
  requestedSessionId,
  shareToken,
  onSyncChatRoute,
  onExitSharedView,
  onExpandToCrossKb,
  onJumpToCitation,
  onJumpToKbJobs,
  onJumpToKbSources,
  onOpenCreateKb,
  onNotify,
}: CrossKbChatViewProps) {
  const wsId = workspace?.id ?? "ws-default";
  const { hasPermission } = usePermissions(wsId);
  const canShare = hasPermission("page:write");
  const canCreateKb = hasPermission("kb:create");

  if (shareToken) {
    return (
      <QaShareView
        config={config}
        shareToken={shareToken}
        onBackToChat={() => onExitSharedView?.()}
        onJumpToCitation={onJumpToCitation}
        onNotify={onNotify}
      />
    );
  }

  return (
    <QaWorkbenchInner
      config={config}
      wsId={wsId}
      kbs={kbs}
      lockedKbId={lockedKbId}
      requestedKbId={lockedKbId ?? requestedKbId}
      requestedSessionId={requestedSessionId}
      canShare={canShare}
      canCreateKb={canCreateKb}
      onSyncChatRoute={onSyncChatRoute}
      onExpandToCrossKb={onExpandToCrossKb}
      onJumpToCitation={onJumpToCitation}
      onJumpToKbJobs={onJumpToKbJobs}
      onJumpToKbSources={onJumpToKbSources}
      onOpenCreateKb={onOpenCreateKb}
      onNotify={onNotify}
    />
  );
}

interface QaWorkbenchInnerProps {
  config: ApiConfig;
  wsId: string;
  kbs: KnowledgeBase[];
  lockedKbId?: string;
  requestedKbId?: string;
  requestedSessionId?: string;
  canShare: boolean;
  canCreateKb: boolean;
  onSyncChatRoute?: (
    next: { kbId?: string; sessionId?: string },
    replace?: boolean,
  ) => void;
  onExpandToCrossKb?: (kbId: string) => void;
  onJumpToCitation: (kbId: string, page: string, section?: string) => void;
  onJumpToKbJobs?: (kbId: string, feedbackId?: string) => void;
  onJumpToKbSources?: (kbId: string) => void;
  onOpenCreateKb?: () => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

const STABLE_PANEL_IDS = ["qa-sessions", "qa-main"];

function QaWorkbenchInner({
  config,
  wsId,
  kbs,
  lockedKbId,
  requestedKbId,
  requestedSessionId,
  canShare,
  canCreateKb,
  onSyncChatRoute,
  onExpandToCrossKb,
  onJumpToCitation,
  onJumpToKbJobs,
  onJumpToKbSources,
  onOpenCreateKb,
  onNotify,
}: QaWorkbenchInnerProps) {
  const [viewport, setViewport] = useState<ViewportMode>(getViewportMode);
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");

  const [activeSessionId, setActiveSessionId] = useState<string | null>(
    requestedSessionId ?? null,
  );
  const [chatInstanceKey, setChatInstanceKey] = useState(
    () => requestedSessionId ?? `draft-${Date.now()}`,
  );
  const [serverMessages, setServerMessages] = useState<ChatMessage[]>([]);
  const [branchSelection, setBranchSelection] = useState<
    Record<string, number>
  >({});

  const [allKbsSelected, setAllKbsSelected] = useState(
    lockedKbId ? false : !requestedKbId,
  );
  const [selectedKbIds, setSelectedKbIds] = useState<string[]>(
    lockedKbId ? [lockedKbId] : requestedKbId ? [requestedKbId] : [],
  );

  const [singleKbProfile, setSingleKbProfile] =
    useState<KbQaProfileResponse | null>(null);
  const [singleKbPages, setSingleKbPages] = useState<OkfPageSummary[]>([]);

  const [pathHints, setPathHints] = useState<string[]>([]);
  const [pathHintDraft, setPathHintDraft] = useState("");
  const [includeMermaid, setIncludeMermaid] = useState(false);
  const [strictCitation, setStrictCitation] = useState(false);
  const [verifiedOnly, setVerifiedOnly] = useState(false);
  const [compareMode, setCompareMode] = useState(false);

  const [input, setInput] = useState("");
  const [mentionOpen, setMentionOpen] = useState(false);
  const [sessionsSheetOpen, setSessionsSheetOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectedMessageId, setInspectedMessageId] = useState<string | null>(
    null,
  );
  const [inspectedIndex, setInspectedIndex] = useState(0);

  const [legacyCount, setLegacyCount] = useState(
    () => detectLegacyLocalSessions(wsId).length,
  );
  const [importingLegacy, setImportingLegacy] = useState(false);

  const sidebarPanelRef = usePanelRef();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const pendingParentMessageIdRef = useRef<string | null | undefined>(
    undefined,
  );
  const skipNextDetailLoadRef = useRef(false);
  const lastAppliedRouteKbRef = useRef<string | undefined>(requestedKbId);

  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: "okf_kb_qa_layout_v2",
    panelIds: STABLE_PANEL_IDS,
  });

  useEffect(() => {
    const onResize = () => setViewport(getViewportMode());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchQuery.trim());
    }, 220);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    if (lockedKbId) {
      setAllKbsSelected(false);
      setSelectedKbIds([lockedKbId]);
      return;
    }
    if (requestedKbId && requestedKbId !== lastAppliedRouteKbRef.current) {
      lastAppliedRouteKbRef.current = requestedKbId;
      setAllKbsSelected(false);
      setSelectedKbIds([requestedKbId]);
    }
  }, [lockedKbId, requestedKbId]);

  useEffect(() => {
    if (requestedSessionId && requestedSessionId !== activeSessionId) {
      setActiveSessionId(requestedSessionId);
      setChatInstanceKey(requestedSessionId);
    }
  }, [requestedSessionId, activeSessionId]);

  const effectiveAllKbs = lockedKbId ? false : allKbsSelected;
  const effectiveSelectedIds = useMemo(
    () => (lockedKbId ? [lockedKbId] : selectedKbIds),
    [lockedKbId, selectedKbIds],
  );

  const effectiveKbIds = useMemo(() => {
    if (lockedKbId) return [lockedKbId];
    if (effectiveAllKbs || effectiveSelectedIds.length === 0) {
      return kbs.map((kb) => kb.id);
    }
    return effectiveSelectedIds.filter((id) => kbs.some((kb) => kb.id === id));
  }, [lockedKbId, effectiveAllKbs, effectiveSelectedIds, kbs]);

  const selectedKbs = useMemo(
    () =>
      effectiveAllKbs || effectiveSelectedIds.length === 0
        ? kbs
        : kbs.filter((kb) => effectiveSelectedIds.includes(kb.id)),
    [effectiveAllKbs, effectiveSelectedIds, kbs],
  );

  const singleSelectedKbId = useMemo(() => {
    if (lockedKbId) return lockedKbId;
    if (!effectiveAllKbs && effectiveSelectedIds.length === 1) {
      return effectiveSelectedIds[0] ?? null;
    }
    if (effectiveAllKbs && kbs.length === 1) {
      return kbs[0]?.id ?? null;
    }
    return null;
  }, [lockedKbId, effectiveAllKbs, effectiveSelectedIds, kbs]);

  const singleSelectedKb = useMemo(
    () =>
      singleSelectedKbId
        ? (kbs.find((item) => item.id === singleSelectedKbId) ?? null)
        : null,
    [kbs, singleSelectedKbId],
  );

  const activeProfile: EffectiveQaProfile = useMemo(() => {
    if (singleSelectedKbId && singleKbProfile?.kbId === singleSelectedKbId) {
      return singleKbProfile.effectiveProfile;
    }
    if (singleSelectedKb) {
      if (singleSelectedKb.mode === "code") return "code";
      if (singleSelectedKb.mode === "docs") return "docs";
    }
    return "cross-kb";
  }, [singleSelectedKbId, singleKbProfile, singleSelectedKb]);

  useEffect(() => {
    if (!singleSelectedKbId) {
      setSingleKbProfile(null);
      setSingleKbPages([]);
      return;
    }
    let cancelled = false;
    getKbQaProfile(config, singleSelectedKbId)
      .then((profile) => {
        if (cancelled) return;
        setSingleKbProfile(profile);
        if (profile.qaConfig.defaultStrictCitation !== undefined) {
          setStrictCitation(profile.qaConfig.defaultStrictCitation);
        }
      })
      .catch(() => {
        if (!cancelled) setSingleKbProfile(null);
      });

    listPages(config, singleSelectedKbId)
      .then((pages) => {
        if (!cancelled) setSingleKbPages(pages);
      })
      .catch(() => {
        if (!cancelled) setSingleKbPages([]);
      });

    return () => {
      cancelled = true;
    };
  }, [config, singleSelectedKbId]);

  const loadSessionsList = useCallback(async () => {
    setSessionsLoading(true);
    try {
      const res = await listChatSessions(config, wsId, {
        q: debouncedQuery || undefined,
        kbId: lockedKbId,
        pageSize: 50,
      });
      setSessions(res.sessions);
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "加载历史会话失败",
        "error",
      );
    } finally {
      setSessionsLoading(false);
    }
  }, [config, wsId, debouncedQuery, lockedKbId, onNotify]);

  useEffect(() => {
    void loadSessionsList();
  }, [loadSessionsList]);

  useEffect(() => {
    setLegacyCount(detectLegacyLocalSessions(wsId).length);
  }, [wsId]);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? null,
    [sessions, activeSessionId],
  );

  const requestBodyRef = useRef<Record<string, unknown>>({});
  requestBodyRef.current = {
    workspaceId: wsId,
    ...(activeSessionId ? { sessionId: activeSessionId } : {}),
    ...(pendingParentMessageIdRef.current !== undefined
      ? { parentMessageId: pendingParentMessageIdRef.current }
      : {}),
    kbIds: effectiveKbIds,
    ...(effectiveKbIds.length === 1 ? { kbId: effectiveKbIds[0] } : {}),
    ...(activeProfile === "code"
      ? {
          includeMermaid,
          ...(pathHints.length > 0 ? { pathHints } : {}),
        }
      : {}),
    ...(activeProfile === "docs"
      ? {
          strictCitation,
          verifiedOnly,
        }
      : {}),
    ...(activeProfile === "cross-kb"
      ? {
          compareMode,
        }
      : {}),
  };

  const configRef = useRef(config);
  configRef.current = config;

  const chatApiUrl = useMemo(() => getChatEndpointConfig(config).api, [config]);

  const transport = useMemo(
    () =>
      new DefaultChatTransport<OkfChatUIMessage>({
        api: chatApiUrl,
        credentials: "include",
        headers: () => getChatEndpointConfig(configRef.current).headers,
        body: () => requestBodyRef.current,
      }),
    [chatApiUrl],
  );

  const hydrateSessionDetail = useCallback(
    async (sessionId: string, syncScope: boolean) => {
      try {
        const detail = await getChatSession(config, sessionId);
        setServerMessages(detail.messages);
        if (syncScope) {
          if (detail.session.kbIds.length === 0) {
            setAllKbsSelected(true);
            setSelectedKbIds([]);
          } else {
            setAllKbsSelected(false);
            setSelectedKbIds(detail.session.kbIds);
          }
        }
        return detail;
      } catch (err) {
        onNotify(
          err instanceof Error ? err.message : "加载会话消息失败",
          "error",
        );
        return null;
      }
    },
    [config, onNotify],
  );

  const { messages, status, error, sendMessage, stop, setMessages } =
    useChat<OkfChatUIMessage>({
      id: chatInstanceKey,
      transport,
      onFinish: async ({ message }) => {
        pendingParentMessageIdRef.current = undefined;
        const sessionData = extractSessionData(message);
        const resolvedSessionId = sessionData?.sessionId ?? activeSessionId;
        if (resolvedSessionId) {
          if (resolvedSessionId !== activeSessionId) {
            skipNextDetailLoadRef.current = true;
            setActiveSessionId(resolvedSessionId);
            onSyncChatRoute?.(
              {
                kbId: singleSelectedKbId ?? undefined,
                sessionId: resolvedSessionId,
              },
              true,
            );
          }
          const detail = await hydrateSessionDetail(resolvedSessionId, false);
          if (detail) {
            const nextPath = buildBranchPath(detail.messages, branchSelection);
            setMessages(nextPath.map((node) => node.uiMessage));
          }
        }
        void loadSessionsList();
      },
      onError: (err) => {
        pendingParentMessageIdRef.current = undefined;
        onNotify(err.message || "智能问答请求失败", "error");
      },
    });

  const isBusy = status === "submitted" || status === "streaming";

  useEffect(() => {
    if (!isBusy || activeSessionId) return;
    const latestAssistant = [...messages]
      .reverse()
      .find((m) => m.role === "assistant");
    if (!latestAssistant) return;
    const sessionData = extractSessionData(latestAssistant);
    if (!sessionData?.sessionId) return;
    skipNextDetailLoadRef.current = true;
    setActiveSessionId(sessionData.sessionId);
    onSyncChatRoute?.(
      {
        kbId: singleSelectedKbId ?? undefined,
        sessionId: sessionData.sessionId,
      },
      true,
    );
  }, [isBusy, activeSessionId, messages, onSyncChatRoute, singleSelectedKbId]);

  useEffect(() => {
    if (!activeSessionId) {
      setServerMessages([]);
      setBranchSelection({});
      return;
    }
    if (skipNextDetailLoadRef.current) {
      skipNextDetailLoadRef.current = false;
      return;
    }
    let cancelled = false;
    void hydrateSessionDetail(
      activeSessionId,
      !lockedKbId && !requestedKbId,
    ).then((detail) => {
      if (cancelled || !detail) return;
      const nextSelection: Record<string, number> = {};
      setBranchSelection(nextSelection);
      const path = buildBranchPath(detail.messages, nextSelection);
      setMessages(path.map((node) => node.uiMessage));
    });
    return () => {
      cancelled = true;
    };
  }, [
    activeSessionId,
    hydrateSessionDetail,
    lockedKbId,
    requestedKbId,
    setMessages,
  ]);

  const branchNodes = useMemo(
    () => buildBranchPath(serverMessages, branchSelection),
    [serverMessages, branchSelection],
  );

  const branchByMessageId = useMemo(
    () => new Map(branchNodes.map((node) => [node.message.id, node])),
    [branchNodes],
  );

  const lastAssistantId = useMemo(
    () =>
      [...messages].reverse().find((m) => m.role === "assistant")?.id ?? null,
    [messages],
  );

  const inspectedMessage = useMemo(() => {
    if (inspectedMessageId) {
      return messages.find((m) => m.id === inspectedMessageId) ?? null;
    }
    return [...messages].reverse().find((m) => m.role === "assistant") ?? null;
  }, [messages, inspectedMessageId]);

  const inspectedCitations = useMemo(
    () => (inspectedMessage ? extractCitations(inspectedMessage) : []),
    [inspectedMessage],
  );

  const inspectedHits = useMemo(
    () => (inspectedMessage ? extractAllToolHits(inspectedMessage) : []),
    [inspectedMessage],
  );

  const inspectedMeta = useMemo(
    () => (inspectedMessage ? extractMeta(inspectedMessage) : null),
    [inspectedMessage],
  );

  const totalLatestCitations = useMemo(() => {
    const lastAssistant = [...messages]
      .reverse()
      .find((m) => m.role === "assistant");
    return lastAssistant ? extractCitations(lastAssistant).length : 0;
  }, [messages]);

  const handleToggleSidebar = useCallback(() => {
    const panel = sidebarPanelRef.current;
    if (!panel) return;
    if (panel.isCollapsed()) {
      panel.expand();
      setSidebarCollapsed(false);
    } else {
      panel.collapse();
      setSidebarCollapsed(true);
    }
  }, [sidebarPanelRef]);

  const handleNewSession = useCallback(() => {
    if (isBusy) return;
    setActiveSessionId(null);
    setChatInstanceKey(`draft-${Date.now()}`);
    setServerMessages([]);
    setBranchSelection({});
    setMessages([]);
    setInput("");
    setInspectedMessageId(null);
    setInspectedIndex(0);
    onSyncChatRoute?.(
      { kbId: singleSelectedKbId ?? undefined, sessionId: undefined },
      false,
    );
    setSessionsSheetOpen(false);
  }, [isBusy, onSyncChatRoute, setMessages, singleSelectedKbId]);

  const handleSelectSession = useCallback(
    (session: ChatSession) => {
      if (isBusy) return;
      setActiveSessionId(session.id);
      setChatInstanceKey(session.id);
      setInspectedMessageId(null);
      setInspectedIndex(0);
      setSessionsSheetOpen(false);
      onSyncChatRoute?.(
        {
          kbId: session.kbIds.length === 1 ? session.kbIds[0] : undefined,
          sessionId: session.id,
        },
        false,
      );
    },
    [isBusy, onSyncChatRoute],
  );

  const handleSelectBranch = useCallback(
    (branchKey: string, nextIndex: number) => {
      if (isBusy) return;
      const nextSelection = { ...branchSelection, [branchKey]: nextIndex };
      setBranchSelection(nextSelection);
      const path = buildBranchPath(serverMessages, nextSelection);
      setMessages(path.map((node) => node.uiMessage));
    },
    [isBusy, branchSelection, serverMessages, setMessages],
  );

  const handleSubmitText = useCallback(
    (rawText: string) => {
      const trimmed = rawText.trim();
      if (!trimmed || isBusy) return;
      if (kbs.length === 0) {
        onNotify("当前项目暂无知识库，请先创建并编译知识库", "error");
        return;
      }
      pendingParentMessageIdRef.current =
        branchNodes[branchNodes.length - 1]?.message.id ?? undefined;
      setInput("");
      setMentionOpen(false);
      void sendMessage({ text: trimmed });
    },
    [isBusy, kbs.length, onNotify, branchNodes, sendMessage],
  );

  const handleEditAndBranch = useCallback(
    (parentMessageId: string | null, editedText: string) => {
      if (!editedText.trim() || isBusy) return;
      const prefix: OkfChatUIMessage[] = [];
      if (parentMessageId) {
        for (const node of branchNodes) {
          prefix.push(node.uiMessage);
          if (node.message.id === parentMessageId) break;
        }
      }
      setMessages(prefix);
      pendingParentMessageIdRef.current = parentMessageId;
      void sendMessage({ text: editedText.trim() });
    },
    [isBusy, branchNodes, setMessages, sendMessage],
  );

  const handleRegenerateForAssistant = useCallback(
    (assistantIndex: number) => {
      if (isBusy) return;
      let userIndex = -1;
      for (let i = assistantIndex - 1; i >= 0; i -= 1) {
        if (messages[i]?.role === "user") {
          userIndex = i;
          break;
        }
      }
      if (userIndex < 0) return;
      const userUiMsg = messages[userIndex];
      if (!userUiMsg) return;
      const userServerMsg = branchByMessageId.get(userUiMsg.id)?.message;
      const userText = userUiMsg.parts
        .filter((p) => p.type === "text")
        .map((p) => p.text)
        .join("")
        .trim();
      if (!userText) return;
      handleEditAndBranch(userServerMsg?.parentMessageId ?? null, userText);
    },
    [isBusy, messages, branchByMessageId, handleEditAndBranch],
  );

  const handleInspectCitation = useCallback(
    (messageId: string, citations: KbCitation[], target: KbCitation) => {
      const idx = citations.findIndex(
        (c) => c.ref === target.ref && c.kbId === target.kbId,
      );
      setInspectedMessageId(messageId);
      setInspectedIndex(idx >= 0 ? idx : 0);
      setInspectorOpen(true);
    },
    [],
  );

  const handleTogglePin = async (session: ChatSession) => {
    try {
      const updated = await updateChatSession(config, session.id, {
        pinned: !session.pinned,
      });
      setSessions((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
      onNotify(updated.pinned ? "已置顶该会话" : "已取消置顶", "success");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "更新置顶状态失败",
        "error",
      );
    }
  };

  const handleRenameSession = async (session: ChatSession, title: string) => {
    try {
      const updated = await updateChatSession(config, session.id, { title });
      setSessions((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
      onNotify("已重命名会话", "success");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "重命名失败", "error");
    }
  };

  const handleDeleteSession = async (session: ChatSession) => {
    try {
      await deleteChatSession(config, session.id);
      setSessions((prev) => prev.filter((item) => item.id !== session.id));
      if (activeSessionId === session.id) {
        handleNewSession();
      }
      onNotify("已删除会话", "info");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "删除会话失败", "error");
    }
  };

  const handleImportLegacy = async () => {
    const legacy = detectLegacyLocalSessions(wsId);
    if (legacy.length === 0) return;
    setImportingLegacy(true);
    try {
      const payload = buildLegacyImportPayload(legacy);
      if (payload.sessions.length === 0) {
        clearLegacyLocalSessions(wsId);
        setLegacyCount(0);
        return;
      }
      const res = await importChatSessions(config, wsId, payload);
      clearLegacyLocalSessions(wsId);
      setLegacyCount(0);
      await loadSessionsList();
      onNotify(`已成功导入 ${res.importedCount} 条历史会话至服务端`, "success");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "导入本地历史会话失败",
        "error",
      );
    } finally {
      setImportingLegacy(false);
    }
  };

  const handleCreateShare = async (): Promise<string | null> => {
    if (!activeSessionId) return null;
    try {
      const res = await createChatShare(config, activeSessionId, {});
      setSessions((prev) =>
        prev.map((item) =>
          item.id === activeSessionId
            ? {
                ...item,
                shareToken: res.shareToken,
                shareExpiresAt: res.shareExpiresAt,
              }
            : item,
        ),
      );
      onNotify("已生成只读分享链接并复制到剪贴板", "success");
      return res.shareToken;
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "生成分享链接失败",
        "error",
      );
      return null;
    }
  };

  const handleRevokeShare = async () => {
    if (!activeSessionId) return;
    try {
      await revokeChatShare(config, activeSessionId);
      setSessions((prev) =>
        prev.map((item) =>
          item.id === activeSessionId
            ? { ...item, shareToken: null, shareExpiresAt: null }
            : item,
        ),
      );
      onNotify("已吊销只读分享链接", "info");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "吊销分享链接失败",
        "error",
      );
    }
  };

  const handleExportMarkdown = () => {
    if (messages.length === 0) return;
    const title = activeSession?.title ?? "OKF-KB 智能问答";
    const md = formatConversationMarkdown(title, messages);
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${title.slice(0, 40) || "okf-qa"}.md`;
    a.click();
    URL.revokeObjectURL(url);
    onNotify("已导出 Markdown 对话文件", "success");
  };

  const handleToggleKb = (kbId: string, checked: boolean) => {
    setAllKbsSelected(false);
    setSelectedKbIds((prev) => {
      const next = checked
        ? prev.includes(kbId)
          ? prev
          : [...prev, kbId]
        : prev.filter((id) => id !== kbId);
      if (next.length === 0) {
        setAllKbsSelected(true);
        onSyncChatRoute?.(
          { kbId: undefined, sessionId: activeSessionId ?? undefined },
          true,
        );
        return [];
      }
      onSyncChatRoute?.(
        {
          kbId: next.length === 1 ? next[0] : undefined,
          sessionId: activeSessionId ?? undefined,
        },
        true,
      );
      return next;
    });
  };

  const handleSelectAllKbs = () => {
    setAllKbsSelected(true);
    setSelectedKbIds([]);
    onSyncChatRoute?.(
      { kbId: undefined, sessionId: activeSessionId ?? undefined },
      true,
    );
  };

  const handleFeedbackSaved = (messageId: string, feedback: ChatFeedback) => {
    setServerMessages((prev) =>
      prev.map((m) => (m.id === messageId ? { ...m, feedback } : m)),
    );
  };

  const handleAddPathHint = () => {
    const trimmed = pathHintDraft.trim();
    if (!trimmed) return;
    setPathHints((prev) =>
      prev.includes(trimmed) ? prev : [...prev, trimmed],
    );
    setPathHintDraft("");
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const inEditable =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.isContentEditable;

      if (
        (event.metaKey || event.ctrlKey) &&
        event.shiftKey &&
        event.key.toLowerCase() === "o"
      ) {
        event.preventDefault();
        handleNewSession();
        return;
      }

      if ((event.metaKey || event.ctrlKey) && event.key === "/") {
        event.preventDefault();
        textareaRef.current?.focus();
        return;
      }

      if (event.key === "Escape") {
        if (mentionOpen) {
          setMentionOpen(false);
          return;
        }
        if (isBusy) {
          void stop();
          return;
        }
        if (inspectorOpen) {
          setInspectorOpen(false);
        }
        return;
      }

      if (!inEditable && inspectorOpen && inspectedCitations.length > 1) {
        if (event.key === "[") {
          event.preventDefault();
          setInspectedIndex(
            (prev) =>
              (prev - 1 + inspectedCitations.length) %
              inspectedCitations.length,
          );
        } else if (event.key === "]") {
          event.preventDefault();
          setInspectedIndex((prev) => (prev + 1) % inspectedCitations.length);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    handleNewSession,
    mentionOpen,
    isBusy,
    stop,
    inspectorOpen,
    inspectedCitations.length,
  ]);

  const handleOpenKbQuality = useCallback(
    (kbId: string, feedbackId?: string) => {
      onJumpToKbJobs?.(kbId, feedbackId);
    },
    [onJumpToKbJobs],
  );

  const handleOpenUncompiledKb = useCallback(
    (kbId: string) => {
      const hasZeroSources =
        singleKbProfile?.kbId === kbId &&
        singleKbProfile.sourceStats.totalSources === 0;
      if (hasZeroSources && onJumpToKbSources) {
        onJumpToKbSources(kbId);
        return;
      }
      onJumpToKbJobs?.(kbId);
    },
    [singleKbProfile, onJumpToKbSources, onJumpToKbJobs],
  );

  const scopeLabel =
    effectiveAllKbs || effectiveSelectedIds.length === 0
      ? "全部知识库"
      : selectedKbs.length === 1
        ? (selectedKbs[0]?.name ?? "单库")
        : `已选 ${selectedKbs.length} 个库`;

  const ScopeIcon =
    activeProfile === "code"
      ? Code2
      : activeProfile === "docs"
        ? FileText
        : Layers;
  const scopeIconTone =
    activeProfile === "code"
      ? "text-[#256FE8]"
      : activeProfile === "docs"
        ? "text-[#1F2937]"
        : "text-[#6B7280]";

  const activeStrategyCount =
    activeProfile === "code"
      ? (includeMermaid ? 1 : 0) + pathHints.length
      : activeProfile === "docs"
        ? (strictCitation ? 1 : 0) + (verifiedOnly ? 1 : 0)
        : compareMode
          ? 1
          : 0;

  const composerPlaceholder = singleSelectedKb
    ? `向「${singleSelectedKb.name}」提问，输入 @ 定向文档...`
    : "跨知识库提问，输入 @ 指定范围...";

  const sidebarNode = (
    <QaSessionSidebar
      sessions={sessions}
      loading={sessionsLoading}
      activeSessionId={activeSessionId}
      searchQuery={searchQuery}
      kbs={kbs}
      legacySessionCount={legacyCount}
      importingLegacy={importingLegacy}
      busy={isBusy}
      onSearchChange={setSearchQuery}
      onSelectSession={handleSelectSession}
      onNewSession={handleNewSession}
      onTogglePin={handleTogglePin}
      onRenameSession={handleRenameSession}
      onDeleteSession={handleDeleteSession}
      onImportLegacy={handleImportLegacy}
    />
  );

  const inspectorNode = (
    <OkfEvidenceInspector
      config={config}
      citations={inspectedCitations}
      activeIndex={inspectedIndex}
      profile={activeProfile}
      toolHits={inspectedHits}
      meta={inspectedMeta}
      fallbackKbId={singleSelectedKbId ?? effectiveKbIds[0]}
      onSelectIndex={setInspectedIndex}
      onClose={() => setInspectorOpen(false)}
      onOpenInWiki={onJumpToCitation}
    />
  );

  const centerConversationNode = (
    <section className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-white">
      <Conversation>
        {messages.length === 0 ? (
          <KbAdaptiveEmptyHero
            kbs={kbs}
            activeProfile={activeProfile}
            singleKbProfile={singleKbProfile}
            busy={isBusy}
            canCreateKb={canCreateKb}
            onSelectPrompt={handleSubmitText}
            onOpenCreateKb={onOpenCreateKb}
            onOpenKbJobs={handleOpenUncompiledKb}
          />
        ) : (
          <ConversationContent className="mx-auto w-full max-w-[740px] gap-8 px-6 pt-6 pb-12 max-[860px]:px-4">
            {messages.map((msg, msgIndex) => {
              const isLast = msgIndex === messages.length - 1;
              const isStreamingMsg =
                isLast && msg.role === "assistant" && isBusy;
              const branchNode = branchByMessageId.get(msg.id);
              const activeCitationRef =
                inspectorOpen && inspectedMessage?.id === msg.id
                  ? (inspectedCitations[inspectedIndex]?.ref ?? null)
                  : null;

              return (
                <QaMessageItem
                  key={msg.id}
                  config={config}
                  message={msg}
                  serverMessage={branchNode?.message}
                  profile={activeProfile}
                  isStreaming={isStreamingMsg}
                  isLatestAssistant={msg.id === lastAssistantId}
                  isBusy={isBusy}
                  canGovern={canShare}
                  branchInfo={
                    branchNode
                      ? {
                          branchKey: branchNode.branchKey,
                          siblings: branchNode.siblings,
                          currentIndex: branchNode.currentIndex,
                        }
                      : undefined
                  }
                  inspectedMessageId={inspectorOpen ? inspectedMessageId : null}
                  inspectedCitationRef={activeCitationRef}
                  onSelectBranch={handleSelectBranch}
                  onInspectCitation={handleInspectCitation}
                  onRegenerate={
                    msg.role === "assistant"
                      ? () => handleRegenerateForAssistant(msgIndex)
                      : undefined
                  }
                  onEditAndBranch={
                    msg.role === "user" ? handleEditAndBranch : undefined
                  }
                  onFeedbackSaved={handleFeedbackSaved}
                  onOpenKbJobs={handleOpenKbQuality}
                  onOpenWikiPage={onJumpToCitation}
                  onNotify={onNotify}
                />
              );
            })}

            {error && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#FECDCA] bg-[#FEF3F2] px-4 py-3 text-[13px] text-[#B42318]">
                <span className="min-w-0 flex-1">
                  {error.message || "对话请求失败，请检查服务连接或重试。"}
                </span>
                <Button
                  variant="outline"
                  size="xs"
                  className="border-[#FECDCA] bg-white text-[#B42318] hover:bg-[#FEF3F2]"
                  onClick={() => {
                    const lastAssistantIdx = messages.length - 1;
                    if (lastAssistantIdx >= 0) {
                      handleRegenerateForAssistant(lastAssistantIdx);
                    }
                  }}
                >
                  <RotateCcw size={12} aria-hidden="true" />
                  重试本轮
                </Button>
              </div>
            )}
          </ConversationContent>
        )}
        <ConversationScrollButton className="bottom-3 size-8 border-[#EAECEF] bg-white/95 text-[#374151] shadow-sm backdrop-blur-xs hover:bg-white hover:text-[#0F0F10]" />
      </Conversation>

      <div className="relative z-10 -mt-5 w-full shrink-0 bg-gradient-to-t from-white via-white via-75% to-white/0 pt-5 pb-5">
        <div className="mx-auto w-full max-w-[740px] px-6 max-[860px]:px-4">
          <div className="relative">
            <KbMentionCommand
              open={mentionOpen}
              kbs={lockedKbId ? selectedKbs : kbs}
              pages={singleKbPages}
              onClose={() => setMentionOpen(false)}
              onSelectKb={(kb) => {
                if (!lockedKbId) {
                  setAllKbsSelected(false);
                  setSelectedKbIds((prev) =>
                    prev.includes(kb.id) ? prev : [...prev, kb.id],
                  );
                }
                setInput((prev) => {
                  const cleaned = prev.endsWith("@") ? prev.slice(0, -1) : prev;
                  return `${cleaned}@${kb.name} `;
                });
                textareaRef.current?.focus();
              }}
              onSelectPage={(page) => {
                setPathHints((prev) =>
                  prev.includes(page.path) ? prev : [...prev, page.path],
                );
                setInput((prev) => {
                  const cleaned = prev.endsWith("@") ? prev.slice(0, -1) : prev;
                  return `${cleaned}「${page.title}」 `;
                });
                textareaRef.current?.focus();
              }}
            />

            <PromptInput
              onSubmit={(msg) => handleSubmitText(msg.text)}
              className={cn(
                "[&_[data-slot=input-group]]:rounded-[20px]",
                "[&_[data-slot=input-group]]:border-[#E2E5EB]",
                "[&_[data-slot=input-group]]:bg-white",
                "[&_[data-slot=input-group]]:shadow-[0_4px_20px_-6px_rgba(15,15,16,0.08)]",
                "[&_[data-slot=input-group]]:transition-[border-color,box-shadow]",
                "[&_[data-slot=input-group]]:duration-150",
                "[&_[data-slot=input-group]:has([data-input-group-control]:focus)]:border-[#3782FF]",
                "[&_[data-slot=input-group]:has([data-input-group-control]:focus)]:ring-0",
                "[&_[data-slot=input-group]:has([data-input-group-control]:focus)]:shadow-[0_6px_24px_-6px_rgba(55,130,255,0.16),inset_0_0_0_1px_#3782FF]",
              )}
            >
              <PromptInputTextarea
                ref={textareaRef}
                value={input}
                onChange={(event) => {
                  const val = event.target.value;
                  setInput(val);
                  if (val.endsWith("@") && !mentionOpen) {
                    setMentionOpen(true);
                  }
                }}
                placeholder={composerPlaceholder}
                aria-label="向智能问答 Agent 提问"
                disabled={isBusy}
                className="min-h-[48px] max-h-[180px] px-4 pt-3.5 pb-2 text-[14.5px] leading-relaxed placeholder:text-[#9CA3AF]"
              />

              <PromptInputFooter className="border-0 bg-transparent px-3 pt-1 pb-2.5">
                <PromptInputTools className="flex-wrap items-center gap-1.5">
                  {lockedKbId ? (
                    <span className="inline-flex h-7 items-center gap-1.5 rounded-full bg-[#F3F4F6] px-2.5 text-[12px] font-medium text-[#1F2937]">
                      <ScopeIcon
                        size={12}
                        className={scopeIconTone}
                        aria-hidden="true"
                      />
                      <span className="max-w-[160px] truncate">
                        {scopeLabel}
                      </span>
                    </span>
                  ) : (
                    <Popover>
                      <PopoverTrigger
                        render={
                          <PromptInputButton
                            aria-label="选择检索知识库范围"
                            className="h-7 gap-1.5 rounded-full bg-[#F3F4F6] px-2.5 text-[12px] font-medium text-[#1F2937] hover:bg-[#E9ECEF] hover:text-[#0F0F10]"
                          >
                            <ScopeIcon
                              size={12}
                              className={scopeIconTone}
                              aria-hidden="true"
                            />
                            <span className="max-w-[150px] truncate">
                              {scopeLabel}
                            </span>
                            <ChevronDown
                              size={11}
                              className="text-[#6B7280]"
                              aria-hidden="true"
                            />
                          </PromptInputButton>
                        }
                      />
                      <PopoverContent
                        align="start"
                        side="top"
                        className="w-[300px] p-3"
                      >
                        <div className="flex flex-col gap-2">
                          <div className="flex items-center justify-between">
                            <PopoverTitle>检索知识库范围</PopoverTitle>
                            <span className="font-mono text-[11px] tabular-nums text-[#6B7280]">
                              {selectedKbs.length}/{kbs.length}
                            </span>
                          </div>
                          <PopoverDescription>
                            单选自动匹配专属问答策略，多选或全选进入跨库协同。
                          </PopoverDescription>

                          {kbs.length === 0 ? (
                            <p className="m-0 py-2 text-xs text-[#6B7280]">
                              当前项目暂无知识库。
                            </p>
                          ) : (
                            <div className="flex max-h-[240px] flex-col gap-1 overflow-y-auto pt-1">
                              <label className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] font-medium text-[#0F0F10] hover:bg-[#F5F7FA]">
                                <Checkbox
                                  checked={
                                    allKbsSelected || selectedKbIds.length === 0
                                  }
                                  onCheckedChange={(checked) => {
                                    if (checked) {
                                      handleSelectAllKbs();
                                    } else if (kbs[0]) {
                                      handleToggleKb(kbs[0].id, true);
                                    }
                                  }}
                                />
                                <span>全部知识库 ({kbs.length})</span>
                              </label>
                              {kbs.map((kb) => {
                                const checked =
                                  !allKbsSelected &&
                                  selectedKbIds.includes(kb.id);
                                return (
                                  <label
                                    key={kb.id}
                                    className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] text-[#374151] hover:bg-[#F5F7FA]"
                                  >
                                    <Checkbox
                                      checked={checked}
                                      onCheckedChange={(next) =>
                                        handleToggleKb(kb.id, Boolean(next))
                                      }
                                    />
                                    <span className="min-w-0 flex-1 truncate">
                                      {kb.name}
                                    </span>
                                    <span className="shrink-0 font-mono text-[10.5px] text-[#9CA3AF]">
                                      {kb.mode}
                                    </span>
                                  </label>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </PopoverContent>
                    </Popover>
                  )}

                  <PromptInputButton
                    tooltip={{ content: "提及知识库或文档页面", shortcut: "@" }}
                    aria-label="提及知识库或文档页面"
                    onClick={() => setMentionOpen((prev) => !prev)}
                    className={cn(
                      "size-7 rounded-full text-[#6B7280] hover:bg-[#F1F2F4] hover:text-[#0F0F10]",
                      mentionOpen && "bg-[#EBF2FF] text-[#1B5FD6]",
                    )}
                  >
                    <AtSign size={14} aria-hidden="true" />
                  </PromptInputButton>

                  <Popover>
                    <PopoverTrigger
                      render={
                        <PromptInputButton
                          tooltip="问答策略与检索选项"
                          aria-label="问答策略与检索选项"
                          className={cn(
                            "size-7 rounded-full text-[#6B7280] hover:bg-[#F1F2F4] hover:text-[#0F0F10]",
                            activeStrategyCount > 0 &&
                              "bg-[#EBF2FF] text-[#1B5FD6]",
                          )}
                        >
                          <SlidersHorizontal size={13.5} aria-hidden="true" />
                        </PromptInputButton>
                      }
                    />
                    <PopoverContent
                      align="start"
                      side="top"
                      className="w-[310px] p-3.5"
                    >
                      <div className="flex flex-col gap-3">
                        <div>
                          <PopoverTitle>
                            {activeProfile === "code"
                              ? "代码库问答策略"
                              : activeProfile === "docs"
                                ? "业务文档问答策略"
                                : "跨库协同策略"}
                          </PopoverTitle>
                          <PopoverDescription>
                            按需微调检索权重与输出格式，仅在激活时显示于底栏。
                          </PopoverDescription>
                        </div>

                        {activeProfile === "code" && (
                          <>
                            <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg px-1 py-1 text-[13px] text-[#1F2937]">
                              <span className="inline-flex items-center gap-2">
                                <Network
                                  size={13.5}
                                  className="text-[#6B7280]"
                                  aria-hidden="true"
                                />
                                <span>附 Mermaid 架构图</span>
                              </span>
                              <Switch
                                size="sm"
                                checked={includeMermaid}
                                onCheckedChange={setIncludeMermaid}
                                aria-label="附架构图 (Mermaid)"
                              />
                            </label>

                            <div className="flex flex-col gap-2 border-t border-[#F1F2F4] pt-2.5">
                              <div className="flex items-center gap-1.5 text-xs font-medium text-[#374151]">
                                <FolderCode
                                  size={12.5}
                                  className="text-[#6B7280]"
                                  aria-hidden="true"
                                />
                                <span>源码路径提权 (1.45x)</span>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <Input
                                  aria-label="新增路径提示"
                                  value={pathHintDraft}
                                  onValueChange={setPathHintDraft}
                                  placeholder="如 packages/agent-runtime"
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                      e.preventDefault();
                                      handleAddPathHint();
                                    }
                                  }}
                                />
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={handleAddPathHint}
                                >
                                  <Plus size={13} aria-hidden="true" />
                                  添加
                                </Button>
                              </div>
                            </div>
                          </>
                        )}

                        {activeProfile === "docs" && (
                          <div className="flex flex-col gap-2">
                            <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg px-1 py-1 text-[13px] text-[#1F2937]">
                              <span>严格引用合规模式</span>
                              <Switch
                                size="sm"
                                checked={strictCitation}
                                onCheckedChange={setStrictCitation}
                                aria-label="严格引用合规模式"
                              />
                            </label>

                            <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg px-1 py-1 text-[13px] text-[#1F2937]">
                              <span className="inline-flex items-center gap-2">
                                <ShieldCheck
                                  size={13.5}
                                  className={
                                    verifiedOnly
                                      ? "text-[#00C352]"
                                      : "text-[#6B7280]"
                                  }
                                  aria-hidden="true"
                                />
                                <span>优先已校验文档</span>
                              </span>
                              <Switch
                                size="sm"
                                checked={verifiedOnly}
                                onCheckedChange={setVerifiedOnly}
                                aria-label="仅优先已校验文档"
                              />
                            </label>
                          </div>
                        )}

                        {activeProfile === "cross-kb" && (
                          <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg px-1 py-1 text-[13px] text-[#1F2937]">
                            <span className="inline-flex items-center gap-2">
                              <GitCompare
                                size={13.5}
                                className="text-[#6B7280]"
                                aria-hidden="true"
                              />
                              <span>跨库对比视角</span>
                            </span>
                            <Switch
                              size="sm"
                              checked={compareMode}
                              onCheckedChange={setCompareMode}
                              aria-label="跨库对比视角"
                            />
                          </label>
                        )}
                      </div>
                    </PopoverContent>
                  </Popover>

                  {activeProfile === "code" && includeMermaid && (
                    <span className="inline-flex h-6 items-center gap-1 rounded-full bg-[#EBF2FF] px-2 text-[11.5px] font-medium text-[#1B5FD6]">
                      <span>Mermaid</span>
                      <button
                        type="button"
                        aria-label="关闭附 Mermaid 图"
                        className="cursor-pointer text-[#1B5FD6]/70 hover:text-[#1B5FD6]"
                        onClick={() => setIncludeMermaid(false)}
                      >
                        <X size={11} aria-hidden="true" />
                      </button>
                    </span>
                  )}

                  {activeProfile === "code" &&
                    pathHints.map((hint) => (
                      <span
                        key={hint}
                        className="inline-flex h-6 items-center gap-1 rounded-full bg-[#EBF2FF] px-2 font-mono text-[11px] font-medium text-[#1B5FD6]"
                      >
                        <span className="max-w-[120px] truncate">{hint}</span>
                        <button
                          type="button"
                          aria-label={`移除路径提权 ${hint}`}
                          className="cursor-pointer text-[#1B5FD6]/70 hover:text-[#1B5FD6]"
                          onClick={() =>
                            setPathHints((prev) =>
                              prev.filter((p) => p !== hint),
                            )
                          }
                        >
                          <X size={11} aria-hidden="true" />
                        </button>
                      </span>
                    ))}

                  {activeProfile === "docs" && strictCitation && (
                    <span className="inline-flex h-6 items-center gap-1 rounded-full bg-[#EBF2FF] px-2 text-[11.5px] font-medium text-[#1B5FD6]">
                      <span>严格引用</span>
                      <button
                        type="button"
                        aria-label="关闭严格引用"
                        className="cursor-pointer text-[#1B5FD6]/70 hover:text-[#1B5FD6]"
                        onClick={() => setStrictCitation(false)}
                      >
                        <X size={11} aria-hidden="true" />
                      </button>
                    </span>
                  )}

                  {activeProfile === "docs" && verifiedOnly && (
                    <span className="inline-flex h-6 items-center gap-1 rounded-full bg-[#E6F9EE] px-2 text-[11.5px] font-medium text-[#007A33]">
                      <span>优先已校验</span>
                      <button
                        type="button"
                        aria-label="关闭优先已校验"
                        className="cursor-pointer text-[#007A33]/70 hover:text-[#007A33]"
                        onClick={() => setVerifiedOnly(false)}
                      >
                        <X size={11} aria-hidden="true" />
                      </button>
                    </span>
                  )}

                  {activeProfile === "cross-kb" && compareMode && (
                    <span className="inline-flex h-6 items-center gap-1 rounded-full bg-[#EBF2FF] px-2 text-[11.5px] font-medium text-[#1B5FD6]">
                      <span>跨库对比</span>
                      <button
                        type="button"
                        aria-label="关闭跨库对比视角"
                        className="cursor-pointer text-[#1B5FD6]/70 hover:text-[#1B5FD6]"
                        onClick={() => setCompareMode(false)}
                      >
                        <X size={11} aria-hidden="true" />
                      </button>
                    </span>
                  )}
                </PromptInputTools>

                <PromptInputSubmit
                  status={status}
                  disabled={!isBusy && !input.trim()}
                  onStop={() => void stop()}
                  className={cn(
                    "size-8 rounded-full transition-colors duration-150",
                    isBusy
                      ? "bg-[#0F0F10] text-white hover:bg-[#27272A]"
                      : input.trim()
                        ? "bg-[#256FE8] text-white hover:bg-[#1B5FD6]"
                        : "bg-[#E5E7EB] text-[#9CA3AF] disabled:opacity-100",
                  )}
                >
                  {isBusy ? (
                    <Square
                      size={11}
                      className="fill-current"
                      aria-hidden="true"
                    />
                  ) : (
                    <ArrowUp size={15} aria-hidden="true" />
                  )}
                </PromptInputSubmit>
              </PromptInputFooter>
            </PromptInput>
          </div>
        </div>
      </div>
    </section>
  );

  const inspectorContextValue = useMemo(
    () => ({
      messageId: inspectorOpen ? (inspectedMessage?.id ?? null) : null,
      citationRef: inspectorOpen
        ? (inspectedCitations[inspectedIndex]?.ref ?? null)
        : null,
    }),
    [inspectorOpen, inspectedMessage?.id, inspectedCitations, inspectedIndex],
  );

  return (
    <QaCitationInspectorContext.Provider value={inspectorContextValue}>
      <PageShell>
        <KbAdaptiveHeaderBar
          workspaceId={wsId}
          lockedKbId={lockedKbId}
          allKbsSelected={effectiveAllKbs}
          selectedKbCount={selectedKbs.length}
          singleKbProfile={singleKbProfile}
          activeSession={activeSession}
          hasMessages={messages.length > 0}
          isBusy={isBusy}
          canShare={canShare}
          isMobile={viewport === "mobile"}
          sidebarCollapsed={sidebarCollapsed}
          inspectorOpen={inspectorOpen}
          citationCount={totalLatestCitations}
          onNewSession={handleNewSession}
          onExportMarkdown={handleExportMarkdown}
          onCreateShare={handleCreateShare}
          onRevokeShare={handleRevokeShare}
          onToggleSidebar={handleToggleSidebar}
          onOpenSessionsSheet={() => setSessionsSheetOpen(true)}
          onToggleInspector={() => setInspectorOpen((prev) => !prev)}
          onOpenKbJobs={(kbId) => onJumpToKbJobs?.(kbId)}
          onOpenKbSources={onJumpToKbSources}
          onExpandToCrossKb={onExpandToCrossKb}
          onNotify={onNotify}
        />

        <div className="flex min-h-0 flex-1 overflow-hidden bg-white">
          {viewport !== "mobile" ? (
            <>
              <ResizablePanelGroup
                orientation="horizontal"
                defaultLayout={defaultLayout}
                onLayoutChanged={onLayoutChanged}
                className="min-w-0 flex-1"
              >
                <ResizablePanel
                  id="qa-sessions"
                  panelRef={sidebarPanelRef}
                  defaultSize="248px"
                  minSize="210px"
                  maxSize="320px"
                  collapsible
                  collapsedSize="0px"
                  onResize={(size) => setSidebarCollapsed(size.inPixels <= 1)}
                >
                  {sidebarNode}
                </ResizablePanel>
                <ResizableHandle
                  className={cn(sidebarCollapsed && "w-0 bg-transparent")}
                />
                <ResizablePanel id="qa-main" minSize="400px">
                  {centerConversationNode}
                </ResizablePanel>
              </ResizablePanelGroup>

              {viewport === "desktop" && inspectorOpen && (
                <aside className="flex h-full w-[400px] shrink-0 flex-col border-l border-[#EAECEF] bg-white">
                  {inspectorNode}
                </aside>
              )}

              {viewport === "tablet" && (
                <Sheet open={inspectorOpen} onOpenChange={setInspectorOpen}>
                  <SheetContent
                    side="right"
                    showCloseButton={false}
                    className="w-[400px] max-w-[92vw] p-0"
                  >
                    <SheetTitle className="sr-only">
                      证据与溯源检查器
                    </SheetTitle>
                    {inspectorNode}
                  </SheetContent>
                </Sheet>
              )}
            </>
          ) : (
            <>
              {centerConversationNode}
              <Sheet
                open={sessionsSheetOpen}
                onOpenChange={setSessionsSheetOpen}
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
              <Sheet open={inspectorOpen} onOpenChange={setInspectorOpen}>
                <SheetContent
                  side="right"
                  showCloseButton={false}
                  className="w-[92vw] max-w-[400px] p-0"
                >
                  <SheetTitle className="sr-only">证据与溯源检查器</SheetTitle>
                  {inspectorNode}
                </SheetContent>
              </Sheet>
            </>
          )}
        </div>
      </PageShell>
    </QaCitationInspectorContext.Provider>
  );
}
