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
  <UiDrawerBackdrop className={cn("bg-slate-950/45", className)} {...props} />
);

export const DrawerContent = ({
  className,
  ...props
}: P<typeof UiDrawerContent>) => (
  <UiDrawerContent
    className={cn(
      "flex h-full w-[min(860px,92vw)] flex-col border-l border-border bg-card text-card-foreground shadow-2xl outline-none",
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
    className={cn("m-0 text-base font-bold text-foreground", className)}
    {...props}
  />
);

export const DrawerDescription = ({
  className,
  ...props
}: P<typeof UiDrawerDescription>) => (
  <UiDrawerDescription
    className={cn("m-0 font-mono text-xs text-muted-foreground", className)}
    {...props}
  />
);
