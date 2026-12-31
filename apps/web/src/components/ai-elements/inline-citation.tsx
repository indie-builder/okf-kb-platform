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
      "relative w-80 rounded-[10px] border border-[#E4E6EB] bg-white p-0 text-[#0F0F10]",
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
      <h4 className="truncate text-sm font-medium leading-tight text-[#0F0F10]">
        {title}
      </h4>
    )}
    {url && <p className="truncate break-all text-xs text-[#5C626E]">{url}</p>}
    {description && (
      <p className="line-clamp-3 text-sm leading-relaxed text-[#474B54]">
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
      "border-l-2 border-[#C9DDFE] pl-3 text-sm italic text-[#474B54]",
      className,
    )}
    {...props}
  />
);
