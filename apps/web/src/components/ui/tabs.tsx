import {
  Tabs as UiTabs,
  TabsList as UiTabsList,
  TabsPanel as UiTabsPanel,
  TabsTab as UiTabsTab,
} from "@ui-sdk/react/tabs";
import type * as React from "react";
import { cn } from "@/lib/utils";

type P<T extends React.ElementType> = Omit<
  React.ComponentProps<T>,
  "className"
> & { className?: string };

export const Tabs = ({ className, ...props }: P<typeof UiTabs>) => (
  <UiTabs className={cn("flex flex-col", className)} {...props} />
);

export const TabsList = ({
  className,
  variant = "pill",
  ...props
}: P<typeof UiTabsList> & { variant?: "pill" | "underline" }) => (
  <UiTabsList
    className={cn(
      variant === "underline"
        ? "flex h-full items-center gap-0.5"
        : "inline-flex items-center gap-0.5 rounded-[7px] border border-border bg-surface-subtle p-0.5",
      className,
    )}
    {...props}
  />
);

export const TabsTab = ({
  className,
  variant = "pill",
  ...props
}: P<typeof UiTabsTab> & { variant?: "pill" | "underline" }) => (
  <UiTabsTab
    className={cn(
      variant === "underline"
        ? "inline-flex h-full cursor-pointer select-none touch-manipulation items-center gap-1.5 whitespace-nowrap border-b-2 border-transparent px-3 text-[13px] font-medium text-muted-foreground outline-none transition-[color,border-color,box-shadow] duration-[150ms] ease-[var(--ease-out)] hover:text-foreground focus-visible:shadow-[inset_0_0_0_1.5px_var(--ring)] data-selected:border-primary data-selected:text-accent-foreground"
        : "inline-flex cursor-pointer select-none touch-manipulation items-center gap-1.5 whitespace-nowrap rounded-[5px] px-2.5 py-1 text-xs font-medium text-muted-foreground outline-none transition-[background-color,color,box-shadow] duration-[150ms] ease-[var(--ease-out)] hover:text-foreground focus-visible:shadow-[inset_0_0_0_1.5px_var(--ring)] data-selected:bg-surface data-selected:text-foreground data-selected:shadow-[0_1px_2px_rgba(20,21,23,0.06)]",
      className,
    )}
    {...props}
  />
);

export const TabsPanel = ({ className, ...props }: P<typeof UiTabsPanel>) => (
  <UiTabsPanel
    className={cn(
      "outline-none focus-visible:shadow-[inset_0_0_0_1.5px_var(--ring)]",
      className,
    )}
    {...props}
  />
);
