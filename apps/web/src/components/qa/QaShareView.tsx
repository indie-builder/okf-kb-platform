import * as I from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { getSharedChatSession } from "@/api";
import * as C from "@/components/ai-elements/conversation";
import { Message, MessageContent } from "@/components/ai-elements/message";
import { PageHeader, PageShell } from "@/components/layout/PageShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import * as SH from "@/components/ui/sheet";
import type * as T from "@/types";
import { OkfEvidenceInspector } from "./OkfEvidenceInspector";
import {
  CitationMarkdown,
  CitationPills,
  inspToggle,
  QaCitationInspectorContext,
  UserMsg,
} from "./OkfInlineCitationTag";
import * as H from "./qa-helpers";

export function QaShareView(p: {
  config: T.ApiConfig;
  shareToken: string;
  onBackToChat: () => void;
  onJumpToCitation: H.WikiJumpFn;
  onNotify: H.NotifyFn;
}) {
  const [st, setSt] = useState<{
    loading: boolean;
    error: string | null;
    session: T.SharedChatSession | null;
    raw: T.ChatMessage[];
  }>({ loading: true, error: null, session: null, raw: [] });
  const [inspOpen, setInspOpen] = useState(false);
  const [inspMsgId, setInspMsgId] = useState<string | null>(null);
  const [inspIdx, setInspIdx] = useState(0);
  const [desktop, setDesktop] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 1280 : true,
  );

  useEffect(() => {
    const fn = () => setDesktop(window.innerWidth >= 1280);
    window.addEventListener("resize", fn);
    return () => window.removeEventListener("resize", fn);
  }, []);

  useEffect(() => {
    let off = false;
    setSt((s) => ({ ...s, loading: true, error: null }));
    getSharedChatSession(p.config, p.shareToken)
      .then(
        (r) =>
          !off &&
          setSt({
            loading: false,
            error: null,
            session: r.session,
            raw: r.messages,
          }),
      )
      .catch(
        (e: unknown) =>
          !off &&
          setSt((s) => ({
            ...s,
            loading: false,
            error: e instanceof Error ? e.message : "分享链接不存在或已过期",
          })),
      );
    return () => {
      off = true;
    };
  }, [p.config, p.shareToken]);

  const uiMsgs = useMemo(() => st.raw.map(H.chatMessageToUiMessage), [st.raw]);
  const insp = useMemo(() => {
    const msg = inspMsgId
      ? (uiMsgs.find((m) => m.id === inspMsgId) ?? null)
      : ([...uiMsgs].reverse().find((m) => m.role === "assistant") ?? null);
    return {
      msg,
      cits: msg ? H.extractCitations(msg) : [],
      hits: msg ? H.extractAllToolHits(msg) : [],
      meta: msg ? H.extractMeta(msg) : null,
    };
  }, [uiMsgs, inspMsgId]);

  const handleExport = () => {
    if (!st.session || !uiMsgs.length) return;
    const url = URL.createObjectURL(
      new Blob([H.formatConversationMarkdown(st.session.title, uiMsgs)], {
        type: "text/markdown;charset=utf-8",
      }),
    );
    Object.assign(document.createElement("a"), {
      href: url,
      download: `${st.session.title.slice(0, 40) || "shared-qa"}.md`,
    }).click();
    URL.revokeObjectURL(url);
    p.onNotify("已导出 Markdown 对话记录", "success");
  };

  const openCit = (
    msgId: string,
    cits: T.KbCitation[],
    target: T.KbCitation,
  ) => {
    const i = cits.findIndex(
      (c) => c.ref === target.ref && c.kbId === target.kbId,
    );
    setInspMsgId(msgId);
    setInspIdx(i >= 0 ? i : 0);
    setInspOpen(true);
  };

  const profile = st.session?.activeProfile ?? "cross-kb";
  const inspector = (
    <OkfEvidenceInspector
      config={p.config}
      citations={insp.cits}
      activeIndex={inspIdx}
      profile={profile}
      toolHits={insp.hits}
      meta={insp.meta}
      fallbackKbId={st.session?.kbIds[0]}
      onSelectIndex={setInspIdx}
      onClose={() => setInspOpen(false)}
      onOpenInWiki={p.onJumpToCitation}
    />
  );
  const ctxVal = useMemo(
    () => ({
      messageId: inspOpen ? (insp.msg?.id ?? null) : null,
      citationRef: inspOpen ? (insp.cits[inspIdx]?.ref ?? null) : null,
    }),
    [inspOpen, insp, inspIdx],
  );

  return (
    <QaCitationInspectorContext.Provider value={ctxVal}>
      <PageShell>
        <PageHeader
          className="px-4"
          icon={<I.Share2 size={15} />}
          title={st.session?.title ?? "只读分享会话"}
          meta={<Badge variant="secondary">只读分享</Badge>}
          actions={
            <div className="flex items-center gap-1.5">
              {st.session && uiMsgs.length > 0 && (
                <Button variant="outline" size="xs" onClick={handleExport}>
                  <I.Download size={12.5} aria-hidden />
                  导出
                </Button>
              )}
              {(insp.cits.length > 0 || inspOpen) &&
                inspToggle(inspOpen, insp.cits.length, () =>
                  setInspOpen((v) => !v),
                )}
              <Button variant="ghost" size="xs" onClick={p.onBackToChat}>
                <I.ArrowLeft size={13} aria-hidden />
                返回工作台
              </Button>
            </div>
          }
        />
        <div className="flex min-h-0 flex-1 overflow-hidden bg-surface">
          <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-surface">
            {st.loading ? (
              <div className="flex flex-1 items-center justify-center gap-2 text-[13px] text-muted-foreground">
                <I.Loader2
                  size={15}
                  className="animate-spin text-accent-foreground"
                  aria-hidden
                />
                正在加载只读分享会话...
              </div>
            ) : st.error ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
                <div className="rounded-[10px] border border-err-border bg-err-bg px-4 py-3 text-[13px] text-err">
                  {st.error}
                </div>
                <Button variant="outline" size="sm" onClick={p.onBackToChat}>
                  <I.ArrowLeft size={14} aria-hidden />
                  返回智能问答
                </Button>
              </div>
            ) : (
              <C.Conversation>
                <C.ConversationContent className="mx-auto w-full max-w-[740px] gap-8 px-6 pt-6 pb-10">
                  {uiMsgs.map((msg) => {
                    const text = H.extractMessageText(msg);
                    if (msg.role === "user")
                      return <UserMsg key={msg.id} text={text} />;
                    const cits = H.extractCitations(msg);
                    const onSel = (c: T.KbCitation) => openCit(msg.id, cits, c);
                    return (
                      <Message
                        key={msg.id}
                        from="assistant"
                        className="max-w-full"
                      >
                        <MessageContent className="w-full gap-3">
                          <CitationMarkdown
                            text={text}
                            citations={cits}
                            messageId={msg.id}
                            profile={profile}
                            mode="static"
                            onSelect={onSel}
                          />
                          {cits.length > 0 && (
                            <CitationPills
                              citations={cits}
                              shareStyle
                              onSelect={onSel}
                            />
                          )}
                        </MessageContent>
                      </Message>
                    );
                  })}
                </C.ConversationContent>
                <C.ConversationScrollButton className="bottom-3 size-8 border-border bg-surface/95 text-text-secondary shadow-[var(--shadow-popover)] backdrop-blur-xs [@media(hover:hover)_and_(pointer:fine)]:hover:border-border-strong [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground" />
              </C.Conversation>
            )}
          </div>
          {desktop && inspOpen && (
            <aside className="flex h-full w-[400px] shrink-0 flex-col border-l border-border-subtle bg-surface-subtle/60">
              {inspector}
            </aside>
          )}
          {!desktop && (
            <SH.Sheet open={inspOpen} onOpenChange={setInspOpen}>
              <SH.SheetContent
                side="right"
                showCloseButton={false}
                className="w-[92vw] max-w-[400px] p-0"
              >
                <SH.SheetTitle className="sr-only">
                  证据与溯源检查器
                </SH.SheetTitle>
                {inspector}
              </SH.SheetContent>
            </SH.Sheet>
          )}
        </div>
      </PageShell>
    </QaCitationInspectorContext.Provider>
  );
}
