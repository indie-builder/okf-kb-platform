import {
  ArrowLeft,
  ChevronDown,
  Download,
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
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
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
  injectInlineCitationLinks,
  type OkfChatUIMessage,
  trustStatusMeta,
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
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-white">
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
          <ConversationContent className="mx-auto w-full max-w-[740px] gap-8 px-6 pt-6 pb-10 max-[860px]:px-4">
            {uiMessages.map((msg) => {
              const text = extractMessageText(msg);
              const citations = extractCitations(msg);
              if (msg.role === "user") {
                return (
                  <Message key={msg.id} from="user" className="max-w-[76%]">
                    <MessageContent className="rounded-[18px] bg-[#F4F5F7] px-4 py-2.5 text-[#0F0F10]">
                      <p className="m-0 whitespace-pre-wrap text-[14.5px] leading-[1.6]">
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
                    <MessageResponse
                      mode="static"
                      linkSafety={{ enabled: false }}
                      className="text-[15px] leading-[1.75] text-[#1A1B1E] [&_h2]:font-semibold [&_h2]:tracking-[-0.015em] [&_h3]:font-semibold [&_h3]:tracking-[-0.015em]"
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
                              className="text-[#1B5FD6] hover:underline"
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
                      <Sources className="mb-0 overflow-visible rounded-none border-0 bg-transparent">
                        <SourcesTrigger
                          count={citations.length}
                          className="group/src inline-flex w-fit items-center gap-1.5 rounded-full border border-[#EAECEF] bg-[#FAFAFB] px-2.5 py-1 text-[12px] font-medium text-[#4B5563] transition-[background-color,border-color,color] duration-150 hover:border-[#D8DCE3] hover:bg-[#F3F4F6] hover:text-[#0F0F10]"
                        >
                          <span>引用来源</span>
                          <span className="font-mono text-[11px] tabular-nums text-[#6B7280]">
                            ({citations.length})
                          </span>
                          <ChevronDown
                            size={12}
                            className="text-[#9CA3AF] transition-transform duration-150 group-data-[open]/src:rotate-180"
                            aria-hidden="true"
                          />
                        </SourcesTrigger>
                        <SourcesContent className="mt-2.5 w-full border-0 bg-transparent p-0">
                          <div className="flex flex-wrap gap-1.5">
                            {citations.map((cit, idx) => {
                              const trust = trustStatusMeta(cit.trustStatus);
                              return (
                                <Source
                                  key={`${cit.kbId ?? ""}:${cit.ref}`}
                                  href={`#${cit.ref}`}
                                  onClick={(event) => {
                                    event.preventDefault();
                                    openCitation(msg.id, citations, cit);
                                  }}
                                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#F5F7FA] px-2.5 py-1 text-xs text-[#1F2937] transition-colors duration-150 hover:bg-[#EBF2FF] hover:text-[#1B5FD6]"
                                >
                                  <span className="font-mono text-[11px] font-semibold tabular-nums text-[#1B5FD6]">
                                    [{cit.index ?? idx + 1}]
                                  </span>
                                  <span className="max-w-[220px] truncate">
                                    {cit.title ?? cit.page}
                                  </span>
                                  <span
                                    className={cn(
                                      "size-1.5 shrink-0 rounded-full",
                                      trust.dotClass,
                                    )}
                                    title={trust.label}
                                    aria-hidden="true"
                                  />
                                </Source>
                              );
                            })}
                          </div>
                        </SourcesContent>
                      </Sources>
                    )}
                  </MessageContent>
                </Message>
              );
            })}
          </ConversationContent>
          <ConversationScrollButton className="bottom-3 size-8 border-[#EAECEF] bg-white/95 text-[#374151] shadow-sm backdrop-blur-xs hover:bg-white hover:text-[#0F0F10]" />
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
          className="px-4"
          icon={<Share2 size={15} />}
          title={session?.title ?? "只读分享会话"}
          meta={<Badge variant="secondary">只读分享</Badge>}
          actions={
            <div className="flex items-center gap-1.5">
              {session && uiMessages.length > 0 && (
                <Button variant="outline" size="xs" onClick={handleExport}>
                  <Download size={12.5} aria-hidden="true" />
                  导出
                </Button>
              )}
              {(inspectedCitations.length > 0 || inspectorOpen) && (
                <Button
                  variant={inspectorOpen ? "secondary" : "outline"}
                  size="xs"
                  className={cn(
                    "gap-1.5",
                    inspectorOpen &&
                      "border-[#B8D4FF] bg-[#E6F0FF] text-[#1B5FD6] hover:bg-[#D6E7FF]",
                  )}
                  onClick={() => setInspectorOpen((prev) => !prev)}
                >
                  <PanelRight size={13} aria-hidden="true" />
                  <span>来源</span>
                  {inspectedCitations.length > 0 && (
                    <>
                      <span
                        className={
                          inspectorOpen ? "text-[#7AAEFF]" : "text-[#D1D5DB]"
                        }
                      >
                        ·
                      </span>
                      <span className="font-mono text-[11px] tabular-nums">
                        {inspectedCitations.length}
                      </span>
                    </>
                  )}
                </Button>
              )}
              <Button variant="ghost" size="xs" onClick={onBackToChat}>
                <ArrowLeft size={13} aria-hidden="true" />
                返回工作台
              </Button>
            </div>
          }
        />

        <div className="flex min-h-0 flex-1 overflow-hidden bg-white">
          {conversationBody}
          {isDesktop && inspectorOpen && (
            <aside className="flex h-full w-[400px] shrink-0 flex-col border-l border-[#EAECEF] bg-white">
              {inspectorNode}
            </aside>
          )}
          {!isDesktop && (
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
          )}
        </div>
      </PageShell>
    </QaCitationInspectorContext.Provider>
  );
}
