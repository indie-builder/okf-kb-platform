import { Textarea as UiTextarea } from "@ui-sdk/react/textarea";
import type * as React from "react";
import { cn } from "@/lib/utils";

type TextareaProps = Omit<
  React.ComponentProps<typeof UiTextarea>,
  "className"
> & {
  className?: string;
};

function Textarea({ className, ...props }: TextareaProps) {
  return (
    <UiTextarea
      className={cn(
        "flex min-h-[72px] w-full rounded-[8px] border border-[var(--border-control)] bg-surface px-3 py-2 text-[13px] text-foreground shadow-[0_1px_1px_rgba(15,23,42,0.025)] outline-none transition-[border-color,box-shadow] duration-[160ms] ease-[var(--ease-out)] placeholder:text-[var(--text-placeholder)] hover:border-[var(--border-hover)] focus:border-[var(--ring)] focus:shadow-[inset_0_0_0_1px_var(--ring)] aria-invalid:border-destructive aria-invalid:focus:border-destructive aria-invalid:focus:shadow-[inset_0_0_0_1px_var(--destructive)] disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
