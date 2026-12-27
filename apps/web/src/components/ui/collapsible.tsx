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
        "overflow-hidden rounded-[8px] border border-[#EAECEF] bg-[#FAFAFB]",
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
        "flex w-full cursor-pointer items-center gap-1.5 bg-transparent px-2.5 py-1.5 text-left text-xs text-slate-700 outline-none transition-[background-color,color,box-shadow] duration-150 hover:bg-[#F3F4F6] focus-visible:shadow-[inset_0_0_0_1.5px_#3782FF]",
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
      className={cn("border-t border-[#EAECEF] bg-white px-3 py-2", className)}
      {...props}
    />
  );
}

export {
  Collapsible,
  CollapsiblePanel,
  CollapsiblePanel as CollapsibleContent,
  CollapsibleTrigger,
};
