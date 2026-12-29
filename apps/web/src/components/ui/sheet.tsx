import {
  Dialog as UiDialog,
  DialogBackdrop as UiDialogBackdrop,
  DialogClose as UiDialogClose,
  DialogContent as UiDialogContent,
  DialogDescription as UiDialogDescription,
  DialogTitle as UiDialogTitle,
} from "@ui-sdk/react/dialog";
import { XIcon } from "lucide-react";
import * as React from "react";
import { cn } from "@/lib/utils";

type P<T extends React.ElementType> = Omit<
  React.ComponentProps<T>,
  "className"
> & { className?: string };

export const Sheet = UiDialog;

export function SheetClose({
  asChild = false,
  children,
  render,
  ...props
}: P<typeof UiDialogClose> & { asChild?: boolean }) {
  if (asChild && React.isValidElement(children)) {
    return <UiDialogClose render={render ?? children} {...props} />;
  }
  return (
    <UiDialogClose render={render} {...props}>
      {children}
    </UiDialogClose>
  );
}

const SIDE_CLS = {
  right:
    "inset-y-0 right-0 h-full w-3/4 border-l sm:max-w-sm data-starting-style:translate-x-full data-ending-style:translate-x-full",
  left: "inset-y-0 left-0 h-full w-3/4 border-r sm:max-w-sm data-starting-style:-translate-x-full data-ending-style:-translate-x-full",
  top: "inset-x-0 top-0 h-auto border-b data-starting-style:-translate-y-full data-ending-style:-translate-y-full",
  bottom:
    "inset-x-0 bottom-0 h-auto border-t data-starting-style:translate-y-full data-ending-style:translate-y-full",
};

export function SheetContent({
  className,
  children,
  side = "right",
  showCloseButton = true,
  ...props
}: Omit<P<typeof UiDialogContent>, "children"> & {
  children?: React.ReactNode;
  side?: keyof typeof SIDE_CLS;
  showCloseButton?: boolean;
}) {
  return (
    <>
      <UiDialogBackdrop className="fixed inset-0 z-50 bg-[#0F0F10]/50 transition-opacity duration-200 data-starting-style:opacity-0 data-ending-style:opacity-0" />
      <UiDialogContent
        className={cn(
          "fixed z-50 flex flex-col gap-4 bg-background shadow-lg outline-none transition-[transform,opacity] duration-300 ease-in-out data-starting-style:opacity-0 data-ending-style:opacity-0",
          SIDE_CLS[side],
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

export const SheetHeader = ({
  className,
  ...props
}: React.ComponentProps<"div">) => (
  <div
    data-slot="sheet-header"
    className={cn("flex flex-col gap-1.5 p-4", className)}
    {...props}
  />
);

export const SheetTitle = ({
  className,
  ...props
}: P<typeof UiDialogTitle>) => (
  <UiDialogTitle
    className={cn("font-semibold text-foreground", className)}
    {...props}
  />
);

export const SheetDescription = ({
  className,
  ...props
}: P<typeof UiDialogDescription>) => (
  <UiDialogDescription
    className={cn("text-sm text-muted-foreground", className)}
    {...props}
  />
);
