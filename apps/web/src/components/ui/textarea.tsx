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
        "flex min-h-[72px] w-full rounded-[6px] border border-[var(--border-control)] bg-white px-3 py-2 text-[13px] text-[#0F0F10] outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-[#666B76] hover:border-[#5C626E] focus:border-[#3782FF] focus:shadow-[inset_0_0_0_1px_#3782FF] aria-invalid:border-[#D92D20] aria-invalid:focus:border-[#D92D20] aria-invalid:focus:shadow-[inset_0_0_0_1px_#D92D20] disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
