import {
  ArrowLeft,
  Bot,
  Code2,
  Download,
  FileText,
  Layers,
  Loader2,
  PanelRight,
  Share2,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { getSharedChatSession } from "@/api";
import {
  Conversation,
  ConversationContent,
  ConversationScrollButton,
  Message,
  MessageContent,
  MessageResponse,
  Source,
  Sources,
  SourcesContent,
  SourcesTrigger,
} from "@/components/ai-elements";
import { PageHeader, PageShell } from "@/components/layout/PageShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import type {
  ApiConfig,
  ChatMessage,
  KbCitation,
  SharedChatSession,
} from "@/types";
import { OkfEvidenceInspector } from "./OkfEvidenceInspector";
import {
  OkfInlineCitationTag,
  QaCitationInspectorContext,
} from "./OkfInlineCitationTag";
import {
  chatMessageToUiMessage,
  extractAllToolHits,
  extractCitations,
  extractMessageText,
  extractMeta,
  formatConversationMarkdown,
  formatDurationMs,
  injectInlineCitationLinks,
  type OkfChatUIMessage,
} from "./qa-helpers";

interface QaShareViewProps {
  config: ApiConfig;
  shareToken: string;
  onBackToChat: () => void;
  onJumpToCitation: (kbId: string, page: string, section?: string) => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

export function QaShareView({
  config,
  shareToken,
  onBackToChat,
  onJumpToCitation,
  onNotify,
}: QaShareViewProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [session, setSession] = useState<SharedChatSession | null>(null);
  const [rawMessages, setRawMessages] = useState<ChatMessage[]>([]);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorMessageId, setInspectorMessageId] = useState<string | null>(
    null,
  );
  const [inspectorIndex, setInspectorIndex] = useState(0);
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 1280 : true,
  );

  useEffect(() => {
    const onResize = () => setIsDesktop(window.innerWidth >= 1280);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    getSharedChatSession(config, shareToken)
      .then((res) => {
        if (cancelled) return;
        setSession(res.session);
        setRawMessages(res.messages);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "分享链接不存在或已过期");
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [config, shareToken]);

  const uiMessages = useMemo<OkfChatUIMessage[]>(
    () => rawMessages.map(chatMessageToUiMessage),
    [rawMessages],
  );

  const inspectedMessage = useMemo(() => {
    if (inspectorMessageId) {
      return uiMessages.find((m) => m.id === inspectorMessageId) ?? null;
    }
    return (
      [...uiMessages].reverse().find((m) => m.role === "assistant") ?? null
    );
  }, [uiMessages, inspectorMessageId]);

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

  const handleExport = () => {
    if (!session || uiMessages.length === 0) return;
    const md = formatConversationMarkdown(session.title, uiMessages);
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${session.title.slice(0, 40) || "shared-qa"}.md`;
    a.click();
    URL.revokeObjectURL(url);
    onNotify("已导出 Markdown 对话记录", "success");
  };

  const openCitation = (
    msgId: string,
    citations: KbCitation[],
    target: KbCitation,
  ) => {
    const idx = citations.findIndex(
      (c) => c.ref === target.ref && c.kbId === target.kbId,
    );
    setInspectorMessageId(msgId);
    setInspectorIndex(idx >= 0 ? idx : 0);
    setInspectorOpen(true);
  };

  const profile = session?.activeProfile ?? "cross-kb";
  const ProfileIcon =
    profile === "code" ? Code2 : profile === "docs" ? FileText : Layers;

  const inspectorNode = (
    <OkfEvidenceInspector
      config={config}
      citations={inspectedCitations}
      activeIndex={inspectorIndex}
      profile={profile}
      toolHits={inspectedHits}
      meta={inspectedMeta}
      fallbackKbId={session?.kbIds[0]}
      onSelectIndex={setInspectorIndex}
      onClose={() => setInspectorOpen(false)}
      onOpenInWiki={onJumpToCitation}
    />
  );

  const conversationBody = (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-white">
      {loading ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-[13px] text-[#6B7280]">
          <Loader2
            size={15}
            className="animate-spin text-[#3782FF]"
            aria-hidden="true"
          />
          <span>正在加载只读分享会话...</span>
        </div>
      ) : error ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
          <div className="rounded-xl border border-[#FECDCA] bg-[#FEF3F2] px-4 py-3 text-[13px] text-[#B42318]">
            {error}
          </div>
          <Button variant="outline" size="sm" onClick={onBackToChat}>
            <ArrowLeft size={14} aria-hidden="true" />
            返回智能问答
          </Button>
        </div>
      ) : (
        <Conversation>
          <ConversationContent className="mx-auto w-full max-w-[780px] gap-6 px-6 py-6">
            {uiMessages.map((msg) => {
              const text = extractMessageText(msg);
              const citations = extractCitations(msg);
              const meta = extractMeta(msg);
              if (msg.role === "user") {
                return (
                  <Message key={msg.id} from="user">
                    <MessageContent>
                      <p className="m-0 whitespace-pre-wrap text-[14px]">
                        {text}
                      </p>
                    </MessageContent>
                  </Message>
                );
              }
              const byIndex = new Map(
                citations.map((c, idx) => [c.index ?? idx + 1, c]),
              );
              const enhancedMarkdown = injectInlineCitationLinks(
                text,
                citations,
              );
              return (
                <Message key={msg.id} from="assistant" className="max-w-full">
                  <MessageContent className="w-full gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex size-5 items-center justify-center rounded-md bg-[#E6F0FF] text-[#256FE8]">
                        <Bot size={13} aria-hidden="true" />
                      </span>
                      <span className="text-[13px] font-semibold text-[#0F0F10]">
                        OKF Agent
                      </span>
                      {meta?.mode && (
                        <Badge
                          variant={
                            meta.mode === "claude-agent-sdk"
                              ? "accent"
                              : "secondary"
                          }
                        >
                          {meta.mode === "claude-agent-sdk"
                            ? "Claude Agent"
                            : "快速检索综合"}
                        </Badge>
                      )}
                      {meta?.latencyMs != null && (
                        <span className="font-mono text-[11px] tabular-nums text-[#6B7280]">
                          {formatDurationMs(meta.latencyMs)}
                        </span>
                      )}
                    </div>

                    <MessageResponse
                      mode="static"
                      linkSafety={{ enabled: false }}
                      className="text-[15px] leading-[1.72]"
                      components={{
                        a: ({ href, children, ...rest }) => {
                          if (href?.startsWith("#okf-cite-")) {
                            const num = Number(href.slice("#okf-cite-".length));
                            const cit = byIndex.get(num);
                            if (cit) {
                              return (
                                <OkfInlineCitationTag
                                  citation={cit}
                                  index={num}
                                  messageId={msg.id}
                                  profile={profile}
                                  onSelect={(selected) =>
                                    openCitation(msg.id, citations, selected)
                                  }
                                />
                              );
                            }
                          }
                          return (
                            <a
                              href={href}
                              target="_blank"
                              rel="noreferrer"
                              {...rest}
                            >
                              {children}
                            </a>
                          );
                        },
                      }}
                    >
                      {enhancedMarkdown}
                    </MessageResponse>

                    {citations.length > 0 && (
                      <Sources defaultOpen>
                        <SourcesTrigger count={citations.length} />
                        <SourcesContent className="w-full">
                          <div className="flex flex-wrap gap-1.5">
                            {citations.map((cit, idx) => (
                              <Source
                                key={`${cit.kbId ?? ""}:${cit.ref}`}
                                href={`#${cit.ref}`}
                                onClick={(event) => {
                                  event.preventDefault();
                                  openCitation(msg.id, citations, cit);
                                }}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-[#EAECEF] bg-[#FAFAFB] px-2.5 py-1 text-xs text-[#0F0F10] hover:border-[#B8D4FF] hover:bg-[#E6F0FF]/60"
                              >
                                <span className="font-mono text-[11px] font-semibold tabular-nums text-[#1B5FD6]">
                                  [{cit.index ?? idx + 1}]
                                </span>
                                <span className="max-w-[220px] truncate font-medium">
                                  {cit.title ?? cit.page}
                                </span>
                              </Source>
                            ))}
                          </div>
                        </SourcesContent>
                      </Sources>
                    )}
                  </MessageContent>
                </Message>
              );
            })}
          </ConversationContent>
          <ConversationScrollButton />
        </Conversation>
      )}
    </div>
  );

  const inspectorContextValue = useMemo(
    () => ({
      messageId: inspectorOpen ? (inspectedMessage?.id ?? null) : null,
      citationRef: inspectorOpen
        ? (inspectedCitations[inspectorIndex]?.ref ?? null)
        : null,
    }),
    [inspectorOpen, inspectedMessage?.id, inspectedCitations, inspectorIndex],
  );

  return (
    <QaCitationInspectorContext.Provider value={inspectorContextValue}>
      <PageShell>
        <PageHeader
          icon={<Share2 size={16} />}
          title={session?.title ?? "只读分享会话"}
          meta={
            <div className="flex items-center gap-2">
              <Badge variant="accent">只读分享快照</Badge>
              {session && (
                <Badge variant="secondary" className="gap-1">
                  <ProfileIcon size={12} aria-hidden="true" />
                  {profile === "code"
                    ? "代码库模式"
                    : profile === "docs"
                      ? "业务文档模式"
                      : "跨库协同"}
                </Badge>
              )}
            </div>
          }
          actions={
            <div className="flex items-center gap-1.5">
              {session && uiMessages.length > 0 && (
                <Button variant="outline" size="sm" onClick={handleExport}>
                  <Download size={13} aria-hidden="true" />
                  导出 .md
                </Button>
              )}
              <Button
                variant={inspectorOpen ? "secondary" : "outline"}
                size="sm"
                onClick={() => setInspectorOpen((prev) => !prev)}
              >
                <PanelRight size={14} aria-hidden="true" />
                证据
              </Button>
              <Button variant="outline" size="sm" onClick={onBackToChat}>
                <ArrowLeft size={13} aria-hidden="true" />
                返回工作台
              </Button>
            </div>
          }
        />

        <div className="flex min-h-0 flex-1 overflow-hidden">
          {isDesktop && inspectorOpen ? (
            <ResizablePanelGroup orientation="horizontal">
              <ResizablePanel id="share-main" minSize="480px">
                {conversationBody}
              </ResizablePanel>
              <ResizableHandle withHandle />
              <ResizablePanel
                id="share-inspector"
                defaultSize="380px"
                minSize="320px"
                maxSize="520px"
              >
                {inspectorNode}
              </ResizablePanel>
            </ResizablePanelGroup>
          ) : (
            <>
              {conversationBody}
              {!isDesktop && (
                <Sheet open={inspectorOpen} onOpenChange={setInspectorOpen}>
                  <SheetContent
                    side="right"
                    showCloseButton={false}
                    className="w-[92vw] max-w-[420px] p-0"
                  >
                    <SheetTitle className="sr-only">
                      证据与溯源检查器
                    </SheetTitle>
                    {inspectorNode}
                  </SheetContent>
                </Sheet>
              )}
            </>
          )}
        </div>
      </PageShell>
    </QaCitationInspectorContext.Provider>
  );
}
