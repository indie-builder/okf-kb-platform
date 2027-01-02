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
      "relative isolate inline-flex items-center gap-0.5 rounded-[8px] border border-border bg-surface-muted p-0.5",
      className,
    )}
    {...props}
  >
    <UiSegmentedControlIndicator className="rounded-[6px] bg-surface shadow-[var(--shadow-pill)]" />
    {children}
  </UiSegmentedControl>
);

export const SegmentedControlItem = ({
  className,
  ...props
}: P<typeof UiSegmentedControlItem>) => (
  <UiSegmentedControlItem
    className={cn(
      "relative z-1 inline-flex cursor-pointer select-none items-center gap-1.5 whitespace-nowrap rounded-[6px] px-2.5 py-1 text-[12px] font-medium text-muted-foreground outline-none transition-[transform,scale,color,box-shadow] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.97] motion-reduce:active:scale-100 [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground focus-visible:shadow-[inset_0_0_0_1.5px_var(--ring)] data-checked:text-foreground data-disabled:opacity-50 data-disabled:active:scale-100",
      className,
    )}
    {...props}
  />
);
