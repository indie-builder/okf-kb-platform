import { type ComponentProps, lazy, Suspense } from "react";
import { Skeleton } from "@/components/ui/skeleton";

const Preview = lazy(() =>
  import("./MarkdownView").then((m) => ({ default: m.MarkdownView })),
);

export function MarkdownPreview(props: ComponentProps<typeof Preview>) {
  return (
    <Suspense
      fallback={
        <div className="flex flex-col gap-2 py-1" aria-hidden="true">
          <Skeleton className="h-3.5 w-full rounded-[4px]" />
          <Skeleton className="h-3.5 w-11/12 rounded-[4px]" />
          <Skeleton className="h-3.5 w-3/4 rounded-[4px]" />
        </div>
      }
    >
      <Preview {...props} />
    </Suspense>
  );
}
