import {
  Progress as UiProgress,
  ProgressIndicator as UiProgressIndicator,
  ProgressLabel as UiProgressLabel,
  ProgressTrack as UiProgressTrack,
  ProgressValue as UiProgressValue,
} from "@ui-sdk/react/progress";
import type * as React from "react";
import { cn } from "@/lib/utils";

type P<T extends React.ElementType> = Omit<
  React.ComponentProps<T>,
  "className"
> & { className?: string };

export const ProgressLabel = UiProgressLabel;
export const ProgressValue = UiProgressValue;

export const Progress = ({ className, ...props }: P<typeof UiProgress>) => (
  <UiProgress
    className={cn("flex w-full flex-col gap-1", className)}
    {...props}
  />
);

export const ProgressTrack = ({
  className,
  ...props
}: P<typeof UiProgressTrack>) => (
  <UiProgressTrack
    className={cn(
      "h-1.5 w-full overflow-hidden rounded-full bg-surface-hover",
      className,
    )}
    {...props}
  />
);

export const ProgressIndicator = ({
  className,
  render,
  ...props
}: P<typeof UiProgressIndicator>) => (
  <UiProgressIndicator
    className={cn(
      "h-full w-full origin-left bg-primary transition-transform duration-200 ease-[var(--ease-out)] motion-reduce:transition-none",
      className,
    )}
    render={
      render ??
      ((partProps, state) => (
        <div
          {...partProps}
          style={{
            ...partProps.style,
            ...(state.percent !== null
              ? {
                  width: "100%",
                  transform: `scaleX(${state.percent / 100})`,
                }
              : {}),
          }}
        />
      ))
    }
    {...props}
  />
);
