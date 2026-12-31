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
    className={cn("text-xs font-medium text-[#5C626E]", className)}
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
      "inline-flex h-8 w-full cursor-pointer items-center justify-between gap-2 rounded-[6px] border border-[var(--border-control)] bg-white px-2.5 text-[13px] font-medium text-[#0F0F10] outline-none transition-[border-color,background-color,box-shadow] duration-150 hover:border-[#5C626E] focus-visible:border-[#3782FF] focus-visible:shadow-[inset_0_0_0_1px_#3782FF] data-open:border-[#3782FF] data-open:shadow-[inset_0_0_0_1px_#3782FF] disabled:cursor-not-allowed disabled:opacity-50 [&[data-open]_svg:last-child]:rotate-180",
      tone === "sidebar" && "shadow-[0_1px_1px_rgba(15,15,16,0.03)]",
      className,
    )}
    {...props}
  >
    <span className="min-w-0 truncate">{children}</span>
    <ChevronDown
      size={14}
      className="shrink-0 text-[#5C626E] transition-transform duration-[160ms] ease-[var(--ease-out)]"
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
      "z-50 max-h-[min(320px,var(--available-height))] min-w-(--anchor-width) overflow-y-auto overscroll-contain rounded-[10px] bg-white p-1 text-[#0F0F10] shadow-[0_0_0_1px_rgba(15,15,16,0.07),0_16px_36px_-8px_rgba(15,15,16,0.16)] outline-none origin-(--transform-origin) transition-[transform,scale,opacity] duration-[160ms] ease-[var(--ease-out)] data-starting-style:scale-[0.96] data-starting-style:opacity-0 data-ending-style:scale-[0.96] data-ending-style:opacity-0 motion-reduce:transition-opacity motion-reduce:duration-[120ms] motion-reduce:data-starting-style:scale-100 motion-reduce:data-ending-style:scale-100",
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
      "relative flex cursor-pointer select-none items-center justify-between gap-2 rounded-[6px] px-2.5 py-1.5 text-[13px] font-medium text-[#0F0F10] outline-none transition-colors duration-100 data-highlighted:bg-[#F2F4F7] data-highlighted:text-[#0F0F10] data-selected:bg-[#EEF4FF] data-selected:text-[#1D63DF] data-selected:data-highlighted:bg-[#E4EEFF] data-disabled:pointer-events-none data-disabled:opacity-50",
      className,
    )}
    {...props}
  >
    <span className="truncate">{children}</span>
    <UiSelectItemIndicator className="inline-flex shrink-0 text-[#1D63DF]">
      <Check size={13} aria-hidden="true" />
    </UiSelectItemIndicator>
  </UiSelectItem>
);
