import {
  Button as UiButton,
  type ButtonProps as UiButtonProps,
} from "@ui-sdk/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[10px] text-[13px] font-medium outline-none transition-[background-color,border-color,color,box-shadow] duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 disabled:pointer-events-none disabled:opacity-50 data-disabled:pointer-events-none data-disabled:opacity-50 data-pending:opacity-75 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default:
          "bg-[#256FE8] text-white hover:bg-[#3782FF] active:bg-[#1B5FD6]",
        destructive:
          "bg-destructive text-destructive-foreground hover:bg-[#b42318]",
        outline:
          "border border-input bg-card text-foreground hover:bg-secondary",
        secondary:
          "border border-border bg-secondary text-secondary-foreground hover:bg-[#e7e7e7]",
        ghost:
          "bg-transparent text-foreground/80 hover:bg-secondary hover:text-foreground",
        link: "text-[#1B5FD6] underline-offset-4 hover:underline",
      },
      size: {
        default: "h-9 rounded-2xl px-4 py-2",
        sm: "h-8 px-3 text-[13px]",
        xs: "h-7 rounded-lg px-2 text-xs",
        lg: "h-10 rounded-2xl px-5",
        icon: "size-8 p-0",
        "icon-sm": "size-7 rounded-lg p-0",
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
