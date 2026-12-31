"use client";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { ComponentProps } from "react";

export const Suggestion = ({
  suggestion,
  onClick,
  className,
  variant = "outline",
  size = "sm",
  children,
  ...props
}: Omit<ComponentProps<typeof Button>, "onClick"> & {
  suggestion: string;
  onClick?: (suggestion: string) => void;
}) => (
  <Button
    className={cn(
      "cursor-pointer rounded-full border-[#E4E6EB] bg-white px-4 text-[#474B54] hover:border-[#C9DDFE] hover:bg-[#EEF4FF] hover:text-[#1D63DF]",
      className,
    )}
    onClick={() => onClick?.(suggestion)}
    size={size}
    type="button"
    variant={variant}
    {...props}
  >
    {children || suggestion}
  </Button>
);
