import {
  Tabs as UiTabs,
  TabsList as UiTabsList,
  TabsPanel as UiTabsPanel,
  TabsTab as UiTabsTab,
} from "@ui-sdk/react/tabs";
import type * as React from "react";
import { cn } from "@/lib/utils";

type TabsProps = Omit<React.ComponentProps<typeof UiTabs>, "className"> & {
  className?: string;
};

function Tabs({ className, ...props }: TabsProps) {
  return <UiTabs className={cn("flex flex-col", className)} {...props} />;
}

type TabsListProps = Omit<
  React.ComponentProps<typeof UiTabsList>,
  "className"
> & {
  className?: string;
  variant?: "pill" | "underline";
};

function TabsList({ className, variant = "pill", ...props }: TabsListProps) {
  return (
    <UiTabsList
      className={cn(
        variant === "underline"
          ? "flex h-full items-center gap-0.5"
          : "inline-flex items-center gap-0.5 rounded-[8px] border border-[#EAECEF] bg-[#F3F4F6] p-0.5",
        className,
      )}
      {...props}
    />
  );
}

type TabsTabProps = Omit<
  React.ComponentProps<typeof UiTabsTab>,
  "className"
> & {
  className?: string;
  variant?: "pill" | "underline";
};

function TabsTab({ className, variant = "pill", ...props }: TabsTabProps) {
  return (
    <UiTabsTab
      className={cn(
        variant === "underline"
          ? "inline-flex h-full cursor-pointer items-center gap-1.5 whitespace-nowrap border-b-2 border-transparent px-3 text-[13px] font-medium text-[#6B7280] outline-none transition-[color,border-color,box-shadow] duration-150 hover:text-[#0F0F10] focus-visible:shadow-[inset_0_0_0_1.5px_#3782FF] data-selected:border-[#3782FF] data-selected:font-semibold data-selected:text-[#1B5FD6]"
          : "inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[6px] px-2.5 py-1 text-xs font-medium text-[#6B7280] outline-none transition-[background-color,color,box-shadow] duration-150 hover:text-[#0F0F10] focus-visible:shadow-[inset_0_0_0_1.5px_#3782FF] data-selected:bg-white data-selected:text-[#0F0F10] data-selected:shadow-[0_1px_2px_rgba(15,15,16,0.06)]",
        className,
      )}
      {...props}
    />
  );
}

type TabsPanelProps = Omit<
  React.ComponentProps<typeof UiTabsPanel>,
  "className"
> & {
  className?: string;
};

function TabsPanel({ className, ...props }: TabsPanelProps) {
  return (
    <UiTabsPanel
      className={cn(
        "outline-none focus-visible:shadow-[inset_0_0_0_1.5px_#3782FF]",
        className,
      )}
      {...props}
    />
  );
}

export { Tabs, TabsList, TabsPanel, TabsTab };
