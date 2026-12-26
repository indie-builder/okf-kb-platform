import {
  Progress as UiProgress,
  ProgressIndicator as UiProgressIndicator,
  ProgressLabel as UiProgressLabel,
  ProgressTrack as UiProgressTrack,
  ProgressValue as UiProgressValue,
} from "@ui-sdk/react/progress";
import type * as React from "react";
import { cn } from "@/lib/utils";

type ProgressProps = Omit<
  React.ComponentProps<typeof UiProgress>,
  "className"
> & {
  className?: string;
};

function Progress({ className, ...props }: ProgressProps) {
  return (
    <UiProgress
      className={cn("flex w-full flex-col gap-1", className)}
      {...props}
    />
  );
}

type ProgressTrackProps = Omit<
  React.ComponentProps<typeof UiProgressTrack>,
  "className"
> & {
  className?: string;
};

function ProgressTrack({ className, ...props }: ProgressTrackProps) {
  return (
    <UiProgressTrack
      className={cn(
        "h-1.5 w-full overflow-hidden rounded-full bg-border",
        className,
      )}
      {...props}
    />
  );
}

type ProgressIndicatorProps = Omit<
  React.ComponentProps<typeof UiProgressIndicator>,
  "className"
> & {
  className?: string;
};

function ProgressIndicator({ className, ...props }: ProgressIndicatorProps) {
  return (
    <UiProgressIndicator
      className={cn(
        "h-full bg-primary transition-[width] duration-200 ease-out",
        className,
      )}
      {...props}
    />
  );
}

export {
  Progress,
  ProgressIndicator,
  ProgressTrack,
  UiProgressLabel as ProgressLabel,
  UiProgressValue as ProgressValue,
};
