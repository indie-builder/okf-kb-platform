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
        "z-50 rounded-lg border border-[#303032] bg-[#0F0F10] px-2.5 py-1 text-xs font-medium text-white shadow-[0_8px_20px_-4px_rgba(15,15,16,0.3)] transition-[opacity,transform] duration-150 data-starting-style:scale-96 data-starting-style:opacity-0 data-ending-style:scale-96 data-ending-style:opacity-0",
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
