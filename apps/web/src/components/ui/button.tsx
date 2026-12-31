import {
  Button as UiButton,
  type ButtonProps as UiButtonProps,
} from "@ui-sdk/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer select-none touch-manipulation items-center justify-center gap-1.5 whitespace-nowrap rounded-[6px] text-[13px] font-medium outline-none transition-[transform,scale,background-color,color,border-color,box-shadow] duration-[140ms] ease-[var(--ease-out)] active:scale-[0.97] focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand-blue)] disabled:pointer-events-none disabled:opacity-50 disabled:active:scale-100 data-disabled:pointer-events-none data-disabled:opacity-50 data-disabled:active:scale-100 data-pending:opacity-75 motion-reduce:active:scale-100 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default:
          "bg-[var(--primary)] text-white shadow-[0_1px_2px_rgba(15,15,16,0.08),inset_0_1px_0_rgba(255,255,255,0.16)] hover:bg-[var(--primary-hover)] active:bg-[var(--primary-active)]",
        destructive:
          "bg-[#D92D20] text-white shadow-[0_1px_2px_rgba(15,15,16,0.08),inset_0_1px_0_rgba(255,255,255,0.14)] hover:bg-[#B42318] active:bg-[#912018]",
        outline:
          "border border-[var(--border-control)] bg-white text-[#0F0F10] shadow-[0_1px_1px_rgba(15,15,16,0.03)] hover:border-[var(--border-hover)] hover:bg-[#FAFBFD]",
        secondary:
          "border border-[#E4E6EB] bg-[#F2F4F7] text-[#0F0F10] hover:bg-[#E8EBF0]",
        ghost:
          "bg-transparent text-[#474B54] hover:bg-[#EFEFF3] hover:text-[#0F0F10]",
        link: "text-[#1D63DF] underline underline-offset-4 decoration-[#1D63DF]/40 hover:decoration-[#1D63DF]",
      },
      size: {
        default: "h-9 rounded-[6px] px-3.5 py-2",
        sm: "h-8 rounded-[6px] px-2.5 text-[13px]",
        xs: "h-7 rounded-[6px] px-2 text-xs",
        lg: "h-10 rounded-[8px] px-5",
        icon: "size-8 rounded-[6px] p-0",
        "icon-sm": "size-7 rounded-[6px] p-0",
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
