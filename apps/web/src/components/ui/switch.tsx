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
        "peer group/switch inline-flex shrink-0 cursor-pointer items-center rounded-full border outline-none transition-[background-color,border-color,box-shadow] duration-150 focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand-blue)] disabled:cursor-not-allowed disabled:opacity-50 data-disabled:cursor-not-allowed data-disabled:opacity-50 data-[size=default]:h-[1.15rem] data-[size=default]:w-8 data-[size=sm]:h-3.5 data-[size=sm]:w-6 data-checked:border-[#256FE8] data-checked:bg-[#256FE8] hover:data-checked:border-[#1B5FD6] hover:data-checked:bg-[#1B5FD6] data-unchecked:border-[var(--border-control)] data-unchecked:bg-[#E4E6EB] hover:data-unchecked:border-[#5C626E]",
        className,
      )}
      {...props}
    >
      <UiSwitchThumb className="pointer-events-none block rounded-full bg-white shadow-[0_1px_2px_rgba(15,15,16,0.22)] ring-0 transition-transform duration-150 group-data-[size=default]/switch:size-4 group-data-[size=sm]/switch:size-3 data-checked:translate-x-[calc(100%-2px)] data-unchecked:translate-x-0" />
    </UiSwitch>
  );
}

export { Switch };
