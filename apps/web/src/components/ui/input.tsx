import {
  Input as UiInput,
  InputClear as UiInputClear,
  InputGroup as UiInputGroup,
} from "@ui-sdk/react/input";
import * as React from "react";
import { cn } from "@/lib/utils";

type P<T extends React.ElementType> = Omit<
  React.ComponentProps<T>,
  "className"
> & { className?: string };
const InputGroupContext = React.createContext(false);

export function Input({ className, ...props }: P<typeof UiInput>) {
  const inGroup = React.useContext(InputGroupContext);
  return (
    <UiInput
      className={cn(
        inGroup
          ? "h-full min-w-0 flex-1 border-0 bg-transparent p-0 text-[13px] text-foreground shadow-none outline-none ring-0 placeholder:text-[var(--text-placeholder)] disabled:cursor-not-allowed disabled:opacity-50"
          : "flex h-8 w-full rounded-[6px] border border-[var(--border-control)] bg-surface px-3 py-1.5 text-[13px] text-foreground outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-[var(--text-placeholder)] hover:border-[var(--border-hover)] focus:border-primary focus:shadow-[inset_0_0_0_1px_var(--ring)] aria-invalid:border-destructive aria-invalid:focus:border-destructive aria-invalid:focus:shadow-[inset_0_0_0_1px_var(--destructive)] disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

export const InputGroup = ({
  className,
  children,
  ...props
}: P<typeof UiInputGroup>) => (
  <InputGroupContext.Provider value={true}>
    <UiInputGroup
      className={cn(
        "relative flex h-8 w-full items-center gap-1.5 rounded-[6px] border border-[var(--border-control)] bg-surface px-2.5 text-[13px] text-foreground transition-[border-color,box-shadow] duration-150 hover:border-[var(--border-hover)] focus-within:border-primary focus-within:shadow-[inset_0_0_0_1px_var(--ring)] has-[[aria-invalid=true]]:border-destructive has-[[aria-invalid=true]]:focus-within:border-destructive has-[[aria-invalid=true]]:focus-within:shadow-[inset_0_0_0_1px_var(--destructive)]",
        className,
      )}
      {...props}
    >
      {children}
    </UiInputGroup>
  </InputGroupContext.Provider>
);

export const InputClear = ({ className, ...props }: P<typeof UiInputClear>) => (
  <UiInputClear
    className={cn(
      "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-[5px] text-muted-foreground outline-none transition-colors duration-100 hover:bg-surface-hover hover:text-foreground focus-visible:shadow-[inset_0_0_0_1.5px_var(--ring)]",
      className,
    )}
    {...props}
  />
);
