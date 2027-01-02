import { ArrowUpRight } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface MiniGraphNeighbor {
  id: string;
  label: string;
  direction: "in" | "out" | "both";
  kind?: string;
  onSelect?: () => void;
}

export interface LocalMiniGraphProps {
  center: { id: string; label: string };
  neighbors: readonly MiniGraphNeighbor[];
  fullGraphLabel: string;
  onOpenFullGraph: () => void;
  title?: string;
}

const MAX_VISIBLE = 8;
const CX = 120;
const CY = 78;
const RX = 84;
const RY = 50;

const DIRECTION_LABEL = {
  in: "入链",
  out: "出链",
  both: "双向",
} as const;

const DIRECTION_STROKE = {
  in: "var(--ok-dot)",
  out: "var(--brand-blue)",
  both: "var(--border-strong)",
} as const;

const DIRECTION_DOT = {
  in: "bg-[var(--ok-dot)]",
  out: "bg-[var(--brand-blue)]",
  both: "bg-[var(--border-strong)]",
} as const;

export function LocalMiniGraph({
  center,
  neighbors,
  fullGraphLabel,
  onOpenFullGraph,
  title = "关联图谱",
}: LocalMiniGraphProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const uniqueMap = new Map<string, MiniGraphNeighbor>();
  for (const item of neighbors) {
    if (item.id === center.id) continue;
    const prev = uniqueMap.get(item.id);
    if (!prev) {
      uniqueMap.set(item.id, item);
      continue;
    }
    const direction =
      prev.direction === item.direction ? prev.direction : "both";
    uniqueMap.set(item.id, {
      id: prev.id,
      label: prev.label || item.label,
      direction,
      kind: prev.kind ?? item.kind,
      onSelect: prev.onSelect ?? item.onSelect,
    });
  }

  const uniqueNeighbors = [...uniqueMap.values()];
  if (uniqueNeighbors.length === 0) return null;

  const visible = uniqueNeighbors.slice(0, MAX_VISIBLE);
  const overflow = uniqueNeighbors.length - visible.length;

  const positions = visible.map((_, index) => {
    const angle =
      visible.length === 1
        ? 0
        : visible.length === 2
          ? index * Math.PI
          : -Math.PI / 2 + (index * Math.PI * 2) / visible.length;
    return {
      x: CX + Math.cos(angle) * RX,
      y: CY + Math.sin(angle) * RY,
    };
  });

  return (
    <section
      aria-label={title}
      className="flex flex-col gap-2.5 rounded-[12px] border border-border-subtle bg-surface-subtle/50 p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <h3 className="m-0 whitespace-nowrap text-[12px] font-semibold tracking-normal text-text-secondary">
            {title}
          </h3>
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
            {uniqueNeighbors.length}
          </span>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={onOpenFullGraph}
          className="h-6 shrink-0 gap-1 px-1.5 text-[11.5px] text-accent-foreground hover:bg-accent hover:text-accent-foreground"
        >
          <span>{fullGraphLabel}</span>
          <ArrowUpRight size={12} aria-hidden />
        </Button>
      </div>

      <div className="relative overflow-hidden rounded-[8px] border border-border-subtle bg-surface">
        <svg
          viewBox="0 0 240 156"
          aria-hidden="true"
          className="block h-auto w-full"
        >
          {visible.map((node, index) => {
            const pos = positions[index];
            const active = hoveredId === node.id;
            const dimmed = hoveredId !== null && !active;
            return (
              <line
                key={`e-${node.id}`}
                x1={CX}
                y1={CY}
                x2={pos.x}
                y2={pos.y}
                stroke={DIRECTION_STROKE[node.direction]}
                strokeWidth={
                  active ? 2 : node.direction === "both" ? 1.5 : 1.25
                }
                strokeDasharray={node.direction === "in" ? "3 2" : undefined}
                opacity={dimmed ? 0.2 : active ? 1 : 0.62}
                className="transition-[opacity] duration-[140ms] ease-[var(--ease-out)] motion-reduce:transition-none"
              />
            );
          })}
          <circle
            cx={CX}
            cy={CY}
            r={9}
            fill="var(--surface)"
            stroke="var(--border-strong)"
            strokeWidth={1.25}
          />
          <circle cx={CX} cy={CY} r={4} fill="var(--foreground)" />
          {visible.map((node, index) => {
            const pos = positions[index];
            const active = hoveredId === node.id;
            const dimmed = hoveredId !== null && !active;
            return (
              <circle
                key={`n-${node.id}`}
                cx={pos.x}
                cy={pos.y}
                r={active ? 5.5 : 4}
                fill={DIRECTION_STROKE[node.direction]}
                stroke="var(--surface)"
                strokeWidth={1.5}
                opacity={dimmed ? 0.28 : 1}
                className="transition-[opacity] duration-[140ms] ease-[var(--ease-out)] motion-reduce:transition-none"
              />
            );
          })}
        </svg>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-3 bottom-1.5 flex justify-center"
        >
          <span
            title={center.label}
            className="max-w-full truncate rounded-[5px] border border-border-subtle bg-surface/92 px-1.5 py-0.5 text-[10.5px] font-medium text-text-secondary backdrop-blur-xs"
          >
            {center.label}
          </span>
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {visible.map((node) => {
          const dirLabel = DIRECTION_LABEL[node.direction];
          const tooltip = `${node.label}${node.kind ? ` · ${node.kind}` : ""}（${dirLabel}）`;
          const inner = (
            <>
              <span
                aria-hidden="true"
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  DIRECTION_DOT[node.direction],
                )}
              />
              <span className="max-w-[168px] truncate">{node.label}</span>
              <span className="sr-only">（{dirLabel}）</span>
            </>
          );
          if (node.onSelect) {
            return (
              <button
                key={node.id}
                type="button"
                title={tooltip}
                onClick={node.onSelect}
                onMouseEnter={() => setHoveredId(node.id)}
                onMouseLeave={() => setHoveredId(null)}
                onFocus={() => setHoveredId(node.id)}
                onBlur={() => setHoveredId(null)}
                className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-[6px] border border-border bg-surface px-2 py-1 text-[11.5px] leading-tight text-foreground outline-none transition-[transform,scale,background-color,border-color,color] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.97] hover:border-accent-border hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-1 focus-visible:outline-[var(--ring)] motion-reduce:active:scale-100"
              >
                {inner}
              </button>
            );
          }
          return (
            <span
              key={node.id}
              title={tooltip}
              onMouseEnter={() => setHoveredId(node.id)}
              onMouseLeave={() => setHoveredId(null)}
              className="inline-flex max-w-full items-center gap-1.5 rounded-[6px] border border-border-subtle bg-surface-muted/75 px-2 py-1 text-[11.5px] leading-tight text-text-secondary"
            >
              {inner}
            </span>
          );
        })}
        {overflow > 0 && (
          <span
            title={`其余 ${overflow} 个关联节点可在完整图谱中查看`}
            className="inline-flex items-center rounded-[6px] border border-border-subtle bg-surface-muted/75 px-2 py-1 font-mono text-[11px] leading-tight tabular-nums text-muted-foreground"
          >
            +{overflow}
          </span>
        )}
      </div>
    </section>
  );
}
