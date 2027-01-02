import type * as React from "react";
import { cn } from "@/lib/utils";

export const Table = ({
  className,
  ...props
}: React.ComponentProps<"table">) => (
  <div data-slot="table-container" className="w-full overflow-x-auto">
    <table
      data-slot="table"
      className={cn(
        "w-full border-collapse text-[13px] tabular-nums",
        className,
      )}
      {...props}
    />
  </div>
);

export const TableHeader = ({
  className,
  ...props
}: React.ComponentProps<"thead">) => (
  <thead
    data-slot="table-header"
    className={cn("bg-surface-subtle", className)}
    {...props}
  />
);

export const TableBody = ({
  className,
  ...props
}: React.ComponentProps<"tbody">) => (
  <tbody
    data-slot="table-body"
    className={cn("[&_tr:last-child]:border-0", className)}
    {...props}
  />
);

export const TableRow = ({
  className,
  ...props
}: React.ComponentProps<"tr">) => (
  <tr
    data-slot="table-row"
    className={cn(
      "border-b border-border-subtle transition-colors duration-[160ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-subtle/80",
      className,
    )}
    {...props}
  />
);

export const TableHead = ({
  className,
  ...props
}: React.ComponentProps<"th">) => (
  <th
    data-slot="table-head"
    className={cn(
      "px-2.5 py-2 text-left text-[12px] font-medium text-muted-foreground",
      className,
    )}
    {...props}
  />
);

export const TableCell = ({
  className,
  ...props
}: React.ComponentProps<"td">) => (
  <td
    data-slot="table-cell"
    className={cn("px-2.5 py-2.5 align-middle text-foreground", className)}
    {...props}
  />
);
