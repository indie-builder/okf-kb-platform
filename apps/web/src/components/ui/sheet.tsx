import {
  Dialog as UiDialog,
  DialogBackdrop as UiDialogBackdrop,
  DialogClose as UiDialogClose,
  DialogContent as UiDialogContent,
  DialogDescription as UiDialogDescription,
  DialogTitle as UiDialogTitle,
  DialogTrigger as UiDialogTrigger,
} from "@ui-sdk/react/dialog";
import { XIcon } from "lucide-react";
import * as React from "react";
import { cn } from "@/lib/utils";

const Sheet = UiDialog;

type SheetTriggerProps = Omit<
  React.ComponentProps<typeof UiDialogTrigger>,
  "className"
> & {
  className?: string;
  asChild?: boolean;
};

function SheetTrigger({
  asChild = false,
  children,
  render,
  ...props
}: SheetTriggerProps) {
  if (asChild && React.isValidElement(children)) {
    return <UiDialogTrigger render={render ?? children} {...props} />;
  }
  return (
    <UiDialogTrigger render={render} {...props}>
      {children}
    </UiDialogTrigger>
  );
}

type SheetCloseProps = Omit<
  React.ComponentProps<typeof UiDialogClose>,
  "className"
> & {
  className?: string;
  asChild?: boolean;
};

function SheetClose({
  asChild = false,
  children,
  render,
  ...props
}: SheetCloseProps) {
  if (asChild && React.isValidElement(children)) {
    return <UiDialogClose render={render ?? children} {...props} />;
  }
  return (
    <UiDialogClose render={render} {...props}>
      {children}
    </UiDialogClose>
  );
}

type SheetContentProps = Omit<
  React.ComponentProps<typeof UiDialogContent>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
  side?: "top" | "right" | "bottom" | "left";
  showCloseButton?: boolean;
};

function SheetContent({
  className,
  children,
  side = "right",
  showCloseButton = true,
  ...props
}: SheetContentProps) {
  return (
    <>
      <UiDialogBackdrop className="fixed inset-0 z-50 bg-[#0F0F10]/50 transition-opacity duration-200 data-starting-style:opacity-0 data-ending-style:opacity-0" />
      <UiDialogContent
        className={cn(
          "fixed z-50 flex flex-col gap-4 bg-background shadow-lg outline-none transition-[transform,opacity] duration-300 ease-in-out data-starting-style:opacity-0 data-ending-style:opacity-0",
          side === "right" &&
            "inset-y-0 right-0 h-full w-3/4 border-l sm:max-w-sm data-starting-style:translate-x-full data-ending-style:translate-x-full",
          side === "left" &&
            "inset-y-0 left-0 h-full w-3/4 border-r sm:max-w-sm data-starting-style:-translate-x-full data-ending-style:-translate-x-full",
          side === "top" &&
            "inset-x-0 top-0 h-auto border-b data-starting-style:-translate-y-full data-ending-style:-translate-y-full",
          side === "bottom" &&
            "inset-x-0 bottom-0 h-auto border-t data-starting-style:translate-y-full data-ending-style:translate-y-full",
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <UiDialogClose
            aria-label="Close"
            className="absolute top-4 right-4 rounded-[6px] opacity-70 outline-none transition-opacity duration-150 hover:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3782FF] disabled:pointer-events-none data-disabled:pointer-events-none"
          >
            <XIcon className="size-4" aria-hidden="true" />
            <span className="sr-only">Close</span>
          </UiDialogClose>
        )}
      </UiDialogContent>
    </>
  );
}

function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-header"
      className={cn("flex flex-col gap-1.5 p-4", className)}
      {...props}
    />
  );
}

function SheetFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn("mt-auto flex flex-col gap-2 p-4", className)}
      {...props}
    />
  );
}

type SheetTitleProps = Omit<
  React.ComponentProps<typeof UiDialogTitle>,
  "className"
> & {
  className?: string;
};

function SheetTitle({ className, ...props }: SheetTitleProps) {
  return (
    <UiDialogTitle
      className={cn("font-semibold text-foreground", className)}
      {...props}
    />
  );
}

type SheetDescriptionProps = Omit<
  React.ComponentProps<typeof UiDialogDescription>,
  "className"
> & {
  className?: string;
};

function SheetDescription({ className, ...props }: SheetDescriptionProps) {
  return (
    <UiDialogDescription
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  );
}

export {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
};
