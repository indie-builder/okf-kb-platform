import {
  Tree as UiTree,
  TreeGroup as UiTreeGroup,
  TreeItem as UiTreeItem,
  TreeItemIndicator as UiTreeItemIndicator,
  TreeItemLabel as UiTreeItemLabel,
} from "@ui-sdk/react/tree";
import type * as React from "react";
import { cn } from "@/lib/utils";

type P<T extends React.ElementType> = Omit<
  React.ComponentProps<T>,
  "className"
> & { className?: string };

export const Tree = ({ className, ...props }: P<typeof UiTree>) => (
  <UiTree
    className={cn("flex flex-col gap-0.5 outline-none", className)}
    {...props}
  />
);

export const TreeGroup = ({ className, ...props }: P<typeof UiTreeGroup>) => (
  <UiTreeGroup
    className={cn("flex flex-col gap-0.5 pl-3.5", className)}
    {...props}
  />
);

export const TreeItem = ({ className, ...props }: P<typeof UiTreeItem>) => (
  <UiTreeItem
    className={cn("flex flex-col outline-none", className)}
    {...props}
  />
);

export const TreeItemLabel = ({
  className,
  ...props
}: P<typeof UiTreeItemLabel>) => (
  <UiTreeItemLabel
    className={cn(
      "flex w-full cursor-pointer items-center gap-1.5 rounded-[7px] px-2 py-1.5 text-left text-[13px] text-[#374151] outline-none transition-[background-color,color,box-shadow] duration-150 hover:bg-[#F3F4F6] hover:text-[#0F0F10] focus-visible:shadow-[inset_0_0_0_1.5px_#3782FF] data-selected:bg-[#ECEFF4]/90 data-selected:font-medium data-selected:text-[#0F0F10]",
      className,
    )}
    {...props}
  />
);

export const TreeItemIndicator = ({
  className,
  ...props
}: P<typeof UiTreeItemIndicator>) => (
  <UiTreeItemIndicator
    className={cn(
      "inline-flex shrink-0 text-muted-foreground transition-transform duration-150 data-expanded:rotate-90",
      className,
    )}
    {...props}
  />
);
