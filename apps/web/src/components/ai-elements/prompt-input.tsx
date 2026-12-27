import type { ChatStatus } from "ai";
import { Loader2, Send, Square } from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useRef,
} from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

interface PromptInputProps {
  onSubmit: () => void;
  className?: string;
  children: ReactNode;
}

export function PromptInput({
  onSubmit,
  className,
  children,
}: PromptInputProps) {
  const handleFormSubmit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit();
  };

  return (
    <form
      onSubmit={handleFormSubmit}
      className={cn(
        "mx-auto w-full max-w-3xl rounded-2xl border border-[#D8DCE3] bg-white p-3 shadow-[0_8px_24px_-6px_rgba(15,15,16,0.08)] transition-[border-color,box-shadow] duration-150 focus-within:border-[#3782FF] focus-within:shadow-[inset_0_0_0_1px_#3782FF,0_8px_24px_-6px_rgba(15,15,16,0.08)]",
        className,
      )}
    >
      {children}
    </form>
  );
}

interface PromptInputTextareaProps {
  value: string;
  onValueChange: (value: string) => void;
  onSubmit: () => void;
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
}

export function PromptInputTextarea({
  value,
  onValueChange,
  onSubmit,
  placeholder = "输入业务或技术问题（Enter 发送，Shift+Enter 换行）...",
  disabled = false,
  ariaLabel = "输入提问内容",
  className,
}: PromptInputTextareaProps) {
  const composingRef = useRef(false);

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !composingRef.current &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      if (!disabled && value.trim()) {
        onSubmit();
      }
    }
  };

  return (
    <Textarea
      aria-label={ariaLabel}
      rows={2}
      className={cn(
        "min-h-[54px] w-full resize-none rounded-none border-0 bg-transparent px-1.5 py-1 text-sm shadow-none focus:border-0 focus:shadow-none",
        className,
      )}
      value={value}
      onValueChange={onValueChange}
      onCompositionStart={() => {
        composingRef.current = true;
      }}
      onCompositionEnd={() => {
        composingRef.current = false;
      }}
      onKeyDown={handleKeyDown}
      placeholder={placeholder}
      disabled={disabled}
    />
  );
}

interface PromptInputFooterProps {
  className?: string;
  children: ReactNode;
}

export function PromptInputFooter({
  className,
  children,
}: PromptInputFooterProps) {
  return (
    <div
      className={cn(
        "mt-2 flex items-center justify-between gap-2 border-t border-[#F0F1F3] pt-2.5",
        className,
      )}
    >
      {children}
    </div>
  );
}

interface PromptInputToolsProps {
  className?: string;
  children: ReactNode;
}

export function PromptInputTools({
  className,
  children,
}: PromptInputToolsProps) {
  return (
    <div className={cn("flex min-w-0 items-center gap-2", className)}>
      {children}
    </div>
  );
}

interface PromptInputSubmitProps {
  status: ChatStatus;
  disabled?: boolean;
  onStop?: () => void;
  className?: string;
}

export function PromptInputSubmit({
  status,
  disabled = false,
  onStop,
  className,
}: PromptInputSubmitProps) {
  const isActive = status === "submitted" || status === "streaming";

  if (isActive) {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        className={className}
        onClick={onStop}
      >
        {status === "submitted" ? (
          <Loader2 size={13} className="animate-spin" aria-hidden="true" />
        ) : (
          <Square size={12} aria-hidden="true" />
        )}
        停止生成
      </Button>
    );
  }

  return (
    <Button type="submit" size="sm" disabled={disabled} className={className}>
      <Send size={13} aria-hidden="true" />
      发送提问
    </Button>
  );
}
