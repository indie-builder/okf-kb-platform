import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1 rounded-[5px] border px-2 py-0.5 text-xs font-medium whitespace-nowrap transition-[background-color,border-color,color] duration-150",
  {
    variants: {
      variant: {
        default: "border-transparent bg-[#256FE8] text-white",
        secondary: "border-[#E4E6EB] bg-[#F2F4F7] text-[#474B54]",
        outline: "border-[#D3D7DF] bg-white text-[#0F0F10]",
        accent: "border-[#C9DDFE] bg-[#EEF4FF] text-[#1D63DF]",
        success: "border-[#A7F3C4] bg-[#ECFDF3] text-[#007A33]",
        warning: "border-[#FCD99B] bg-[#FFF7E6] text-[#9A4A00]",
        destructive: "border-[#FECDCA] bg-[#FEF3F2] text-[#B42318]",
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
