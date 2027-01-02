import {
  Button as UiButton,
  type ButtonProps as UiButtonProps,
} from "@ui-sdk/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer select-none touch-manipulation items-center justify-center gap-1.5 whitespace-nowrap rounded-[8px] text-[13px] font-medium outline-none transition-[transform,scale,background-color,color,border-color,box-shadow] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.97] focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ring)] disabled:pointer-events-none disabled:opacity-50 disabled:active:scale-100 data-disabled:pointer-events-none data-disabled:opacity-50 data-disabled:active:scale-100 data-pending:opacity-75 motion-reduce:active:scale-100 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default:
          "bg-[var(--primary)] text-primary-foreground shadow-[0_1px_2px_rgba(10,12,16,0.22),inset_0_1px_0_rgba(255,255,255,0.14)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-[var(--primary-hover)] active:bg-[var(--primary-active)]",
        destructive:
          "bg-[var(--destructive)] text-destructive-foreground shadow-[0_1px_2px_rgba(10,12,16,0.16),inset_0_1px_0_rgba(255,255,255,0.14)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-[var(--destructive-hover)] active:bg-[var(--destructive-active)]",
        outline:
          "border border-[var(--border-control)] bg-surface text-foreground shadow-[0_1px_1.5px_rgba(10,12,16,0.03)] [@media(hover:hover)_and_(pointer:fine)]:hover:border-[var(--border-hover)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-subtle",
        secondary:
          "border border-border bg-secondary text-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-active",
        ghost:
          "bg-transparent text-text-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
        link: "text-[var(--brand-blue-ink)] underline underline-offset-4 decoration-[var(--brand-blue-border)] [@media(hover:hover)_and_(pointer:fine)]:hover:text-[var(--brand-blue-hover)] [@media(hover:hover)_and_(pointer:fine)]:hover:decoration-[var(--brand-blue-hover)]",
      },
      size: {
        default: "h-9 rounded-[8px] px-3.5 py-2",
        sm: "h-8 rounded-[8px] px-2.5 text-[13px]",
        xs: "h-7 rounded-[7px] px-2 text-[12px]",
        lg: "h-10 rounded-[8px] px-5",
        icon: "size-8 rounded-[8px] p-0",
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
