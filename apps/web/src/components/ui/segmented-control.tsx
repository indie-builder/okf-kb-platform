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
      "relative isolate inline-flex items-center gap-0.5 rounded-[7px] border border-[#E4E6EB] bg-[#F2F4F7] p-0.5",
      className,
    )}
    {...props}
  >
    <UiSegmentedControlIndicator className="rounded-[5px] border border-[#E4E6EB]/90 bg-white shadow-[0_1px_2px_rgba(15,15,16,0.06)]" />
    {children}
  </UiSegmentedControl>
);

export const SegmentedControlItem = ({
  className,
  ...props
}: P<typeof UiSegmentedControlItem>) => (
  <UiSegmentedControlItem
    className={cn(
      "relative z-1 inline-flex cursor-pointer select-none touch-manipulation items-center gap-1.5 whitespace-nowrap rounded-[5px] px-2.5 py-1 text-xs font-medium text-[#5C626E] outline-none transition-[color,box-shadow] duration-[150ms] ease-[var(--ease-out)] hover:text-[#0F0F10] focus-visible:shadow-[inset_0_0_0_1.5px_#3782FF] data-checked:text-[#0F0F10] data-disabled:opacity-50",
      className,
    )}
    {...props}
  />
);
