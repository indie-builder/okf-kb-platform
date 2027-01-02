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

const SIDE_CLS = {
  right:
    "inset-y-0 right-0 h-full w-[384px] border-l border-border data-starting-style:translate-x-full data-ending-style:translate-x-full motion-reduce:data-starting-style:translate-x-0 motion-reduce:data-ending-style:translate-x-0",
  left: "inset-y-0 left-0 h-full w-[384px] border-r border-border data-starting-style:-translate-x-full data-ending-style:-translate-x-full motion-reduce:data-starting-style:translate-x-0 motion-reduce:data-ending-style:translate-x-0",
  top: "inset-x-0 top-0 h-auto border-b border-border data-starting-style:-translate-y-full data-ending-style:-translate-y-full motion-reduce:data-starting-style:translate-y-0 motion-reduce:data-ending-style:translate-y-0",
  bottom:
    "inset-x-0 bottom-0 h-auto border-t border-border data-starting-style:translate-y-full data-ending-style:translate-y-full motion-reduce:data-starting-style:translate-y-0 motion-reduce:data-ending-style:translate-y-0",
};

export function SheetContent({
  className,
  children,
  side = "right",
  showCloseButton = true,
  instant = false,
  ...props
}: Omit<P<typeof UiDialogContent>, "children"> & {
  children?: React.ReactNode;
  side?: keyof typeof SIDE_CLS;
  showCloseButton?: boolean;
  instant?: boolean;
}) {
  return (
    <>
      <UiDialogBackdrop
        data-instant={instant ? "" : undefined}
        className={cn(
          "fixed inset-0 z-50 bg-[var(--overlay-scrim)]",
          instant
            ? "transition-none duration-0"
            : "transition-opacity duration-[260ms] ease-[var(--ease-drawer)] data-starting-style:opacity-0 data-ending-style:opacity-0 data-ending-style:duration-[200ms] motion-reduce:duration-[120ms]",
        )}
      />
      <UiDialogContent
        data-sheet=""
        data-instant={instant ? "" : undefined}
        className={cn(
          "fixed z-50 flex flex-col gap-4 overscroll-contain bg-surface text-foreground shadow-[var(--shadow-drawer)] outline-none",
          instant
            ? "transition-none duration-0"
            : "transition-[transform,translate,opacity] duration-[260ms] ease-[var(--ease-drawer)] data-starting-style:opacity-0 data-ending-style:opacity-0 data-ending-style:duration-[200ms] motion-reduce:transition-opacity motion-reduce:duration-[120ms]",
          SIDE_CLS[side],
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <UiDialogClose
            aria-label="Close"
            className="absolute top-3.5 right-3.5 inline-flex size-7 items-center justify-center rounded-[8px] text-muted-foreground outline-none transition-[transform,scale,background-color,color] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.97] motion-reduce:active:scale-100 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ring)] disabled:pointer-events-none data-disabled:pointer-events-none"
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
    className={cn("font-semibold tracking-normal text-foreground", className)}
    {...props}
  />
);

export const SheetDescription = ({
  className,
  ...props
}: P<typeof UiDialogDescription>) => (
  <UiDialogDescription
    className={cn("text-[13px] text-muted-foreground", className)}
    {...props}
  />
);
