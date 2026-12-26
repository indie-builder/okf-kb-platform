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
        "relative isolate inline-flex items-center gap-0.5 rounded-[8px] border border-[#EAECEF] bg-[#F3F4F6] p-0.5",
        className,
      )}
      {...props}
    >
      <UiSegmentedControlIndicator className="rounded-[6px] border border-[#E5E7EB]/90 bg-white shadow-[0_1px_2px_rgba(15,15,16,0.06)]" />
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
        "relative z-1 inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[6px] px-2.5 py-1 text-xs font-medium text-[#6B7280] outline-none transition-[color,box-shadow] duration-150 hover:text-[#0F0F10] focus-visible:shadow-[inset_0_0_0_1.5px_#3782FF] data-checked:text-[#0F0F10] data-disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

export { SegmentedControl, SegmentedControlItem };
