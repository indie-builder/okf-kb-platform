import { ArrowUp, Sparkles } from "lucide-react";
import { useRef } from "react";

export function FloatingAskDock({
  kbName,
  pageTitle,
  value,
  onValueChange,
  onAsk,
  onOpenDrawer,
}: {
  kbName?: string;
  pageTitle?: string;
  value: string;
  onValueChange: (next: string) => void;
  onAsk: (prompt: string) => void;
  onOpenDrawer: () => void;
}) {
  const composingRef = useRef(false);
  const trimmed = value.trim();
  const hasText = trimmed.length > 0;
  const cleanPageTitle = pageTitle?.trim();
  const cleanKbName = kbName?.trim();
  const placeholder = cleanPageTitle
    ? `围绕「${cleanPageTitle}」提问…`
    : cleanKbName
      ? `向「${cleanKbName}」提问…`
      : "向工作区提问…";

  const submit = () => {
    if (trimmed) {
      onValueChange("");
      onAsk(trimmed);
    } else {
      onOpenDrawer();
    }
  };

  return (
    <div
      data-slot="floating-ask-dock"
      className="shrink-0 border-t border-border-subtle/70 bg-surface/95 px-4 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom,0px))] backdrop-blur-sm"
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (composingRef.current) return;
          submit();
        }}
        className="mx-auto hidden h-10 w-full max-w-[460px] items-center gap-2 rounded-full border border-[var(--border-control)] bg-surface pr-1.5 pl-3.5 shadow-[var(--shadow-card)] transition-[border-color,box-shadow] duration-[160ms] ease-[var(--ease-out)] hover:border-[var(--border-hover)] focus-within:border-[var(--ring)] focus-within:shadow-[0_0_0_3px_rgba(37,99,235,0.10)] sm:flex"
      >
        <Sparkles
          size={14}
          className="shrink-0 text-[var(--brand-blue)]"
          aria-hidden="true"
        />
        <input
          type="text"
          enterKeyHint="send"
          value={value}
          onChange={(event) => onValueChange(event.target.value)}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={() => {
            composingRef.current = false;
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            if (event.nativeEvent.isComposing || composingRef.current) return;
            event.preventDefault();
            submit();
          }}
          placeholder={placeholder}
          aria-label={placeholder}
          className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-[var(--text-placeholder)]"
        />
        {!hasText && (
          <kbd className="inline-flex h-[19px] shrink-0 items-center rounded-[5px] border border-border-subtle bg-surface-subtle px-1.5 font-mono text-[10.5px] font-medium text-muted-foreground">
            ⌘I
          </kbd>
        )}
        <button
          type="submit"
          aria-label={hasText ? "发送提问给 AI" : "打开 AI 问答抽屉"}
          className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[var(--primary)] text-primary-foreground shadow-[0_1px_2px_rgba(15,23,42,0.12),inset_0_1px_0_rgba(255,255,255,0.14)] outline-none transition-[background-color,transform,scale,box-shadow] duration-[160ms] ease-[var(--ease-out)] hover:bg-[var(--primary-hover)] active:scale-[0.97] active:bg-[var(--primary-active)] motion-reduce:active:scale-100 focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ring)]"
        >
          <ArrowUp size={14} aria-hidden="true" />
        </button>
      </form>

      <button
        type="button"
        aria-label="围绕当前内容向 AI 提问"
        onClick={onOpenDrawer}
        className="mx-auto flex h-10 w-full max-w-[460px] cursor-pointer items-center justify-center gap-2 rounded-full border border-[var(--border-control)] bg-surface px-4 text-[13px] font-medium text-foreground shadow-[var(--shadow-card)] outline-none transition-[background-color,border-color,box-shadow,transform,scale] duration-[160ms] ease-[var(--ease-out)] hover:border-[var(--border-hover)] hover:bg-surface-subtle active:scale-[0.97] motion-reduce:active:scale-100 focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ring)] sm:hidden"
      >
        <Sparkles
          size={14}
          className="shrink-0 text-[var(--brand-blue)]"
          aria-hidden="true"
        />
        <span className="truncate">围绕当前内容向 AI 提问</span>
      </button>
    </div>
  );
}
