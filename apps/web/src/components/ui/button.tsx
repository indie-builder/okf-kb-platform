import {
  Button as UiButton,
  type ButtonProps as UiButtonProps,
} from "@ui-sdk/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer select-none touch-manipulation items-center justify-center gap-1.5 whitespace-nowrap rounded-[8px] text-[13px] font-medium outline-none transition-[transform,scale,background-color,color,border-color,box-shadow] duration-[140ms] ease-[var(--ease-out)] active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3782FF] disabled:pointer-events-none disabled:opacity-50 disabled:active:scale-100 data-disabled:pointer-events-none data-disabled:opacity-50 data-disabled:active:scale-100 data-pending:opacity-75 motion-reduce:active:scale-100 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default:
          "bg-[#1B5FD6] text-white hover:bg-[#184FAF] active:bg-[#1747A2]",
        destructive:
          "bg-destructive text-destructive-foreground hover:bg-[#b42318]",
        outline:
          "border border-[#D8DCE3] bg-white text-[#0F0F10] hover:border-[#B8C0CC] hover:bg-[#F8FAFC]",
        secondary:
          "border border-[#EAECEF] bg-[#F3F4F6] text-[#0F0F10] hover:bg-[#E5E7EB]",
        ghost:
          "bg-transparent text-foreground/80 hover:bg-[#F3F4F6] hover:text-foreground",
        link: "text-[#1B5FD6] underline-offset-4 hover:underline",
      },
      size: {
        default: "h-9 rounded-[10px] px-4 py-2",
        sm: "h-8 px-3 text-[13px]",
        xs: "h-7 rounded-[7px] px-2 text-xs",
        lg: "h-10 rounded-[10px] px-5",
        icon: "size-8 p-0",
        "icon-sm": "size-7 rounded-[7px] p-0",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

type ButtonProps = Omit<UiButtonProps, "className"> &
  VariantProps<typeof buttonVariants> & {
    className?: string;
  };

function Button({ className, variant, size, ...props }: ButtonProps) {
  return (
    <UiButton
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  );
}

export { Button, buttonVariants, type ButtonProps };
