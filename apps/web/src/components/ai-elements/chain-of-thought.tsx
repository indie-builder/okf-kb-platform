"use client";

import {
  Collapsible,
  CollapsiblePanel as CollapsibleContent,
  CollapsibleTrigger,
} from "@ui-sdk/react/collapsible";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { LucideIcon } from "lucide-react";
import { BrainIcon, ChevronDownIcon, DotIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";

const ChainOfThoughtContext = createContext<{
  isOpen: boolean;
  setIsOpen: (open: boolean) => void;
} | null>(null);

const useChainOfThought = () => {
  const ctx = useContext(ChainOfThoughtContext);
  if (!ctx)
    throw new Error(
      "ChainOfThought components must be used within ChainOfThought",
    );
  return ctx;
};

export const ChainOfThought = memo(
  ({
    className,
    open,
    defaultOpen = false,
    onOpenChange,
    children,
    ...props
  }: ComponentProps<"div"> & {
    open?: boolean;
    defaultOpen?: boolean;
    onOpenChange?: (open: boolean) => void;
  }) => {
    const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
    const isControlled = open !== undefined;
    const isOpen = isControlled ? open : uncontrolledOpen;
    const setIsOpen = useCallback(
      (next: boolean) => {
        if (!isControlled) setUncontrolledOpen(next);
        onOpenChange?.(next);
      },
      [isControlled, onOpenChange],
    );
    const value = useMemo(() => ({ isOpen, setIsOpen }), [isOpen, setIsOpen]);
    return (
      <ChainOfThoughtContext.Provider value={value}>
        <div className={cn("not-prose w-full space-y-4", className)} {...props}>
          {children}
        </div>
      </ChainOfThoughtContext.Provider>
    );
  },
);

export const ChainOfThoughtHeader = memo(
  ({
    className,
    children,
    ...props
  }: Omit<
    ComponentProps<typeof CollapsibleTrigger>,
    "children" | "className"
  > & {
    className?: string;
    children?: ReactNode;
  }) => {
    const { isOpen, setIsOpen } = useChainOfThought();
    return (
      <Collapsible onOpenChange={setIsOpen} open={isOpen}>
        <CollapsibleTrigger
          className={cn(
            "flex w-full cursor-pointer items-center gap-2 text-[13px] text-muted-foreground transition-colors duration-[160ms] ease-[var(--ease-out)] hover:text-foreground",
            className,
          )}
          {...props}
        >
          <BrainIcon className="size-4" />
          <span className="flex-1 text-left">
            {children ?? "Chain of Thought"}
          </span>
          <ChevronDownIcon
            className={cn(
              "size-4 transition-transform duration-[160ms] ease-[var(--ease-out)] motion-reduce:transition-none",
              isOpen ? "rotate-180" : "rotate-0",
            )}
          />
        </CollapsibleTrigger>
      </Collapsible>
    );
  },
);

const STEP_STYLES = {
  active: "text-foreground",
  complete: "text-muted-foreground",
  pending: "text-muted-foreground",
};

export const ChainOfThoughtStep = memo(
  ({
    className,
    icon: Icon = DotIcon,
    label,
    description,
    status = "complete",
    children,
    ...props
  }: ComponentProps<"div"> & {
    icon?: LucideIcon;
    label: ReactNode;
    description?: ReactNode;
    status?: "complete" | "active" | "pending";
  }) => (
    <div
      className={cn(
        "flex gap-2 text-[13px] transition-[opacity,transform] duration-[160ms] ease-[var(--ease-out)] motion-reduce:transition-opacity motion-reduce:duration-[120ms]",
        STEP_STYLES[status],
        className,
      )}
      {...props}
    >
      <div className="relative mt-0.5">
        <Icon className="size-4" />
        <div className="absolute top-7 bottom-0 left-1/2 -mx-px w-px bg-border" />
      </div>
      <div className="flex-1 space-y-2 overflow-hidden">
        <div>{label}</div>
        {description && (
          <div className="text-[12px] text-muted-foreground">{description}</div>
        )}
        {children}
      </div>
    </div>
  ),
);

export const ChainOfThoughtSearchResults = memo(
  ({ className, ...props }: ComponentProps<"div">) => (
    <div
      className={cn("flex flex-wrap items-center gap-2", className)}
      {...props}
    />
  ),
);

export const ChainOfThoughtSearchResult = memo(
  ({ className, ...props }: ComponentProps<typeof Badge>) => (
    <Badge
      className={cn(
        "gap-1 rounded-[6px] border-border-subtle bg-surface-subtle/80 px-2 py-0.5 text-[12px] font-normal text-text-secondary transition-[background-color,border-color,color] duration-[140ms] ease-[var(--ease-out)]",
        className,
      )}
      variant="secondary"
      {...props}
    />
  ),
);

export const ChainOfThoughtContent = memo(
  ({
    className,
    children,
    ...props
  }: Omit<ComponentProps<typeof CollapsibleContent>, "className"> & {
    className?: string;
  }) => {
    const { isOpen } = useChainOfThought();
    return (
      <Collapsible open={isOpen}>
        <CollapsibleContent
          className={cn(
            "mt-2 space-y-3 text-foreground outline-none transition-[opacity,transform,translate] duration-[160ms] ease-[var(--ease-out)] data-starting-style:-translate-y-1 data-starting-style:opacity-0 data-ending-style:-translate-y-1 data-ending-style:opacity-0 motion-reduce:transition-opacity motion-reduce:duration-[120ms] motion-reduce:data-starting-style:translate-y-0 motion-reduce:data-ending-style:translate-y-0",
            className,
          )}
          {...props}
        >
          {children}
        </CollapsibleContent>
      </Collapsible>
    );
  },
);

ChainOfThought.displayName = "ChainOfThought";
ChainOfThoughtHeader.displayName = "ChainOfThoughtHeader";
ChainOfThoughtStep.displayName = "ChainOfThoughtStep";
ChainOfThoughtSearchResults.displayName = "ChainOfThoughtSearchResults";
ChainOfThoughtSearchResult.displayName = "ChainOfThoughtSearchResult";
ChainOfThoughtContent.displayName = "ChainOfThoughtContent";
