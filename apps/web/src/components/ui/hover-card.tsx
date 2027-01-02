import {
  HoverCard as UiHoverCard,
  HoverCardContent as UiHoverCardContent,
  HoverCardTrigger as UiHoverCardTrigger,
} from "@ui-sdk/react/hover-card";
import * as React from "react";
import { cn } from "@/lib/utils";

type P<T extends React.ElementType> = Omit<
  React.ComponentProps<T>,
  "className"
> & { className?: string };

export const HoverCard = ({
  delay,
  openDelay,
  ...props
}: React.ComponentProps<typeof UiHoverCard> & { openDelay?: number }) => (
  <UiHoverCard delay={delay ?? openDelay} {...props} />
);

export function HoverCardTrigger({
  asChild = false,
  children,
  render,
  ...props
}: P<typeof UiHoverCardTrigger> & { asChild?: boolean }) {
  if (asChild && React.isValidElement(children)) {
    return <UiHoverCardTrigger render={render ?? children} {...props} />;
  }
  return (
    <UiHoverCardTrigger render={render} {...props}>
      {children}
    </UiHoverCardTrigger>
  );
}

export const HoverCardContent = ({
  className,
  align = "center",
  sideOffset = 4,
  ...props
}: P<typeof UiHoverCardContent>) => (
  <UiHoverCardContent
    align={align}
    sideOffset={sideOffset}
    className={cn(
      "z-50 w-64 origin-(--transform-origin) rounded-[12px] border border-border bg-surface p-4 text-foreground shadow-[var(--shadow-popover)] outline-hidden transition-[transform,scale,opacity] duration-[160ms] ease-[var(--ease-out)] data-starting-style:scale-[0.96] data-starting-style:opacity-0 data-ending-style:scale-[0.96] data-ending-style:opacity-0 data-ending-style:duration-[120ms] motion-reduce:transition-opacity motion-reduce:duration-[120ms] motion-reduce:data-starting-style:scale-100 motion-reduce:data-ending-style:scale-100",
      className,
    )}
    {...props}
  />
);
