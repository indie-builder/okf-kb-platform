import { ArrowDown } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface ConversationContextValue {
  isAtBottom: boolean;
  scrollToBottom: (behavior?: ScrollBehavior) => void;
}

const ConversationContext = createContext<ConversationContextValue>({
  isAtBottom: true,
  scrollToBottom: () => {},
});

interface ConversationProps {
  className?: string;
  children: ReactNode;
}

export function Conversation({ className, children }: ConversationProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [isAtBottom, setIsAtBottom] = useState(true);

  const checkPosition = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    setIsAtBottom(distance < 48);
  }, []);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const observer = new MutationObserver(() => {
      if (isAtBottom) {
        el.scrollTo({ top: el.scrollHeight, behavior: "auto" });
      }
    });
    observer.observe(el, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return () => observer.disconnect();
  }, [isAtBottom]);

  return (
    <ConversationContext.Provider value={{ isAtBottom, scrollToBottom }}>
      <div className={cn("relative flex min-h-0 flex-1 flex-col", className)}>
        <div
          ref={scrollRef}
          onScroll={checkPosition}
          role="log"
          aria-live="polite"
          className="flex min-h-0 flex-1 flex-col overflow-y-auto"
        >
          {children}
        </div>
      </div>
    </ConversationContext.Provider>
  );
}

interface ConversationContentProps {
  className?: string;
  children: ReactNode;
}

export function ConversationContent({
  className,
  children,
}: ConversationContentProps) {
  return (
    <div
      className={cn(
        "mx-auto flex w-full max-w-3xl flex-col gap-5 px-6 py-6 max-[860px]:px-4",
        className,
      )}
    >
      {children}
    </div>
  );
}

interface ConversationEmptyStateProps {
  icon?: ReactNode;
  title: string;
  description?: string;
  className?: string;
  children?: ReactNode;
}

export function ConversationEmptyState({
  icon,
  title,
  description,
  className,
  children,
}: ConversationEmptyStateProps) {
  return (
    <div
      className={cn(
        "mx-auto flex w-full max-w-3xl flex-1 flex-col items-center justify-center gap-5 px-6 py-10 text-center",
        className,
      )}
    >
      <div className="flex flex-col items-center gap-2.5">
        {icon && (
          <div className="flex size-12 items-center justify-center rounded-2xl bg-[#E6F0FF] text-[#256FE8]">
            {icon}
          </div>
        )}
        <h2 className="m-0 text-lg font-bold tracking-tight text-[#0F0F10]">
          {title}
        </h2>
        {description && (
          <p className="m-0 max-w-lg text-[13px] leading-relaxed text-[#6B7280]">
            {description}
          </p>
        )}
      </div>
      {children}
    </div>
  );
}

interface ConversationScrollButtonProps {
  className?: string;
}

export function ConversationScrollButton({
  className,
}: ConversationScrollButtonProps) {
  const { isAtBottom, scrollToBottom } = useContext(ConversationContext);
  if (isAtBottom) return null;

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
      <Button
        variant="outline"
        size="icon-sm"
        className={cn(
          "pointer-events-auto size-8 rounded-full border-[#D8DCE3] bg-white shadow-[0_6px_18px_-4px_rgba(15,15,16,0.16)] hover:bg-[#FAFAFB]",
          className,
        )}
        onClick={() => scrollToBottom("smooth")}
        aria-label="滚动到最新消息"
      >
        <ArrowDown size={14} aria-hidden="true" />
      </Button>
    </div>
  );
}
