import {
  Switch as UiSwitch,
  SwitchThumb as UiSwitchThumb,
} from "@ui-sdk/react/switch";
import type * as React from "react";
import { cn } from "@/lib/utils";

type SwitchProps = Omit<
  React.ComponentProps<typeof UiSwitch>,
  "className" | "children"
> & {
  className?: string;
  size?: "sm" | "default";
};

function Switch({ className, size = "default", ...props }: SwitchProps) {
  return (
    <UiSwitch
      data-size={size}
      className={cn(
        "peer group/switch inline-flex shrink-0 cursor-pointer items-center rounded-full border outline-none transition-[transform,scale,background-color,border-color,box-shadow] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.97] motion-reduce:active:scale-100 focus-visible:border-[var(--ring)] focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ring)] disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100 data-disabled:cursor-not-allowed data-disabled:opacity-50 data-disabled:active:scale-100 data-[size=default]:h-[1.15rem] data-[size=default]:w-8 data-[size=sm]:h-3.5 data-[size=sm]:w-6 data-checked:border-primary data-checked:bg-primary [@media(hover:hover)_and_(pointer:fine)]:hover:data-checked:border-[var(--primary-hover)] [@media(hover:hover)_and_(pointer:fine)]:hover:data-checked:bg-[var(--primary-hover)] data-unchecked:border-[var(--border-control)] data-unchecked:bg-surface-active [@media(hover:hover)_and_(pointer:fine)]:hover:data-unchecked:border-[var(--border-hover)]",
        className,
      )}
      {...props}
    >
      <UiSwitchThumb className="pointer-events-none block rounded-full bg-white shadow-[0_1px_2px_rgba(15,39,92,0.22)] ring-0 transition-transform duration-[160ms] ease-[var(--ease-out)] motion-reduce:transition-none group-data-[size=default]/switch:size-4 group-data-[size=sm]/switch:size-3 data-checked:translate-x-[calc(100%-2px)] data-unchecked:translate-x-0" />
    </UiSwitch>
  );
}

export { Switch };
