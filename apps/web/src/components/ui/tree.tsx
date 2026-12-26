import {
  Tree as UiTree,
  TreeGroup as UiTreeGroup,
  TreeItem as UiTreeItem,
  TreeItemIndicator as UiTreeItemIndicator,
  TreeItemLabel as UiTreeItemLabel,
} from "@ui-sdk/react/tree";
import type * as React from "react";
import { cn } from "@/lib/utils";

type TreeProps = Omit<React.ComponentProps<typeof UiTree>, "className"> & {
  className?: string;
};

function Tree({ className, ...props }: TreeProps) {
  return (
    <UiTree
      className={cn("flex flex-col gap-0.5 outline-none", className)}
      {...props}
    />
  );
}

type TreeGroupProps = Omit<
  React.ComponentProps<typeof UiTreeGroup>,
  "className"
> & {
  className?: string;
};

function TreeGroup({ className, ...props }: TreeGroupProps) {
  return (
    <UiTreeGroup
      className={cn("flex flex-col gap-0.5 pl-3.5", className)}
      {...props}
    />
  );
}

type TreeItemProps = Omit<
  React.ComponentProps<typeof UiTreeItem>,
  "className"
> & {
  className?: string;
};

function TreeItem({ className, ...props }: TreeItemProps) {
  return (
    <UiTreeItem
      className={cn("flex flex-col outline-none", className)}
      {...props}
    />
  );
}

type TreeItemLabelProps = Omit<
  React.ComponentProps<typeof UiTreeItemLabel>,
  "className"
> & {
  className?: string;
};

function TreeItemLabel({ className, ...props }: TreeItemLabelProps) {
  return (
    <UiTreeItemLabel
      className={cn(
        "flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-[13px] text-slate-700 outline-none transition-[background-color,color] duration-150 hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-selected:bg-accent data-selected:font-semibold data-selected:text-accent-foreground",
        className,
      )}
      {...props}
    />
  );
}

type TreeItemIndicatorProps = Omit<
  React.ComponentProps<typeof UiTreeItemIndicator>,
  "className"
> & {
  className?: string;
};

function TreeItemIndicator({ className, ...props }: TreeItemIndicatorProps) {
  return (
    <UiTreeItemIndicator
      className={cn(
        "inline-flex shrink-0 text-muted-foreground transition-transform duration-150 data-expanded:rotate-90",
        className,
      )}
      {...props}
    />
  );
}

export { Tree, TreeGroup, TreeItem, TreeItemIndicator, TreeItemLabel };
