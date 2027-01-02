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
    className={cn(
      "flex flex-col outline-none [&:focus-visible>[data-slot=tree-label]]:outline-2 [&:focus-visible>[data-slot=tree-label]]:outline-solid [&:focus-visible>[data-slot=tree-label]]:outline-ring [&:focus-visible>[data-slot=tree-label]]:-outline-offset-2",
      className,
    )}
    {...props}
  />
);

export const TreeItemLabel = ({
  className,
  ...props
}: P<typeof UiTreeItemLabel>) => (
  <UiTreeItemLabel
    className={cn(
      "flex w-full cursor-pointer select-none items-center gap-1.5 rounded-[8px] px-2 py-1.5 text-left text-[13px] font-medium text-text-secondary outline-none transition-[background-color,color,box-shadow] duration-[160ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground focus-visible:shadow-[inset_0_0_0_1.5px_var(--ring)] data-selected:bg-accent data-selected:text-accent-foreground",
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
      "inline-flex shrink-0 text-muted-foreground transition-transform duration-[160ms] ease-[var(--ease-out)] motion-reduce:transition-none data-expanded:rotate-90",
      className,
    )}
    {...props}
  />
);
