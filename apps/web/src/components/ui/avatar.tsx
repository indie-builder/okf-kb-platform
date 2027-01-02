import {
  Avatar as UiAvatar,
  AvatarFallback as UiAvatarFallback,
} from "@ui-sdk/react/avatar";
import type * as React from "react";
import { cn } from "@/lib/utils";

type P<T extends React.ElementType> = Omit<
  React.ComponentProps<T>,
  "className"
> & { className?: string };

export const Avatar = ({
  className,
  size = "default",
  ...props
}: P<typeof UiAvatar> & { size?: "default" | "sm" | "lg" }) => (
  <UiAvatar
    data-size={size}
    className={cn(
      "group/avatar relative flex size-8 shrink-0 overflow-hidden rounded-full select-none data-[size=lg]:size-10 data-[size=sm]:size-6",
      className,
    )}
    {...props}
  />
);

export const AvatarFallback = ({
  className,
  ...props
}: P<typeof UiAvatarFallback>) => (
  <UiAvatarFallback
    className={cn(
      "flex size-full items-center justify-center rounded-full bg-surface-muted ring-1 ring-border-subtle text-[13px] font-medium text-text-secondary group-data-[size=sm]/avatar:text-[12px]",
      className,
    )}
    {...props}
  />
);
