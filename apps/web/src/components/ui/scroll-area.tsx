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

type ScrollAreaProps = Omit<
  React.ComponentProps<typeof UiScrollArea>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
};

function ScrollArea({ className, children, ...props }: ScrollAreaProps) {
  const contentChildren: React.ReactNode[] = [];
  const scrollbarChildren: React.ReactElement<ScrollBarProps>[] = [];

  React.Children.forEach(children, (child) => {
    if (
      React.isValidElement<ScrollBarProps>(child) &&
      child.type === ScrollBar
    ) {
      scrollbarChildren.push(child);
    } else {
      contentChildren.push(child);
    }
  });

  const hasVerticalScrollbar = scrollbarChildren.some(
    (child) => (child.props.orientation ?? "vertical") === "vertical",
  );

  return (
    <UiScrollArea
      className={cn("relative overflow-hidden", className)}
      {...props}
    >
      <UiScrollAreaViewport className="size-full rounded-[inherit] outline-none transition-[box-shadow] duration-150 focus-visible:shadow-[inset_0_0_0_1.5px_#3782FF]">
        <UiScrollAreaContent className="block w-full min-w-0">
          {contentChildren}
        </UiScrollAreaContent>
      </UiScrollAreaViewport>
      {!hasVerticalScrollbar && <ScrollBar />}
      {scrollbarChildren}
      <UiScrollAreaCorner />
    </UiScrollArea>
  );
}

type ScrollBarProps = Omit<
  React.ComponentProps<typeof UiScrollAreaScrollbar>,
  "className"
> & {
  className?: string;
};

function ScrollBar({
  className,
  orientation = "vertical",
  ...props
}: ScrollBarProps) {
  return (
    <UiScrollAreaScrollbar
      orientation={orientation}
      className={cn(
        "flex touch-none p-0.5 select-none opacity-0 transition-opacity duration-150 data-visible:opacity-100 data-hovering:opacity-100 data-scrolling:opacity-100",
        orientation === "vertical" &&
          "w-2.5 flex-col border-l border-l-transparent",
        orientation === "horizontal" && "h-2.5 border-t border-t-transparent",
        className,
      )}
      {...props}
    >
      <UiScrollAreaThumb className="relative rounded-full bg-border data-[orientation=horizontal]:h-full data-[orientation=vertical]:w-full data-dragging:bg-muted-foreground/60" />
    </UiScrollAreaScrollbar>
  );
}

export { ScrollArea, ScrollBar };
