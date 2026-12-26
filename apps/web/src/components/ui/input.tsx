import {
  Input as UiInput,
  InputClear as UiInputClear,
  InputGroup as UiInputGroup,
} from "@ui-sdk/react/input";
import type * as React from "react";
import { cn } from "@/lib/utils";

type InputProps = Omit<React.ComponentProps<typeof UiInput>, "className"> & {
  className?: string;
};

function Input({ className, ...props }: InputProps) {
  return (
    <UiInput
      className={cn(
        "flex h-8 w-full rounded-[10px] border border-input bg-card px-3 py-1.5 text-[13px] text-foreground outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/20 aria-invalid:border-destructive disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

type InputGroupProps = Omit<
  React.ComponentProps<typeof UiInputGroup>,
  "className"
> & {
  className?: string;
};

function InputGroup({ className, ...props }: InputGroupProps) {
  return (
    <UiInputGroup
      className={cn(
        "relative flex h-8 w-full items-center gap-1.5 rounded-[10px] border border-input bg-card px-2.5 text-[13px] text-foreground transition-[border-color,box-shadow] duration-150 focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/20 [&_input]:h-full [&_input]:min-w-0 [&_input]:flex-1 [&_input]:border-0 [&_input]:bg-transparent [&_input]:p-0 [&_input]:ring-0",
        className,
      )}
      {...props}
    />
  );
}

type InputClearProps = Omit<
  React.ComponentProps<typeof UiInputClear>,
  "className"
> & {
  className?: string;
};

function InputClear({ className, ...props }: InputClearProps) {
  return (
    <UiInputClear
      className={cn(
        "inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground",
        className,
      )}
      {...props}
    />
  );
}

export { Input, InputClear, InputGroup };
