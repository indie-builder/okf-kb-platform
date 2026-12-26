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
        "flex min-h-[72px] w-full rounded-[10px] border border-input bg-card px-3 py-2 text-[13px] text-foreground outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/20 aria-invalid:border-destructive disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
