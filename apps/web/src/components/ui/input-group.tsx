import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

export const InputGroup = ({
  className,
  ...props
}: React.ComponentProps<"div">) => (
  <div
    data-slot="input-group"
    role="group"
    className={cn(
      "group/input-group relative flex h-9 w-full min-w-0 items-center rounded-[8px] border border-[var(--border-control)] bg-surface text-foreground shadow-[0_1px_2px_rgba(15,39,92,0.035)] transition-[border-color,box-shadow] duration-[160ms] ease-[var(--ease-out)] outline-none [@media(hover:hover)_and_(pointer:fine)]:hover:border-[var(--border-hover)] has-[>textarea]:h-auto",
      "has-[>[data-align=inline-start]]:[&>input]:pl-2 has-[>[data-align=inline-end]]:[&>input]:pr-2",
      "has-[>[data-align=block-start]]:h-auto has-[>[data-align=block-start]]:flex-col has-[>[data-align=block-start]]:[&>input]:pb-3",
      "has-[>[data-align=block-end]]:h-auto has-[>[data-align=block-end]]:flex-col has-[>[data-align=block-end]]:[&>input]:pt-3",
      "has-[[data-slot=input-group-control]:focus]:border-[var(--ring)] has-[[data-slot=input-group-control]:focus]:shadow-[inset_0_0_0_1px_var(--ring)]",
      "has-[[data-input-group-control]:focus]:border-[var(--ring)] has-[[data-input-group-control]:focus]:shadow-[inset_0_0_0_1px_var(--ring)]",
      "has-[[data-slot][aria-invalid=true]]:border-destructive has-[[data-slot][aria-invalid=true]]:shadow-[inset_0_0_0_1px_var(--destructive)]",
      className,
    )}
    {...props}
  />
);

const addonVariants = cva(
  "flex h-auto cursor-text items-center justify-center gap-2 py-1.5 text-[13px] font-medium text-muted-foreground select-none group-data-[disabled=true]/input-group:opacity-50 [&>kbd]:rounded-[5px] [&>svg:not([class*='size-'])]:size-4",
  {
    variants: {
      align: {
        "inline-start":
          "order-first pl-3 has-[>button]:ml-[-0.45rem] has-[>kbd]:ml-[-0.35rem]",
        "inline-end":
          "order-last pr-3 has-[>button]:mr-[-0.45rem] has-[>kbd]:mr-[-0.35rem]",
        "block-start":
          "order-first w-full justify-start px-3 pt-3 group-has-[>input]/input-group:pt-2.5 [.border-b]:pb-3",
        "block-end":
          "order-last w-full justify-start px-3 pb-3 group-has-[>input]/input-group:pb-2.5 [.border-t]:pt-3",
      },
    },
    defaultVariants: { align: "inline-start" },
  },
);

export const InputGroupAddon = ({
  className,
  align = "inline-start",
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof addonVariants>) => (
  <div
    role="group"
    data-slot="input-group-addon"
    data-align={align}
    className={cn(addonVariants({ align }), className)}
    onClick={(e) => {
      if (!(e.target as HTMLElement).closest("button")) {
        e.currentTarget.parentElement?.querySelector("input")?.focus();
      }
    }}
    {...props}
  />
);

const buttonVariants = cva("flex items-center gap-2 text-[13px] shadow-none", {
  variants: {
    size: {
      xs: "h-6 gap-1 rounded-[6px] px-2 has-[>svg]:px-2 [&>svg:not([class*='size-'])]:size-3.5",
      sm: "h-8 gap-1.5 rounded-[8px] px-2.5 has-[>svg]:px-2.5",
      "icon-xs": "size-6 rounded-[6px] p-0 has-[>svg]:p-0",
      "icon-sm": "size-8 rounded-[8px] p-0 has-[>svg]:p-0",
    },
  },
  defaultVariants: { size: "xs" },
});

export const InputGroupButton = ({
  className,
  type = "button",
  variant = "ghost",
  size = "xs",
  ...props
}: Omit<React.ComponentProps<typeof Button>, "size"> &
  VariantProps<typeof buttonVariants>) => (
  <Button
    type={type}
    data-size={size}
    variant={variant}
    className={cn(buttonVariants({ size }), className)}
    {...props}
  />
);

export const InputGroupTextarea = ({
  className,
  ...props
}: React.ComponentProps<typeof Textarea>) => (
  <Textarea
    data-slot="input-group-control"
    data-input-group-control=""
    className={cn(
      "flex-1 resize-none rounded-none border-0 bg-transparent py-3 shadow-none [@media(hover:hover)_and_(pointer:fine)]:hover:border-0 focus:border-0 focus:shadow-none focus-visible:ring-0 focus-visible:shadow-none aria-invalid:border-0 aria-invalid:focus:border-0 aria-invalid:focus:shadow-none",
      className,
    )}
    {...props}
  />
);
