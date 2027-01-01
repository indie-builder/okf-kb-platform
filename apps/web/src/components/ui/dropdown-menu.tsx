import {
  Menu as UiMenu,
  MenuContent as UiMenuContent,
  MenuGroup as UiMenuGroup,
  MenuGroupLabel as UiMenuGroupLabel,
  MenuItem as UiMenuItem,
  MenuSeparator as UiMenuSeparator,
  MenuTrigger as UiMenuTrigger,
} from "@ui-sdk/react/menu";
import type * as React from "react";
import { cn } from "@/lib/utils";

type P<T extends React.ElementType> = Omit<
  React.ComponentProps<T>,
  "className"
> & { className?: string };

export const DropdownMenu = ({
  modal = false,
  ...props
}: React.ComponentProps<typeof UiMenu>) => <UiMenu modal={modal} {...props} />;

export const DropdownMenuGroup = UiMenuGroup;

export const DropdownMenuTrigger = ({
  className,
  ...props
}: P<typeof UiMenuTrigger>) => (
  <UiMenuTrigger
    className={cn(
      "inline-flex size-7 cursor-pointer select-none touch-manipulation items-center justify-center rounded-[6px] text-muted-foreground outline-none transition-[background-color,border-color,color,box-shadow] duration-[140ms] ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground focus-visible:shadow-[inset_0_0_0_1.5px_var(--ring)] data-open:bg-surface-hover data-open:text-foreground disabled:pointer-events-none disabled:opacity-50",
      className,
    )}
    {...props}
  />
);

export const DropdownMenuContent = ({
  className,
  align = "end",
  sideOffset = 4,
  ...props
}: P<typeof UiMenuContent>) => (
  <UiMenuContent
    align={align}
    sideOffset={sideOffset}
    className={cn(
      "z-50 min-w-[168px] max-h-[min(calc(100dvh-1rem),var(--available-height))] max-w-[calc(100vw-1rem)] overflow-x-hidden overflow-y-auto overscroll-contain rounded-[10px] border border-border bg-surface p-1 text-foreground shadow-[var(--shadow-popover)] outline-none origin-(--transform-origin) transition-[transform,scale,opacity] duration-[160ms] ease-[var(--ease-out)] data-starting-style:scale-[0.96] data-starting-style:opacity-0 data-ending-style:scale-[0.96] data-ending-style:opacity-0 motion-reduce:transition-opacity motion-reduce:duration-[120ms] motion-reduce:data-starting-style:scale-100 motion-reduce:data-ending-style:scale-100",
      className,
    )}
    {...props}
  />
);

export const DropdownMenuItem = ({
  className,
  destructive,
  ...props
}: P<typeof UiMenuItem>) => (
  <UiMenuItem
    destructive={destructive}
    className={cn(
      "flex cursor-pointer select-none items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-[13px] font-medium outline-none transition-colors duration-100 data-disabled:pointer-events-none data-disabled:opacity-50",
      destructive
        ? "text-err data-highlighted:bg-err-bg data-highlighted:text-err"
        : "text-foreground data-highlighted:bg-surface-hover data-highlighted:text-foreground",
      className,
    )}
    {...props}
  />
);

export const DropdownMenuLabel = ({
  className,
  ...props
}: P<typeof UiMenuGroupLabel>) => (
  <UiMenuGroupLabel
    className={cn(
      "px-2.5 py-1 text-xs font-semibold text-muted-foreground",
      className,
    )}
    {...props}
  />
);

export const DropdownMenuSeparator = ({
  className,
  ...props
}: P<typeof UiMenuSeparator>) => (
  <UiMenuSeparator
    className={cn("my-1 h-px bg-border-subtle", className)}
    {...props}
  />
);
