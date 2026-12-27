import { Code2, ExternalLink, FileText, Layers } from "lucide-react";
import { createContext, useContext } from "react";
import {
  InlineCitation,
  InlineCitationCard,
  InlineCitationCardBody,
  InlineCitationQuote,
  InlineCitationSource,
} from "@/components/ai-elements";
import { Badge } from "@/components/ui/badge";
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
    <InlineCitation className="mx-0.5 align-baseline">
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
              "inline-flex h-[18px] min-w-[20px] cursor-pointer items-center justify-center rounded-[5px] border px-1 font-mono text-[11px] font-medium tabular-nums leading-none transition-[background-color,border-color,color] duration-150",
              isActive
                ? "border-[#256FE8] bg-[#256FE8] text-white"
                : "border-[#B8D4FF] bg-[#E6F0FF] text-[#1B5FD6] hover:border-[#3782FF] hover:bg-[#D6E7FF]",
            )}
          >
            {index}
          </button>
        </HoverCardTrigger>
        <InlineCitationCardBody className="w-[320px] rounded-xl border-[#E5E7EB] bg-white p-3.5 shadow-[0_14px_36px_-6px_rgba(15,15,16,0.20)]">
          <div className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <Badge
                  variant="secondary"
                  className="max-w-[165px] gap-1 px-1.5 py-0.5 text-[11px]"
                >
                  <KbModeIcon
                    size={11}
                    className="shrink-0"
                    aria-hidden="true"
                  />
                  <span className="truncate">
                    {citation.kbName ?? citation.kbId ?? "知识库"}
                  </span>
                </Badge>
                <span className="font-mono text-[11px] tabular-nums text-[#6B7280]">
                  [{index}]
                </span>
              </div>
              <Badge
                variant={trust.variant}
                className="gap-1 px-1.5 py-0.5 text-[11px]"
              >
                <span
                  className={cn("size-1.5 rounded-full", trust.dotClass)}
                  aria-hidden="true"
                />
                {trust.label}
              </Badge>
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
              <div className="truncate rounded-md border border-[#EAECEF] bg-[#FAFAFB] px-2 py-1 font-mono text-[11px] text-[#374151]">
                {primarySource}
              </div>
            )}

            {citation.excerpt && (
              <InlineCitationQuote className="line-clamp-2 border-[#3782FF]/50 text-xs not-italic text-[#4B5563]">
                {citation.excerpt}
              </InlineCitationQuote>
            )}

            <button
              type="button"
              onClick={() => onSelect(citation)}
              className="flex w-full cursor-pointer items-center justify-between rounded-lg border border-[#EAECEF] bg-[#FAFAFB] px-2.5 py-1.5 text-left text-xs font-medium text-[#1B5FD6] transition-colors hover:bg-[#E6F0FF]/70"
            >
              <span>在右侧检查器查看完整原文与 Claims</span>
              <ExternalLink size={12} aria-hidden="true" />
            </button>
          </div>
        </InlineCitationCardBody>
      </InlineCitationCard>
    </InlineCitation>
  );
}
