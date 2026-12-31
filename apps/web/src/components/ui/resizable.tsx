import {
  createResizableController,
  Resizable as UiResizable,
  ResizableHandle as UiResizableHandle,
  ResizablePanel as UiResizablePanel,
} from "@ui-sdk/react/resizable";
import { GripVerticalIcon } from "lucide-react";
import type * as React from "react";
import { cn } from "@/lib/utils";

type P<T extends React.ElementType> = Omit<
  React.ComponentProps<T>,
  "className"
> & { className?: string };

export const ResizablePanelGroup = ({
  className,
  ...props
}: P<typeof UiResizable>) => (
  <UiResizable
    className={cn(
      "flex h-full w-full data-[orientation=vertical]:flex-col",
      className,
    )}
    {...props}
  />
);

export const ResizablePanel = ({
  className,
  ...props
}: P<typeof UiResizablePanel>) => (
  <UiResizablePanel
    className={cn("min-w-0 min-h-0 overflow-hidden", className)}
    {...props}
  />
);

export const ResizableHandle = ({
  withHandle,
  className,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  ...props
}: Omit<P<typeof UiResizableHandle>, "children"> & {
  withHandle?: boolean;
}) => (
  <UiResizableHandle
    aria-label={ariaLabel ?? (ariaLabelledBy ? undefined : "调整面板尺寸")}
    aria-labelledby={ariaLabelledBy}
    className={cn(
      "group relative z-10 flex w-px shrink-0 touch-none items-center justify-center bg-border transition-colors duration-150 after:pointer-events-none after:absolute after:top-0 after:bottom-0 after:left-1/2 after:w-1.5 after:-translate-x-1/2 after:transition-colors after:duration-150 hover:bg-[#b8c0cc] data-[hovering]:bg-[#b8c0cc] data-[hovering]:after:bg-[#3782FF]/15 data-[dragging]:bg-[#3782FF]/60 data-[dragging]:after:bg-[#3782FF]/25 focus-visible:bg-[#3782FF]/60 focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:outline-hidden data-[disabled]:pointer-events-none data-[disabled]:bg-border data-[disabled]:after:bg-transparent data-[orientation=vertical]:h-px data-[orientation=vertical]:w-full data-[orientation=vertical]:after:top-1/2 data-[orientation=vertical]:after:right-0 data-[orientation=vertical]:after:bottom-auto data-[orientation=vertical]:after:left-0 data-[orientation=vertical]:after:h-1.5 data-[orientation=vertical]:after:w-full data-[orientation=vertical]:after:translate-x-0 data-[orientation=vertical]:after:-translate-y-1/2 [&[data-orientation=vertical]>div]:rotate-90",
      className,
    )}
    {...props}
  >
    {withHandle && (
      <div className="z-10 flex h-4 w-3 items-center justify-center rounded-xs border border-border bg-border text-[#4B5563] transition-colors duration-150 group-data-[hovering]:border-[#b8c0cc] group-data-[dragging]:border-[#3782FF]/60 group-data-[dragging]:bg-[#E6F0FF] group-data-[dragging]:text-[#1B5FD6]">
        <GripVerticalIcon className="size-2.5" aria-hidden />
      </div>
    )}
  </UiResizableHandle>
);

export { createResizableController };
