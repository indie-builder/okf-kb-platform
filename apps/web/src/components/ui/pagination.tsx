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

type P<T extends React.ElementType> = Omit<
  React.ComponentProps<T>,
  "className"
> & { className?: string };

export const PaginationItem = UiPaginationItem;

export const Pagination = ({ className, ...props }: P<typeof UiPagination>) => (
  <UiPagination className={cn("flex items-center", className)} {...props} />
);

export const PaginationList = ({
  className,
  ...props
}: P<typeof UiPaginationList>) => (
  <UiPaginationList
    className={cn("m-0 flex list-none items-center gap-1 p-0", className)}
    {...props}
  />
);

export const PaginationPrevious = ({
  className,
  ...props
}: P<typeof UiPaginationPrevious>) => (
  <UiPaginationPrevious
    className={cn(
      buttonVariants({ variant: "outline", size: "xs" }),
      className,
    )}
    {...props}
  />
);

export const PaginationNext = ({
  className,
  ...props
}: P<typeof UiPaginationNext>) => (
  <UiPaginationNext
    className={cn(
      buttonVariants({ variant: "outline", size: "xs" }),
      className,
    )}
    {...props}
  />
);

export const PaginationLink = ({
  className,
  ...props
}: P<typeof UiPaginationLink>) => (
  <UiPaginationLink
    className={cn(
      buttonVariants({ variant: "ghost", size: "xs" }),
      "min-w-7 font-mono tabular-nums data-current:border data-current:border-accent-border data-current:bg-accent data-current:font-semibold data-current:text-accent-foreground",
      className,
    )}
    {...props}
  />
);

export const PaginationEllipsis = ({
  className,
  ...props
}: P<typeof UiPaginationEllipsis>) => (
  <UiPaginationEllipsis
    className={cn(
      "inline-flex h-7 w-7 items-center justify-center text-[12px] text-muted-foreground",
      className,
    )}
    {...props}
  />
);
