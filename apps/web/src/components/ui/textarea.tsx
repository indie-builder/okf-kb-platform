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
        "flex min-h-[72px] w-full resize-none rounded-[8px] border border-[var(--border-control)] bg-surface px-3 py-2 text-[13px] text-foreground shadow-[0_1px_2px_rgba(15,39,92,0.035)] outline-none transition-[border-color,box-shadow] duration-[160ms] ease-[var(--ease-out)] placeholder:text-[var(--text-placeholder)] [@media(hover:hover)_and_(pointer:fine)]:hover:border-[var(--border-hover)] focus:border-[var(--ring)] focus:shadow-[0_0_0_3px_rgba(55,130,255,0.16)] aria-invalid:border-destructive aria-invalid:focus:border-destructive aria-invalid:focus:shadow-[0_0_0_3px_rgba(192,34,26,0.12)] disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
