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

const Select = UiSelect;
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
        "inline-flex h-8 w-full cursor-pointer items-center justify-between gap-2 rounded-[10px] border px-2.5 text-[13px] font-medium outline-none transition-[border-color,background-color] duration-150 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
        tone === "sidebar"
          ? "border-[#303032] bg-[#161617] text-white hover:border-[#3E3E3F] focus-visible:border-[#3782FF]"
          : "border-input bg-card text-foreground hover:bg-secondary/70 focus-visible:border-ring",
        className,
      )}
      {...props}
    >
      <span className="min-w-0 truncate">{children}</span>
      <ChevronDown
        size={14}
        className="shrink-0 opacity-70"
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
        "z-50 max-h-[min(320px,var(--available-height))] min-w-(--anchor-width) overflow-y-auto rounded-xl bg-popover p-1 text-popover-foreground shadow-[0_12px_28px_-4px_rgba(15,15,16,0.18)] ring-1 ring-border outline-none origin-(--transform-origin) transition-[opacity,transform] duration-150 data-starting-style:scale-96 data-starting-style:opacity-0 data-ending-style:scale-96 data-ending-style:opacity-0",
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
        "relative flex cursor-pointer select-none items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[13px] text-foreground outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50",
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
      className={cn("my-1 h-px bg-border", className)}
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
