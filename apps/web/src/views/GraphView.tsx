import {
  AlertCircle,
  ArrowDownLeft,
  ArrowUpRight,
  BookOpen,
  Crosshair,
  GitFork,
  Layers,
  Maximize2,
  Moon,
  Network,
  PanelRightClose,
  PanelRightOpen,
  RefreshCw,
  Search,
  Shuffle,
  Sun,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { ComponentProps } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { analyzeImpact, getBusinessGraph, getGraph } from "@/api";
import {
  PageHeader,
  PageShell,
  PageState,
  PageToolbar,
} from "@/components/layout/PageShell";
import { MarkdownPreview } from "@/components/MarkdownPreview";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import * as R from "@/components/ui/resizable";
import { ScrollArea } from "@/components/ui/scroll-area";
import * as Sh from "@/components/ui/sheet";
import * as Sel from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import * as Tip from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  BUSINESS_EDGE_TYPES,
  BUSINESS_NODE_KINDS,
  GRAPH_DIRECTIONS,
} from "@okf-kb/shared";
import type {
  ApiConfig,
  BusinessEdgeType,
  BusinessGraphEdge,
  BusinessGraphNode,
  BusinessGraphResponse,
  BusinessNodeKind,
  GraphDirection,
  ImpactAnalysisResponse,
  KnowledgeBase,
  WikiGraph,
  WikiNode,
} from "@/types";
import * as md from "@/utils/markdown";

interface GraphViewProps {
  config: ApiConfig;
  kb: KnowledgeBase;
  onOpenInWiki: (pagePath: string, section?: string) => void;
}

type GraphMode = "wiki" | "business";
type EpistemicRelation =
  | "supersedes"
  | "contradicts"
  | "corroborates"
  | "extends"
  | "complements"
  | "links_to";
type RelationFilter = "all" | "supersedes" | "contradicts" | "reinforce";

type SimNode = {
  id: string;
  title: string;
  type: string;
  subtitle?: string;
  badge?: string;
  outCount: number;
  inCount: number;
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

type SimEdge = {
  source: SimNode;
  target: SimNode;
  relation: EpistemicRelation;
  accentColor: string | null;
  dashed: boolean;
  strong: boolean;
  alwaysArrow: boolean;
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
const BIZ_NODE_META: Record<
  BusinessNodeKind,
  { label: string; color: string }
> = {
  domain: { label: "业务域", color: "#2563EB" },
  scenario: { label: "业务场景", color: "#7C3AED" },
  shared_capability: { label: "共享能力", color: "#0D9488" },
  page: { label: "知识文档", color: "#0284C7" },
  symbol: { label: "代码标识", color: "#475569" },
  event: { label: "消息事件", color: "#D97706" },
  config_flag: { label: "配置/开关", color: "#E11D48" },
  repo: { label: "代码仓库", color: "#059669" },
};
const BIZ_EDGE_META: Record<
  BusinessEdgeType,
  { label: string; color: string; dashed?: boolean }
> = {
  owns_scenario: { label: "归属场景", color: "#2563EB" },
  calls: { label: "调用", color: "#0284C7" },
  publishes: { label: "发布事件", color: "#059669" },
  consumes: { label: "消费事件", color: "#D97706" },
  depends_on_scenario: {
    label: "依赖场景",
    color: "#7C3AED",
    dashed: true,
  },
  uses_shared_capability: { label: "使用共享能力", color: "#0D9488" },
  gated_by: { label: "开关管控", color: "#E11D48", dashed: true },
};
const DIRECTION_LABEL: Record<GraphDirection, string> = {
  reverse: "反向追溯",
  forward: "正向影响",
  both: "双向",
};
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
    "inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-2 text-xs transition-colors bg-white font-medium text-[#0F0F10] shadow-[0_1px_2px_rgba(15,23,42,0.06)]",
  relIdle:
    "inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-2 text-xs transition-colors text-[#64748B] hover:text-[#0F0F10]",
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
  edges: [] as SimEdge[],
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
  labels: [] as {
    x: number;
    y: number;
    halfWidth: number;
    height: number;
    node: SimNode;
  }[],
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

function initWikiSim(
  s: SimState,
  data: WikiGraph,
  canvas: HTMLCanvasElement | null,
) {
  const golden = Math.PI * (3 - Math.sqrt(5));
  const nodes: SimNode[] = data.nodes.map((node, i) => {
    const anchor = /^(index|quickstart|readme)$/i.test(node.id);
    const rad = anchor ? 0 : 95 * Math.sqrt(i + 1);
    const ang = i * golden;
    const meta = readNodeMeta(node);
    return {
      id: node.id,
      title: node.title,
      type: node.type,
      outCount: node.links.length,
      inCount: node.backlinks.length,
      ...meta,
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
    if (!source || !target) return [];
    const relation = readEdgeRel(e);
    const meta = relMeta(relation);
    return [
      {
        source,
        target,
        relation,
        accentColor: meta?.color ?? null,
        dashed: relation === "supersedes",
        strong: relation === "supersedes" || relation === "contradicts",
        alwaysArrow: relation === "supersedes",
      },
    ];
  });
  s.alpha = 1;
  s.settled = 0;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  stepPhysics(s, reduced ? 180 : nodes.length > 300 ? 24 : 65);
  fitGraphView(s, canvas);
}

function initBusinessSim(
  s: SimState,
  data: BusinessGraphResponse,
  currentKbId: string,
  canvas: HTMLCanvasElement | null,
) {
  const outDeg = new Map<string, number>();
  const inDeg = new Map<string, number>();
  for (const e of data.edges) {
    outDeg.set(e.from, (outDeg.get(e.from) ?? 0) + 1);
    inDeg.set(e.to, (inDeg.get(e.to) ?? 0) + 1);
  }
  const golden = Math.PI * (3 - Math.sqrt(5));
  const nodes: SimNode[] = data.nodes.map((node, i) => {
    const layer = data.layers[node.id] ?? 1;
    const anchor = node.kind === "domain" || node.kind === "scenario";
    const rad =
      data.scope.rootId === node.id
        ? 0
        : (80 + layer * 45) * Math.sqrt((i % 12) + 1) * 0.55;
    const ang = i * golden;
    const deg = (outDeg.get(node.id) ?? 0) + (inDeg.get(node.id) ?? 0);
    return {
      id: node.id,
      title: node.label,
      type: node.kind,
      subtitle:
        node.kbId && node.kbId !== currentKbId
          ? `跨库: ${node.kbName ?? node.kbId}`
          : node.owner,
      badge: node.state,
      outCount: outDeg.get(node.id) ?? 0,
      inCount: inDeg.get(node.id) ?? 0,
      deprecated: node.state === "historical",
      color: BIZ_NODE_META[node.kind].color,
      anchor,
      r: 6 + Math.min(6, deg * 0.65) + (anchor ? 2.5 : 0),
      x: Math.cos(ang) * rad,
      y: Math.sin(ang) * rad,
      vx: 0,
      vy: 0,
    };
  });
  const byId = new Map(nodes.map((n) => [n.id, n]));
  s.nodes = nodes;
  s.edges = data.edges.flatMap((e) => {
    const source = byId.get(e.from);
    const target = byId.get(e.to);
    if (!source || !target) return [];
    const meta = BIZ_EDGE_META[e.type];
    return [
      {
        source,
        target,
        relation: "links_to" as EpistemicRelation,
        accentColor: meta.color,
        dashed: Boolean(meta.dashed),
        strong:
          e.type === "owns_scenario" ||
          e.type === "gated_by" ||
          e.type === "depends_on_scenario",
        alwaysArrow: true,
      },
    ];
  });
  s.alpha = 1;
  s.settled = 0;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  stepPhysics(s, reduced ? 180 : nodes.length > 300 ? 24 : 70);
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
  const nbrs = new Set<string>(activeId ? [activeId] : []);
  for (const e of fEdges) {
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
    const acc = e.accentColor;

    ctx.beginPath();
    ctx.setLineDash(e.dashed ? [5, 4] : []);
    ctx.moveTo(e.source.x, e.source.y);
    ctx.lineTo(e.target.x, e.target.y);
    ctx.lineWidth = (hl ? (acc ? 2 : 1.8) : e.strong ? 1.35 : 1.1) * inv;
    ctx.strokeStyle = acc
      ? md.hexToRgba(acc, AA[dark ? 1 : 0][hl ? 0 : dim ? 1 : e.strong ? 2 : 3])
      : hl
        ? dk("rgba(37,111,232,0.85)", "rgba(55,130,255,0.9)")
        : dim
          ? dk("rgba(148,163,184,0.16)", "rgba(255,255,255,0.07)")
          : dk("rgba(100,116,139,0.30)", "rgba(255,255,255,0.22)");
    ctx.stroke();
    ctx.setLineDash([]);

    if (hl || (e.alwaysArrow && !dim)) {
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

  const labels = s.labels;
  labels.length = 0;
  const labelScale = Math.max(inv, 0.92 / cam.zoom);
  const left = cam.x - w / (2 * cam.zoom);
  const right = cam.x + w / (2 * cam.zoom);
  for (const n of nodes) {
    const isVis = visible.has(n.id);
    const focus = n.id === s.selectedId || n.id === s.hoveredId;
    const isNbr = activeId !== null && nbrs.has(n.id);
    const dim = !isVis || (activeId !== null && !isNbr);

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

    if (
      (!dim || focus) &&
      n.x >= left &&
      n.x <= right &&
      Math.abs(cam.y - n.y) * cam.zoom < h / 2
    ) {
      const fs = 12 * labelScale;
      ctx.font = `${focus || n.anchor ? 600 : 500} ${fs}px system-ui, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const limit = w < 560 ? 16 : 22;
      const label =
        n.title.length > limit ? `${n.title.slice(0, limit - 1)}…` : n.title;
      const ph2 = fs + 7 * labelScale;
      const pw2 = ctx.measureText(label).width + 14 * labelScale;
      const margin = pw2 / 2 + 5 * labelScale;
      const px = clamp(n.x, left + margin, right - margin);
      const offset = n.r + 5 * labelScale;
      const py =
        [n.y + offset, n.y - offset - ph2].find(
          (y) =>
            !labels.some(
              (l) =>
                Math.abs(l.x - px) < l.halfWidth + pw2 / 2 + 4 * labelScale &&
                Math.abs(l.y - y) < ph2 + 4 * inv,
            ) &&
            !nodes.some(
              (other) =>
                other !== n &&
                Math.abs(px - other.x) < pw2 / 2 + other.r + inv &&
                Math.abs(y + ph2 / 2 - other.y) < ph2 / 2 + other.r + inv,
            ),
        ) ?? (focus ? n.y + offset : undefined);
      if (py === undefined) continue;
      labels.push({ x: px, y: py, halfWidth: pw2 / 2, height: ph2, node: n });
      ctx.beginPath();
      ctx.roundRect(px - pw2 / 2, py, pw2, ph2, ph2 / 2);
      ctx.fillStyle = n.deprecated
        ? dk("rgba(255,255,255,0.72)", "rgba(15,15,16,0.66)")
        : dk("rgba(255,255,255,0.92)", "rgba(15,15,16,0.86)");
      ctx.fill();
      ctx.lineWidth = inv;
      ctx.strokeStyle = focus
        ? n.color
        : dk("rgba(15,15,16,0.12)", "rgba(255,255,255,0.14)");
      ctx.stroke();
      ctx.fillStyle = n.deprecated
        ? dk("rgba(71,85,105,0.78)", "rgba(255,255,255,0.62)")
        : dk("#0F0F10", "#FFFFFF");
      ctx.fillText(label, px, py + ph2 / 2);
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
  const { config, kb, onOpenInWiki } = p;
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(min-width: 1080px)").matches
      : true,
  );
  const [mode, setMode] = useState<GraphMode>("wiki");
  const [graph, setGraph] = useState<WikiGraph | null>(null);
  const [bizGraph, setBizGraph] = useState<BusinessGraphResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState("");
  const [hovered, setHovered] = useState<SimNode | null>(null);
  const [bizOpts, setBizOpts] = useState({
    includeWorkspace: false,
    depth: 2 as 1 | 2 | 3,
    rootId: null as string | null,
    edgeTypes: [] as BusinessEdgeType[],
    nodeKind: ALL_TYPES as string,
  });
  const [impactCfg, setImpactCfg] = useState({
    direction: "reverse" as GraphDirection,
    maxDepth: 3 as 1 | 2 | 3 | 4,
  });
  const [impactState, setImpactState] = useState<{
    loading: boolean;
    error: string;
    data: ImpactAnalysisResponse | null;
  }>({ loading: false, error: "", data: null });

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
  simRef.current.relFilter = mode === "wiki" ? ui.rel : "all";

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

  const loadWikiGraph = useCallback(async () => {
    setLoading(true);
    setFailure("");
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
      setFailure(e instanceof Error ? e.message : "请检查连接后重试。");
    } finally {
      setLoading(false);
    }
  }, [config, kb.id]);

  const loadBizGraph = useCallback(async () => {
    setLoading(true);
    setFailure("");
    try {
      const data = await getBusinessGraph(config, kb.id, {
        includeWorkspace: bizOpts.includeWorkspace,
        depth: bizOpts.depth,
        ...(bizOpts.rootId ? { rootId: bizOpts.rootId } : {}),
        ...(bizOpts.edgeTypes.length ? { edgeTypes: bizOpts.edgeTypes } : {}),
      });
      setBizGraph(data);
      setUi((s) => ({
        ...s,
        selectedId:
          s.selectedId && data.nodes.some((n) => n.id === s.selectedId)
            ? s.selectedId
            : null,
      }));
    } catch (e) {
      setFailure(e instanceof Error ? e.message : "无法加载业务知识图谱。");
    } finally {
      setLoading(false);
    }
  }, [
    config,
    kb.id,
    bizOpts.includeWorkspace,
    bizOpts.depth,
    bizOpts.rootId,
    bizOpts.edgeTypes,
  ]);

  useEffect(() => {
    if (mode === "wiki") void loadWikiGraph();
    else void loadBizGraph();
  }, [mode, loadWikiGraph, loadBizGraph]);

  const reloadCurrent = useCallback(() => {
    if (mode === "wiki") void loadWikiGraph();
    else void loadBizGraph();
  }, [mode, loadWikiGraph, loadBizGraph]);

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
      if (e.ctrlKey || e.metaKey || e.altKey || !canvasRef.current) return;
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
        hubNodes: [...nodes].sort(
          (a, b) =>
            b.links.length +
            b.backlinks.length -
            (a.links.length + a.backlinks.length),
        ),
        orphanNodes: nodes.filter(
          (n) => !n.links.length && !n.backlinks.length,
        ),
        relCounts: counts,
        edgeRels: byPair,
      };
    }, [graph]);

  const { bizNodeMap, bizOutMap, bizInMap, bizHubNodes } = useMemo(() => {
    const nodes = bizGraph?.nodes ?? [];
    const edges = bizGraph?.edges ?? [];
    const out = new Map<string, BusinessGraphEdge[]>();
    const inc = new Map<string, BusinessGraphEdge[]>();
    for (const e of edges) {
      const o = out.get(e.from) ?? [];
      o.push(e);
      out.set(e.from, o);
      const i = inc.get(e.to) ?? [];
      i.push(e);
      inc.set(e.to, i);
    }
    const sorted = [...nodes].sort(
      (a, b) =>
        (out.get(b.id)?.length ?? 0) +
        (inc.get(b.id)?.length ?? 0) -
        ((out.get(a.id)?.length ?? 0) + (inc.get(a.id)?.length ?? 0)),
    );
    return {
      bizNodeMap: new Map(nodes.map((n) => [n.id, n])),
      bizOutMap: out,
      bizInMap: inc,
      bizHubNodes: sorted,
    };
  }, [bizGraph]);

  const matchedWiki = useMemo(() => {
    const q = ui.search.trim().toLowerCase();
    const related =
      ui.rel === "all"
        ? null
        : new Set(
            graph?.edges.flatMap((e) =>
              relMeta(readEdgeRel(e))?.group === ui.rel
                ? [e.source, e.target]
                : [],
            ),
          );
    return (graph?.nodes ?? []).filter(
      (n) =>
        (!related || related.has(n.id)) &&
        (!q ||
          `${n.title} ${n.id} ${n.tags.join(" ")}`.toLowerCase().includes(q)) &&
        (ui.type === ALL_TYPES || n.type === ui.type),
    );
  }, [graph, ui.search, ui.type, ui.rel]);

  const matchedBiz = useMemo(() => {
    const q = ui.search.trim().toLowerCase();
    return (bizGraph?.nodes ?? []).filter(
      (n) =>
        (bizOpts.nodeKind === ALL_TYPES || n.kind === bizOpts.nodeKind) &&
        (!q ||
          `${n.label} ${n.id} ${n.path ?? ""} ${n.repository ?? ""} ${n.owner ?? ""} ${n.kbName ?? ""}`
            .toLowerCase()
            .includes(q)),
    );
  }, [bizGraph, bizOpts.nodeKind, ui.search]);

  const visibleIds = useMemo(
    () =>
      new Set(
        mode === "wiki"
          ? matchedWiki.map((n) => n.id)
          : matchedBiz.map((n) => n.id),
      ),
    [mode, matchedWiki, matchedBiz],
  );

  useEffect(() => {
    if (mode === "wiki") {
      if (!graph) return;
      initWikiSim(simRef.current, graph, canvasRef.current);
      draw();
    } else {
      if (!bizGraph) return;
      initBusinessSim(simRef.current, bizGraph, kb.id, canvasRef.current);
      draw();
    }
  }, [mode, graph, bizGraph, kb.id, draw]);

  useEffect(() => {
    simRef.current.visible = visibleIds;
    draw();
  }, [visibleIds, ui.rel, ui.dark, ui.selectedId, mode, draw]);

  const selectedBiz =
    mode === "business" && ui.selectedId
      ? (bizNodeMap.get(ui.selectedId) ?? null)
      : null;

  const loadImpact = useCallback(
    async (node: BusinessGraphNode) => {
      setImpactState({ loading: true, error: "", data: null });
      try {
        const res = await analyzeImpact(config, kb.id, {
          target: node.id,
          targetKind: "auto",
          direction: impactCfg.direction,
          maxDepth: impactCfg.maxDepth,
          includeWorkspace: bizOpts.includeWorkspace,
        });
        setImpactState({ loading: false, error: "", data: res });
      } catch (e) {
        setImpactState({
          loading: false,
          error: e instanceof Error ? e.message : "影响分析失败",
          data: null,
        });
      }
    },
    [
      config,
      kb.id,
      impactCfg.direction,
      impactCfg.maxDepth,
      bizOpts.includeWorkspace,
    ],
  );

  useEffect(() => {
    if (mode !== "business" || !selectedBiz) {
      setImpactState({ loading: false, error: "", data: null });
      return;
    }
    void loadImpact(selectedBiz);
  }, [mode, selectedBiz, loadImpact]);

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
    const { nodes, visible, cam, labels } = simRef.current;
    const label = labels.findLast(
      (l) =>
        Math.abs(l.x - wx) <= l.halfWidth && wy >= l.y && wy <= l.y + l.height,
    );
    if (label && visible.has(label.node.id)) return label.node;
    let nearest: SimNode | null = null;
    let distance = Infinity;
    for (const n of nodes) {
      if (!visible.has(n.id)) continue;
      const d = (wx - n.x) ** 2 + (wy - n.y) ** 2;
      const radius = Math.max(n.r + 5 / cam.zoom, 12 / cam.zoom);
      if (d <= radius ** 2 && d < distance) {
        nearest = n;
        distance = d;
      }
    }
    return nearest;
  };

  const focusNode = (id: string) => {
    patch({
      selectedId: id,
      ...(!visibleIds.has(id)
        ? { search: "", type: ALL_TYPES, rel: "all" }
        : {}),
      ...(!isDesktop ? { mobileOpen: true } : {}),
    });
    if (mode === "business" && !visibleIds.has(id)) {
      setBizOpts((s) => ({ ...s, nodeKind: ALL_TYPES }));
    }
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
    onPointerCancel: () => {
      simRef.current.drag = null;
      simRef.current.pan = null;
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
      if (!hit) return;
      if (mode === "wiki") {
        onOpenInWiki(`${hit.id}.md`);
      } else {
        const bn = bizNodeMap.get(hit.id);
        if (bn?.path && (!bn.kbId || bn.kbId === kb.id)) onOpenInWiki(bn.path);
      }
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

  const selectedWiki =
    mode === "wiki" && ui.selectedId
      ? (nodeMap.get(ui.selectedId) ?? null)
      : null;
  const hasWikiNodes =
    graph?.nodes.some((n) => n.id !== "index" || n.type !== "Section") ?? false;
  const hasBizNodes = (bizGraph?.nodes.length ?? 0) > 0;
  const hasNodes = mode === "wiki" ? hasWikiNodes : hasBizNodes;
  const totalCount =
    mode === "wiki"
      ? (graph?.nodes.length ?? 0)
      : (bizGraph?.nodes.length ?? 0);
  const edgeCount =
    mode === "wiki"
      ? (graph?.edges.length ?? 0)
      : (bizGraph?.edges.length ?? 0);
  const matchedCount = mode === "wiki" ? matchedWiki.length : matchedBiz.length;

  const filter = (next: Partial<Pick<typeof ui, "search" | "type" | "rel">>) =>
    patch({ ...next, selectedId: null });
  const isFiltering =
    mode === "wiki"
      ? ui.search.trim().length > 0 || ui.type !== ALL_TYPES || ui.rel !== "all"
      : ui.search.trim().length > 0 ||
        bizOpts.nodeKind !== ALL_TYPES ||
        bizOpts.edgeTypes.length > 0 ||
        bizOpts.rootId !== null;
  const dark = ui.dark;
  const surf = dark ? S.surfD : S.surfL;
  const cBtn = dark ? S.cBtnD : S.cBtnL;
  const idlePill = dark ? S.idleD : S.idleL;
  const selMeta = selectedWiki ? readNodeMeta(selectedWiki) : null;
  const selTc = selectedWiki
    ? colorForType(selectedWiki.type, graph?.types)
    : "";
  const closeSel = () =>
    patch({ selectedId: null, ...(!isDesktop ? { mobileOpen: false } : {}) });
  const openReplaced = () => {
    const id = selMeta?.supersededBy ?? "";
    if (nodeMap.has(id)) focusNode(id);
    else onOpenInWiki(id.endsWith(".md") ? id : `${id}.md`);
  };

  const toggleBizEdge = (et: BusinessEdgeType) => {
    patch({ selectedId: null });
    setBizOpts((prev) => ({
      ...prev,
      edgeTypes: prev.edgeTypes.includes(et)
        ? prev.edgeTypes.filter((item) => item !== et)
        : [...prev.edgeTypes, et],
    }));
  };

  const switchMode = (nextMode: GraphMode) => {
    if (nextMode === mode) return;
    setHovered(null);
    patch({ selectedId: null, search: "", mobileOpen: false });
    setMode(nextMode);
  };

  const selGroups = selectedWiki
    ? (
        [
          [
            "out",
            selectedWiki.links,
            true,
            `引用文档（出链 ${selectedWiki.links.length}）`,
          ],
          [
            "in",
            selectedWiki.backlinks,
            false,
            `反向引用（入链 ${selectedWiki.backlinks.length}）`,
          ],
        ] as Array<[string, string[], boolean, string]>
      ).filter((g) => g[1].length > 0)
    : [];

  const selLinks = selectedWiki && selGroups.length > 0 && (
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
                isOut
                  ? `${selectedWiki.id}\n${id}`
                  : `${id}\n${selectedWiki.id}`,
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
                        className="rounded px-1.5 py-0.5 text-xs font-medium"
                        style={tint(badge.color, 0.1)}
                      >
                        {badge.label}
                      </span>
                    )}
                    {target && (
                      <span className="text-xs font-normal text-[#6B7280]">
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

  const selectedWikiView = selectedWiki && (
    <div className={S.col}>
      <div className="flex flex-col gap-3 border-b border-[#EAECEF] px-5 py-4">
        <div className="flex items-start justify-between gap-2.5">
          <div className="min-w-0 flex-1">
            <div className="mb-1.5 flex flex-wrap items-center gap-2">
              <span
                className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-semibold"
                style={tint(selTc, 0.12)}
              >
                <span
                  className="size-1.5 rounded-full"
                  style={{ backgroundColor: selTc }}
                  aria-hidden
                />
                {md.localizeOkfType(selectedWiki.type)}
              </span>
              {md.isRawPath(selectedWiki.id) && (
                <Badge variant="secondary">知识包原文</Badge>
              )}
              {selMeta?.deprecated && (
                <span className="inline-flex items-center rounded-md border border-dashed border-[#CBD5E1] bg-[#F8FAFC] px-1.5 py-0.5 text-xs font-medium text-[#64748B]">
                  已废弃
                </span>
              )}
              <span className="font-mono text-xs tabular-nums text-[#6B7280]">
                {selectedWiki.links.length + selectedWiki.backlinks.length}{" "}
                项关联
              </span>
            </div>
            <h2 className="m-0 text-base font-bold leading-snug tracking-[-0.015em] text-[#0F0F10]">
              {selectedWiki.title}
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
        {selectedWiki.description && (
          <p className="m-0 text-[13px] leading-relaxed text-[#4B5563]">
            {selectedWiki.description}
          </p>
        )}
        {selectedWiki.tags.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {selectedWiki.tags.map((t) => (
              <span
                key={t}
                className="rounded-md bg-[#F3F4F6] px-2 py-0.5 text-xs font-medium text-[#4B5563]"
              >
                #{t}
              </span>
            ))}
          </div>
        )}
        <Button
          size="sm"
          className="w-full"
          onClick={() => onOpenInWiki(`${selectedWiki.id}.md`)}
        >
          <BookOpen size={13} aria-hidden />
          {md.isRawPath(selectedWiki.id) ? "查看原文" : "阅读完整文档"}
        </Button>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="px-5 py-4 pb-8">
          {selLinks}
          <div className="mb-2 text-[12px] font-semibold text-[#4B5563]">
            内容预览
          </div>
          {md.isRawPath(selectedWiki.id) ? (
            <pre className="whitespace-pre-wrap text-xs leading-5 [overflow-wrap:anywhere]">
              {selectedWiki.body}
            </pre>
          ) : (
            <MarkdownPreview
              markdown={selectedWiki.body}
              currentPath={`${selectedWiki.id}.md`}
              omitLeadingTitle={selectedWiki.title}
              omitLeadingDescription={selectedWiki.description}
              compact
              onNavigateWiki={(tp, sec) => {
                const id = md.normalizeWikiPath(tp).replace(/\.md$/i, "");
                if (nodeMap.has(id)) focusNode(id);
                else onOpenInWiki(tp, sec);
              }}
            />
          )}
        </div>
      </ScrollArea>
    </div>
  );

  const selectedBizView = selectedBiz && (
    <div className={S.col}>
      <div className="flex flex-col gap-2.5 border-b border-[#EAECEF] px-5 py-4">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
              <span
                className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-semibold"
                style={tint(BIZ_NODE_META[selectedBiz.kind].color, 0.12)}
              >
                <span
                  className="size-1.5 rounded-full"
                  style={{
                    backgroundColor: BIZ_NODE_META[selectedBiz.kind].color,
                  }}
                  aria-hidden
                />
                {BIZ_NODE_META[selectedBiz.kind].label}
              </span>
              {selectedBiz.kbId && selectedBiz.kbId !== kb.id && (
                <Badge variant="outline">
                  跨库: {selectedBiz.kbName ?? selectedBiz.kbId}
                </Badge>
              )}
              {selectedBiz.state && (
                <Badge variant="secondary">{selectedBiz.state}</Badge>
              )}
              {bizGraph?.layers[selectedBiz.id] !== undefined && (
                <span className="font-mono text-xs text-[#6B7280]">
                  L{bizGraph.layers[selectedBiz.id]}
                </span>
              )}
            </div>
            <h2 className="m-0 text-base font-bold leading-snug tracking-[-0.015em] wrap-anywhere text-[#0F0F10]">
              {selectedBiz.label}
            </h2>
            {(selectedBiz.path || selectedBiz.repository) && (
              <p className="mt-1 font-mono text-[11px] text-[#64748B] wrap-anywhere">
                {selectedBiz.path ?? selectedBiz.repository}
              </p>
            )}
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={closeSel}
            aria-label="关闭业务节点详情"
          >
            <X size={15} aria-hidden />
          </Button>
        </div>
        {(selectedBiz.owner ||
          selectedBiz.environments?.length ||
          selectedBiz.chainIds?.length) && (
          <div className="flex flex-wrap gap-1.5 text-xs text-[#475569]">
            {selectedBiz.owner && (
              <Badge variant="secondary">负责人: {selectedBiz.owner}</Badge>
            )}
            {selectedBiz.environments?.map((env) => (
              <Badge key={env} variant="outline">
                {env}
              </Badge>
            ))}
            {selectedBiz.chainIds?.map((cid) => (
              <Badge key={cid} variant="accent">
                链路: {cid}
              </Badge>
            ))}
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          {selectedBiz.path &&
            (!selectedBiz.kbId || selectedBiz.kbId === kb.id) && (
              <Button
                size="xs"
                className="flex-1"
                onClick={() => onOpenInWiki(selectedBiz.path!)}
              >
                <BookOpen size={13} aria-hidden />
                打开文档
              </Button>
            )}
          <Button
            size="xs"
            variant={
              bizOpts.rootId === selectedBiz.id ? "secondary" : "outline"
            }
            className="flex-1"
            onClick={() =>
              setBizOpts((prev) => ({
                ...prev,
                rootId: prev.rootId === selectedBiz.id ? null : selectedBiz.id,
              }))
            }
          >
            <Crosshair size={13} aria-hidden />
            {bizOpts.rootId === selectedBiz.id
              ? "恢复全图"
              : `中心展开 (${bizOpts.depth}跳)`}
          </Button>
        </div>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-5 px-5 py-4 pb-8">
          <section className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[#0F172A]">
                <GitFork size={13} className="text-[#1B5FD6]" aria-hidden />
                <span>正向 / 反向影响检视</span>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="重新分析影响"
                disabled={impactState.loading}
                onClick={() => void loadImpact(selectedBiz)}
              >
                <RefreshCw
                  size={12}
                  className={impactState.loading ? "animate-spin" : ""}
                />
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <div
                role="group"
                aria-label="影响追溯方向"
                className="inline-flex rounded-lg border border-[#EAECEF] bg-[#F8FAFC] p-0.5"
              >
                {GRAPH_DIRECTIONS.map((dir) => (
                  <button
                    key={dir}
                    type="button"
                    aria-pressed={impactCfg.direction === dir}
                    onClick={() =>
                      setImpactCfg((prev) => ({ ...prev, direction: dir }))
                    }
                    className={
                      impactCfg.direction === dir ? S.relAct : S.relIdle
                    }
                  >
                    {DIRECTION_LABEL[dir]}
                  </button>
                ))}
              </div>
              <Sel.Select<string>
                value={String(impactCfg.maxDepth)}
                items={[
                  { value: "1", label: "1 跳" },
                  { value: "2", label: "2 跳" },
                  { value: "3", label: "3 跳" },
                  { value: "4", label: "4 跳" },
                ]}
                onValueChange={(v) => {
                  if (v)
                    setImpactCfg((prev) => ({
                      ...prev,
                      maxDepth: Number(v) as 1 | 2 | 3 | 4,
                    }));
                }}
              >
                <Sel.SelectTrigger
                  aria-label="影响分析跳数"
                  className="h-7 w-[74px] text-xs"
                >
                  <Sel.SelectValue />
                </Sel.SelectTrigger>
                <Sel.SelectContent>
                  {["1", "2", "3", "4"].map((d) => (
                    <Sel.SelectItem key={d} value={d}>
                      {d} 跳
                    </Sel.SelectItem>
                  ))}
                </Sel.SelectContent>
              </Sel.Select>
            </div>

            {impactState.loading ? (
              <div className="space-y-2 py-2">
                <Skeleton className="h-5 w-2/3" />
                <Skeleton className="h-12 w-full" />
              </div>
            ) : impactState.error ? (
              <p className="text-xs text-destructive">{impactState.error}</p>
            ) : impactState.data ? (
              <div className="space-y-3 text-xs">
                <div className="flex flex-wrap gap-1">
                  <Badge variant="outline">
                    业务域 {impactState.data.impactedDomains.length}
                  </Badge>
                  <Badge variant="outline">
                    场景 {impactState.data.impactedScenarios.length}
                  </Badge>
                  <Badge variant="outline">
                    上游/消费方 {impactState.data.impactedConsumers.length}
                  </Badge>
                  <Badge variant="outline">
                    共享能力{" "}
                    {impactState.data.impactedSharedCapabilities.length}
                  </Badge>
                  <Badge variant="outline">
                    仓库 {impactState.data.impactedRepos.length}
                  </Badge>
                </div>

                {!!impactState.data.impactedDomains.length && (
                  <div className="space-y-1">
                    <div className="font-semibold text-[#334155]">
                      所属 / 受影响业务域
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {impactState.data.impactedDomains.map((d) => (
                        <button
                          key={d.nodeId}
                          type="button"
                          onClick={() =>
                            bizNodeMap.has(d.nodeId) && focusNode(d.nodeId)
                          }
                          className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#DBEAFE] bg-[#EFF6FF] px-2 py-0.5 text-xs font-medium text-[#1D4ED8] hover:bg-[#DBEAFE]"
                        >
                          <span>{d.title}</span>
                          {d.owner && (
                            <span className="opacity-75">· {d.owner}</span>
                          )}
                          <span className="font-mono text-[10px] opacity-75">
                            {d.hops}跳
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {!!impactState.data.impactedScenarios.length && (
                  <div className="space-y-1">
                    <div className="font-semibold text-[#334155]">
                      受影响场景（{impactState.data.impactedScenarios.length}）
                    </div>
                    <div className="divide-y divide-[#F1F5F9] rounded-lg border border-[#EAECEF]">
                      {impactState.data.impactedScenarios.map((sc) => (
                        <div key={sc.nodeId} className="space-y-1 px-2.5 py-2">
                          <div className="flex items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                bizNodeMap.has(sc.nodeId)
                                  ? focusNode(sc.nodeId)
                                  : sc.kbId === kb.id && onOpenInWiki(sc.path)
                              }
                              className="cursor-pointer truncate text-left font-medium text-[#1B5FD6] hover:underline"
                            >
                              {sc.title}
                            </button>
                            <span className="shrink-0 font-mono text-[11px] text-[#64748B]">
                              {sc.hops}跳
                            </span>
                          </div>
                          <div className="flex flex-wrap gap-1">
                            {sc.kbId !== kb.id && (
                              <Badge variant="outline">
                                {sc.kbName ?? sc.kbId}
                              </Badge>
                            )}
                            {sc.affectedChains.map((cid) => (
                              <Badge key={cid} variant="accent">
                                {cid}
                              </Badge>
                            ))}
                            {sc.viaEdges.map((et) => (
                              <span
                                key={et}
                                className="rounded px-1.5 py-0.5 text-[11px] font-medium"
                                style={tint(BIZ_EDGE_META[et].color, 0.12)}
                              >
                                {BIZ_EDGE_META[et].label}
                              </span>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {!!impactState.data.impactedConsumers.length && (
                  <div className="space-y-1">
                    <div className="font-semibold text-[#334155]">
                      上游调用方 / MQ 消费方（
                      {impactState.data.impactedConsumers.length}）
                    </div>
                    <div className="divide-y divide-[#F1F5F9] rounded-lg border border-[#EAECEF]">
                      {impactState.data.impactedConsumers.map((item) => (
                        <div
                          key={item.nodeId}
                          className="space-y-0.5 px-2.5 py-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                bizNodeMap.has(item.nodeId) &&
                                focusNode(item.nodeId)
                              }
                              className="cursor-pointer truncate text-left font-medium text-[#0F172A] hover:text-[#1B5FD6]"
                            >
                              {item.label}
                            </button>
                            <span className="shrink-0 font-mono text-[11px] text-[#64748B]">
                              {item.hops}跳
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1">
                            <span
                              className="rounded px-1.5 py-0.5 text-[11px] font-medium"
                              style={tint(
                                BIZ_EDGE_META[item.viaEdge].color,
                                0.12,
                              )}
                            >
                              {BIZ_EDGE_META[item.viaEdge].label}
                            </span>
                            <Badge variant="secondary">
                              {BIZ_NODE_META[item.kind].label}
                            </Badge>
                            {item.topic && (
                              <code className="rounded bg-slate-100 px-1 text-[10px]">
                                {item.topic}
                              </code>
                            )}
                          </div>
                          {(item.repository || item.path) && (
                            <div className="font-mono text-[10px] text-[#64748B] wrap-anywhere">
                              {[item.repository, item.path]
                                .filter(Boolean)
                                .join(" · ")}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {!!impactState.data.impactedSharedCapabilities.length && (
                  <div className="space-y-1">
                    <div className="font-semibold text-[#334155]">
                      受影响共享能力
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {impactState.data.impactedSharedCapabilities.map(
                        (cap) => (
                          <button
                            key={cap.nodeId}
                            type="button"
                            onClick={() =>
                              bizNodeMap.has(cap.nodeId)
                                ? focusNode(cap.nodeId)
                                : cap.kbId === kb.id && onOpenInWiki(cap.path)
                            }
                            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#CCFBF1] bg-[#F0FDFA] px-2 py-0.5 text-xs font-medium text-[#0F766E] hover:bg-[#CCFBF1]"
                          >
                            {cap.title} · {cap.hops}跳
                          </button>
                        ),
                      )}
                    </div>
                  </div>
                )}

                {!!impactState.data.impactedRepos.length && (
                  <div className="space-y-1">
                    <div className="font-semibold text-[#334155]">
                      涉及代码仓库
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {impactState.data.impactedRepos.map((repo) => (
                        <Badge
                          key={repo.nodeId}
                          variant="outline"
                          className="font-mono text-[11px]"
                        >
                          {repo.repository} · {repo.hops}跳
                        </Badge>
                      ))}
                    </div>
                  </div>
                )}

                {!!impactState.data.traversalPaths.length && (
                  <details>
                    <summary className="cursor-pointer font-medium text-[#1E3A5F]">
                      跳数追溯路径（{impactState.data.traversalPaths.length}{" "}
                      条）
                    </summary>
                    <div className="mt-1.5 space-y-1.5 rounded-lg border border-[#EAECEF] bg-[#F8FAFC] p-2 font-mono text-[11px] text-[#334155]">
                      {impactState.data.traversalPaths.map((tp, idx) => (
                        <div key={idx} className="wrap-anywhere">
                          <span className="mr-1 text-[#64748B]">
                            [{tp.hops}跳]
                          </span>
                          {tp.steps.map((st, si) => (
                            <span key={si}>
                              {si === 0 && (
                                <span>
                                  {bizNodeMap.get(st.from)?.label ?? st.from}
                                </span>
                              )}
                              <span className="mx-1 text-[#1B5FD6]">
                                —[{BIZ_EDGE_META[st.edgeType].label}
                                {st.chainId ? `#${st.chainId}` : ""}]→
                              </span>
                              <span>
                                {bizNodeMap.get(st.to)?.label ?? st.to}
                              </span>
                            </span>
                          ))}
                        </div>
                      ))}
                    </div>
                  </details>
                )}

                {!impactState.data.impactedDomains.length &&
                  !impactState.data.impactedScenarios.length &&
                  !impactState.data.impactedConsumers.length &&
                  !impactState.data.impactedRepos.length && (
                    <p className="text-muted-foreground">
                      在当前方向（{DIRECTION_LABEL[impactCfg.direction]}）和{" "}
                      {impactCfg.maxDepth} 跳内没有更多受影响节点。
                    </p>
                  )}
              </div>
            ) : null}
          </section>

          {(
            [
              [
                "out",
                bizOutMap.get(selectedBiz.id) ?? [],
                true,
                `直接出边（${(bizOutMap.get(selectedBiz.id) ?? []).length}）`,
              ],
              [
                "in",
                bizInMap.get(selectedBiz.id) ?? [],
                false,
                `直接入边（${(bizInMap.get(selectedBiz.id) ?? []).length}）`,
              ],
            ] as Array<[string, BusinessGraphEdge[], boolean, string]>
          )
            .filter((g) => g[1].length > 0)
            .map(([key, edges, isOut, label]) => (
              <section
                key={key}
                className="flex flex-col gap-1 border-t border-[#EAECEF] pt-4"
              >
                <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[#0F0F10]">
                  {isOut ? (
                    <ArrowUpRight
                      size={13}
                      className="text-[#3782FF]"
                      aria-hidden
                    />
                  ) : (
                    <ArrowDownLeft
                      size={13}
                      className="text-[#00C352]"
                      aria-hidden
                    />
                  )}
                  <span>{label}</span>
                </div>
                <div className="flex flex-col divide-y divide-[#F1F2F4]">
                  {edges.map((edge) => {
                    const peerId = isOut ? edge.to : edge.from;
                    const peer = bizNodeMap.get(peerId);
                    const em = BIZ_EDGE_META[edge.type];
                    return (
                      <Button
                        key={edge.id}
                        variant="ghost"
                        className="h-auto w-full justify-between gap-2 rounded-none px-1.5 py-2 text-left text-[12.5px] font-medium text-[#0F0F10] hover:bg-[#FAFAFB] hover:text-[#1B5FD6]"
                        onClick={() => peer && focusNode(peer.id)}
                      >
                        <span className="truncate">
                          {peer?.label ?? peerId}
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5">
                          <span
                            className="rounded px-1.5 py-0.5 text-[11px] font-medium"
                            style={tint(em.color, 0.12)}
                          >
                            {em.label}
                          </span>
                          {edge.chainId && (
                            <span className="font-mono text-[11px] text-[#64748B]">
                              #{edge.chainId}
                            </span>
                          )}
                        </span>
                      </Button>
                    );
                  })}
                </div>
              </section>
            ))}
        </div>
      </ScrollArea>
    </div>
  );

  const hubView =
    mode === "wiki" ? (
      graph && hasWikiNodes ? (
        <div className={S.col}>
          <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[#EAECEF] bg-[#FAFAFB] px-4">
            <span className="text-[12px] font-semibold text-[#4B5563]">
              {isFiltering ? "匹配的节点" : "关联排行"}
            </span>
            <span className="font-mono text-xs tabular-nums text-[#6B7280]">
              {matchedWiki.length} 个节点
            </span>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="关闭节点列表"
              onClick={() => patch({ mobileOpen: false, hubOpen: false })}
            >
              <X size={14} />
            </Button>
          </div>
          {!isFiltering && orphanNodes.length > 0 && (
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
                      className="shrink-0 cursor-pointer text-xs font-medium text-[#9A4A00] hover:underline"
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
                        className="h-5 rounded bg-white/85 px-1.5 text-xs text-[#9A4A00] hover:bg-white"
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
              {!matchedWiki.length && (
                <PageState title="没有匹配的节点">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      filter({ type: ALL_TYPES, search: "", rel: "all" })
                    }
                  >
                    重置筛选条件
                  </Button>
                </PageState>
              )}
              {hubNodes
                .filter((n) => visibleIds.has(n.id))
                .map((n) => (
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
      ) : null
    ) : bizGraph && hasBizNodes ? (
      <div className={S.col}>
        <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[#EAECEF] bg-[#FAFAFB] px-4">
          <span className="text-[12px] font-semibold text-[#4B5563]">
            业务实体列表
          </span>
          <span className="font-mono text-xs tabular-nums text-[#6B7280]">
            {matchedBiz.length} 个节点
          </span>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="关闭业务节点列表"
            onClick={() => patch({ mobileOpen: false, hubOpen: false })}
          >
            <X size={14} />
          </Button>
        </div>
        <div className="flex flex-wrap gap-1 border-b border-[#EAECEF] px-4 py-2 text-[11px] text-[#64748B]">
          <Badge variant="outline">
            {bizGraph.scope.mode === "workspace"
              ? `工作区跨库 (${bizGraph.scope.kbIds.length} 个库)`
              : "当前知识库"}
          </Badge>
          {BUSINESS_NODE_KINDS.filter(
            (k) => (bizGraph.countsByKind[k] ?? 0) > 0,
          ).map((k) => (
            <span
              key={k}
              className="rounded px-1.5 py-0.5 font-medium"
              style={tint(BIZ_NODE_META[k].color, 0.1)}
            >
              {BIZ_NODE_META[k].label} {bizGraph.countsByKind[k]}
            </span>
          ))}
        </div>
        <ScrollArea className="min-h-0 flex-1">
          <div className="divide-y divide-[#EAECEF]">
            {!matchedBiz.length && (
              <PageState title="没有匹配的业务节点">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    patch({ search: "" });
                    setBizOpts((s) => ({
                      ...s,
                      nodeKind: ALL_TYPES,
                      edgeTypes: [],
                      rootId: null,
                    }));
                  }}
                >
                  重置筛选条件
                </Button>
              </PageState>
            )}
            {bizHubNodes
              .filter((n) => visibleIds.has(n.id))
              .map((n) => {
                const deg =
                  (bizOutMap.get(n.id)?.length ?? 0) +
                  (bizInMap.get(n.id)?.length ?? 0);
                return (
                  <Button
                    key={n.id}
                    variant="ghost"
                    className="flex h-auto w-full items-center justify-between gap-2 rounded-none px-4 py-2.5 text-left hover:bg-[#FAFAFB]"
                    onClick={() => focusNode(n.id)}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className="size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: BIZ_NODE_META[n.kind].color }}
                        aria-hidden
                      />
                      <span className="truncate text-[13px] font-medium text-[#0F0F10]">
                        {n.label}
                      </span>
                    </div>
                    <span className="flex shrink-0 items-center gap-1.5">
                      {n.kbId && n.kbId !== kb.id && (
                        <Badge
                          variant="outline"
                          className="max-w-[120px] truncate text-[10px]"
                        >
                          {n.kbName ? `跨库: ${n.kbName}` : "跨库"}
                        </Badge>
                      )}
                      <span className="whitespace-nowrap font-mono text-[12px] tabular-nums text-[#6B7280]">
                        {deg} 边
                      </span>
                    </span>
                  </Button>
                );
              })}
          </div>
        </ScrollArea>
      </div>
    ) : null;

  const selectedActive = mode === "wiki" ? selectedWiki : selectedBiz;
  const rightPanel =
    (mode === "wiki" ? selectedWikiView : selectedBizView) ?? hubView;

  const ctrlItems =
    (mode === "wiki" ? graph : bizGraph) && hasNodes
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
            Shuffle,
            "重新计算力导向布局",
            "重新布局",
            () => {
              if (mode === "wiki" && graph)
                initWikiSim(simRef.current, graph, canvasRef.current);
              else if (mode === "business" && bizGraph)
                initBusinessSim(
                  simRef.current,
                  bizGraph,
                  kb.id,
                  canvasRef.current,
                );
              draw();
            },
          ],
        ] as const)
      : [];

  const typeBar =
    mode === "wiki"
      ? graph &&
        graph.types.length > 0 &&
        (!isDesktop ? (
          <div className="absolute top-3.5 left-4 z-5 max-w-[calc(100%-2rem)]">
            <Sel.Select<string>
              value={ui.type}
              items={[
                { value: ALL_TYPES, label: `全部类型 (${graph.nodes.length})` },
                ...graph.types.map((t) => ({
                  value: t,
                  label: md.localizeOkfType(t),
                })),
              ]}
              onValueChange={(value) => {
                if (value) filter({ type: value });
              }}
            >
              <Sel.SelectTrigger
                aria-label="按文档类型筛选图谱"
                tone={dark ? "sidebar" : "default"}
                className="h-9 w-auto max-w-full shadow-sm"
              >
                <Sel.SelectValue />
              </Sel.SelectTrigger>
              <Sel.SelectContent>
                <Sel.SelectItem value={ALL_TYPES}>
                  全部类型 ({graph.nodes.length})
                </Sel.SelectItem>
                {graph.types.map((t) => (
                  <Sel.SelectItem key={t} value={t}>
                    <span
                      className="mr-2 inline-block size-2 rounded-sm"
                      style={{ backgroundColor: colorForType(t, graph.types) }}
                      aria-hidden
                    />
                    {md.localizeOkfType(t)}
                  </Sel.SelectItem>
                ))}
              </Sel.SelectContent>
            </Sel.Select>
          </div>
        ) : (
          <div
            role="group"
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
                "h-6 shrink-0 rounded-lg px-2 text-xs",
                ui.type === ALL_TYPES
                  ? dark
                    ? "bg-white/15 font-medium text-white"
                    : "bg-[#ECEFF4] font-medium text-[#0F0F10]"
                  : idlePill,
              )}
              aria-pressed={ui.type === ALL_TYPES}
              onClick={() => filter({ type: ALL_TYPES })}
            >
              全部 ({graph.nodes.length})
            </Button>
            {graph.types.map((t) => (
              <Button
                key={t}
                variant="ghost"
                size="xs"
                className={cn(
                  "h-6 shrink-0 gap-1.5 rounded-lg px-2 text-xs",
                  ui.type === t
                    ? "bg-[#E6F0FF] font-medium text-[#1B5FD6] hover:bg-[#E6F0FF]"
                    : idlePill,
                )}
                aria-pressed={ui.type === t}
                onClick={() => filter({ type: ui.type === t ? ALL_TYPES : t })}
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
        ))
      : bizGraph &&
        hasBizNodes && (
          <div
            role="group"
            aria-label="按业务实体类型筛选图谱"
            className={cn(
              "absolute top-3.5 left-4 z-5 flex max-w-[calc(100%-2rem)] items-center gap-1 overflow-x-auto rounded-xl border p-1 backdrop-blur-sm",
              surf,
            )}
          >
            <Button
              variant="ghost"
              size="xs"
              className={cn(
                "h-6 shrink-0 rounded-lg px-2 text-xs",
                bizOpts.nodeKind === ALL_TYPES
                  ? dark
                    ? "bg-white/15 font-medium text-white"
                    : "bg-[#ECEFF4] font-medium text-[#0F0F10]"
                  : idlePill,
              )}
              aria-pressed={bizOpts.nodeKind === ALL_TYPES}
              onClick={() => {
                patch({ selectedId: null });
                setBizOpts((s) => ({ ...s, nodeKind: ALL_TYPES }));
              }}
            >
              全部 ({bizGraph.nodes.length})
            </Button>
            {BUSINESS_NODE_KINDS.filter(
              (k) => (bizGraph.countsByKind[k] ?? 0) > 0,
            ).map((k) => (
              <Button
                key={k}
                variant="ghost"
                size="xs"
                className={cn(
                  "h-6 shrink-0 gap-1.5 rounded-lg px-2 text-xs",
                  bizOpts.nodeKind === k
                    ? "bg-[#E6F0FF] font-medium text-[#1B5FD6] hover:bg-[#E6F0FF]"
                    : idlePill,
                )}
                aria-pressed={bizOpts.nodeKind === k}
                onClick={() => {
                  patch({ selectedId: null });
                  setBizOpts((s) => ({
                    ...s,
                    nodeKind: s.nodeKind === k ? ALL_TYPES : k,
                  }));
                }}
              >
                <span
                  className="size-2 rounded-[3px]"
                  style={{ backgroundColor: BIZ_NODE_META[k].color }}
                  aria-hidden
                />
                <span>
                  {BIZ_NODE_META[k].label} ({bizGraph.countsByKind[k]})
                </span>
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
        {hovered.deprecated && (
          <span
            className={cn(
              "shrink-0 rounded border border-dashed px-1 py-0.25 text-xs font-medium",
              dark
                ? "border-white/25 text-white/70"
                : "border-[#CBD5E1] text-[#64748B]",
            )}
          >
            {mode === "wiki" ? "已废弃" : "已归档"}
          </span>
        )}
      </div>
      {mode === "wiki" && hovered.deprecated && hovered.supersededBy && (
        <div
          className={cn(
            "mt-0.5 truncate text-xs",
            dark ? "text-[#A5B4FC]" : "text-[#4F46E5]",
          )}
        >
          被 {nodeMap.get(hovered.supersededBy)?.title ?? hovered.supersededBy}{" "}
          替代
        </div>
      )}
      {mode === "business" && hovered.subtitle && (
        <div
          className={cn(
            "mt-0.5 truncate text-xs",
            dark ? "text-white/75" : "text-[#475569]",
          )}
        >
          {hovered.subtitle}
        </div>
      )}
      <div
        className={cn(
          "mt-0.5 flex justify-between gap-2.5 text-xs",
          dark ? "text-white/70" : "text-[#6B7280]",
        )}
      >
        <span>
          {mode === "wiki"
            ? md.localizeOkfType(hovered.type)
            : (BIZ_NODE_META[hovered.type as BusinessNodeKind]?.label ??
              hovered.type)}
        </span>
        <span className="font-mono tabular-nums">
          出 {hovered.outCount} · 入 {hovered.inCount}
        </span>
      </div>
    </div>
  );

  const controlsBar = hasNodes && (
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
          "px-2 font-mono text-xs tabular-nums",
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
      ) : failure ? (
        <PageState
          className="h-full bg-white"
          title={mode === "wiki" ? "未能加载知识图谱" : "未能加载业务知识图谱"}
          description={failure}
          retry={reloadCurrent}
        />
      ) : !hasNodes ? (
        <PageState
          className="h-full bg-white"
          icon={mode === "wiki" ? <Network size={20} /> : <Layers size={20} />}
          title={
            mode === "wiki"
              ? "还没有可展示的文档"
              : "还没有可展示的业务图谱节点"
          }
          description={
            mode === "wiki"
              ? "知识库有了 OKF 文档后，这里会显示文档之间的链接与语义关系。"
              : "创建业务域、业务场景或共享能力文档后，这里会呈现域、场景、事件、开关与仓库间的有向业务关系。"
          }
        >
          {mode === "business" &&
          (bizOpts.edgeTypes.length > 0 || bizOpts.rootId !== null) ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                setBizOpts((s) => ({
                  ...s,
                  edgeTypes: [],
                  nodeKind: ALL_TYPES,
                  rootId: null,
                }))
              }
            >
              重置图谱筛选
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              onClick={() => onOpenInWiki("")}
            >
              <BookOpen size={13} aria-hidden />
              前往知识文档
            </Button>
          )}
        </PageState>
      ) : (
        <>
          <canvas
            ref={canvasRef}
            aria-label={`${kb.name} ${mode === "wiki" ? "文档链接图谱" : "业务知识图谱"}画布，包含 ${totalCount} 个节点和 ${edgeCount} 条关系`}
            className="block size-full cursor-grab touch-none active:cursor-grabbing"
            {...canvasEvents}
          />
          {typeBar}
          {isFiltering && matchedCount === 0 && (
            <div className="pointer-events-none absolute inset-0 z-5 flex items-center justify-center p-6">
              <div className="pointer-events-auto flex flex-col items-center gap-2.5 rounded-xl border border-[#EAECEF] bg-white/95 px-5 py-4 text-center shadow-[0_12px_28px_-4px_rgba(15,15,16,0.12)]">
                <div className="text-[13.5px] font-semibold text-[#0F0F10]">
                  没有匹配的图谱节点
                </div>
                <p className="m-0 text-[12px] text-[#6B7280]">
                  当前筛选条件下命中 0 / {totalCount} 个节点
                </p>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    patch({ search: "", type: ALL_TYPES, rel: "all" });
                    if (mode === "business")
                      setBizOpts((s) => ({
                        ...s,
                        nodeKind: ALL_TYPES,
                        edgeTypes: [],
                        rootId: null,
                      }));
                  }}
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
    isDesktop && Boolean(selectedActive || (ui.hubOpen && hasNodes));
  const rightActive = isDesktop
    ? Boolean(selectedActive || ui.hubOpen)
    : ui.mobileOpen;
  const countText = hasNodes
    ? `${totalCount} 节点 · ${edgeCount} 关系`
    : undefined;
  const toggleRight = () =>
    isDesktop
      ? selectedActive
        ? patch({ selectedId: null, hubOpen: false })
        : patch({ hubOpen: !ui.hubOpen })
      : patch({ mobileOpen: !ui.mobileOpen });

  const headerActions = (
    <>
      <TipBtn
        tip="刷新图谱"
        variant="outline"
        size="icon-sm"
        aria-disabled={loading}
        className={loading ? "opacity-50" : undefined}
        onClick={() => {
          if (!loading) reloadCurrent();
        }}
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
          tip={
            selectedActive
              ? "收起节点详情"
              : mode === "business"
                ? "业务节点列表"
                : isFiltering
                  ? "节点列表"
                  : "关联排行"
          }
          variant={rightActive ? "secondary" : "outline"}
          size="xs"
          onClick={toggleRight}
          aria-pressed={rightActive}
          aria-label={
            selectedActive
              ? "切换节点详情"
              : mode === "business"
                ? "切换业务节点列表"
                : isFiltering
                  ? "切换节点列表"
                  : "切换关联排行"
          }
        >
          {rightActive ? (
            <PanelRightClose size={13} aria-hidden />
          ) : (
            <PanelRightOpen size={13} aria-hidden />
          )}
          <span>
            {selectedActive
              ? mode === "business"
                ? "节点与影响"
                : "节点详情"
              : mode === "business"
                ? "实体列表"
                : isFiltering
                  ? "节点列表"
                  : "关联排行"}
          </span>
        </TipBtn>
      )}
    </>
  );

  return (
    <PageShell>
      <PageHeader
        icon={mode === "wiki" ? <Network size={16} /> : <Layers size={16} />}
        title={mode === "wiki" ? "知识图谱" : "业务知识图谱"}
        count={
          isFiltering && hasNodes
            ? `${matchedCount} / ${totalCount} 节点`
            : countText
        }
        meta={
          mode === "business" && bizOpts.includeWorkspace
            ? `${kb.name} · 工作区跨库`
            : kb.name
        }
        actions={headerActions}
      />
      <PageToolbar>
        <div
          role="tablist"
          aria-label="图谱模式切换"
          className="inline-flex shrink-0 items-center rounded-lg border border-[#EAECEF] bg-[#F3F4F6] p-0.5"
        >
          {(
            [
              ["wiki", "文档链接图谱"],
              ["business", "业务知识图谱"],
            ] as const
          ).map(([val, labelText]) => (
            <button
              key={val}
              type="button"
              role="tab"
              aria-selected={mode === val}
              onClick={() => switchMode(val)}
              className={mode === val ? S.relAct : S.relIdle}
            >
              {labelText}
            </button>
          ))}
        </div>

        {mode === "wiki" ? (
          hasWikiNodes && (
            <>
              {relCounts.typedTotal > 0 && (
                <div
                  role="group"
                  aria-label="按语义关系筛选"
                  className="inline-flex max-w-full items-center overflow-x-auto whitespace-nowrap rounded-lg border border-[#EAECEF] bg-[#F8FAFC] p-0.5"
                >
                  {REL_FILTERS.map(([val, label, dot]) => {
                    const cnt = val === "all" ? 0 : relCounts[val];
                    return (
                      <button
                        key={val}
                        type="button"
                        aria-pressed={ui.rel === val}
                        onClick={() => filter({ rel: val })}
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
                          <span className="font-mono text-xs tabular-nums text-[#6B7280]">
                            {cnt}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
              <InputGroup className="h-8 w-[240px] bg-white max-[640px]:w-full">
                <Search
                  size={13}
                  className="shrink-0 text-[#6B7280]"
                  aria-hidden
                />
                <Input
                  aria-label="筛选图谱节点"
                  className="h-7 text-[12.5px]"
                  value={ui.search}
                  onValueChange={(search) => filter({ search })}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === "Escape") filter({ search: "" });
                    if (e.key === "Enter" && matchedWiki.length > 0) {
                      e.preventDefault();
                      focusNode(matchedWiki[0].id);
                    }
                  }}
                  placeholder="筛选节点或标签，回车定位"
                />
                <InputClear aria-label="清空节点筛选">
                  <X size={11} aria-hidden />
                </InputClear>
              </InputGroup>
            </>
          )
        ) : (
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#EAECEF] bg-white px-2.5 py-1 text-xs font-medium text-[#334155]">
              <Checkbox
                aria-label="工作区跨库图谱"
                checked={bizOpts.includeWorkspace}
                onCheckedChange={(checked) => {
                  patch({ selectedId: null });
                  setBizOpts((s) => ({
                    ...s,
                    includeWorkspace: !!checked,
                  }));
                }}
              />
              <span>跨库工作区</span>
            </label>
            <Sel.Select<string>
              value={String(bizOpts.depth)}
              items={[
                { value: "1", label: "展开深度: 1 跳" },
                { value: "2", label: "展开深度: 2 跳" },
                { value: "3", label: "展开深度: 3 跳" },
              ]}
              onValueChange={(v) => {
                if (v)
                  setBizOpts((s) => ({
                    ...s,
                    depth: Number(v) as 1 | 2 | 3,
                  }));
              }}
            >
              <Sel.SelectTrigger
                aria-label="选择业务图谱跳数深度"
                className="h-8 w-[132px] bg-white text-xs"
              >
                <Sel.SelectValue />
              </Sel.SelectTrigger>
              <Sel.SelectContent>
                <Sel.SelectItem value="1">展开深度: 1 跳</Sel.SelectItem>
                <Sel.SelectItem value="2">展开深度: 2 跳</Sel.SelectItem>
                <Sel.SelectItem value="3">展开深度: 3 跳</Sel.SelectItem>
              </Sel.SelectContent>
            </Sel.Select>
            {bizOpts.rootId && (
              <Button
                size="xs"
                variant="secondary"
                onClick={() => setBizOpts((s) => ({ ...s, rootId: null }))}
              >
                <X size={12} />
                退出中心视图
              </Button>
            )}
            <div
              role="group"
              aria-label="按业务边类型筛选"
              className="inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-lg border border-[#EAECEF] bg-[#F8FAFC] p-0.5"
            >
              <button
                type="button"
                aria-pressed={bizOpts.edgeTypes.length === 0}
                onClick={() => setBizOpts((s) => ({ ...s, edgeTypes: [] }))}
                className={
                  bizOpts.edgeTypes.length === 0 ? S.relAct : S.relIdle
                }
              >
                全部边
              </button>
              {BUSINESS_EDGE_TYPES.map((et) => {
                const active = bizOpts.edgeTypes.includes(et);
                const meta = BIZ_EDGE_META[et];
                const cnt = bizGraph?.countsByEdgeType[et] ?? 0;
                return (
                  <button
                    key={et}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleBizEdge(et)}
                    className={active ? S.relAct : S.relIdle}
                  >
                    <span
                      className="size-1.5 rounded-full"
                      style={{ backgroundColor: meta.color }}
                      aria-hidden
                    />
                    <span>{meta.label}</span>
                    {cnt > 0 && (
                      <span className="font-mono text-[11px] tabular-nums text-[#6B7280]">
                        {cnt}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <InputGroup className="ml-auto h-8 w-[220px] bg-white max-[640px]:ml-0 max-[640px]:w-full">
              <Search
                size={13}
                className="shrink-0 text-[#6B7280]"
                aria-hidden
              />
              <Input
                aria-label="筛选业务图谱节点"
                className="h-7 text-[12.5px]"
                value={ui.search}
                onValueChange={(search) => filter({ search })}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "Escape") filter({ search: "" });
                  if (e.key === "Enter" && matchedBiz.length > 0) {
                    e.preventDefault();
                    focusNode(matchedBiz[0].id);
                  }
                }}
                placeholder="筛选实体、仓库或负责人"
              />
              <InputClear aria-label="清空业务节点筛选">
                <X size={11} aria-hidden />
              </InputClear>
            </InputGroup>
          </div>
        )}
      </PageToolbar>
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
                  defaultSize={selectedActive ? "410px" : "320px"}
                  minSize="280px"
                  maxSize="540px"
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
              ...(!open && selectedActive ? { selectedId: null } : {}),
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
                {selectedWiki
                  ? selectedWiki.title
                  : selectedBiz
                    ? selectedBiz.label
                    : mode === "business"
                      ? "业务实体列表"
                      : "关联排行"}
              </Sh.SheetTitle>
              <Sh.SheetDescription>查看节点详情与影响分析</Sh.SheetDescription>
            </Sh.SheetHeader>
            {rightPanel}
          </Sh.SheetContent>
        </Sh.Sheet>
      )}
    </PageShell>
  );
}
