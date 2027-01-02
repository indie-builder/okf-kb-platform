import { ArrowUpRight } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface MiniGraphNeighbor {
  id: string;
  label: string;
  direction: "in" | "out" | "both";
  kind?: string;
  onSelect?: () => void;
}

const MAX_VISIBLE = 8;
const CX = 120;
const CY = 60;
const RX = 84;
const RY = 36;

const DIRECTION_LABEL = {
  in: "入链",
  out: "出链",
  both: "双向",
} as const;

const DIRECTION_COLOR = {
  in: "#00C352",
  out: "#256FE8",
  both: "#606D82",
} as const;

const DIRECTION_RING = {
  in: "rgba(0,195,82,0.22)",
  out: "rgba(37,111,232,0.22)",
  both: "rgba(96,109,130,0.22)",
} as const;

const DIRECTION_DOT = {
  in: "bg-[#00C352]",
  out: "bg-[#256FE8]",
  both: "bg-[#606D82]",
} as const;

const normId = (s: string) =>
  s.trim().replace(/^\/+/, "").replace(/\.md$/i, "").toLowerCase();

export function LocalMiniGraph({
  center,
  neighbors,
  fullGraphLabel,
  onOpenFullGraph,
  title = "关联图谱",
}: {
  center: { id: string; label: string };
  neighbors: readonly MiniGraphNeighbor[];
  fullGraphLabel: string;
  onOpenFullGraph: () => void;
  title?: string;
}) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  useEffect(() => {
    setHoveredId(null);
  }, [center.id]);

  const centerKey = normId(center.id);
  const uniqueMap = new Map<string, MiniGraphNeighbor>();
  for (const item of neighbors) {
    const key = normId(item.id);
    if (key === centerKey) continue;
    const prev = uniqueMap.get(key);
    if (!prev) {
      uniqueMap.set(key, item);
      continue;
    }
    const direction =
      prev.direction === item.direction ? prev.direction : "both";
    uniqueMap.set(key, {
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
  const hoveredNode = hoveredId
    ? visible.find((node) => node.id === hoveredId)
    : undefined;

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
    <section aria-label={title} className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <h3 className="m-0 whitespace-nowrap text-[12px] font-semibold tracking-normal text-text-secondary">
            {title}
          </h3>
          <span className="font-mono text-[12px] tabular-nums text-muted-foreground">
            {uniqueNeighbors.length}
          </span>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={onOpenFullGraph}
          className="group h-6 shrink-0 gap-1 px-1.5 text-[12px] font-medium text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
        >
          <span>{fullGraphLabel}</span>
          <ArrowUpRight
            size={12}
            aria-hidden
            className="transition-[transform,translate,color] duration-[140ms] ease-[var(--ease-out)] motion-reduce:transition-none [@media(hover:hover)_and_(pointer:fine)]:group-hover:translate-x-0.5 [@media(hover:hover)_and_(pointer:fine)]:group-hover:-translate-y-0.5"
          />
        </Button>
      </div>

      <div className="relative overflow-hidden rounded-[10px] border border-border-subtle bg-surface-subtle/70 bg-[radial-gradient(color-mix(in_srgb,var(--border-strong)_47%,transparent)_0.75px,transparent_0.75px)] [background-size:12px_12px]">
        <svg
          viewBox="0 0 240 156"
          aria-hidden="true"
          className="block h-auto w-full"
        >
          {visible.length >= 3 && (
            <ellipse
              cx={CX}
              cy={CY}
              rx={RX}
              ry={RY}
              fill="none"
              stroke="color-mix(in srgb, var(--border-strong) 37.5%, transparent)"
              strokeWidth={1}
            />
          )}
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
                stroke={
                  active
                    ? DIRECTION_COLOR[node.direction]
                    : "var(--border-strong)"
                }
                strokeWidth={active ? 1.5 : 1}
                strokeDasharray={node.direction === "in" ? "3 3" : undefined}
                opacity={dimmed ? 0.3 : 1}
                className="transition-[opacity,stroke] duration-[140ms] ease-[var(--ease-out)] motion-reduce:transition-none"
              />
            );
          })}
          <circle
            cx={CX}
            cy={CY}
            r={5.5}
            fill="#256FE8"
            stroke="rgba(37,111,232,0.16)"
            strokeWidth={4}
            paintOrder="stroke"
          />
          {visible.map((node, index) => {
            const pos = positions[index];
            const active = hoveredId === node.id;
            const dimmed = hoveredId !== null && !active;
            return (
              <circle
                key={`n-${node.id}`}
                cx={pos.x}
                cy={pos.y}
                r={active ? 4.5 : 3.5}
                fill={DIRECTION_COLOR[node.direction]}
                stroke={
                  active ? DIRECTION_RING[node.direction] : "var(--surface)"
                }
                strokeWidth={active ? 4 : 1.5}
                paintOrder="stroke"
                opacity={dimmed ? 0.3 : 1}
                className="transition-[opacity,stroke] duration-[140ms] ease-[var(--ease-out)] motion-reduce:transition-none"
              />
            );
          })}
        </svg>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-2.5 bottom-2 flex justify-center"
        >
          <span
            title={hoveredNode?.label ?? center.label}
            className="inline-flex max-w-full items-center gap-1.5 rounded-[6px] border border-border-subtle/80 bg-surface/90 px-2 py-0.5 text-[12px] font-medium text-text-secondary backdrop-blur-xs"
          >
            {hoveredNode && (
              <span
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  DIRECTION_DOT[hoveredNode.direction],
                )}
              />
            )}
            <span className="truncate">
              {hoveredNode
                ? `${hoveredNode.label} · ${DIRECTION_LABEL[hoveredNode.direction]}`
                : center.label}
            </span>
          </span>
        </div>
      </div>

      <div className="flex flex-col gap-0.5">
        {visible.map((node) => {
          const dirLabel = DIRECTION_LABEL[node.direction];
          const isHovered = hoveredId === node.id;
          const tooltip = `${node.label}${node.kind ? ` · ${node.kind}` : ""}（${dirLabel}）`;
          const inner = (
            <>
              <span
                aria-hidden="true"
                className={cn(
                  "size-1.5 shrink-0 rounded-full transition-[transform,scale] duration-[140ms] ease-[var(--ease-out)] motion-reduce:transition-none",
                  DIRECTION_DOT[node.direction],
                  isHovered && "scale-125",
                )}
              />
              <span className="min-w-0 flex-1 truncate">{node.label}</span>
              <span className="sr-only">（{dirLabel}）</span>
            </>
          );
          if (node.onSelect) {
            return (
              <button
                key={node.id}
                type="button"
                title={tooltip}
                data-hovered={isHovered || undefined}
                onClick={node.onSelect}
                onPointerEnter={() => setHoveredId(node.id)}
                onPointerLeave={() =>
                  setHoveredId((prev) => (prev === node.id ? null : prev))
                }
                onFocus={() => setHoveredId(node.id)}
                onBlur={() =>
                  setHoveredId((prev) => (prev === node.id ? null : prev))
                }
                className="flex w-full cursor-pointer items-center gap-2 rounded-[7px] px-2 py-1 text-left text-[13px] leading-snug text-text-secondary outline-none transition-[background-color,color,transform,scale] duration-[140ms] ease-[var(--ease-out)] active:scale-[0.99] motion-reduce:transition-none motion-reduce:active:scale-100 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-1 focus-visible:outline-[var(--ring)] data-[hovered]:bg-surface-hover data-[hovered]:text-foreground"
              >
                {inner}
              </button>
            );
          }
          return (
            <span
              key={node.id}
              title={tooltip}
              data-hovered={isHovered || undefined}
              onPointerEnter={() => setHoveredId(node.id)}
              onPointerLeave={() => setHoveredId(null)}
              className="flex w-full items-center gap-2 rounded-[7px] px-2 py-1 text-[13px] leading-snug text-text-secondary transition-[background-color,color] duration-[140ms] ease-[var(--ease-out)] motion-reduce:transition-none [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover/70 [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
            >
              {inner}
            </span>
          );
        })}
        {overflow > 0 && (
          <span
            title={`其余 ${overflow} 个关联节点可在完整图谱中查看`}
            className="px-2 py-1 font-mono text-[12px] leading-snug tabular-nums text-muted-foreground"
          >
            +{overflow}
          </span>
        )}
      </div>
    </section>
  );
}
