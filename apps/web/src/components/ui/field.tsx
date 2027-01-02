import {
  Field as UiField,
  FieldError as UiFieldError,
  FieldLabel as UiFieldLabel,
} from "@ui-sdk/react/field";
import type * as React from "react";
import { cn } from "@/lib/utils";

type P<T extends React.ElementType> = Omit<
  React.ComponentProps<T>,
  "className"
> & { className?: string };

export const Field = ({ className, ...props }: P<typeof UiField>) => (
  <UiField className={cn("flex flex-col gap-1.5", className)} {...props} />
);

export const FieldLabel = ({ className, ...props }: P<typeof UiFieldLabel>) => (
  <UiFieldLabel
    className={cn(
      "text-[13px] font-medium text-foreground leading-snug",
      className,
    )}
    {...props}
  />
);

export const FieldError = ({ className, ...props }: P<typeof UiFieldError>) => (
  <UiFieldError
    className={cn("m-0 text-[12px] font-medium text-err", className)}
    {...props}
  />
);
