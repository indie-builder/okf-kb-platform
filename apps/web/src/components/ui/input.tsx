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
          ? "h-full min-w-0 flex-1 border-0 bg-transparent p-0 text-[13px] text-[#0F0F10] shadow-none outline-none ring-0 placeholder:text-[#666B76] disabled:cursor-not-allowed disabled:opacity-50"
          : "flex h-8 w-full rounded-[6px] border border-[var(--border-control)] bg-white px-3 py-1.5 text-[13px] text-[#0F0F10] outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-[#666B76] hover:border-[#5C626E] focus:border-[#3782FF] focus:shadow-[inset_0_0_0_1px_#3782FF] aria-invalid:border-[#D92D20] aria-invalid:focus:border-[#D92D20] aria-invalid:focus:shadow-[inset_0_0_0_1px_#D92D20] disabled:cursor-not-allowed disabled:opacity-50",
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
        "relative flex h-8 w-full items-center gap-1.5 rounded-[6px] border border-[var(--border-control)] bg-white px-2.5 text-[13px] text-[#0F0F10] transition-[border-color,box-shadow] duration-150 hover:border-[#5C626E] focus-within:border-[#3782FF] focus-within:shadow-[inset_0_0_0_1px_#3782FF] has-[[aria-invalid=true]]:border-[#D92D20] has-[[aria-invalid=true]]:focus-within:border-[#D92D20] has-[[aria-invalid=true]]:focus-within:shadow-[inset_0_0_0_1px_#D92D20]",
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
      "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-[5px] text-[#5C626E] outline-none transition-colors duration-100 hover:bg-[#EFEFF3] hover:text-[#0F0F10] focus-visible:shadow-[inset_0_0_0_1.5px_#3782FF]",
      className,
    )}
    {...props}
  />
);
