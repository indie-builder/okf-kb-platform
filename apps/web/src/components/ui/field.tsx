import {
  Field as UiField,
  FieldDescription as UiFieldDescription,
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
      "text-[13px] font-medium text-slate-700 leading-none",
      className,
    )}
    {...props}
  />
);

export const FieldDescription = ({
  className,
  ...props
}: P<typeof UiFieldDescription>) => (
  <UiFieldDescription
    className={cn("m-0 text-xs text-muted-foreground", className)}
    {...props}
  />
);

export const FieldError = ({ className, ...props }: P<typeof UiFieldError>) => (
  <UiFieldError
    className={cn("m-0 text-xs font-medium text-destructive", className)}
    {...props}
  />
);
