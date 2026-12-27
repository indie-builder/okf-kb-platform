import { ArrowUpRight } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface SuggestionsProps {
  className?: string;
  children: ReactNode;
}

export function Suggestions({ className, children }: SuggestionsProps) {
  return (
    <div
      className={cn(
        "grid w-full grid-cols-3 gap-3 text-left max-[920px]:grid-cols-1",
        className,
      )}
    >
      {children}
    </div>
  );
}

interface SuggestionProps {
  title: string;
  suggestion: string;
  onClick: (suggestion: string) => void;
  disabled?: boolean;
  className?: string;
}

export function Suggestion({
  title,
  suggestion,
  onClick,
  disabled = false,
  className,
}: SuggestionProps) {
  return (
    <Button
      variant="ghost"
      disabled={disabled}
      className={cn(
        "flex h-auto flex-col items-start justify-between gap-2.5 rounded-2xl border border-[#EAECEF] bg-white p-4 text-left whitespace-normal hover:border-[#B8D4FF] hover:bg-[#FAFAFB]",
        className,
      )}
      onClick={() => onClick(suggestion)}
    >
      <span className="text-[13px] font-semibold text-[#0F0F10]">{title}</span>
      <span className="inline-flex w-full items-center justify-between gap-2 text-xs font-normal text-[#6B7280]">
        <span className="line-clamp-2">{suggestion}</span>
        <ArrowUpRight
          size={14}
          className="shrink-0 text-[#3782FF]"
          aria-hidden="true"
        />
      </span>
    </Button>
  );
}
