import {
  Dialog as UiDialog,
  DialogBackdrop as UiDialogBackdrop,
  DialogClose as UiDialogClose,
  DialogContent as UiDialogContent,
  DialogDescription as UiDialogDescription,
  DialogTitle as UiDialogTitle,
  DialogTrigger as UiDialogTrigger,
} from "@ui-sdk/react/dialog";
import type * as React from "react";
import { cn } from "@/lib/utils";

type P<T extends React.ElementType> = Omit<
  React.ComponentProps<T>,
  "className"
> & { className?: string };

export const Dialog = UiDialog;
export const DialogTrigger = UiDialogTrigger;
export const DialogClose = UiDialogClose;

export const DialogBackdrop = ({
  className,
  ...props
}: P<typeof UiDialogBackdrop>) => (
  <UiDialogBackdrop
    className={cn(
      "fixed inset-0 z-40 bg-[#0F0F10]/50 transition-opacity duration-150 data-starting-style:opacity-0 data-ending-style:opacity-0",
      className,
    )}
    {...props}
  />
);

export const DialogContent = ({
  className,
  ...props
}: P<typeof UiDialogContent>) => (
  <UiDialogContent
    className={cn(
      "fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-y-auto max-w-md -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-2xl bg-card p-6 text-card-foreground max-[520px]:p-4 shadow-[0_20px_50px_-12px_rgba(15,15,16,0.28)] outline-none transition-[opacity,transform] duration-150 data-starting-style:scale-96 data-starting-style:opacity-0 data-ending-style:scale-96 data-ending-style:opacity-0",
      className,
    )}
    {...props}
  />
);

export const DialogTitle = ({
  className,
  ...props
}: P<typeof UiDialogTitle>) => (
  <UiDialogTitle
    className={cn("m-0 text-base font-semibold text-foreground", className)}
    {...props}
  />
);

export const DialogDescription = ({
  className,
  ...props
}: P<typeof UiDialogDescription>) => (
  <UiDialogDescription
    className={cn("m-0 text-[13px] text-muted-foreground", className)}
    {...props}
  />
);
