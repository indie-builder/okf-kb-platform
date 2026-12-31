import {
  Popover as UiPopover,
  PopoverClose as UiPopoverClose,
  PopoverContent as UiPopoverContent,
  PopoverDescription as UiPopoverDescription,
  PopoverTitle as UiPopoverTitle,
  PopoverTrigger as UiPopoverTrigger,
} from "@ui-sdk/react/popover";
import type * as React from "react";
import { cn } from "@/lib/utils";

type P<T extends React.ElementType> = Omit<
  React.ComponentProps<T>,
  "className"
> & { className?: string };

export const Popover = UiPopover;
export const PopoverTrigger = UiPopoverTrigger;
export const PopoverClose = UiPopoverClose;

export const PopoverContent = ({
  className,
  sideOffset = 6,
  ...props
}: P<typeof UiPopoverContent>) => (
  <UiPopoverContent
    sideOffset={sideOffset}
    className={cn(
      "z-50 flex w-[364px] flex-col gap-3 rounded-[12px] border border-[#E5E7EB] bg-white p-4 text-[#0F0F10] shadow-[0_12px_32px_-6px_rgba(15,15,16,0.16)] outline-none origin-(--transform-origin) transition-[transform,scale,opacity] duration-[160ms] ease-[var(--ease-out)] data-starting-style:scale-[0.96] data-starting-style:opacity-0 data-ending-style:scale-[0.96] data-ending-style:opacity-0 motion-reduce:transition-opacity motion-reduce:duration-[120ms] motion-reduce:data-starting-style:scale-100 motion-reduce:data-ending-style:scale-100",
      className,
    )}
    {...props}
  />
);

export const PopoverTitle = ({
  className,
  ...props
}: P<typeof UiPopoverTitle>) => (
  <UiPopoverTitle
    className={cn(
      "m-0 inline-flex items-center gap-1.5 text-[13px] font-semibold text-foreground",
      className,
    )}
    {...props}
  />
);

export const PopoverDescription = ({
  className,
  ...props
}: P<typeof UiPopoverDescription>) => (
  <UiPopoverDescription
    className={cn("m-0 text-xs text-muted-foreground", className)}
    {...props}
  />
);
