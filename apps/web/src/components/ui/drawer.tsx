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

const Drawer = UiDrawer;
const DrawerTrigger = UiDrawerTrigger;
const DrawerClose = UiDrawerClose;

type DrawerBackdropProps = Omit<
  React.ComponentProps<typeof UiDrawerBackdrop>,
  "className"
> & {
  className?: string;
};

function DrawerBackdrop({ className, ...props }: DrawerBackdropProps) {
  return (
    <UiDrawerBackdrop className={cn("bg-slate-950/45", className)} {...props} />
  );
}

type DrawerContentProps = Omit<
  React.ComponentProps<typeof UiDrawerContent>,
  "className"
> & {
  className?: string;
};

function DrawerContent({ className, ...props }: DrawerContentProps) {
  return (
    <UiDrawerContent
      className={cn(
        "flex h-full w-[min(860px,92vw)] flex-col border-l border-border bg-card text-card-foreground shadow-2xl outline-none",
        className,
      )}
      {...props}
    />
  );
}

type DrawerTitleProps = Omit<
  React.ComponentProps<typeof UiDrawerTitle>,
  "className"
> & {
  className?: string;
};

function DrawerTitle({ className, ...props }: DrawerTitleProps) {
  return (
    <UiDrawerTitle
      className={cn("m-0 text-base font-bold text-foreground", className)}
      {...props}
    />
  );
}

type DrawerDescriptionProps = Omit<
  React.ComponentProps<typeof UiDrawerDescription>,
  "className"
> & {
  className?: string;
};

function DrawerDescription({ className, ...props }: DrawerDescriptionProps) {
  return (
    <UiDrawerDescription
      className={cn("m-0 font-mono text-xs text-muted-foreground", className)}
      {...props}
    />
  );
}

export {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
  DrawerTrigger,
};
