import {
  AlertCircle,
  ArrowDownLeft,
  ArrowUpRight,
  BookOpen,
  Maximize2,
  Moon,
  Network,
  PanelRightClose,
  PanelRightOpen,
  RefreshCw,
  Search,
  Sparkles,
  Sun,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getGraph } from "@/api";
import { PageHeader, PageShell } from "@/components/layout/PageShell";
import { MarkdownView } from "@/components/MarkdownView";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import * as R from "@/components/ui/resizable";
import { ScrollArea } from "@/components/ui/scroll-area";
import * as Sh from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import * as Tip from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { ApiConfig, KnowledgeBase, WikiGraph, WikiNode } from "@/types";
import * as md from "@/utils/markdown";

interface GraphViewProps {
  config: ApiConfig;
  kb: KnowledgeBase;
  modeSwitcher?: ReactNode;
  onOpenInWiki: (pagePath: string, section?: string) => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

type EpistemicRelation =
  | "supersedes"
  | "contradicts"
  | "corroborates"
  | "extends"
  | "complements"
  | "links_to";
type RelationFilter = "all" | "supersedes" | "contradicts" | "reinforce";
type SimNode = WikiNode & {
  status?: string;
  supersededBy?: string;
  deprecated: boolean;
  color: string;
  anchor: boolean;
  r: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
};

const ALPHA_MIN = 0.003;
const ALL_TYPES = "__all__";
const TAU = Math.PI * 2;
const DEPRECATED = new Set(["deprecated", "archived", "superseded"]);
const REL_META: Record<
  Exclude<EpistemicRelation, "links_to">,
  { label: string; color: string; group: Exclude<RelationFilter, "all"> }
> = {
  supersedes: { label: "替代", color: "#4F46E5", group: "supersedes" },
  contradicts: { label: "冲突", color: "#DC2626", group: "contradicts" },
  corroborates: { label: "印证", color: "#0D9488", group: "reinforce" },
  extends: { label: "扩展", color: "#0D9488", group: "reinforce" },
  complements: { label: "补充", color: "#0D9488", group: "reinforce" },
};
const REL_FILTERS: ReadonlyArray<[RelationFilter, string, string?]> = [
  ["all", "全部"],
  ["supersedes", "替代", "#4F46E5"],
  ["contradicts", "冲突", "#DC2626"],
  ["reinforce", "增强", "#0D9488"],
];
const PALETTE = [
  "#3B82F6",
  "#0D9488",
  "#7C3AED",
  "#D97706",
  "#E11D48",
  "#0284C7",
  "#059669",
  "#6366F1",
] as const;
const TYPE_COLORS: Record<string, string> = {
  "orientation-guide": "#3B82F6",
  overview: "#2563EB",
  section: "#0D9488",
  concept: "#7C3AED",
  reference: "#D97706",
  guide: "#059669",
  architecture: "#6366F1",
  runbook: "#E11D48",
  tutorial: "#EA580C",
  api: "#0284C7",
};
const AA = [
  [0.92, 0.16, 0.72, 0.56],
  [0.95, 0.14, 0.76, 0.62],
] as const;
const S = {
  col: "flex h-full min-h-0 flex-col bg-white",
  surfD:
    "border-[#303032] bg-[#161617]/95 text-white shadow-[0_8px_24px_-4px_rgba(0,0,0,0.45)]",
  surfL:
    "border-[#EAECEF] bg-white/95 text-[#0F0F10] shadow-[0_8px_24px_-4px_rgba(15,15,16,0.12)]",
  cBtnD: "size-7 rounded-lg text-white/80 hover:bg-[#262626] hover:text-white",
  cBtnL:
    "size-7 rounded-lg text-[#4B5563] hover:bg-[#F3F4F6] hover:text-[#0F0F10]",
  idleD: "text-white/75 hover:bg-white/10 hover:text-white",
  idleL: "text-[#4B5563] hover:bg-[#F3F4F6] hover:text-[#0F0F10]",
  relAct:
    "inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-2 text-[11.5px] transition-colors bg-white font-medium text-[#0F0F10] shadow-[0_1px_2px_rgba(15,23,42,0.06)]",
  relIdle:
    "inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-2 text-[11.5px] transition-colors text-[#64748B] hover:text-[#0F0F10]",
};

const clamp = (v: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, v));
const tint = (color: string, a: number) => ({
  backgroundColor: md.hexToRgba(color, a),
  color,
});
const readStr = (rec: object, key: string) => {
  const v = (rec as Record<string, unknown>)[key];
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
};
const readNodeMeta = (n: WikiNode) => {
  const status = readStr(n, "status");
  return {
    status,
    supersededBy: readStr(n, "supersededBy"),
    deprecated: Boolean(status && DEPRECATED.has(status.toLowerCase())),
  };
};
const readEdgeRel = (e: WikiGraph["edges"][number]): EpistemicRelation => {
  const r = readStr(e, "relation");
  return r && r in REL_META ? (r as EpistemicRelation) : "links_to";
};
const relMeta = (r: EpistemicRelation) =>
  r === "links_to" ? null : REL_META[r];
const colorForType = (type: string, all?: readonly string[]) => {
  const known = TYPE_COLORS[type.trim().toLowerCase()];
  if (known) return known;
  const idx = all ? all.indexOf(type) : -1;
  if (idx >= 0) return PALETTE[idx % PALETTE.length];
  let h = 0;
  for (let i = 0; i < type.length; i += 1)
    h = (h * 31 + type.charCodeAt(i)) >>> 0;
  return PALETTE[h % PALETTE.length];
};
const createSim = () => ({
  nodes: [] as SimNode[],
  edges: [] as Array<{
    source: SimNode;
    target: SimNode;
    relation: EpistemicRelation;
  }>,
  alpha: 0,
  settled: 0,
  rafId: null as number | null,
  cam: { x: 0, y: 0, zoom: 1 },
  hoveredId: null as string | null,
  selectedId: null as string | null,
  drag: null as {
    node: SimNode;
    sx: number;
    sy: number;
    moved: boolean;
  } | null,
  pan: null as { sx: number; sy: number; cx: number; cy: number } | null,
  moved: false,
  visible: new Set<string>(),
  relFilter: "all" as RelationFilter,
  dark: false,
  dirty: false,
  hoverPos: { x: 0, y: 0 },
});
type SimState = ReturnType<typeof createSim>;

function stepPhysics(s: SimState, iters: number) {
  const { nodes, edges } = s;
  const count = nodes.length;
  if (!count) {
    s.alpha = 0;
    return;
  }
  const cutoffSq = count > 250 ? 160000 : Infinity;
  const push = (a: SimNode, b: SimNode, fx: number, fy: number) => {
    a.vx -= fx;
    a.vy -= fy;
    b.vx += fx;
    b.vy += fy;
  };
  for (let it = 0; it < iters; it += 1) {
    const { alpha } = s;
    if (alpha < ALPHA_MIN) {
      s.alpha = 0;
      break;
    }
    for (let i = 0; i < count; i += 1) {
      const a = nodes[i];
      a.vx -= a.x * 0.012 * alpha;
      a.vy -= a.y * 0.012 * alpha;
      for (let j = i + 1; j < count; j += 1) {
        const b = nodes[j];
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let d2 = dx * dx + dy * dy;
        if (d2 > cutoffSq) continue;
        if (d2 < 1) {
          dx = (i - j || 1) * 0.5;
          dy = 0.5;
          d2 = dx * dx + dy * dy;
        }
        const d = Math.sqrt(d2);
        const minD = a.r + b.r + 88;
        const f =
          (6800 * alpha) / (d2 * d) + (d < minD ? ((minD - d) * 0.45) / d : 0);
        push(a, b, dx * f, dy * f);
      }
    }
    for (const { source: a, target: b } of edges) {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      const f = ((d - 210) * 0.045 * alpha) / d;
      push(b, a, dx * f, dy * f);
    }
    const dragNode = s.drag?.moved ? s.drag.node : null;
    let energy = 0;
    for (const n of nodes) {
      if (n === dragNode) {
        n.vx = 0;
        n.vy = 0;
        continue;
      }
      n.vx *= 0.84;
      n.vy *= 0.84;
      n.x += n.vx;
      n.y += n.vy;
      energy += n.vx * n.vx + n.vy * n.vy;
    }
    s.alpha *= 0.988;
    s.settled = dragNode || energy / count >= 0.02 ? 0 : s.settled + 1;
    if (!dragNode && (s.alpha < ALPHA_MIN || s.settled >= 12)) {
      s.alpha = 0;
      for (const n of nodes) {
        n.vx = 0;
        n.vy = 0;
      }
      break;
    }
  }
}

function fitGraphView(s: SimState, canvas: HTMLCanvasElement | null) {
  if (!canvas || !s.nodes.length) {
    s.cam = { x: 0, y: 0, zoom: 1 };
    return;
  }
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (const n of s.nodes) {
    x0 = Math.min(x0, n.x - n.r);
    x1 = Math.max(x1, n.x + n.r);
    y0 = Math.min(y0, n.y - n.r);
    y1 = Math.max(y1, n.y + n.r);
  }
  const zx = (canvas.clientWidth || 800) / Math.max(240, x1 - x0 + 180);
  const zy = (canvas.clientHeight || 540) / Math.max(200, y1 - y0 + 180);
  s.cam = {
    x: (x0 + x1) / 2,
    y: (y0 + y1) / 2,
    zoom: clamp(Math.min(zx, zy), 0.35, 1.05),
  };
}

function initGraphSim(
  s: SimState,
  data: WikiGraph,
  canvas: HTMLCanvasElement | null,
) {
  const golden = Math.PI * (3 - Math.sqrt(5));
  const nodes: SimNode[] = data.nodes.map((node, i) => {
    const anchor = /^(index|quickstart|readme)$/i.test(node.id);
    const rad = anchor ? 0 : 95 * Math.sqrt(i + 1);
    const ang = i * golden;
    return {
      ...node,
      ...readNodeMeta(node),
      color: colorForType(node.type, data.types),
      anchor,
      r: 5.5 + Math.min(6, (node.size || 0) / 900) + (anchor ? 2.5 : 0),
      x: Math.cos(ang) * rad,
      y: Math.sin(ang) * rad,
      vx: 0,
      vy: 0,
    };
  });
  const byId = new Map(nodes.map((n) => [n.id, n]));
  s.nodes = nodes;
  s.edges = data.edges.flatMap((e) => {
    const source = byId.get(e.source);
    const target = byId.get(e.target);
    return source && target
      ? [{ source, target, relation: readEdgeRel(e) }]
      : [];
  });
  s.alpha = 1;
  s.settled = 0;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  stepPhysics(s, reduced ? 180 : nodes.length > 300 ? 24 : 65);
  fitGraphView(s, canvas);
}

function drawCanvas(
  canvas: HTMLCanvasElement,
  s: SimState,
  zoomEl: HTMLSpanElement | null,
) {
  const ctx = canvas.getContext("2d");
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!ctx || !w || !h) return;
  const dpr = window.devicePixelRatio || 1;
  const pw = Math.round(w * dpr);
  const ph = Math.round(h * dpr);
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
  }

  const { dark, cam, nodes, edges, visible, relFilter } = s;
  const dk = (l: string, d: string) => (dark ? d : l);
  const activeId = s.hoveredId ?? s.selectedId;
  const inv = 1 / Math.sqrt(cam.zoom);
  const dot = (
    x: number,
    y: number,
    r: number,
    fill?: string,
    stroke?: string,
    lw = 1.4,
  ) => {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.lineWidth = lw;
      ctx.strokeStyle = stroke;
      ctx.stroke();
    }
  };

  const fEdges =
    relFilter === "all"
      ? edges
      : edges.filter((e) => relMeta(e.relation)?.group === relFilter);
  const relIds = new Set<string>();
  const nbrs = new Set<string>(activeId ? [activeId] : []);
  for (const e of fEdges) {
    if (
      relFilter !== "all" &&
      visible.has(e.source.id) &&
      visible.has(e.target.id)
    ) {
      relIds.add(e.source.id);
      relIds.add(e.target.id);
    }
    if (activeId) {
      if (e.source.id === activeId) nbrs.add(e.target.id);
      if (e.target.id === activeId) nbrs.add(e.source.id);
    }
  }

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.fillStyle = dk("#F8FAFC", "#0F0F10");
  ctx.fillRect(0, 0, w, h);

  const step = 32 * cam.zoom;
  if (step >= 14) {
    ctx.fillStyle = dk("rgba(15,23,42,0.09)", "rgba(255,255,255,0.08)");
    const ox = (((w / 2 - cam.x * cam.zoom) % step) + step) % step;
    const oy = (((h / 2 - cam.y * cam.zoom) % step) + step) % step;
    for (let gx = ox; gx < w; gx += step)
      for (let gy = oy; gy < h; gy += step) ctx.fillRect(gx, gy, 1.25, 1.25);
  }

  ctx.translate(w / 2, h / 2);
  ctx.scale(cam.zoom, cam.zoom);
  ctx.translate(-cam.x, -cam.y);

  for (const e of fEdges) {
    const hl =
      activeId !== null &&
      (e.source.id === activeId || e.target.id === activeId);
    const dim =
      !visible.has(e.source.id) ||
      !visible.has(e.target.id) ||
      (activeId !== null && !hl);
    const acc = relMeta(e.relation)?.color ?? null;
    const strong = e.relation === "supersedes" || e.relation === "contradicts";

    ctx.beginPath();
    ctx.setLineDash(e.relation === "supersedes" ? [5, 4] : []);
    ctx.moveTo(e.source.x, e.source.y);
    ctx.lineTo(e.target.x, e.target.y);
    ctx.lineWidth = (hl ? (acc ? 2 : 1.8) : strong ? 1.35 : 1.1) * inv;
    ctx.strokeStyle = acc
      ? md.hexToRgba(acc, AA[dark ? 1 : 0][hl ? 0 : dim ? 1 : strong ? 2 : 3])
      : hl
        ? dk("rgba(37,111,232,0.85)", "rgba(55,130,255,0.9)")
        : dim
          ? dk("rgba(148,163,184,0.16)", "rgba(255,255,255,0.07)")
          : dk("rgba(100,116,139,0.30)", "rgba(255,255,255,0.22)");
    ctx.stroke();
    ctx.setLineDash([]);

    if (hl || (e.relation === "supersedes" && !dim)) {
      const dx = e.target.x - e.source.x;
      const dy = e.target.y - e.source.y;
      const len = Math.sqrt(dx * dx + dy * dy) || 1;
      const tx = e.target.x - (dx / len) * (e.target.r + 3);
      const ty = e.target.y - (dy / len) * (e.target.r + 3);
      const a = Math.atan2(dy, dx);
      const a1 = a - Math.PI / 6;
      const a2 = a + Math.PI / 6;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(tx - 7 * Math.cos(a1), ty - 7 * Math.sin(a1));
      ctx.lineTo(tx - 7 * Math.cos(a2), ty - 7 * Math.sin(a2));
      ctx.closePath();
      ctx.fillStyle = acc
        ? hl
          ? acc
          : md.hexToRgba(acc, 0.82)
        : dk("#256FE8", "#3782FF");
      ctx.fill();
    }
  }

  for (const n of nodes) {
    const isVis = visible.has(n.id);
    const focus = n.id === s.selectedId || n.id === s.hoveredId;
    const isNbr = activeId !== null && nbrs.has(n.id);
    const dim =
      !isVis ||
      (relFilter !== "all" && !relIds.has(n.id)) ||
      (activeId !== null && !isNbr);

    if (focus)
      dot(
        n.x,
        n.y,
        n.r + 7,
        md.hexToRgba(n.color, n.deprecated ? 0.14 : dark ? 0.3 : 0.22),
      );
    else if (!dim && dark && !n.deprecated)
      dot(n.x, n.y, n.r + 3.5, md.hexToRgba(n.color, 0.14));

    const fill = dim
      ? md.hexToRgba(n.color, n.deprecated ? 0.14 : 0.22)
      : n.deprecated
        ? md.hexToRgba(n.color, 0.48)
        : n.color;
    const ring = focus
      ? dk("#0f172a", "#ffffff")
      : n.deprecated
        ? dk("rgba(100,116,139,0.45)", "rgba(255,255,255,0.24)")
        : dk("rgba(255,255,255,0.95)", "rgba(255,255,255,0.35)");
    dot(n.x, n.y, n.r, fill, ring, focus ? 2.2 : 1.4);

    if (n.deprecated) {
      ctx.save();
      ctx.setLineDash([3, 3]);
      dot(
        n.x,
        n.y,
        n.r + 3,
        undefined,
        dim
          ? dk("rgba(100,116,139,0.2)", "rgba(255,255,255,0.16)")
          : dk("rgba(100,116,139,0.62)", "rgba(203,213,225,0.55)"),
        1.25,
      );
      ctx.restore();
    }

    const showLabel =
      isVis &&
      (relFilter !== "all"
        ? relIds.has(n.id) || focus
        : n.anchor || focus || isNbr || nodes.length <= 28 || cam.zoom >= 1.15);
    if (showLabel) {
      const fs = clamp(12 * inv, 10.5, 13);
      ctx.font = `${focus || n.anchor ? 600 : 500} ${fs}px Poppins, "Source Han Sans SC", -apple-system, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const label =
        n.title.length > 22 ? `${n.title.slice(0, 21)}...` : n.title;
      const ph2 = fs + 7 * inv;
      const pw2 = ctx.measureText(label).width + 14 * inv;
      const py = n.y + n.r + 6 * inv;
      ctx.beginPath();
      ctx.roundRect(n.x - pw2 / 2, py, pw2, ph2, ph2 / 2);
      ctx.fillStyle = dim
        ? dk("rgba(255,255,255,0.5)", "rgba(15,15,16,0.45)")
        : n.deprecated
          ? dk("rgba(255,255,255,0.72)", "rgba(15,15,16,0.66)")
          : dk("rgba(255,255,255,0.92)", "rgba(15,15,16,0.86)");
      ctx.fill();
      ctx.lineWidth = inv;
      ctx.strokeStyle = focus
        ? n.color
        : dk("rgba(15,15,16,0.12)", "rgba(255,255,255,0.14)");
      ctx.stroke();
      ctx.fillStyle = dim
        ? dk("rgba(15,15,16,0.35)", "rgba(255,255,255,0.35)")
        : n.deprecated
          ? dk("rgba(71,85,105,0.78)", "rgba(255,255,255,0.62)")
          : dk("#0F0F10", "#FFFFFF");
      ctx.fillText(label, n.x, py + ph2 / 2);
    }
  }
  if (zoomEl) zoomEl.textContent = `${Math.round(cam.zoom * 100)}%`;
  ctx.restore();
}

function TipBtn({
  tip,
  ...btn
}: ComponentProps<typeof Button> & { tip: string }) {
  return (
    <Tip.Tooltip>
      <Tip.TooltipTrigger render={<Button {...btn} />} />
      <Tip.TooltipContent>{tip}</Tip.TooltipContent>
    </Tip.Tooltip>
  );
}

export function GraphView(p: GraphViewProps) {
  const { config, kb, modeSwitcher, onOpenInWiki, onNotify } = p;
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(min-width: 1080px)").matches
      : true,
  );
  const [graph, setGraph] = useState<WikiGraph | null>(null);
  const [loading, setLoading] = useState(true);
  const [hovered, setHovered] = useState<WikiNode | null>(null);
  const [ui, setUi] = useState({
    search: "",
    type: ALL_TYPES,
    rel: "all" as RelationFilter,
    dark: false,
    selectedId: null as string | null,
    hubOpen: false,
    mobileOpen: false,
    orphansOpen: false,
  });
  const patch = useCallback(
    (next: Partial<typeof ui>) => setUi((s) => ({ ...s, ...next })),
    [],
  );

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const zoomRef = useRef<HTMLSpanElement | null>(null);
  const simRef = useRef(createSim());

  simRef.current.dark = ui.dark;
  simRef.current.selectedId = ui.selectedId;
  simRef.current.relFilter = ui.rel;

  const draw = useCallback(() => {
    const s = simRef.current;
    s.dirty = true;
    if (s.rafId !== null) return;
    const tick = () => {
      s.rafId = null;
      const moving = s.drag?.moved ?? false;
      if (s.alpha >= ALPHA_MIN || moving) {
        stepPhysics(s, 1);
        s.dirty = true;
      }
      if (s.dirty && canvasRef.current) {
        drawCanvas(canvasRef.current, s, zoomRef.current);
        s.dirty = false;
      }
      if (s.alpha >= ALPHA_MIN || moving || s.dirty)
        s.rafId = window.requestAnimationFrame(tick);
    };
    s.rafId = window.requestAnimationFrame(tick);
  }, []);

  const loadGraph = useCallback(async () => {
    setLoading(true);
    try {
      const data = await getGraph(config, kb.id);
      setGraph(data);
      setUi((s) => ({
        ...s,
        selectedId:
          s.selectedId && data.nodes.some((n) => n.id === s.selectedId)
            ? s.selectedId
            : null,
      }));
    } catch (e) {
      onNotify(e instanceof Error ? e.message : "加载知识图谱失败", "error");
    } finally {
      setLoading(false);
    }
  }, [config, kb.id, onNotify]);

  useEffect(() => {
    void loadGraph();
  }, [loadGraph]);

  useEffect(() => {
    const sim = simRef.current;
    const media = window.matchMedia("(min-width: 1080px)");
    const onChange = (e: MediaQueryListEvent) => {
      setIsDesktop(e.matches);
      if (e.matches) patch({ mobileOpen: false });
    };
    setIsDesktop(media.matches);
    media.addEventListener("change", onChange);
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (
        /^(INPUT|TEXTAREA|SELECT)$/.test(t?.tagName ?? "") ||
        t?.isContentEditable
      )
        return;
      if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        sim.cam.zoom = clamp(sim.cam.zoom * 1.22, 0.25, 3.5);
        draw();
      } else if (e.key === "-" || e.key === "_") {
        e.preventDefault();
        sim.cam.zoom = clamp(sim.cam.zoom * 0.82, 0.25, 3.5);
        draw();
      } else if (e.key === "0") {
        e.preventDefault();
        fitGraphView(sim, canvasRef.current);
        draw();
      } else if (e.key === "Escape") {
        patch({ selectedId: null, mobileOpen: false });
      }
    };
    window.addEventListener("keydown", onKey);
    const obs = containerRef.current ? new ResizeObserver(draw) : null;
    if (obs && containerRef.current) obs.observe(containerRef.current);
    return () => {
      media.removeEventListener("change", onChange);
      window.removeEventListener("keydown", onKey);
      obs?.disconnect();
      if (sim.rafId !== null) {
        window.cancelAnimationFrame(sim.rafId);
        sim.rafId = null;
      }
    };
  }, [draw, patch]);

  const { nodeMap, hubNodes, orphanNodes, relCounts, edgeRels } =
    useMemo(() => {
      const nodes = graph?.nodes ?? [];
      const counts = {
        supersedes: 0,
        contradicts: 0,
        reinforce: 0,
        typedTotal: 0,
      };
      const byPair = new Map<string, EpistemicRelation>();
      for (const e of graph?.edges ?? []) {
        const rel = readEdgeRel(e);
        const m = relMeta(rel);
        if (m) {
          counts[m.group] += 1;
          counts.typedTotal += 1;
          byPair.set(`${e.source}\n${e.target}`, rel);
        }
      }
      return {
        nodeMap: new Map(nodes.map((n) => [n.id, n])),
        hubNodes: [...nodes]
          .sort(
            (a, b) =>
              b.links.length +
              b.backlinks.length -
              (a.links.length + a.backlinks.length),
          )
          .slice(0, 12),
        orphanNodes: nodes.filter(
          (n) => !n.links.length && !n.backlinks.length,
        ),
        relCounts: counts,
        edgeRels: byPair,
      };
    }, [graph]);

  const matched = useMemo(() => {
    const q = ui.search.trim().toLowerCase();
    return (graph?.nodes ?? []).filter(
      (n) =>
        (!q ||
          `${n.title} ${n.id} ${n.tags.join(" ")}`.toLowerCase().includes(q)) &&
        (ui.type === ALL_TYPES || n.type === ui.type),
    );
  }, [graph, ui.search, ui.type]);

  const visibleIds = useMemo(
    () => new Set(matched.map((n) => n.id)),
    [matched],
  );

  useEffect(() => {
    if (!graph) return;
    initGraphSim(simRef.current, graph, canvasRef.current);
    draw();
  }, [graph, draw]);

  useEffect(() => {
    simRef.current.visible = visibleIds;
    draw();
  }, [visibleIds, ui.rel, ui.dark, ui.selectedId, draw]);

  const toWorld = (cx: number, cy: number) => {
    const r = canvasRef.current?.getBoundingClientRect();
    if (!r) return { x: 0, y: 0 };
    const { cam } = simRef.current;
    return {
      x: (cx - r.left - r.width / 2) / cam.zoom + cam.x,
      y: (cy - r.top - r.height / 2) / cam.zoom + cam.y,
    };
  };
  const hitNode = (wx: number, wy: number) => {
    const { nodes, visible, cam } = simRef.current;
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
      const n = nodes[i];
      const hr = n.r + 5 / cam.zoom;
      if (visible.has(n.id) && (wx - n.x) ** 2 + (wy - n.y) ** 2 <= hr * hr)
        return n;
    }
    return null;
  };
  const focusNode = (id: string) => {
    patch({ selectedId: id, ...(!isDesktop ? { mobileOpen: true } : {}) });
    const sim = simRef.current.nodes.find((n) => n.id === id);
    if (sim) {
      simRef.current.cam = {
        x: sim.x,
        y: sim.y,
        zoom: Math.max(simRef.current.cam.zoom, 1.05),
      };
      draw();
    }
  };
  const zoomBy = (f: number) => {
    simRef.current.cam.zoom = clamp(simRef.current.cam.zoom * f, 0.25, 3.5);
    draw();
  };

  const canvasEvents = {
    onPointerDown: (e: React.PointerEvent<HTMLCanvasElement>) => {
      const s = simRef.current;
      const w = toWorld(e.clientX, e.clientY);
      const hit = hitNode(w.x, w.y);
      s.moved = false;
      e.currentTarget.setPointerCapture(e.pointerId);
      if (hit)
        s.drag = { node: hit, sx: e.clientX, sy: e.clientY, moved: false };
      else s.pan = { sx: e.clientX, sy: e.clientY, cx: s.cam.x, cy: s.cam.y };
    },
    onPointerMove: (e: React.PointerEvent<HTMLCanvasElement>) => {
      const s = simRef.current;
      const w = toWorld(e.clientX, e.clientY);
      if (s.drag) {
        if (
          !s.drag.moved &&
          Math.hypot(e.clientX - s.drag.sx, e.clientY - s.drag.sy) <= 3
        )
          return;
        s.drag.moved = true;
        s.moved = true;
        s.drag.node.x = w.x;
        s.drag.node.y = w.y;
        s.settled = 0;
        s.alpha = Math.max(s.alpha, 0.22);
        draw();
        return;
      }
      if (s.pan) {
        const dx = e.clientX - s.pan.sx;
        const dy = e.clientY - s.pan.sy;
        if (Math.hypot(dx, dy) > 3) s.moved = true;
        s.cam = {
          ...s.cam,
          x: s.pan.cx - dx / s.cam.zoom,
          y: s.pan.cy - dy / s.cam.zoom,
        };
        draw();
        return;
      }
      const hit = hitNode(w.x, w.y);
      if (hit) {
        const r = containerRef.current?.getBoundingClientRect();
        const x = clamp(
          e.clientX - (r?.left ?? 0) + 14,
          12,
          Math.max(
            12,
            (r?.width ?? 600) - (tooltipRef.current?.offsetWidth || 230) - 12,
          ),
        );
        const y = clamp(
          e.clientY - (r?.top ?? 0) - 12,
          12,
          Math.max(
            12,
            (r?.height ?? 420) - (tooltipRef.current?.offsetHeight || 68) - 12,
          ),
        );
        s.hoverPos = { x, y };
        if (tooltipRef.current)
          tooltipRef.current.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
      }
      if ((hit?.id ?? null) !== s.hoveredId) {
        s.hoveredId = hit?.id ?? null;
        setHovered(hit);
        draw();
      }
    },
    onPointerUp: (e: React.PointerEvent<HTMLCanvasElement>) => {
      const s = simRef.current;
      const wasDrag = s.drag;
      s.drag = null;
      s.pan = null;
      if (!s.moved) {
        const w = toWorld(e.clientX, e.clientY);
        const hit = wasDrag ? wasDrag.node : hitNode(w.x, w.y);
        patch({
          selectedId: hit?.id ?? null,
          ...(hit && !isDesktop ? { mobileOpen: true } : {}),
        });
      }
      draw();
    },
    onDoubleClick: (e: React.MouseEvent<HTMLCanvasElement>) => {
      const w = toWorld(e.clientX, e.clientY);
      const hit = hitNode(w.x, w.y);
      if (hit) onOpenInWiki(`${hit.id}.md`);
    },
    onPointerLeave: () => {
      simRef.current.hoveredId = null;
      setHovered(null);
      draw();
    },
    onWheel: (e: React.WheelEvent<HTMLCanvasElement>) => {
      e.preventDefault();
      const s = simRef.current;
      const nz = clamp(s.cam.zoom * (e.deltaY < 0 ? 1.12 : 0.89), 0.25, 3.5);
      const b = toWorld(e.clientX, e.clientY);
      s.cam = { ...s.cam, zoom: nz };
      const a = toWorld(e.clientX, e.clientY);
      s.cam = { x: s.cam.x + b.x - a.x, y: s.cam.y + b.y - a.y, zoom: nz };
      draw();
    },
  };

  const selected = ui.selectedId ? (nodeMap.get(ui.selectedId) ?? null) : null;
  const hovMeta = hovered ? readNodeMeta(hovered) : null;
  const hasNodes = Boolean(graph && graph.nodes.length > 0);
  const isFiltering =
    ui.search.trim().length > 0 || ui.type !== ALL_TYPES || ui.rel !== "all";
  const dark = ui.dark;
  const surf = dark ? S.surfD : S.surfL;
  const cBtn = dark ? S.cBtnD : S.cBtnL;
  const idlePill = dark ? S.idleD : S.idleL;
  const selMeta = selected ? readNodeMeta(selected) : null;
  const selTc = selected ? colorForType(selected.type, graph?.types) : "";
  const closeSel = () =>
    patch({ selectedId: null, ...(!isDesktop ? { mobileOpen: false } : {}) });
  const openReplaced = () => {
    const id = selMeta?.supersededBy ?? "";
    if (nodeMap.has(id)) focusNode(id);
    else onOpenInWiki(id.endsWith(".md") ? id : `${id}.md`);
  };
  const selGroups = selected
    ? (
        [
          [
            "out",
            selected.links,
            true,
            `引用文档（出链 ${selected.links.length}）`,
          ],
          [
            "in",
            selected.backlinks,
            false,
            `反向引用（入链 ${selected.backlinks.length}）`,
          ],
        ] as Array<[string, string[], boolean, string]>
      ).filter((g) => g[1].length > 0)
    : [];

  const selLinks = selected && selGroups.length > 0 && (
    <div className="mb-5 flex flex-col gap-4 border-b border-[#EAECEF] pb-5">
      {selGroups.map(([key, ids, isOut, label]) => (
        <div key={key} className="flex flex-col gap-1">
          <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[#0F0F10]">
            {isOut ? (
              <ArrowUpRight size={13} className="text-[#3782FF]" aria-hidden />
            ) : (
              <ArrowDownLeft size={13} className="text-[#00C352]" aria-hidden />
            )}
            <span>{label}</span>
          </div>
          <div className="flex flex-col divide-y divide-[#F1F2F4]">
            {ids.map((id) => {
              const target = nodeMap.get(id);
              const rel = edgeRels.get(
                isOut ? `${selected.id}\n${id}` : `${id}\n${selected.id}`,
              );
              const badge = rel ? relMeta(rel) : null;
              return (
                <Button
                  key={id}
                  variant="ghost"
                  className="h-auto w-full justify-between gap-2 rounded-none px-1.5 py-2 text-left text-[12.5px] font-medium text-[#0F0F10] hover:bg-[#FAFAFB] hover:text-[#1B5FD6]"
                  onClick={() => focusNode(id)}
                >
                  <span className="truncate">{target?.title ?? id}</span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {badge && (
                      <span
                        className="rounded px-1.5 py-0.5 text-[10.5px] font-medium"
                        style={tint(badge.color, 0.1)}
                      >
                        {badge.label}
                      </span>
                    )}
                    {target && (
                      <span className="text-[11px] font-normal text-[#6B7280]">
                        {md.localizeOkfType(target.type)}
                      </span>
                    )}
                  </span>
                </Button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );

  const selectedView = selected && (
    <div className={S.col}>
      <div className="flex flex-col gap-3 border-b border-[#EAECEF] px-5 py-4">
        <div className="flex items-start justify-between gap-2.5">
          <div className="min-w-0 flex-1">
            <div className="mb-1.5 flex flex-wrap items-center gap-2">
              <span
                className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11.5px] font-semibold"
                style={tint(selTc, 0.12)}
              >
                <span
                  className="size-1.5 rounded-full"
                  style={{ backgroundColor: selTc }}
                  aria-hidden
                />
                {md.localizeOkfType(selected.type)}
              </span>
              {selMeta?.deprecated && (
                <span className="inline-flex items-center rounded-md border border-dashed border-[#CBD5E1] bg-[#F8FAFC] px-1.5 py-0.5 text-[11px] font-medium text-[#64748B]">
                  已废弃
                </span>
              )}
              <span className="font-mono text-[11.5px] tabular-nums text-[#6B7280]">
                {selected.links.length + selected.backlinks.length} 项关联
              </span>
            </div>
            <h2 className="m-0 text-[16px] font-bold leading-snug tracking-[-0.015em] text-[#0F0F10]">
              {selected.title}
            </h2>
            {selMeta?.deprecated && selMeta.supersededBy && (
              <div className="mt-1.5 flex items-center gap-1.5 text-[12px] text-[#64748B]">
                <span>被</span>
                <button
                  type="button"
                  onClick={openReplaced}
                  className="cursor-pointer font-medium text-[#4F46E5] hover:underline"
                >
                  {nodeMap.get(selMeta.supersededBy)?.title ??
                    selMeta.supersededBy}
                </button>
                <span>替代</span>
              </div>
            )}
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={closeSel}
            aria-label="关闭节点详情侧栏"
          >
            <X size={15} aria-hidden />
          </Button>
        </div>
        {selected.description && (
          <p className="m-0 text-[13px] leading-relaxed text-[#4B5563]">
            {selected.description}
          </p>
        )}
        {selected.tags.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {selected.tags.map((t) => (
              <span
                key={t}
                className="rounded-md bg-[#F3F4F6] px-2 py-0.5 text-[11px] font-medium text-[#4B5563]"
              >
                #{t}
              </span>
            ))}
          </div>
        )}
        <Button
          size="sm"
          className="w-full"
          onClick={() => onOpenInWiki(`${selected.id}.md`)}
        >
          <BookOpen size={13} aria-hidden />
          阅读完整文档
        </Button>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="px-5 py-4 pb-8">
          {selLinks}
          <div className="mb-2 text-[12px] font-semibold text-[#4B5563]">
            内容预览
          </div>
          <MarkdownView
            markdown={selected.body}
            currentPath={`${selected.id}.md`}
            omitLeadingTitle={selected.title}
            omitLeadingDescription={selected.description}
            compact
            onNavigateWiki={(tp, sec) => {
              const id = md.normalizeWikiPath(tp).replace(/\.md$/i, "");
              if (nodeMap.has(id)) focusNode(id);
              else onOpenInWiki(tp, sec);
            }}
          />
        </div>
      </ScrollArea>
    </div>
  );

  const hubView =
    graph && hasNodes ? (
      <div className={S.col}>
        <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[#EAECEF] bg-[#FAFAFB] px-4">
          <span className="text-[12px] font-semibold text-[#4B5563]">
            关联排行
          </span>
          <span className="font-mono text-[11.5px] tabular-nums text-[#6B7280]">
            {graph.nodes.length} 篇文档
          </span>
        </div>
        {orphanNodes.length > 0 && (
          <div className="border-b border-[#EAECEF] px-4 py-2.5">
            <div className="flex flex-col gap-1.5 rounded-lg border border-[#FCD99B] bg-[#FFF7E6] px-3 py-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[12px] font-medium text-[#9A4A00]">
                  <AlertCircle size={13} aria-hidden />
                  <span>{orphanNodes.length} 篇孤立文档尚未建立互链</span>
                </div>
                {orphanNodes.length > 4 && (
                  <button
                    type="button"
                    onClick={() => patch({ orphansOpen: !ui.orphansOpen })}
                    className="shrink-0 cursor-pointer text-[11px] font-medium text-[#9A4A00] hover:underline"
                  >
                    {ui.orphansOpen
                      ? "收起"
                      : `展开全部 (${orphanNodes.length})`}
                  </button>
                )}
              </div>
              <div className="flex max-h-36 flex-wrap gap-1 overflow-y-auto">
                {(ui.orphansOpen ? orphanNodes : orphanNodes.slice(0, 4)).map(
                  (n) => (
                    <Button
                      key={n.id}
                      variant="ghost"
                      size="xs"
                      className="h-5 rounded bg-white/85 px-1.5 text-[11px] text-[#9A4A00] hover:bg-white"
                      onClick={() => focusNode(n.id)}
                    >
                      {n.title}
                    </Button>
                  ),
                )}
              </div>
            </div>
          </div>
        )}
        <ScrollArea className="min-h-0 flex-1">
          <div className="divide-y divide-[#EAECEF]">
            {hubNodes.map((n) => (
              <Button
                key={n.id}
                variant="ghost"
                className="flex h-auto w-full items-center justify-between gap-3 rounded-none px-4 py-2.5 text-left hover:bg-[#FAFAFB]"
                onClick={() => focusNode(n.id)}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className="size-2 shrink-0 rounded-full"
                    style={{
                      backgroundColor: colorForType(n.type, graph.types),
                    }}
                    aria-hidden
                  />
                  <span className="truncate text-[13px] font-medium text-[#0F0F10]">
                    {n.title}
                  </span>
                </div>
                <span className="shrink-0 whitespace-nowrap font-mono text-[12px] tabular-nums text-[#6B7280]">
                  {n.links.length + n.backlinks.length} 关联
                </span>
              </Button>
            ))}
          </div>
        </ScrollArea>
      </div>
    ) : null;

  const rightPanel = selectedView ?? hubView;
  const ctrlItems = graph
    ? ([
        [ZoomIn, "放大图谱", "放大 (+)", () => zoomBy(1.22)],
        [ZoomOut, "缩小图谱", "缩小 (-)", () => zoomBy(0.82)],
        [
          Maximize2,
          "自适应画布",
          "适应画布 (0)",
          () => {
            fitGraphView(simRef.current, canvasRef.current);
            draw();
          },
        ],
        [
          Sparkles,
          "重新计算力导向布局",
          "重新布局",
          () => {
            initGraphSim(simRef.current, graph, canvasRef.current);
            draw();
          },
        ],
      ] as const)
    : [];

  const typeBar = graph && graph.types.length > 0 && (
    <div
      aria-label="按文档类型筛选图谱"
      className={cn(
        "absolute top-3.5 left-4 z-5 flex max-w-[calc(100%-2rem)] items-center gap-1 overflow-x-auto rounded-xl border p-1 backdrop-blur-sm",
        surf,
      )}
    >
      <Button
        variant="ghost"
        size="xs"
        className={cn(
          "h-6 shrink-0 rounded-lg px-2 text-[11.5px]",
          ui.type === ALL_TYPES
            ? dark
              ? "bg-white/15 font-medium text-white"
              : "bg-[#ECEFF4] font-medium text-[#0F0F10]"
            : idlePill,
        )}
        onClick={() => patch({ type: ALL_TYPES })}
      >
        全部 ({graph.nodes.length})
      </Button>
      {graph.types.map((t) => (
        <Button
          key={t}
          variant="ghost"
          size="xs"
          className={cn(
            "h-6 shrink-0 gap-1.5 rounded-lg px-2 text-[11.5px]",
            ui.type === t
              ? "bg-[#E6F0FF] font-medium text-[#1B5FD6] hover:bg-[#E6F0FF]"
              : idlePill,
          )}
          onClick={() => patch({ type: ui.type === t ? ALL_TYPES : t })}
        >
          <span
            className="size-2 rounded-[3px]"
            style={{ backgroundColor: colorForType(t, graph.types) }}
            aria-hidden
          />
          <span>{md.localizeOkfType(t)}</span>
        </Button>
      ))}
    </div>
  );

  const hoverTip = hovered && (
    <div
      ref={tooltipRef}
      className={cn(
        "pointer-events-none absolute top-0 left-0 z-6 max-w-[260px] rounded-xl border px-3 py-2 will-change-transform",
        surf,
      )}
      style={{
        transform: `translate3d(${Math.round(simRef.current.hoverPos.x)}px, ${Math.round(simRef.current.hoverPos.y)}px, 0)`,
      }}
    >
      <div className="flex items-center gap-1.5">
        <div className="truncate text-[13px] font-semibold">
          {hovered.title}
        </div>
        {hovMeta?.deprecated && (
          <span
            className={cn(
              "shrink-0 rounded border border-dashed px-1 py-0.25 text-[10px] font-medium",
              dark
                ? "border-white/25 text-white/70"
                : "border-[#CBD5E1] text-[#64748B]",
            )}
          >
            已废弃
          </span>
        )}
      </div>
      {hovMeta?.deprecated && hovMeta.supersededBy && (
        <div
          className={cn(
            "mt-0.5 truncate text-[11px]",
            dark ? "text-[#A5B4FC]" : "text-[#4F46E5]",
          )}
        >
          被 {nodeMap.get(hovMeta.supersededBy)?.title ?? hovMeta.supersededBy}{" "}
          替代
        </div>
      )}
      <div
        className={cn(
          "mt-0.5 flex justify-between gap-2.5 text-[11.5px]",
          dark ? "text-white/70" : "text-[#6B7280]",
        )}
      >
        <span>{md.localizeOkfType(hovered.type)}</span>
        <span className="font-mono tabular-nums">
          出链 {hovered.links.length} · 入链 {hovered.backlinks.length}
        </span>
      </div>
    </div>
  );

  const controlsBar = graph && (
    <div
      aria-label="图谱画布控制"
      className={cn(
        "absolute right-4 bottom-4 z-5 inline-flex items-center gap-0.5 rounded-xl border p-1",
        surf,
      )}
    >
      <span
        ref={zoomRef}
        className={cn(
          "px-2 font-mono text-[11px] tabular-nums",
          dark ? "text-white/65" : "text-[#6B7280]",
        )}
      >
        100%
      </span>
      {ctrlItems.map(([Icon, aria, tip, onClick]) => (
        <TipBtn
          key={aria}
          tip={tip}
          variant="ghost"
          size="icon-sm"
          className={cBtn}
          onClick={onClick}
          aria-label={aria}
        >
          <Icon size={14} aria-hidden />
        </TipBtn>
      ))}
      <div
        className={cn("mx-1 h-4 w-px", dark ? "bg-[#303032]" : "bg-[#EAECEF]")}
        aria-hidden
      />
      <TipBtn
        tip={dark ? "浅色画布" : "深色画布"}
        variant="ghost"
        size="icon-sm"
        className={cBtn}
        onClick={() => patch({ dark: !dark })}
        aria-label={dark ? "切换浅色画布" : "切换深色画布"}
      >
        {dark ? <Sun size={14} aria-hidden /> : <Moon size={14} aria-hidden />}
      </TipBtn>
    </div>
  );

  const canvasStage = (
    <div
      ref={containerRef}
      className={cn(
        "relative h-full min-h-0 min-w-0 flex-1 overflow-hidden",
        dark ? "bg-[#0F0F10]" : "bg-[#F8FAFC]",
      )}
    >
      {loading ? (
        <div className="flex h-full flex-col items-center justify-center gap-4 p-8">
          <div className="flex items-center gap-6">
            <Skeleton className="size-10 rounded-full" />
            <Skeleton className="h-1 w-16" />
            <Skeleton className="size-14 rounded-full" />
            <Skeleton className="h-1 w-16" />
            <Skeleton className="size-9 rounded-full" />
          </div>
          <Skeleton className="h-4 w-44" />
        </div>
      ) : !graph || !hasNodes ? (
        <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center text-[#6B7280]">
          <Network size={28} className="text-[#9CA3AF]" aria-hidden />
          <h3
            className={cn(
              "m-0 text-[15px] font-semibold",
              dark ? "text-white" : "text-[#0F0F10]",
            )}
          >
            当前知识库尚无图谱节点
          </h3>
          <p className="m-0 max-w-md text-[13px]">
            新增或编译包含页面互链的知识文档后，将自动呈现知识拓扑关系。
          </p>
          <Button size="sm" onClick={() => onOpenInWiki("")}>
            <BookOpen size={13} aria-hidden />
            前往知识文档
          </Button>
        </div>
      ) : (
        <>
          <canvas
            ref={canvasRef}
            aria-label={`${kb.name} 知识图谱画布，包含 ${graph.nodes.length} 个节点和 ${graph.edges.length} 条关系`}
            className="block size-full cursor-grab active:cursor-grabbing"
            {...canvasEvents}
          />
          {typeBar}
          {isFiltering && matched.length === 0 && (
            <div className="pointer-events-none absolute inset-0 z-5 flex items-center justify-center p-6">
              <div className="pointer-events-auto flex flex-col items-center gap-2.5 rounded-xl border border-[#EAECEF] bg-white/95 px-5 py-4 text-center shadow-[0_12px_28px_-4px_rgba(15,15,16,0.12)]">
                <div className="text-[13.5px] font-semibold text-[#0F0F10]">
                  没有匹配的图谱节点
                </div>
                <p className="m-0 text-[12px] text-[#6B7280]">
                  当前筛选条件下命中 0 / {graph.nodes.length} 个节点
                </p>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() =>
                    patch({ search: "", type: ALL_TYPES, rel: "all" })
                  }
                >
                  重置筛选条件
                </Button>
              </div>
            </div>
          )}
          {hoverTip}
          {controlsBar}
        </>
      )}
    </div>
  );

  const showDesktopRight =
    isDesktop && Boolean(selected || (ui.hubOpen && hasNodes));
  const rightActive = isDesktop
    ? Boolean(selected || ui.hubOpen)
    : ui.mobileOpen;
  const countText = graph
    ? `${graph.nodes.length} 节点 · ${graph.edges.length} 关系`
    : undefined;
  const toggleRight = () =>
    isDesktop
      ? selected
        ? patch({ selectedId: null, hubOpen: false })
        : patch({ hubOpen: !ui.hubOpen })
      : patch({ mobileOpen: !ui.mobileOpen });

  const headerActions = (
    <>
      {modeSwitcher && (
        <span className="hidden max-[640px]:inline-flex">{modeSwitcher}</span>
      )}
      {hasNodes && (
        <div
          role="group"
          aria-label="按语义关系筛选"
          className="inline-flex h-7 items-center rounded-lg border border-[#EAECEF] bg-[#F8FAFC] p-0.5 max-[780px]:hidden"
        >
          {REL_FILTERS.map(([val, label, dot]) => {
            const cnt = val === "all" ? 0 : relCounts[val];
            return (
              <button
                key={val}
                type="button"
                aria-pressed={ui.rel === val}
                onClick={() => patch({ rel: val })}
                className={ui.rel === val ? S.relAct : S.relIdle}
              >
                {dot && (
                  <span
                    className="size-1.5 rounded-full"
                    style={{ backgroundColor: dot }}
                    aria-hidden
                  />
                )}
                <span>{label}</span>
                {relCounts.typedTotal > 0 && cnt > 0 && (
                  <span className="font-mono text-[10.5px] tabular-nums text-[#6B7280]">
                    {cnt}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
      <InputGroup className="h-7 w-[220px] bg-white max-[640px]:w-[150px]">
        <Search size={13} className="shrink-0 text-[#6B7280]" aria-hidden />
        <Input
          aria-label="筛选图谱节点"
          className="h-7 text-[12.5px]"
          value={ui.search}
          onValueChange={(search) => patch({ search })}
          onKeyDown={(e) => {
            if (e.key === "Enter" && matched.length > 0) {
              e.preventDefault();
              focusNode(matched[0].id);
            }
          }}
          placeholder="筛选节点或标签 (↵定位)..."
        />
        <InputClear aria-label="清空节点筛选">
          <X size={11} aria-hidden />
        </InputClear>
      </InputGroup>
      <TipBtn
        tip="刷新图谱"
        variant="outline"
        size="icon-sm"
        disabled={loading}
        onClick={() => void loadGraph()}
        aria-label="刷新知识图谱"
      >
        <RefreshCw
          size={13}
          className={loading ? "animate-spin" : ""}
          aria-hidden
        />
      </TipBtn>
      {hasNodes && (
        <TipBtn
          tip={selected ? "收起节点详情" : "关联排行"}
          variant={rightActive ? "secondary" : "outline"}
          size="xs"
          onClick={toggleRight}
          aria-pressed={rightActive}
          aria-label={selected ? "切换节点详情" : "切换关联排行"}
        >
          {rightActive ? (
            <PanelRightClose size={13} aria-hidden />
          ) : (
            <PanelRightOpen size={13} aria-hidden />
          )}
          <span className="max-[640px]:hidden">
            {selected ? "节点详情" : "关联排行"}
          </span>
        </TipBtn>
      )}
    </>
  );

  return (
    <PageShell>
      <PageHeader
        icon={modeSwitcher ? <BookOpen size={16} /> : <Network size={16} />}
        title={modeSwitcher ? "知识文档" : "知识图谱"}
        count={!modeSwitcher ? countText : undefined}
        meta={
          <>
            {modeSwitcher}
            {modeSwitcher && countText && (
              <span className="shrink-0 rounded-full bg-[#F3F4F6] px-2 py-0.5 font-mono text-[12px] font-medium tabular-nums text-[#6B7280]">
                {countText}
              </span>
            )}
            {isFiltering && graph ? (
              <Badge
                variant={matched.length === 0 ? "warning" : "accent"}
                className="font-mono tabular-nums"
              >
                {matched.length} / {graph.nodes.length} 节点
              </Badge>
            ) : !modeSwitcher ? (
              <span className="text-[12px] text-[#6B7280]">{kb.name}</span>
            ) : null}
          </>
        }
        actions={headerActions}
      />
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {isDesktop ? (
          <R.ResizablePanelGroup
            orientation="horizontal"
            className="min-h-0 flex-1"
          >
            <R.ResizablePanel id="graph-canvas" minSize="50%">
              {canvasStage}
            </R.ResizablePanel>
            {showDesktopRight && (
              <>
                <R.ResizableHandle />
                <R.ResizablePanel
                  id="graph-inspector"
                  defaultSize={selected ? "390px" : "320px"}
                  minSize="280px"
                  maxSize="520px"
                >
                  {rightPanel}
                </R.ResizablePanel>
              </>
            )}
          </R.ResizablePanelGroup>
        ) : (
          canvasStage
        )}
      </div>
      {!isDesktop && (
        <Sh.Sheet
          open={ui.mobileOpen && rightPanel !== null}
          onOpenChange={(open) =>
            patch({
              mobileOpen: open,
              ...(!open && selected ? { selectedId: null } : {}),
            })
          }
        >
          <Sh.SheetContent
            side="right"
            showCloseButton={false}
            className="w-[360px] max-w-[92vw] gap-0 p-0"
          >
            <Sh.SheetHeader className="sr-only">
              <Sh.SheetTitle>
                {selected ? selected.title : "关联排行"}
              </Sh.SheetTitle>
              <Sh.SheetDescription>查看节点详情与关联排行</Sh.SheetDescription>
            </Sh.SheetHeader>
            {rightPanel}
          </Sh.SheetContent>
        </Sh.Sheet>
      )}
    </PageShell>
  );
}
