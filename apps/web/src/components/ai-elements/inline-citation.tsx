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
  <HoverCardContent className={cn("relative w-80 p-0", className)} {...props} />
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
      <h4 className="truncate font-medium text-sm leading-tight">{title}</h4>
    )}
    {url && (
      <p className="truncate break-all text-muted-foreground text-xs">{url}</p>
    )}
    {description && (
      <p className="line-clamp-3 text-muted-foreground text-sm leading-relaxed">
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
      "border-muted border-l-2 pl-3 text-muted-foreground text-sm italic",
      className,
    )}
    {...props}
  />
);
