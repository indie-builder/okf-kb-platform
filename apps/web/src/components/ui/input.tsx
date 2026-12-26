import {
  Input as UiInput,
  InputClear as UiInputClear,
  InputGroup as UiInputGroup,
} from "@ui-sdk/react/input";
import * as React from "react";
import { cn } from "@/lib/utils";

const InputGroupContext = React.createContext(false);

type InputProps = Omit<React.ComponentProps<typeof UiInput>, "className"> & {
  className?: string;
};

function Input({ className, ...props }: InputProps) {
  const inGroup = React.useContext(InputGroupContext);

  if (inGroup) {
    return (
      <UiInput
        className={cn(
          "h-full min-w-0 flex-1 border-0 bg-transparent p-0 text-[13px] text-[#0F0F10] shadow-none outline-none ring-0 placeholder:text-[#9CA3AF] disabled:cursor-not-allowed disabled:opacity-50",
          className,
        )}
        {...props}
      />
    );
  }

  return (
    <UiInput
      className={cn(
        "flex h-8 w-full rounded-[8px] border border-[#D8DCE3] bg-white px-3 py-1.5 text-[13px] text-[#0F0F10] outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-[#9CA3AF] hover:border-[#B8C0CC] focus:border-[#3782FF] focus:shadow-[inset_0_0_0_1px_#3782FF] aria-invalid:border-[#D92D20] aria-invalid:focus:border-[#D92D20] aria-invalid:focus:shadow-[inset_0_0_0_1px_#D92D20] disabled:cursor-not-allowed disabled:opacity-50",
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

function InputGroup({ className, children, ...props }: InputGroupProps) {
  return (
    <InputGroupContext.Provider value={true}>
      <UiInputGroup
        className={cn(
          "relative flex h-8 w-full items-center gap-1.5 rounded-[8px] border border-[#D8DCE3] bg-white px-2.5 text-[13px] text-[#0F0F10] transition-[border-color,box-shadow] duration-150 hover:border-[#B8C0CC] focus-within:border-[#3782FF] focus-within:shadow-[inset_0_0_0_1px_#3782FF]",
          className,
        )}
        {...props}
      >
        {children}
      </UiInputGroup>
    </InputGroupContext.Provider>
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
        "inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-[#6B7280] outline-none transition-colors duration-100 hover:bg-[#F3F4F6] hover:text-[#0F0F10] focus-visible:shadow-[inset_0_0_0_1.5px_#3782FF]",
        className,
      )}
      {...props}
    />
  );
}

export { Input, InputClear, InputGroup };
