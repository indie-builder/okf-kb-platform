import { type ComponentProps, lazy, Suspense } from "react";
import { Skeleton } from "@/components/ui/skeleton";

const Preview = lazy(() =>
  import("./MarkdownView").then((m) => ({ default: m.MarkdownView })),
);

export function MarkdownPreview(props: ComponentProps<typeof Preview>) {
  return (
    <Suspense fallback={<Skeleton className="h-16 w-full rounded-[8px]" />}>
      <Preview {...props} />
    </Suspense>
  );
}
