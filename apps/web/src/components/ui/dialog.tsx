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
  instant = false,
  ...props
}: P<typeof UiDialogBackdrop> & { instant?: boolean }) => (
  <UiDialogBackdrop
    data-instant={instant ? "" : undefined}
    className={cn(
      "fixed inset-0 z-40 bg-[#0F0F10]/35",
      instant
        ? "transition-none duration-0"
        : "transition-opacity duration-[200ms] ease-[var(--ease-out)] data-starting-style:opacity-0 data-ending-style:opacity-0 data-ending-style:duration-[150ms] motion-reduce:duration-[120ms]",
      className,
    )}
    {...props}
  />
);

export const DialogContent = ({
  className,
  instant = false,
  ...props
}: P<typeof UiDialogContent> & { instant?: boolean }) => (
  <UiDialogContent
    data-instant={instant ? "" : undefined}
    className={cn(
      "fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-y-auto overscroll-contain rounded-[12px] bg-white p-6 text-[#0F0F10] shadow-[0_0_0_1px_rgba(15,15,16,0.07),0_16px_36px_-8px_rgba(15,15,16,0.16)] outline-none max-[520px]:p-4",
      instant
        ? "transition-none duration-0"
        : "transition-[transform,scale,opacity] duration-[200ms] ease-[var(--ease-out)] data-starting-style:scale-[0.95] data-starting-style:opacity-0 data-ending-style:scale-[0.95] data-ending-style:opacity-0 data-ending-style:duration-[150ms] motion-reduce:transition-opacity motion-reduce:duration-[120ms] motion-reduce:data-starting-style:scale-100 motion-reduce:data-ending-style:scale-100",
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
    className={cn(
      "m-0 text-base font-semibold tracking-[-0.015em] text-[#0F0F10]",
      className,
    )}
    {...props}
  />
);

export const DialogDescription = ({
  className,
  ...props
}: P<typeof UiDialogDescription>) => (
  <UiDialogDescription
    className={cn("m-0 text-[13px] text-[#5C626E]", className)}
    {...props}
  />
);
