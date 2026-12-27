import {
  HoverCard as UiHoverCard,
  HoverCardContent as UiHoverCardContent,
  HoverCardTrigger as UiHoverCardTrigger,
} from "@ui-sdk/react/hover-card";
import * as React from "react";
import { cn } from "@/lib/utils";

type HoverCardProps = React.ComponentProps<typeof UiHoverCard> & {
  openDelay?: number;
};

function HoverCard({ delay, openDelay, ...props }: HoverCardProps) {
  return <UiHoverCard delay={delay ?? openDelay} {...props} />;
}

type HoverCardTriggerProps = Omit<
  React.ComponentProps<typeof UiHoverCardTrigger>,
  "className"
> & {
  className?: string;
  asChild?: boolean;
};

function HoverCardTrigger({
  asChild = false,
  children,
  render,
  ...props
}: HoverCardTriggerProps) {
  if (asChild && React.isValidElement(children)) {
    return <UiHoverCardTrigger render={render ?? children} {...props} />;
  }
  return (
    <UiHoverCardTrigger render={render} {...props}>
      {children}
    </UiHoverCardTrigger>
  );
}

type HoverCardContentProps = Omit<
  React.ComponentProps<typeof UiHoverCardContent>,
  "className"
> & {
  className?: string;
};

function HoverCardContent({
  className,
  align = "center",
  sideOffset = 4,
  ...props
}: HoverCardContentProps) {
  return (
    <UiHoverCardContent
      align={align}
      sideOffset={sideOffset}
      className={cn(
        "z-50 w-64 origin-(--transform-origin) rounded-[12px] border border-[#E5E7EB] bg-popover p-4 text-popover-foreground shadow-[0_14px_36px_-6px_rgba(15,15,16,0.20)] outline-hidden transition-[opacity,transform] duration-150 data-starting-style:scale-96 data-starting-style:opacity-0 data-ending-style:scale-96 data-ending-style:opacity-0",
        className,
      )}
      {...props}
    />
  );
}

export { HoverCard, HoverCardContent, HoverCardTrigger };
