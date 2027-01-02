import {
  Command as UiCommand,
  CommandEmpty as UiCommandEmpty,
  CommandGroup as UiCommandGroup,
  CommandGroupLabel as UiCommandGroupLabel,
  CommandInput as UiCommandInput,
  CommandItem as UiCommandItem,
  CommandList as UiCommandList,
  CommandStatus as UiCommandStatus,
} from "@ui-sdk/react/command";
export type {
  CommandData,
  CommandDataGroup,
  CommandDataItem,
} from "@ui-sdk/react/command";
import { SearchIcon } from "lucide-react";
import type * as React from "react";
import { cn } from "@/lib/utils";

type P<T extends React.ElementType> = Omit<
  React.ComponentProps<T>,
  "className"
> & { className?: string };

export const Command = ({
  className,
  loop = false,
  ...props
}: P<typeof UiCommand>) => (
  <UiCommand
    loop={loop}
    className={cn(
      "flex h-full w-full flex-col overflow-hidden rounded-[12px] bg-surface text-foreground",
      className,
    )}
    {...props}
  />
);

export const CommandInput = ({
  className,
  ...props
}: P<typeof UiCommandInput>) => (
  <div
    data-slot="command-input-wrapper"
    className="flex h-9 items-center gap-2 border-b border-border-subtle px-3"
  >
    <SearchIcon
      className="size-4 shrink-0 text-muted-foreground"
      aria-hidden="true"
    />
    <UiCommandInput
      className={cn(
        "flex h-full w-full rounded-[8px] bg-transparent py-0 text-[13px] text-foreground outline-hidden placeholder:text-[var(--text-placeholder)] disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    />
  </div>
);

export const CommandList = ({
  className,
  ...props
}: P<typeof UiCommandList>) => (
  <UiCommandList
    className={cn(
      "max-h-[300px] scroll-py-1 overflow-x-hidden overflow-y-auto",
      className,
    )}
    {...props}
  />
);

export const CommandEmpty = ({
  className,
  ...props
}: P<typeof UiCommandEmpty>) => (
  <UiCommandEmpty
    className={cn(
      "py-6 text-center text-[13px] text-muted-foreground empty:hidden",
      className,
    )}
    {...props}
  />
);

export const CommandStatus = ({
  className,
  ...props
}: P<typeof UiCommandStatus>) => (
  <UiCommandStatus
    className={cn(
      "px-4 py-4 text-[13px] text-muted-foreground empty:hidden",
      className,
    )}
    {...props}
  />
);

export const CommandGroupLabel = ({
  className,
  ...props
}: P<typeof UiCommandGroupLabel>) => (
  <UiCommandGroupLabel
    className={cn(
      "px-2 py-1.5 text-[12px] font-medium text-muted-foreground",
      className,
    )}
    {...props}
  />
);

export const CommandGroup = ({
  className,
  heading,
  children,
  ...props
}: Omit<P<typeof UiCommandGroup>, "children"> & {
  heading?: React.ReactNode;
  children?: React.ReactNode;
}) => (
  <UiCommandGroup
    className={cn("overflow-hidden p-1 text-foreground", className)}
    {...props}
  >
    {heading && <CommandGroupLabel>{heading}</CommandGroupLabel>}
    {children}
  </UiCommandGroup>
);

export const CommandItem = ({
  className,
  ...props
}: P<typeof UiCommandItem>) => (
  <UiCommandItem
    className={cn(
      "relative flex cursor-default items-center gap-2 rounded-[8px] px-2 py-1.5 text-[13px] text-foreground outline-hidden select-none data-disabled:pointer-events-none data-disabled:opacity-50 data-highlighted:bg-surface-hover data-highlighted:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground",
      className,
    )}
    {...props}
  />
);
