import {
  Drawer as UiDrawer,
  DrawerBackdrop as UiDrawerBackdrop,
  DrawerClose as UiDrawerClose,
  DrawerContent as UiDrawerContent,
  DrawerDescription as UiDrawerDescription,
  DrawerTitle as UiDrawerTitle,
  DrawerTrigger as UiDrawerTrigger,
} from "@ui-sdk/react/drawer";
import type * as React from "react";
import { cn } from "@/lib/utils";

type P<T extends React.ElementType> = Omit<
  React.ComponentProps<T>,
  "className"
> & { className?: string };

export const Drawer = UiDrawer;
export const DrawerTrigger = UiDrawerTrigger;
export const DrawerClose = UiDrawerClose;

export const DrawerBackdrop = ({
  className,
  ...props
}: P<typeof UiDrawerBackdrop>) => (
  <UiDrawerBackdrop
    className={cn(
      "bg-[#0F0F10]/35 transition-opacity duration-[260ms] ease-[var(--ease-drawer)] data-starting-style:opacity-0 data-ending-style:opacity-0 data-ending-style:duration-[200ms] data-dragging:transition-none motion-reduce:duration-[120ms]",
      className,
    )}
    {...props}
  />
);

export const DrawerContent = ({
  className,
  ...props
}: P<typeof UiDrawerContent>) => (
  <UiDrawerContent
    className={cn(
      "flex h-full w-[min(860px,92vw)] flex-col overscroll-contain border-l border-[#E4E6EB] bg-white pt-[env(safe-area-inset-top,0px)] pb-[env(safe-area-inset-bottom,0px)] text-[#0F0F10] shadow-[0_16px_36px_-8px_rgba(15,15,16,0.16)] outline-none transition-[transform,opacity] duration-[260ms] ease-[var(--ease-drawer)] data-starting-style:opacity-0 data-ending-style:opacity-0 data-ending-style:duration-[200ms] data-dragging:transition-none motion-reduce:transition-opacity motion-reduce:duration-[120ms]",
      className,
    )}
    {...props}
  />
);

export const DrawerTitle = ({
  className,
  ...props
}: P<typeof UiDrawerTitle>) => (
  <UiDrawerTitle
    className={cn(
      "m-0 text-base font-semibold tracking-[-0.015em] text-[#0F0F10]",
      className,
    )}
    {...props}
  />
);

export const DrawerDescription = ({
  className,
  ...props
}: P<typeof UiDrawerDescription>) => (
  <UiDrawerDescription
    className={cn("m-0 font-mono text-xs text-[#5C626E]", className)}
    {...props}
  />
);
