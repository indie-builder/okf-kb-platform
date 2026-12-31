"use client";

import type { CSSProperties, ElementType } from "react";
import { memo, useMemo } from "react";
import { cn } from "@/lib/utils";

export interface TextShimmerProps {
  children: string;
  as?: ElementType;
  className?: string;
  duration?: number;
  spread?: number;
}

export const Shimmer = memo(
  ({
    children,
    as: Component = "p",
    className,
    duration = 2,
    spread = 2,
  }: TextShimmerProps) => {
    const dynamicSpread = useMemo(
      () => (children?.length ?? 0) * spread,
      [children, spread],
    );

    return (
      <Component
        className={cn("okf-shimmer relative inline-block", className)}
        style={
          {
            "--okf-shimmer-spread": `${dynamicSpread}px`,
            "--okf-shimmer-duration": `${duration}s`,
          } as CSSProperties
        }
      >
        {children}
      </Component>
    );
  },
);
