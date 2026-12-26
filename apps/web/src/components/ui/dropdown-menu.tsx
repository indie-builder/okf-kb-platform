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

const DropdownMenu = UiMenu;
const DropdownMenuGroup = UiMenuGroup;

type DropdownMenuTriggerProps = Omit<
  React.ComponentProps<typeof UiMenuTrigger>,
  "className"
> & {
  className?: string;
};

function DropdownMenuTrigger({
  className,
  ...props
}: DropdownMenuTriggerProps) {
  return (
    <UiMenuTrigger
      className={cn(
        "inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-[#6B7280] outline-none transition-[background-color,color] duration-150 hover:bg-[#F1F2F4] hover:text-[#0F0F10] focus-visible:ring-2 focus-visible:ring-ring data-open:bg-[#F1F2F4] data-open:text-[#0F0F10] disabled:pointer-events-none disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

type DropdownMenuContentProps = Omit<
  React.ComponentProps<typeof UiMenuContent>,
  "className"
> & {
  className?: string;
};

function DropdownMenuContent({
  className,
  align = "end",
  sideOffset = 6,
  ...props
}: DropdownMenuContentProps) {
  return (
    <UiMenuContent
      align={align}
      sideOffset={sideOffset}
      className={cn(
        "z-50 min-w-[168px] overflow-hidden rounded-xl bg-popover p-1 text-popover-foreground shadow-[0_12px_28px_-4px_rgba(15,15,16,0.18)] ring-1 ring-border outline-none origin-(--transform-origin) transition-[opacity,transform] duration-150 data-starting-style:scale-96 data-starting-style:opacity-0 data-ending-style:scale-96 data-ending-style:opacity-0",
        className,
      )}
      {...props}
    />
  );
}

type DropdownMenuItemProps = Omit<
  React.ComponentProps<typeof UiMenuItem>,
  "className"
> & {
  className?: string;
};

function DropdownMenuItem({
  className,
  destructive,
  ...props
}: DropdownMenuItemProps) {
  return (
    <UiMenuItem
      destructive={destructive}
      className={cn(
        "flex cursor-pointer select-none items-center gap-2 rounded-lg px-2.5 py-1.5 text-[13px] font-medium outline-none transition-colors duration-100 data-disabled:pointer-events-none data-disabled:opacity-50",
        destructive
          ? "text-[#B42318] data-highlighted:bg-[#FEF3F2] data-highlighted:text-[#B42318]"
          : "text-foreground data-highlighted:bg-accent data-highlighted:text-accent-foreground",
        className,
      )}
      {...props}
    />
  );
}

type DropdownMenuLabelProps = Omit<
  React.ComponentProps<typeof UiMenuGroupLabel>,
  "className"
> & {
  className?: string;
};

function DropdownMenuLabel({ className, ...props }: DropdownMenuLabelProps) {
  return (
    <UiMenuGroupLabel
      className={cn(
        "px-2.5 py-1 text-[11px] font-semibold text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

type DropdownMenuSeparatorProps = Omit<
  React.ComponentProps<typeof UiMenuSeparator>,
  "className"
> & {
  className?: string;
};

function DropdownMenuSeparator({
  className,
  ...props
}: DropdownMenuSeparatorProps) {
  return (
    <UiMenuSeparator
      className={cn("my-1 h-px bg-border", className)}
      {...props}
    />
  );
}

export {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
};
