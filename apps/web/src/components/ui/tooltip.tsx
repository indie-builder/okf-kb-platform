import {
  Tooltip as UiTooltip,
  TooltipContent as UiTooltipContent,
  TooltipTrigger as UiTooltipTrigger,
} from "@ui-sdk/react/tooltip";
import type * as React from "react";
import { cn } from "@/lib/utils";

const Tooltip = UiTooltip;
const TooltipTrigger = UiTooltipTrigger;

type TooltipContentProps = Omit<
  React.ComponentProps<typeof UiTooltipContent>,
  "className"
> & {
  className?: string;
};

function TooltipContent({
  className,
  sideOffset = 6,
  ...props
}: TooltipContentProps) {
  return (
    <UiTooltipContent
      sideOffset={sideOffset}
      className={cn(
        "z-50 origin-(--transform-origin) rounded-[8px] bg-[var(--tooltip-bg)] px-2.5 py-1 text-[12px] font-medium text-[var(--tooltip-fg)] shadow-[0_4px_12px_-2px_rgba(15,23,42,0.28)] transition-[transform,scale,opacity] duration-[125ms] ease-[var(--ease-out)] data-starting-style:scale-[0.97] data-starting-style:opacity-0 data-ending-style:scale-[0.97] data-ending-style:opacity-0 data-instant:transition-none data-instant:duration-0 motion-reduce:transition-opacity motion-reduce:duration-[120ms] motion-reduce:data-starting-style:scale-100 motion-reduce:data-ending-style:scale-100",
        className,
      )}
      {...props}
    />
  );
}

function TooltipProvider({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}

export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger };
