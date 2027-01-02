import {
  Checkbox as UiCheckbox,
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
        "inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-[5px] border border-[var(--border-control)] bg-surface text-primary-foreground outline-none transition-[transform,scale,background-color,border-color,box-shadow] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.97] motion-reduce:active:scale-100 hover:border-[var(--border-hover)] focus-visible:border-[var(--ring)] focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ring)] data-checked:border-primary data-checked:bg-primary data-checked:hover:border-[var(--primary-hover)] data-checked:hover:bg-[var(--primary-hover)] data-disabled:cursor-not-allowed data-disabled:opacity-50 data-disabled:active:scale-100",
        className,
      )}
      {...props}
    >
      <UiCheckboxIndicator className="inline-flex items-center justify-center transition-[transform,scale,opacity] duration-[140ms] ease-[var(--ease-out)] data-starting-style:scale-[0.85] data-starting-style:opacity-0 data-ending-style:scale-[0.85] data-ending-style:opacity-0 motion-reduce:transition-opacity motion-reduce:duration-[120ms] motion-reduce:data-starting-style:scale-100 motion-reduce:data-ending-style:scale-100">
        <Check size={11} strokeWidth={2.4} aria-hidden="true" />
      </UiCheckboxIndicator>
    </UiCheckbox>
  );
}

export { Checkbox };
