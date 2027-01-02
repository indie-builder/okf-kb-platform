"use client";

import {
  Collapsible,
  CollapsiblePanel as CollapsibleContent,
  CollapsibleTrigger,
} from "@ui-sdk/react/collapsible";
import { cn } from "@/lib/utils";
import { BookIcon, ChevronDownIcon } from "lucide-react";
import type { ComponentProps } from "react";

export const Sources = ({
  className,
  ...props
}: Omit<ComponentProps<typeof Collapsible>, "className"> & {
  className?: string;
}) => (
  <Collapsible
    className={cn(
      "not-prose mb-4 text-[12px] text-accent-foreground",
      className,
    )}
    {...props}
  />
);

export const SourcesTrigger = ({
  className,
  count,
  children,
  ...props
}: Omit<ComponentProps<typeof CollapsibleTrigger>, "className"> & {
  className?: string;
  count: number;
}) => (
  <CollapsibleTrigger
    className={cn(
      "group/sources flex cursor-pointer items-center gap-2 text-text-secondary transition-[transform,scale,color,background-color,border-color] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.97] motion-reduce:active:scale-100 hover:text-foreground",
      className,
    )}
    {...props}
  >
    {children ?? (
      <>
        <p className="font-medium">Used {count} sources</p>
        <ChevronDownIcon className="h-4 w-4 transition-transform duration-[160ms] ease-[var(--ease-out)] motion-reduce:transition-none group-data-[open]/sources:rotate-180" />
      </>
    )}
  </CollapsibleTrigger>
);

export const SourcesContent = ({
  className,
  ...props
}: Omit<ComponentProps<typeof CollapsibleContent>, "className"> & {
  className?: string;
}) => (
  <CollapsibleContent
    className={cn(
      "mt-3 flex w-fit flex-col gap-2 outline-none transition-[opacity,transform,translate] duration-[160ms] ease-[var(--ease-out)] data-starting-style:-translate-y-1 data-starting-style:opacity-0 data-ending-style:-translate-y-1 data-ending-style:opacity-0 motion-reduce:transition-opacity motion-reduce:duration-[120ms] motion-reduce:data-starting-style:translate-y-0 motion-reduce:data-ending-style:translate-y-0",
      className,
    )}
    {...props}
  />
);

export const Source = ({
  href,
  title,
  children,
  className,
  ...props
}: ComponentProps<"a">) => (
  <a
    className={cn(
      "flex items-center gap-2 text-accent-foreground transition-[color,background-color,border-color] duration-[140ms] ease-[var(--ease-out)] hover:text-[var(--brand-blue-hover)]",
      className,
    )}
    href={href}
    rel="noreferrer"
    target="_blank"
    {...props}
  >
    {children ?? (
      <>
        <BookIcon className="h-4 w-4" />
        <span className="block font-medium">{title}</span>
      </>
    )}
  </a>
);
