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
      "overflow-hidden rounded-[8px] border border-[#E4E6EB] bg-[#FAFBFD]",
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
      "flex w-full cursor-pointer select-none touch-manipulation items-center gap-1.5 bg-transparent px-2.5 py-1.5 text-left text-xs text-[#474B54] outline-none transition-[background-color,color,box-shadow] duration-[140ms] ease-[var(--ease-out)] hover:bg-[#EFEFF3] hover:text-[#0F0F10] focus-visible:shadow-[inset_0_0_0_1.5px_#3782FF]",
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
    className={cn(
      "h-(--collapsible-panel-height) overflow-hidden border-t border-[#ECEEF2] bg-white px-3 py-2 transition-[height,opacity] duration-[200ms] ease-[var(--ease-out)] data-starting-style:h-0 data-starting-style:opacity-0 data-ending-style:h-0 data-ending-style:opacity-0 motion-reduce:transition-opacity motion-reduce:duration-[120ms] motion-reduce:data-starting-style:h-auto motion-reduce:data-ending-style:h-auto",
      className,
    )}
    {...props}
  />
);

export { CollapsiblePanel as CollapsibleContent };
