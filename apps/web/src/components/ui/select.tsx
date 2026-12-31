import {
  Select as UiSelect,
  SelectContent as UiSelectContent,
  SelectItem as UiSelectItem,
  SelectItemIndicator as UiSelectItemIndicator,
  SelectLabel as UiSelectLabel,
  SelectTrigger as UiSelectTrigger,
  SelectValue as UiSelectValue,
} from "@ui-sdk/react/select";
import { Check, ChevronDown } from "lucide-react";
import type * as React from "react";
import { cn } from "@/lib/utils";

type P<T extends React.ElementType> = Omit<
  React.ComponentProps<T>,
  "className"
> & { className?: string };

export function Select<
  T = string,
  Multiple extends boolean | undefined = false,
>(props: React.ComponentProps<typeof UiSelect<T, Multiple>>) {
  return <UiSelect<T, Multiple> modal={false} {...props} />;
}

export const SelectValue = UiSelectValue;

export const SelectLabel = ({
  className,
  ...props
}: P<typeof UiSelectLabel>) => (
  <UiSelectLabel
    className={cn("text-xs font-medium text-muted-foreground", className)}
    {...props}
  />
);

export const SelectTrigger = ({
  className,
  tone = "default",
  children,
  ...props
}: Omit<P<typeof UiSelectTrigger>, "children"> & {
  tone?: "default" | "sidebar";
  children?: React.ReactNode;
}) => (
  <UiSelectTrigger
    className={cn(
      "inline-flex h-8 w-full cursor-pointer items-center justify-between gap-2 rounded-[8px] border px-2.5 text-[13px] font-medium outline-none transition-[border-color,background-color,box-shadow] duration-150 disabled:cursor-not-allowed disabled:opacity-50 [&[data-open]_svg:last-child]:rotate-180",
      tone === "sidebar"
        ? "border-[#303032] bg-[#161617] text-white hover:border-[#4A4A4D] focus-visible:border-[#3782FF] focus-visible:shadow-[inset_0_0_0_1px_#3782FF] data-open:border-[#3782FF] data-open:shadow-[inset_0_0_0_1px_#3782FF]"
        : "border-[#D8DCE3] bg-white text-[#0F0F10] hover:border-[#B8C0CC] focus-visible:border-[#3782FF] focus-visible:shadow-[inset_0_0_0_1px_#3782FF] data-open:border-[#3782FF] data-open:shadow-[inset_0_0_0_1px_#3782FF]",
      className,
    )}
    {...props}
  >
    <span className="min-w-0 truncate">{children}</span>
    <ChevronDown
      size={14}
      className="shrink-0 opacity-65 transition-transform duration-[160ms] ease-[var(--ease-out)]"
      aria-hidden="true"
    />
  </UiSelectTrigger>
);

export const SelectContent = ({
  className,
  sideOffset = 4,
  ...props
}: P<typeof UiSelectContent>) => (
  <UiSelectContent
    sideOffset={sideOffset}
    className={cn(
      "z-50 max-h-[min(320px,var(--available-height))] min-w-(--anchor-width) overflow-y-auto overscroll-contain rounded-[10px] border border-[#E5E7EB] bg-white p-1 text-[#0F0F10] shadow-[0_8px_24px_-4px_rgba(15,15,16,0.12)] outline-none origin-(--transform-origin) transition-[transform,scale,opacity] duration-[160ms] ease-[var(--ease-out)] data-starting-style:scale-[0.96] data-starting-style:opacity-0 data-ending-style:scale-[0.96] data-ending-style:opacity-0 motion-reduce:transition-opacity motion-reduce:duration-[120ms] motion-reduce:data-starting-style:scale-100 motion-reduce:data-ending-style:scale-100",
      className,
    )}
    {...props}
  />
);

export const SelectItem = ({
  className,
  children,
  ...props
}: Omit<P<typeof UiSelectItem>, "children"> & {
  children?: React.ReactNode;
}) => (
  <UiSelectItem
    className={cn(
      "relative flex cursor-pointer select-none items-center justify-between gap-2 rounded-[7px] px-2.5 py-1.5 text-[13px] font-medium text-[#0F0F10] outline-none transition-colors duration-100 data-highlighted:bg-[#F3F4F6] data-highlighted:text-[#0F0F10] data-selected:bg-[#E6F0FF]/70 data-selected:text-[#1B5FD6] data-selected:data-highlighted:bg-[#E6F0FF] data-disabled:pointer-events-none data-disabled:opacity-50",
      className,
    )}
    {...props}
  >
    <span className="truncate">{children}</span>
    <UiSelectItemIndicator className="inline-flex shrink-0 text-[#3782FF]">
      <Check size={13} aria-hidden="true" />
    </UiSelectItemIndicator>
  </UiSelectItem>
);
