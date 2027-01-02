import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1 rounded-[6px] border px-2 py-0.5 text-xs font-medium tabular-nums whitespace-nowrap transition-[background-color,border-color,color] duration-[160ms] ease-[var(--ease-out)]",
  {
    variants: {
      variant: {
        default: "border-transparent bg-primary text-primary-foreground",
        secondary: "border-border bg-surface-subtle text-text-secondary",
        outline: "border-border-strong bg-surface text-foreground",
        accent: "border-accent-border bg-accent text-accent-foreground",
        success: "border-ok-border bg-ok-bg text-ok",
        warning: "border-warn-border bg-warn-bg text-warn",
        destructive: "border-err-border bg-err-bg text-err",
      },
    },
    defaultVariants: {
      variant: "secondary",
    },
  },
);

type BadgeProps = React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants>;

function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <span
      data-slot="badge"
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  );
}

export { Badge, badgeVariants, type BadgeProps };
