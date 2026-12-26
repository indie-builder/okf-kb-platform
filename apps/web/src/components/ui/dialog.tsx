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

const Dialog = UiDialog;
const DialogTrigger = UiDialogTrigger;
const DialogClose = UiDialogClose;

type DialogBackdropProps = Omit<
  React.ComponentProps<typeof UiDialogBackdrop>,
  "className"
> & {
  className?: string;
};

function DialogBackdrop({ className, ...props }: DialogBackdropProps) {
  return (
    <UiDialogBackdrop
      className={cn(
        "fixed inset-0 z-40 bg-[#0F0F10]/50 transition-opacity duration-150 data-starting-style:opacity-0 data-ending-style:opacity-0",
        className,
      )}
      {...props}
    />
  );
}

type DialogContentProps = Omit<
  React.ComponentProps<typeof UiDialogContent>,
  "className"
> & {
  className?: string;
};

function DialogContent({ className, ...props }: DialogContentProps) {
  return (
    <UiDialogContent
      className={cn(
        "fixed top-1/2 left-1/2 z-50 flex w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-2xl bg-card p-6 text-card-foreground shadow-[0_20px_50px_-12px_rgba(15,15,16,0.28)] outline-none transition-[opacity,transform] duration-150 data-starting-style:scale-96 data-starting-style:opacity-0 data-ending-style:scale-96 data-ending-style:opacity-0",
        className,
      )}
      {...props}
    />
  );
}

type DialogTitleProps = Omit<
  React.ComponentProps<typeof UiDialogTitle>,
  "className"
> & {
  className?: string;
};

function DialogTitle({ className, ...props }: DialogTitleProps) {
  return (
    <UiDialogTitle
      className={cn("m-0 text-base font-semibold text-foreground", className)}
      {...props}
    />
  );
}

type DialogDescriptionProps = Omit<
  React.ComponentProps<typeof UiDialogDescription>,
  "className"
> & {
  className?: string;
};

function DialogDescription({ className, ...props }: DialogDescriptionProps) {
  return (
    <UiDialogDescription
      className={cn("m-0 text-[13px] text-muted-foreground", className)}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
};
