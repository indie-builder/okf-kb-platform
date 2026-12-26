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

const AlertDialog = UiAlertDialog;
const AlertDialogTrigger = UiAlertDialogTrigger;

type AlertDialogBackdropProps = Omit<
  React.ComponentProps<typeof UiAlertDialogBackdrop>,
  "className"
> & {
  className?: string;
};

function AlertDialogBackdrop({
  className,
  ...props
}: AlertDialogBackdropProps) {
  return (
    <UiAlertDialogBackdrop
      className={cn(
        "fixed inset-0 z-50 bg-[#0F0F10]/55 transition-opacity duration-150 data-starting-style:opacity-0 data-ending-style:opacity-0",
        className,
      )}
      {...props}
    />
  );
}

type AlertDialogContentProps = Omit<
  React.ComponentProps<typeof UiAlertDialogContent>,
  "className"
> & {
  className?: string;
};

function AlertDialogContent({ className, ...props }: AlertDialogContentProps) {
  return (
    <UiAlertDialogContent
      className={cn(
        "fixed top-1/2 left-1/2 z-50 flex w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-2xl bg-card p-6 text-card-foreground shadow-[0_20px_50px_-12px_rgba(15,15,16,0.28)] outline-none transition-[opacity,transform] duration-150 data-starting-style:scale-96 data-starting-style:opacity-0 data-ending-style:scale-96 data-ending-style:opacity-0",
        className,
      )}
      {...props}
    />
  );
}

type AlertDialogTitleProps = Omit<
  React.ComponentProps<typeof UiAlertDialogTitle>,
  "className"
> & {
  className?: string;
};

function AlertDialogTitle({ className, ...props }: AlertDialogTitleProps) {
  return (
    <UiAlertDialogTitle
      className={cn("m-0 text-base font-bold text-foreground", className)}
      {...props}
    />
  );
}

type AlertDialogDescriptionProps = Omit<
  React.ComponentProps<typeof UiAlertDialogDescription>,
  "className"
> & {
  className?: string;
};

function AlertDialogDescription({
  className,
  ...props
}: AlertDialogDescriptionProps) {
  return (
    <UiAlertDialogDescription
      className={cn("m-0 text-[13px] text-muted-foreground", className)}
      {...props}
    />
  );
}

type AlertDialogCloseProps = Omit<
  React.ComponentProps<typeof UiAlertDialogClose>,
  "className"
> & {
  className?: string;
  destructive?: boolean;
};

function AlertDialogClose({
  className,
  destructive,
  value,
  ...props
}: AlertDialogCloseProps) {
  return (
    <UiAlertDialogClose
      value={value}
      className={cn(
        buttonVariants({
          variant:
            destructive || value === "confirm" ? "destructive" : "outline",
          size: "sm",
        }),
        className,
      )}
      {...props}
    />
  );
}

export {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
};
