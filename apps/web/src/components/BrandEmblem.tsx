import { cn } from "@/lib/utils";

interface BrandEmblemProps {
  size?: number;
  className?: string;
}

export function BrandEmblem({ size = 26, className }: BrandEmblemProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className={cn("shrink-0", className)}
    >
      <rect
        width="32"
        height="32"
        rx="8"
        fill="#161617"
        stroke="#303032"
        strokeWidth="1.2"
      />
      <rect x="6.5" y="7.5" width="7.5" height="17" rx="2.5" fill="#3782FF" />
      <circle cx="21" cy="11.5" r="3.5" fill="#FFFFFF" />
      <circle cx="21" cy="20.5" r="3.5" fill="#00C352" />
      <path
        d="M14 11.5H17.5M14 20.5H17.5"
        stroke="#3E3E3F"
        strokeWidth="1.65"
        strokeLinecap="round"
      />
    </svg>
  );
}
