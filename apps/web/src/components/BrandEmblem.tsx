import { cn } from "@/lib/utils";
import type { KnowledgeBaseMode } from "@/types";

export function BrandEmblem({ size = 28 }: { size?: number }) {
  return (
    <img
      src="/okf-kb.svg"
      width={size}
      height={size}
      alt=""
      className="shrink-0"
    />
  );
}

const covers = {
  docs: "text-[var(--brand-blue)]",
  code: "text-ok",
  hybrid: "text-primary",
};

export function LibraryMark({
  mode,
  size = 34,
}: {
  mode: KnowledgeBaseMode;
  size?: number;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 36 36"
      fill="none"
      aria-hidden
      className={cn("shrink-0", covers[mode])}
    >
      <rect width="36" height="36" rx="9" fill="currentColor" />
      <rect
        x="0.5"
        y="0.5"
        width="35"
        height="35"
        rx="8.5"
        stroke="white"
        strokeOpacity="0.14"
      />
      <rect
        x="6.5"
        y="6.5"
        width="3.25"
        height="23"
        rx="1.625"
        fill="white"
        fillOpacity="0.28"
      />
      <g
        stroke="white"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      >
        {mode === "docs" ? (
          <path d="M14 12h13m-13 6h13m-13 6h7.5" />
        ) : mode === "code" ? (
          <path d="m16.5 13-3.5 5 3.5 5m8.5-10 3.5 5-3.5 5m-3-11.5-2.5 13" />
        ) : (
          <>
            <path d="m21 10.5-7 4 7 4 7-4-7-4Z" />
            <path d="m14 20 7 4 7-4" />
            <circle cx="21" cy="24" r="1.2" fill="white" stroke="none" />
          </>
        )}
      </g>
    </svg>
  );
}
