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
      "inline-flex h-8 w-full cursor-pointer items-center justify-between gap-2 rounded-[8px] border border-[var(--border-control)] bg-surface px-2.5 text-[13px] font-medium text-foreground outline-none transition-[transform,scale,border-color,background-color,box-shadow] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.97] motion-reduce:active:scale-100 hover:border-[var(--border-hover)] focus-visible:border-[var(--ring)] focus-visible:shadow-[inset_0_0_0_1px_var(--ring)] data-open:border-[var(--ring)] data-open:shadow-[inset_0_0_0_1px_var(--ring)] disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100 [&[data-open]_svg:last-child]:rotate-180",
      tone === "sidebar" && "shadow-[0_1px_1px_rgba(15,23,42,0.03)]",
      className,
    )}
    {...props}
  >
    <span className="min-w-0 truncate">{children}</span>
    <ChevronDown
      size={14}
      className="shrink-0 text-muted-foreground transition-transform duration-[160ms] ease-[var(--ease-out)] motion-reduce:transition-none"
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
      "z-50 max-h-[min(320px,var(--available-height))] min-w-(--anchor-width) overflow-y-auto overscroll-contain rounded-[12px] border border-border bg-surface p-1.5 text-foreground shadow-[var(--shadow-popover)] outline-none origin-(--transform-origin) transition-[transform,scale,opacity] duration-[160ms] ease-[var(--ease-out)] data-starting-style:scale-[0.96] data-starting-style:opacity-0 data-ending-style:scale-[0.96] data-ending-style:opacity-0 motion-reduce:transition-opacity motion-reduce:duration-[120ms] motion-reduce:data-starting-style:scale-100 motion-reduce:data-ending-style:scale-100",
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
      "relative flex cursor-pointer select-none items-center justify-between gap-2 rounded-[7px] px-2.5 py-1.5 text-[13px] font-medium text-foreground outline-none transition-colors duration-100 ease-[var(--ease-out)] data-highlighted:bg-surface-hover data-highlighted:text-foreground data-selected:bg-accent data-selected:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50",
      className,
    )}
    {...props}
  >
    <span className="truncate">{children}</span>
    <UiSelectItemIndicator className="inline-flex shrink-0 text-accent-foreground">
      <Check size={13} aria-hidden="true" />
    </UiSelectItemIndicator>
  </UiSelectItem>
);
