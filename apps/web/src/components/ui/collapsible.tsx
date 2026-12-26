import {
  Collapsible as UiCollapsible,
  CollapsiblePanel as UiCollapsiblePanel,
  CollapsibleTrigger as UiCollapsibleTrigger,
} from "@ui-sdk/react/collapsible";
import type * as React from "react";
import { cn } from "@/lib/utils";

type CollapsibleProps = Omit<
  React.ComponentProps<typeof UiCollapsible>,
  "className"
> & {
  className?: string;
};

function Collapsible({ className, ...props }: CollapsibleProps) {
  return (
    <UiCollapsible
      className={cn(
        "overflow-hidden rounded-md border border-border bg-background",
        className,
      )}
      {...props}
    />
  );
}

type CollapsibleTriggerProps = Omit<
  React.ComponentProps<typeof UiCollapsibleTrigger>,
  "className"
> & {
  className?: string;
};

function CollapsibleTrigger({ className, ...props }: CollapsibleTriggerProps) {
  return (
    <UiCollapsibleTrigger
      className={cn(
        "flex w-full cursor-pointer items-center gap-1.5 bg-transparent px-2.5 py-1.5 text-left text-xs text-slate-700 outline-none transition-colors duration-150 hover:bg-secondary/70 focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
      {...props}
    />
  );
}

type CollapsiblePanelProps = Omit<
  React.ComponentProps<typeof UiCollapsiblePanel>,
  "className"
> & {
  className?: string;
};

function CollapsiblePanel({ className, ...props }: CollapsiblePanelProps) {
  return (
    <UiCollapsiblePanel
      className={cn("border-t border-border bg-card px-3 py-2", className)}
      {...props}
    />
  );
}

export { Collapsible, CollapsiblePanel, CollapsibleTrigger };
