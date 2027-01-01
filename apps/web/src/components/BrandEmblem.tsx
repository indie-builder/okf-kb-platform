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
  docs: "text-[#1F5EDB]",
  code: "text-[#0A7A3E]",
  hybrid: "text-[#2B59A2]",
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
      viewBox="0 0 40 40"
      fill="none"
      aria-hidden
      className={cn("shrink-0", covers[mode])}
    >
      <path
        d="M9 3h21.5A3.5 3.5 0 0 1 34 6.5V35a2 2 0 0 1-2 2H9a5 5 0 0 1-5-5V8a5 5 0 0 1 5-5Z"
        fill="currentColor"
      />
      <path
        d="M9 3h2v27H9a5 5 0 0 0-5 5V8a5 5 0 0 1 5-5Z"
        fill="black"
        opacity=".13"
      />
      <path d="M9 29h25v6H9a3 3 0 1 1 0-6Z" fill="white" fillOpacity=".95" />
      <path
        d="M10 32h22"
        stroke="currentColor"
        strokeOpacity=".32"
        strokeWidth="1.25"
        strokeLinecap="round"
      />
      <g
        stroke="white"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      >
        {mode === "docs" ? (
          <path d="M16 11h12m-12 5h12m-12 5h7" />
        ) : mode === "code" ? (
          <path d="m18 12-4 4 4 4m9-8 4 4-4 4m-3-10-3 12" />
        ) : (
          <path d="m22 9-8 4.5 8 4.5 8-4.5L22 9Zm-8 10 8 4.5 8-4.5" />
        )}
      </g>
    </svg>
  );
}
