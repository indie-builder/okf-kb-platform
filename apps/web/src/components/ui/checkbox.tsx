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
        "inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-[5px] border border-[var(--border-control)] bg-surface text-primary-foreground outline-none transition-[background-color,border-color,box-shadow] duration-150 hover:border-[var(--border-hover)] focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ring)] data-checked:border-primary data-checked:bg-primary data-checked:hover:border-[var(--primary-hover)] data-checked:hover:bg-[var(--primary-hover)] data-disabled:cursor-not-allowed data-disabled:opacity-50",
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
