import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-xs font-medium whitespace-nowrap transition-[background-color,border-color,color] duration-150",
  {
    variants: {
      variant: {
        default: "border-transparent bg-[#256FE8] text-white",
        secondary: "border-border bg-secondary text-secondary-foreground",
        outline: "border-input bg-card text-foreground",
        accent: "border-[#b8d4ff] bg-[#E6F0FF] text-[#1B5FD6]",
        success: "border-[#9be8ba] bg-[#E6F9EE] text-[#007A33]",
        warning: "border-[#fcd99b] bg-[#FFF7E6] text-[#9A4A00]",
        destructive: "border-[#fecdca] bg-[#FEF3F2] text-[#B42318]",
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
