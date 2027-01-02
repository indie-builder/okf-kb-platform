import {
  Tabs as UiTabs,
  TabsIndicator as UiTabsIndicator,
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
  children,
  ...props
}: Omit<P<typeof UiTabsList>, "children"> & {
  variant?: "pill" | "underline";
  children?: React.ReactNode;
}) => (
  <UiTabsList
    className={cn(
      variant === "underline"
        ? "relative isolate flex h-full items-center gap-0.5"
        : "relative isolate inline-flex items-center gap-0.5 rounded-[8px] border border-border bg-surface-muted p-0.5",
      className,
    )}
    {...props}
  >
    <UiTabsIndicator
      className={
        variant === "underline"
          ? "after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:rounded-full after:bg-[var(--primary)]"
          : "rounded-[6px] bg-surface shadow-[var(--shadow-pill)]"
      }
    />
    {children}
  </UiTabsList>
);

export const TabsTab = ({
  className,
  variant = "pill",
  ...props
}: P<typeof UiTabsTab> & { variant?: "pill" | "underline" }) => (
  <UiTabsTab
    className={cn(
      variant === "underline"
        ? "relative z-[1] inline-flex h-full cursor-pointer select-none items-center gap-1.5 whitespace-nowrap border-b-2 border-transparent px-3 text-[13px] font-medium text-muted-foreground outline-none transition-[color,box-shadow] duration-[160ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground focus-visible:shadow-[inset_0_0_0_1.5px_var(--ring)] data-selected:text-accent-foreground"
        : "relative z-[1] inline-flex cursor-pointer select-none items-center gap-1.5 whitespace-nowrap rounded-[6px] px-2.5 py-1 text-[12px] font-medium text-muted-foreground outline-none transition-[transform,scale,color,box-shadow] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.97] motion-reduce:active:scale-100 [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground focus-visible:shadow-[inset_0_0_0_1.5px_var(--ring)] data-selected:text-foreground data-disabled:active:scale-100",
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
