import {
  SegmentedControl as UiSegmentedControl,
  SegmentedControlIndicator as UiSegmentedControlIndicator,
  SegmentedControlItem as UiSegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import type * as React from "react";
import { cn } from "@/lib/utils";

type SegmentedControlProps = Omit<
  React.ComponentProps<typeof UiSegmentedControl>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
};

function SegmentedControl({
  className,
  children,
  ...props
}: SegmentedControlProps) {
  return (
    <UiSegmentedControl
      className={cn(
        "relative isolate inline-flex items-center gap-0.5 rounded-[10px] border border-border bg-secondary p-0.5",
        className,
      )}
      {...props}
    >
      <UiSegmentedControlIndicator className="rounded-lg bg-card shadow-xs" />
      {children}
    </UiSegmentedControl>
  );
}

type SegmentedControlItemProps = Omit<
  React.ComponentProps<typeof UiSegmentedControlItem>,
  "className"
> & {
  className?: string;
};

function SegmentedControlItem({
  className,
  ...props
}: SegmentedControlItemProps) {
  return (
    <UiSegmentedControlItem
      className={cn(
        "relative z-1 inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1 text-xs font-medium text-muted-foreground outline-none transition-colors duration-150 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-checked:text-foreground data-disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

export { SegmentedControl, SegmentedControlItem };
