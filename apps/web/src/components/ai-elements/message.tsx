import type { ReactNode } from "react";
import { MarkdownView } from "@/components/MarkdownView";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

interface MessageProps {
  from: "user" | "assistant" | "system";
  className?: string;
  children: ReactNode;
}

export function Message({ from, className, children }: MessageProps) {
  return (
    <div
      data-role={from}
      className={cn(
        "group flex w-full flex-col gap-2",
        from === "user" ? "items-end" : "items-start",
        className,
      )}
    >
      {children}
    </div>
  );
}

interface MessageContentProps {
  from?: "user" | "assistant" | "system";
  className?: string;
  children: ReactNode;
}

export function MessageContent({
  from = "assistant",
  className,
  children,
}: MessageContentProps) {
  return (
    <div
      className={cn(
        "flex max-w-full flex-col gap-2.5 text-[14px] leading-relaxed",
        from === "user"
          ? "max-w-[82%] rounded-2xl border border-[#DCE8FF] bg-[#F4F8FF] px-4 py-3 text-[#0F0F10]"
          : "w-full rounded-2xl border border-[#EAECEF] bg-white px-5 py-4 text-[#0F0F10]",
        className,
      )}
    >
      {children}
    </div>
  );
}

interface MessageResponseProps {
  children: string;
  currentPath?: string;
  onNavigateWiki?: (page: string, section?: string) => void;
  className?: string;
}

export function MessageResponse({
  children,
  currentPath,
  onNavigateWiki,
  className,
}: MessageResponseProps) {
  return (
    <div className={cn("min-w-0 max-w-full overflow-x-auto", className)}>
      <MarkdownView
        markdown={children}
        currentPath={currentPath}
        compact
        onNavigateWiki={onNavigateWiki}
      />
    </div>
  );
}

interface MessageActionsProps {
  className?: string;
  children: ReactNode;
}

export function MessageActions({ className, children }: MessageActionsProps) {
  return (
    <div className={cn("flex items-center gap-1 pt-0.5", className)}>
      {children}
    </div>
  );
}

interface MessageActionProps {
  label: string;
  tooltip?: string;
  onClick?: () => void;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}

export function MessageAction({
  label,
  tooltip,
  onClick,
  disabled,
  className,
  children,
}: MessageActionProps) {
  const button = (
    <Button
      variant="ghost"
      size="xs"
      className={cn(
        "h-7 gap-1 px-2 text-xs text-[#6B7280] hover:bg-[#F3F4F6] hover:text-[#0F0F10]",
        className,
      )}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
    >
      {children}
    </Button>
  );

  if (!tooltip) return button;

  return (
    <Tooltip>
      <TooltipTrigger render={button} />
      <TooltipContent>{tooltip}</TooltipContent>
    </Tooltip>
  );
}
