"use client";

import { HoverCard, HoverCardContent } from "@/components/ui/hover-card";
import { cn } from "@/lib/utils";
import type { ComponentProps } from "react";

export const InlineCitation = ({
  className,
  ...props
}: ComponentProps<"span">) => (
  <span
    className={cn("group inline items-center gap-1", className)}
    {...props}
  />
);

export const InlineCitationCard = (props: ComponentProps<typeof HoverCard>) => (
  <HoverCard closeDelay={0} openDelay={0} {...props} />
);

export const InlineCitationCardBody = ({
  className,
  ...props
}: ComponentProps<"div">) => (
  <HoverCardContent
    className={cn(
      "relative w-80 rounded-[12px] border border-border bg-surface p-0 text-foreground shadow-[var(--shadow-popover)]",
      className,
    )}
    {...props}
  />
);

export const InlineCitationSource = ({
  title,
  url,
  description,
  className,
  children,
  ...props
}: ComponentProps<"div"> & {
  title?: string;
  url?: string;
  description?: string;
}) => (
  <div className={cn("space-y-1", className)} {...props}>
    {title && (
      <h4 className="truncate text-[13px] font-medium leading-tight text-foreground">
        {title}
      </h4>
    )}
    {url && (
      <p className="truncate break-all text-[12px] text-muted-foreground">
        {url}
      </p>
    )}
    {description && (
      <p className="line-clamp-3 text-[13px] leading-relaxed text-text-secondary">
        {description}
      </p>
    )}
    {children}
  </div>
);

export const InlineCitationQuote = ({
  className,
  ...props
}: ComponentProps<"blockquote">) => (
  <blockquote
    className={cn(
      "border-l-2 border-accent-border pl-3 text-[13px] leading-relaxed text-text-secondary",
      className,
    )}
    {...props}
  />
);
