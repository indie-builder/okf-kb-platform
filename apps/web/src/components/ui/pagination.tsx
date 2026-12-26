import {
  Pagination as UiPagination,
  PaginationEllipsis as UiPaginationEllipsis,
  PaginationItem as UiPaginationItem,
  PaginationLink as UiPaginationLink,
  PaginationList as UiPaginationList,
  PaginationNext as UiPaginationNext,
  PaginationPrevious as UiPaginationPrevious,
} from "@ui-sdk/react/pagination";
import type * as React from "react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type PaginationProps = Omit<
  React.ComponentProps<typeof UiPagination>,
  "className"
> & {
  className?: string;
};

function Pagination({ className, ...props }: PaginationProps) {
  return (
    <UiPagination className={cn("flex items-center", className)} {...props} />
  );
}

type PaginationListProps = Omit<
  React.ComponentProps<typeof UiPaginationList>,
  "className"
> & {
  className?: string;
};

function PaginationList({ className, ...props }: PaginationListProps) {
  return (
    <UiPaginationList
      className={cn("m-0 flex list-none items-center gap-1 p-0", className)}
      {...props}
    />
  );
}

type PaginationPreviousProps = Omit<
  React.ComponentProps<typeof UiPaginationPrevious>,
  "className"
> & {
  className?: string;
};

function PaginationPrevious({ className, ...props }: PaginationPreviousProps) {
  return (
    <UiPaginationPrevious
      className={cn(
        buttonVariants({ variant: "outline", size: "xs" }),
        className,
      )}
      {...props}
    />
  );
}

type PaginationNextProps = Omit<
  React.ComponentProps<typeof UiPaginationNext>,
  "className"
> & {
  className?: string;
};

function PaginationNext({ className, ...props }: PaginationNextProps) {
  return (
    <UiPaginationNext
      className={cn(
        buttonVariants({ variant: "outline", size: "xs" }),
        className,
      )}
      {...props}
    />
  );
}

type PaginationLinkProps = Omit<
  React.ComponentProps<typeof UiPaginationLink>,
  "className"
> & {
  className?: string;
};

function PaginationLink({ className, ...props }: PaginationLinkProps) {
  return (
    <UiPaginationLink
      className={cn(
        buttonVariants({ variant: "ghost", size: "xs" }),
        "min-w-7 font-mono tabular-nums data-current:border data-current:border-primary/30 data-current:bg-accent data-current:font-semibold data-current:text-accent-foreground",
        className,
      )}
      {...props}
    />
  );
}

type PaginationEllipsisProps = Omit<
  React.ComponentProps<typeof UiPaginationEllipsis>,
  "className"
> & {
  className?: string;
};

function PaginationEllipsis({ className, ...props }: PaginationEllipsisProps) {
  return (
    <UiPaginationEllipsis
      className={cn(
        "inline-flex h-7 w-7 items-center justify-center text-xs text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

export {
  Pagination,
  PaginationEllipsis,
  PaginationLink,
  PaginationList,
  PaginationNext,
  PaginationPrevious,
  UiPaginationItem as PaginationItem,
};
