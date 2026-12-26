import {
  Field as UiField,
  FieldDescription as UiFieldDescription,
  FieldError as UiFieldError,
  FieldLabel as UiFieldLabel,
} from "@ui-sdk/react/field";
import type * as React from "react";
import { cn } from "@/lib/utils";

type FieldProps = Omit<React.ComponentProps<typeof UiField>, "className"> & {
  className?: string;
};

function Field({ className, ...props }: FieldProps) {
  return (
    <UiField className={cn("flex flex-col gap-1.5", className)} {...props} />
  );
}

type FieldLabelProps = Omit<
  React.ComponentProps<typeof UiFieldLabel>,
  "className"
> & {
  className?: string;
};

function FieldLabel({ className, ...props }: FieldLabelProps) {
  return (
    <UiFieldLabel
      className={cn(
        "text-[13px] font-medium text-slate-700 leading-none",
        className,
      )}
      {...props}
    />
  );
}

type FieldDescriptionProps = Omit<
  React.ComponentProps<typeof UiFieldDescription>,
  "className"
> & {
  className?: string;
};

function FieldDescription({ className, ...props }: FieldDescriptionProps) {
  return (
    <UiFieldDescription
      className={cn("m-0 text-xs text-muted-foreground", className)}
      {...props}
    />
  );
}

type FieldErrorProps = Omit<
  React.ComponentProps<typeof UiFieldError>,
  "className"
> & {
  className?: string;
};

function FieldError({ className, ...props }: FieldErrorProps) {
  return (
    <UiFieldError
      className={cn("m-0 text-xs font-medium text-destructive", className)}
      {...props}
    />
  );
}

export { Field, FieldDescription, FieldError, FieldLabel };
