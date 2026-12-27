import {
  Collapsible as UiCollapsible,
  CollapsiblePanel as UiCollapsiblePanel,
  CollapsibleTrigger as UiCollapsibleTrigger,
} from "@ui-sdk/react/collapsible";
import type * as React from "react";
import { cn } from "@/lib/utils";

type P<T extends React.ElementType> = Omit<
  React.ComponentProps<T>,
  "className"
> & { className?: string };

export const Collapsible = ({
  className,
  ...props
}: P<typeof UiCollapsible>) => (
  <UiCollapsible
    className={cn(
      "overflow-hidden rounded-[8px] border border-[#EAECEF] bg-[#FAFAFB]",
      className,
    )}
    {...props}
  />
);

export const CollapsibleTrigger = ({
  className,
  ...props
}: P<typeof UiCollapsibleTrigger>) => (
  <UiCollapsibleTrigger
    className={cn(
      "flex w-full cursor-pointer items-center gap-1.5 bg-transparent px-2.5 py-1.5 text-left text-xs text-slate-700 outline-none transition-[background-color,color,box-shadow] duration-150 hover:bg-[#F3F4F6] focus-visible:shadow-[inset_0_0_0_1.5px_#3782FF]",
      className,
    )}
    {...props}
  />
);

export const CollapsiblePanel = ({
  className,
  ...props
}: P<typeof UiCollapsiblePanel>) => (
  <UiCollapsiblePanel
    className={cn("border-t border-[#EAECEF] bg-white px-3 py-2", className)}
    {...props}
  />
);

export { CollapsiblePanel as CollapsibleContent };
