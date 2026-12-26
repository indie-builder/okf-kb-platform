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

const Popover = UiPopover;
const PopoverTrigger = UiPopoverTrigger;
const PopoverClose = UiPopoverClose;

type PopoverContentProps = Omit<
  React.ComponentProps<typeof UiPopoverContent>,
  "className"
> & {
  className?: string;
};

function PopoverContent({
  className,
  sideOffset = 8,
  ...props
}: PopoverContentProps) {
  return (
    <UiPopoverContent
      sideOffset={sideOffset}
      className={cn(
        "z-50 flex w-[364px] flex-col gap-3 rounded-xl bg-popover p-4 text-popover-foreground shadow-[0_14px_36px_-6px_rgba(15,15,16,0.2)] ring-1 ring-border outline-none origin-(--transform-origin) transition-[opacity,transform] duration-150 data-starting-style:scale-96 data-starting-style:opacity-0 data-ending-style:scale-96 data-ending-style:opacity-0",
        className,
      )}
      {...props}
    />
  );
}

type PopoverTitleProps = Omit<
  React.ComponentProps<typeof UiPopoverTitle>,
  "className"
> & {
  className?: string;
};

function PopoverTitle({ className, ...props }: PopoverTitleProps) {
  return (
    <UiPopoverTitle
      className={cn(
        "m-0 inline-flex items-center gap-1.5 text-[13px] font-semibold text-foreground",
        className,
      )}
      {...props}
    />
  );
}

type PopoverDescriptionProps = Omit<
  React.ComponentProps<typeof UiPopoverDescription>,
  "className"
> & {
  className?: string;
};

function PopoverDescription({ className, ...props }: PopoverDescriptionProps) {
  return (
    <UiPopoverDescription
      className={cn("m-0 text-xs text-muted-foreground", className)}
      {...props}
    />
  );
}

export {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
};
