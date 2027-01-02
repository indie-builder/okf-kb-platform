import {
  ScrollArea as UiScrollArea,
  ScrollAreaContent as UiScrollAreaContent,
  ScrollAreaCorner as UiScrollAreaCorner,
  ScrollAreaScrollbar as UiScrollAreaScrollbar,
  ScrollAreaThumb as UiScrollAreaThumb,
  ScrollAreaViewport as UiScrollAreaViewport,
} from "@ui-sdk/react/scroll-area";
import * as React from "react";
import { cn } from "@/lib/utils";

type ScrollBarProps = Omit<
  React.ComponentProps<typeof UiScrollAreaScrollbar>,
  "className"
> & { className?: string };

export const ScrollBar = ({
  className,
  orientation = "vertical",
  ...props
}: ScrollBarProps) => (
  <UiScrollAreaScrollbar
    orientation={orientation}
    className={cn(
      "flex touch-none p-0.5 select-none opacity-0 transition-opacity duration-[160ms] ease-[var(--ease-out)] data-visible:opacity-100 data-hovering:opacity-100 data-scrolling:opacity-100",
      orientation === "vertical"
        ? "w-2.5 flex-col border-l border-l-transparent"
        : "h-2.5 border-t border-t-transparent",
      className,
    )}
    {...props}
  >
    <UiScrollAreaThumb className="relative rounded-full bg-[var(--scrollbar-thumb)] data-[orientation=horizontal]:h-full data-[orientation=vertical]:w-full data-dragging:bg-[var(--scrollbar-thumb-active)]" />
  </UiScrollAreaScrollbar>
);

export function ScrollArea({
  className,
  children,
  ...props
}: Omit<React.ComponentProps<typeof UiScrollArea>, "className" | "children"> & {
  className?: string;
  children?: React.ReactNode;
}) {
  const content: React.ReactNode[] = [];
  const bars: React.ReactElement<ScrollBarProps>[] = [];
  React.Children.forEach(children, (child) => {
    if (React.isValidElement<ScrollBarProps>(child) && child.type === ScrollBar)
      bars.push(child);
    else content.push(child);
  });
  const hasVertical = bars.some(
    (b) => (b.props.orientation ?? "vertical") === "vertical",
  );

  return (
    <UiScrollArea
      className={cn("relative overflow-hidden", className)}
      {...props}
    >
      <UiScrollAreaViewport className="size-full rounded-[inherit] outline-none transition-[box-shadow] duration-[160ms] ease-[var(--ease-out)] focus-visible:shadow-[inset_0_0_0_1.5px_var(--ring)]">
        <UiScrollAreaContent className="block w-full min-w-0">
          {content}
        </UiScrollAreaContent>
      </UiScrollAreaViewport>
      {!hasVertical && <ScrollBar />}
      {bars}
      <UiScrollAreaCorner />
    </UiScrollArea>
  );
}
