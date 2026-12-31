import { Separator as UiSeparator } from "@ui-sdk/react/separator";
import type * as React from "react";
import { cn } from "@/lib/utils";

type SeparatorProps = Omit<
  React.ComponentProps<typeof UiSeparator>,
  "className"
> & {
  className?: string;
};

function Separator({
  className,
  orientation = "horizontal",
  ...props
}: SeparatorProps) {
  return (
    <UiSeparator
      orientation={orientation}
      className={cn(
        "shrink-0 bg-[#E4E6EB] data-[orientation=horizontal]:h-px data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-full data-[orientation=vertical]:w-px",
        className,
      )}
      {...props}
    />
  );
}

export { Separator };
