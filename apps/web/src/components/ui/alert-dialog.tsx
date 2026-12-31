import {
  AlertDialog as UiAlertDialog,
  AlertDialogBackdrop as UiAlertDialogBackdrop,
  AlertDialogClose as UiAlertDialogClose,
  AlertDialogContent as UiAlertDialogContent,
  AlertDialogDescription as UiAlertDialogDescription,
  AlertDialogTitle as UiAlertDialogTitle,
  AlertDialogTrigger as UiAlertDialogTrigger,
} from "@ui-sdk/react/alert-dialog";
import type * as React from "react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type P<T extends React.ElementType> = Omit<
  React.ComponentProps<T>,
  "className"
> & { className?: string };

export const AlertDialog = UiAlertDialog;
export const AlertDialogTrigger = UiAlertDialogTrigger;

export const AlertDialogBackdrop = ({
  className,
  ...props
}: P<typeof UiAlertDialogBackdrop>) => (
  <UiAlertDialogBackdrop
    className={cn(
      "fixed inset-0 z-50 bg-[#0F0F10]/35 transition-opacity duration-[200ms] ease-[var(--ease-out)] data-starting-style:opacity-0 data-ending-style:opacity-0 data-ending-style:duration-[150ms] motion-reduce:duration-[120ms]",
      className,
    )}
    {...props}
  />
);

export const AlertDialogContent = ({
  className,
  ...props
}: P<typeof UiAlertDialogContent>) => (
  <UiAlertDialogContent
    className={cn(
      "fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-y-auto overscroll-contain rounded-[12px] bg-white p-6 text-[#0F0F10] shadow-[0_0_0_1px_rgba(15,15,16,0.07),0_16px_36px_-8px_rgba(15,15,16,0.16)] outline-none transition-[transform,scale,opacity] duration-[200ms] ease-[var(--ease-out)] data-starting-style:scale-[0.95] data-starting-style:opacity-0 data-ending-style:scale-[0.95] data-ending-style:opacity-0 data-ending-style:duration-[150ms] motion-reduce:transition-opacity motion-reduce:duration-[120ms] motion-reduce:data-starting-style:scale-100 motion-reduce:data-ending-style:scale-100",
      className,
    )}
    {...props}
  />
);

export const AlertDialogTitle = ({
  className,
  ...props
}: P<typeof UiAlertDialogTitle>) => (
  <UiAlertDialogTitle
    className={cn(
      "m-0 text-base font-semibold tracking-[-0.015em] text-[#0F0F10]",
      className,
    )}
    {...props}
  />
);

export const AlertDialogDescription = ({
  className,
  ...props
}: P<typeof UiAlertDialogDescription>) => (
  <UiAlertDialogDescription
    className={cn(
      "m-0 text-[13px] leading-relaxed text-[#5C626E] [overflow-wrap:anywhere]",
      className,
    )}
    {...props}
  />
);

export const AlertDialogClose = ({
  className,
  destructive,
  value,
  ...props
}: P<typeof UiAlertDialogClose> & { destructive?: boolean }) => (
  <UiAlertDialogClose
    value={value}
    className={cn(
      buttonVariants({
        variant: destructive || value === "confirm" ? "destructive" : "outline",
        size: "sm",
      }),
      className,
    )}
    {...props}
  />
);
