import { ArrowUpRight, Code2, FileText, Layers } from "lucide-react";
import { createContext, useContext } from "react";
import {
  InlineCitation,
  InlineCitationCard,
  InlineCitationCardBody,
  InlineCitationQuote,
  InlineCitationSource,
} from "@/components/ai-elements";
import { HoverCardTrigger } from "@/components/ui/hover-card";
import { cn } from "@/lib/utils";
import type { EffectiveQaProfile, KbCitation } from "@/types";
import { trustStatusMeta } from "./qa-helpers";

interface QaCitationInspectorState {
  messageId: string | null;
  citationRef: string | null;
}

export const QaCitationInspectorContext =
  createContext<QaCitationInspectorState>({
    messageId: null,
    citationRef: null,
  });

interface OkfInlineCitationTagProps {
  citation: KbCitation;
  index: number;
  messageId?: string;
  active?: boolean;
  profile?: EffectiveQaProfile;
  onSelect: (citation: KbCitation) => void;
}

export function OkfInlineCitationTag({
  citation,
  index,
  messageId,
  active = false,
  profile,
  onSelect,
}: OkfInlineCitationTagProps) {
  const inspectorState = useContext(QaCitationInspectorContext);
  const isActive =
    active ||
    (Boolean(messageId) &&
      inspectorState.messageId === messageId &&
      inspectorState.citationRef === citation.ref);
  const trust = trustStatusMeta(citation.trustStatus);
  const repoSource = citation.sources?.find((s) => s.startsWith("repo://"));
  const primarySource = repoSource ?? citation.sources?.[0];

  const KbModeIcon =
    citation.kbMode === "code"
      ? Code2
      : citation.kbMode === "docs"
        ? FileText
        : Layers;

  return (
    <InlineCitation className="align-super">
      <InlineCitationCard openDelay={120} closeDelay={80}>
        <HoverCardTrigger asChild>
          <button
            type="button"
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onSelect(citation);
            }}
            aria-label={`查看引用 ${index}：${citation.title ?? citation.page}`}
            className={cn(
              "relative -top-[0.12em] mx-[2px] inline-flex h-[16px] min-w-[16px] cursor-pointer items-center justify-center rounded-full border-0 px-1 font-mono text-[10px] font-semibold tabular-nums leading-none transition-[background-color,color] duration-150",
              isActive
                ? "bg-[#256FE8] text-white"
                : "bg-[#EBF2FF] text-[#1B5FD6] hover:bg-[#256FE8] hover:text-white",
            )}
          >
            {index}
          </button>
        </HoverCardTrigger>
        <InlineCitationCardBody className="w-[312px] rounded-xl border-[#E5E7EB] bg-white p-3.5 shadow-[0_14px_36px_-6px_rgba(15,15,16,0.18)]">
          <div className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2 text-[11.5px] text-[#6B7280]">
              <div className="flex min-w-0 items-center gap-1.5">
                <KbModeIcon
                  size={11}
                  className="shrink-0 text-[#6B7280]"
                  aria-hidden="true"
                />
                <span className="truncate font-medium text-[#374151]">
                  {citation.kbName ?? citation.kbId ?? "知识库"}
                </span>
                <span className="text-[#D1D5DB]">·</span>
                <span className="inline-flex shrink-0 items-center gap-1">
                  <span
                    className={cn("size-1.5 rounded-full", trust.dotClass)}
                    aria-hidden="true"
                  />
                  <span>{trust.label}</span>
                </span>
              </div>
              <span className="shrink-0 font-mono text-[11px] tabular-nums text-[#9CA3AF]">
                [{index}]
              </span>
            </div>

            <InlineCitationSource
              title={citation.title ?? citation.page}
              url={
                citation.section
                  ? `${citation.page}#${citation.section}`
                  : citation.page
              }
            >
              {citation.heading && (
                <div className="text-xs font-medium text-[#374151]">
                  § {citation.heading}
                </div>
              )}
            </InlineCitationSource>

            {primarySource && (profile === "code" || Boolean(repoSource)) && (
              <div className="truncate rounded-md bg-[#F5F7FA] px-2 py-1 font-mono text-[11px] text-[#374151]">
                {primarySource}
              </div>
            )}

            {citation.excerpt && (
              <InlineCitationQuote className="line-clamp-2 border-[#3782FF]/45 text-xs not-italic text-[#4B5563]">
                {citation.excerpt}
              </InlineCitationQuote>
            )}

            <button
              type="button"
              onClick={() => onSelect(citation)}
              className="flex w-full cursor-pointer items-center justify-between border-t border-[#F1F2F4] pt-2 text-left text-xs font-medium text-[#1B5FD6] transition-colors duration-150 hover:text-[#256FE8]"
            >
              <span>查看原文与 Claims</span>
              <ArrowUpRight size={13} aria-hidden="true" />
            </button>
          </div>
        </InlineCitationCardBody>
      </InlineCitationCard>
    </InlineCitation>
  );
}
