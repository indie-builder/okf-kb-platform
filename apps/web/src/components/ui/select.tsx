import {
  Select as UiSelect,
  SelectContent as UiSelectContent,
  SelectGroup as UiSelectGroup,
  SelectGroupLabel as UiSelectGroupLabel,
  SelectItem as UiSelectItem,
  SelectItemIndicator as UiSelectItemIndicator,
  SelectLabel as UiSelectLabel,
  SelectSeparator as UiSelectSeparator,
  SelectTrigger as UiSelectTrigger,
  SelectValue as UiSelectValue,
} from "@ui-sdk/react/select";
import { Check, ChevronDown } from "lucide-react";
import type * as React from "react";
import { cn } from "@/lib/utils";

function Select<T = string, Multiple extends boolean | undefined = false>(
  props: React.ComponentProps<typeof UiSelect<T, Multiple>>,
) {
  return <UiSelect<T, Multiple> modal={false} {...props} />;
}

const SelectGroup = UiSelectGroup;
const SelectValue = UiSelectValue;

type SelectLabelProps = Omit<
  React.ComponentProps<typeof UiSelectLabel>,
  "className"
> & {
  className?: string;
};

function SelectLabel({ className, ...props }: SelectLabelProps) {
  return (
    <UiSelectLabel
      className={cn("text-xs font-medium text-muted-foreground", className)}
      {...props}
    />
  );
}

type SelectTriggerProps = Omit<
  React.ComponentProps<typeof UiSelectTrigger>,
  "className" | "children"
> & {
  className?: string;
  tone?: "default" | "sidebar";
  children?: React.ReactNode;
};

function SelectTrigger({
  className,
  tone = "default",
  children,
  ...props
}: SelectTriggerProps) {
  return (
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
        className="shrink-0 opacity-65 transition-transform duration-150"
        aria-hidden="true"
      />
    </UiSelectTrigger>
  );
}

type SelectContentProps = Omit<
  React.ComponentProps<typeof UiSelectContent>,
  "className"
> & {
  className?: string;
};

function SelectContent({
  className,
  sideOffset = 4,
  ...props
}: SelectContentProps) {
  return (
    <UiSelectContent
      sideOffset={sideOffset}
      className={cn(
        "z-50 max-h-[min(320px,var(--available-height))] min-w-(--anchor-width) overflow-y-auto rounded-[10px] border border-[#E5E7EB] bg-white p-1 text-[#0F0F10] shadow-[0_8px_24px_-4px_rgba(15,15,16,0.12)] outline-none origin-(--transform-origin) transition-[opacity,transform] duration-150 data-starting-style:scale-96 data-starting-style:opacity-0 data-ending-style:scale-96 data-ending-style:opacity-0",
        className,
      )}
      {...props}
    />
  );
}

type SelectItemProps = Omit<
  React.ComponentProps<typeof UiSelectItem>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
};

function SelectItem({ className, children, ...props }: SelectItemProps) {
  return (
    <UiSelectItem
      className={cn(
        "relative flex cursor-pointer select-none items-center justify-between gap-2 rounded-[7px] px-2.5 py-1.5 text-[13px] text-[#0F0F10] outline-none transition-colors duration-100 data-highlighted:bg-[#F3F4F6] data-highlighted:text-[#0F0F10] data-selected:bg-[#E6F0FF]/70 data-selected:font-medium data-selected:text-[#1B5FD6] data-selected:data-highlighted:bg-[#E6F0FF] data-disabled:pointer-events-none data-disabled:opacity-50",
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
}

type SelectGroupLabelProps = Omit<
  React.ComponentProps<typeof UiSelectGroupLabel>,
  "className"
> & {
  className?: string;
};

function SelectGroupLabel({ className, ...props }: SelectGroupLabelProps) {
  return (
    <UiSelectGroupLabel
      className={cn(
        "px-2.5 py-1 text-xs font-semibold text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

type SelectSeparatorProps = Omit<
  React.ComponentProps<typeof UiSelectSeparator>,
  "className"
> & {
  className?: string;
};

function SelectSeparator({ className, ...props }: SelectSeparatorProps) {
  return (
    <UiSelectSeparator
      className={cn("my-1 h-px bg-[#EAECEF]", className)}
      {...props}
    />
  );
}

export {
  Select,
  SelectContent,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
};
