import {
  Checkbox as UiCheckbox,
  CheckboxGroup as UiCheckboxGroup,
  CheckboxIndicator as UiCheckboxIndicator,
} from "@ui-sdk/react/checkbox";
import { Check } from "lucide-react";
import type * as React from "react";
import { cn } from "@/lib/utils";

type CheckboxProps = Omit<
  React.ComponentProps<typeof UiCheckbox>,
  "className" | "children"
> & {
  className?: string;
};

function Checkbox({ className, ...props }: CheckboxProps) {
  return (
    <UiCheckbox
      className={cn(
        "inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-[5px] border border-[#D8DCE3] bg-white text-white outline-none transition-[background-color,border-color] duration-150 hover:border-[#B8C0CC] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3782FF] data-checked:border-[#256FE8] data-checked:bg-[#256FE8] data-disabled:cursor-not-allowed data-disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <UiCheckboxIndicator className="inline-flex items-center justify-center">
        <Check size={11} strokeWidth={2.4} aria-hidden="true" />
      </UiCheckboxIndicator>
    </UiCheckbox>
  );
}

const CheckboxGroup = UiCheckboxGroup;

export { Checkbox, CheckboxGroup };
