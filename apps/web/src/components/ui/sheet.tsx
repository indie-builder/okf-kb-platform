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
    "inset-y-0 right-0 h-full w-3/4 border-l border-[#E4E6EB] sm:max-w-sm data-starting-style:translate-x-full data-ending-style:translate-x-full motion-reduce:data-starting-style:translate-x-0 motion-reduce:data-ending-style:translate-x-0",
  left: "inset-y-0 left-0 h-full w-3/4 border-r border-[#E4E6EB] sm:max-w-sm data-starting-style:-translate-x-full data-ending-style:-translate-x-full motion-reduce:data-starting-style:translate-x-0 motion-reduce:data-ending-style:translate-x-0",
  top: "inset-x-0 top-0 h-auto border-b border-[#E4E6EB] data-starting-style:-translate-y-full data-ending-style:-translate-y-full motion-reduce:data-starting-style:translate-y-0 motion-reduce:data-ending-style:translate-y-0",
  bottom:
    "inset-x-0 bottom-0 h-auto border-t border-[#E4E6EB] data-starting-style:translate-y-full data-ending-style:translate-y-full motion-reduce:data-starting-style:translate-y-0 motion-reduce:data-ending-style:translate-y-0",
};

const SAFE_AREA_CLS = {
  right:
    "pt-[env(safe-area-inset-top,0px)] pb-[env(safe-area-inset-bottom,0px)] pr-[env(safe-area-inset-right,0px)]",
  left: "pt-[env(safe-area-inset-top,0px)] pb-[env(safe-area-inset-bottom,0px)] pl-[env(safe-area-inset-left,0px)]",
  top: "pt-[env(safe-area-inset-top,0px)] pl-[env(safe-area-inset-left,0px)] pr-[env(safe-area-inset-right,0px)]",
  bottom:
    "pb-[env(safe-area-inset-bottom,0px)] pl-[env(safe-area-inset-left,0px)] pr-[env(safe-area-inset-right,0px)]",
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
      <UiDialogBackdrop className="fixed inset-0 z-50 bg-[#0F0F10]/35 transition-opacity duration-[260ms] ease-[var(--ease-drawer)] data-starting-style:opacity-0 data-ending-style:opacity-0 data-ending-style:duration-[200ms] motion-reduce:duration-[120ms]" />
      <UiDialogContent
        data-sheet=""
        className={cn(
          "fixed z-50 flex flex-col gap-4 overscroll-contain bg-white text-[#0F0F10] shadow-[0_16px_36px_-8px_rgba(15,15,16,0.16)] outline-none transition-[transform,translate,opacity] duration-[260ms] ease-[var(--ease-drawer)] data-starting-style:opacity-0 data-ending-style:opacity-0 data-ending-style:duration-[200ms] motion-reduce:transition-opacity motion-reduce:duration-[120ms]",
          SIDE_CLS[side],
          className,
          SAFE_AREA_CLS[side],
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <UiDialogClose
            aria-label="Close"
            className={cn(
              "absolute inline-flex size-7 items-center justify-center rounded-[6px] text-[#5C626E] outline-none transition-colors duration-[140ms] ease-[var(--ease-out)] hover:bg-[#EFEFF3] hover:text-[#0F0F10] focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand-blue)] disabled:pointer-events-none data-disabled:pointer-events-none",
              side === "bottom"
                ? "top-3.5"
                : "top-[calc(0.875rem+env(safe-area-inset-top,0px))]",
              side === "left"
                ? "right-3.5"
                : "right-[calc(0.875rem+env(safe-area-inset-right,0px))]",
            )}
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
    className={cn("font-semibold text-[#0F0F10]", className)}
    {...props}
  />
);

export const SheetDescription = ({
  className,
  ...props
}: P<typeof UiDialogDescription>) => (
  <UiDialogDescription
    className={cn("text-sm text-[#5C626E]", className)}
    {...props}
  />
);
