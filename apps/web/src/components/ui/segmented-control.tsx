import {
  SegmentedControl as UiSegmentedControl,
  SegmentedControlIndicator as UiSegmentedControlIndicator,
  SegmentedControlItem as UiSegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import type * as React from "react";
import { cn } from "@/lib/utils";

type P<T extends React.ElementType> = Omit<
  React.ComponentProps<T>,
  "className"
> & { className?: string };

export const SegmentedControl = ({
  className,
  children,
  ...props
}: Omit<P<typeof UiSegmentedControl>, "children"> & {
  children?: React.ReactNode;
}) => (
  <UiSegmentedControl
    className={cn(
      "relative isolate inline-flex items-center gap-0.5 rounded-[7px] border border-border bg-surface-subtle p-0.5",
      className,
    )}
    {...props}
  >
    <UiSegmentedControlIndicator className="rounded-[5px] border border-border bg-surface shadow-[0_1px_2px_rgba(20,21,23,0.06)]" />
    {children}
  </UiSegmentedControl>
);

export const SegmentedControlItem = ({
  className,
  ...props
}: P<typeof UiSegmentedControlItem>) => (
  <UiSegmentedControlItem
    className={cn(
      "relative z-1 inline-flex cursor-pointer select-none touch-manipulation items-center gap-1.5 whitespace-nowrap rounded-[5px] px-2.5 py-1 text-xs font-medium text-muted-foreground outline-none transition-[color,box-shadow] duration-[150ms] ease-[var(--ease-out)] hover:text-foreground focus-visible:shadow-[inset_0_0_0_1.5px_var(--ring)] data-checked:text-foreground data-disabled:opacity-50",
      className,
    )}
    {...props}
  />
);
