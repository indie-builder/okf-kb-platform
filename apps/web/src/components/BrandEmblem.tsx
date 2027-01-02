import { useId } from "react";
import type { KnowledgeBaseMode } from "@/types";

export function BrandEmblem({ size = 28 }: { size?: number }) {
  const gradId = useId();
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 28 28"
      fill="none"
      aria-hidden
      className="shrink-0 rounded-[7px] shadow-[0_1px_3px_rgba(27,95,214,0.28)]"
    >
      <defs>
        <linearGradient
          id={gradId}
          x1="0"
          y1="0"
          x2="28"
          y2="28"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#3782FF" />
          <stop offset="1" stopColor="#1B5FD6" />
        </linearGradient>
      </defs>
      <rect width="28" height="28" rx="7" fill={`url(#${gradId})`} />
      <rect
        x="0.5"
        y="0.5"
        width="27"
        height="27"
        rx="6.5"
        stroke="white"
        strokeOpacity="0.18"
      />
      <path
        d="M8.5 8v12M15.75 9 9.75 14l6.5 5.75"
        stroke="white"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="8.5" cy="8" r="1.25" fill="white" />
      <circle cx="8.5" cy="20" r="1.25" fill="white" />
      <circle cx="16.25" cy="19.75" r="1.25" fill="white" />
      <circle cx="20.5" cy="7.5" r="1.9" fill="#00C352" />
    </svg>
  );
}

export function LibraryMark({
  mode,
  size = 34,
}: {
  mode: KnowledgeBaseMode;
  size?: number;
}) {
  const gradId = useId();
  const isHybrid = mode === "hybrid";
  const isCode = mode === "code";
  const fill = isHybrid ? `url(#${gradId})` : isCode ? "#EAFBF1" : "#EAF2FF";
  const stroke = isHybrid
    ? "rgba(255,255,255,0.18)"
    : isCode
      ? "rgba(0,195,82,0.22)"
      : "rgba(37,111,232,0.2)";
  const glyph = isHybrid ? "#FFFFFF" : isCode ? "#007A33" : "#1A56C4";

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 36 36"
      fill="none"
      aria-hidden
      className="shrink-0"
    >
      {isHybrid && (
        <defs>
          <linearGradient
            id={gradId}
            x1="0"
            y1="0"
            x2="36"
            y2="36"
            gradientUnits="userSpaceOnUse"
          >
            <stop stopColor="#3782FF" />
            <stop offset="1" stopColor="#1B5FD6" />
          </linearGradient>
        </defs>
      )}
      <rect width="36" height="36" rx="9" fill={fill} />
      <rect x="0.5" y="0.5" width="35" height="35" rx="8.5" stroke={stroke} />
      <g
        stroke={glyph}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.65"
      >
        {mode === "docs" ? (
          <path d="M11.5 12h13m-13 6h13m-13 6h8" />
        ) : mode === "code" ? (
          <path d="m13.5 13-4 5 4 5m9-10 4 5-4 5m-3.25-11.5-2.5 13" />
        ) : (
          <>
            <path d="m18 10-7.5 4.25L18 18.5l7.5-4.25L18 10Z" />
            <path d="m10.5 18.75 7.5 4.25 7.5-4.25" />
            <path d="m10.5 23 7.5 3.75 7.5-3.75" strokeOpacity="0.45" />
          </>
        )}
      </g>
      {isHybrid && <circle cx="27.5" cy="8.5" r="2" fill="#00C352" />}
    </svg>
  );
}
