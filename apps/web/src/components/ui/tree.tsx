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
        "flex w-full cursor-pointer items-center gap-1.5 rounded-[7px] px-2 py-1.5 text-left text-[13px] text-[#374151] outline-none transition-[background-color,color,box-shadow] duration-150 hover:bg-[#F3F4F6] hover:text-[#0F0F10] focus-visible:shadow-[inset_0_0_0_1.5px_#3782FF] data-selected:bg-[#E6F0FF]/70 data-selected:font-semibold data-selected:text-[#1B5FD6]",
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
