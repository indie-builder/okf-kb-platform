import {
  AlertCircle,
  ArrowDownLeft,
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  Copy,
  Crosshair,
  GitFork,
  Layers,
  List,
  Maximize2,
  Moon,
  Network,
  PanelRightClose,
  PanelRightOpen,
  RefreshCw,
  Route,
  Search,
  Shuffle,
  SlidersHorizontal,
  Sun,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { ComponentProps } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiClientError, getApiConnectionScope } from "@/api";
import {
  isTerminalAccessError,
  kbBusinessGraphQuery,
  kbImpactQuery,
  kbWikiGraphQuery,
  purgeKbCache,
  purgeQueryData,
  purgeQueryFamily,
  qk,
  recoverKbCache,
} from "@/lib/queries";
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
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import * as R from "@/components/ui/resizable";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/ui/segmented-control";
import * as Sel from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@/components/ui/tabs";
import * as Tip from "@/components/ui/tooltip";
import { cn, middleTruncate } from "@/lib/utils";
import {
  BUSINESS_EDGE_TYPES,
  BUSINESS_NODE_KINDS,
  IMPACT_TARGET_KINDS,
} from "@okf-kb/shared";
import type {
  ApiConfig,
  BusinessEdgeType,
  BusinessGraphEdge,
  BusinessGraphNode,
  BusinessGraphResponse,
  BusinessNodeKind,
  GraphDirection,
  ImpactedConsumer,
  ImpactTargetKind,
  KnowledgeBase,
  WikiGraph,
  WikiNode,
} from "@/types";
import * as md from "@/utils/markdown";

interface GraphRouteExtras {
  root?: string;
  depth?: number;
  target?: string;
  targetKind?: string;
  direction?: "reverse" | "forward" | "both";
  impactDepth?: number;
}

interface GraphViewProps {
  config: ApiConfig;
  kb: KnowledgeBase;
  kbAccessDenied?: boolean;
  onKbAccessDenied?: () => void;
  onRetryKbAccess?: () => void;
  initialMode?: "links" | "business";
  initialScope?: "kb" | "workspace";
  initialRoot?: string;
  initialDepth?: number;
  initialTarget?: string;
  initialTargetKind?: string;
  initialDirection?: "reverse" | "forward" | "both";
  initialImpactDepth?: number;
  onSyncGraphRoute?: (
    mode: "links" | "business",
    scope: "kb" | "workspace",
    extras?: GraphRouteExtras,
  ) => void;
  onOpenInWiki?: (pagePath: string, section?: string) => void;
  onOpenWikiPage?: (pagePath: string, section?: string) => void;
  onOpenScenarioPage?: (pagePath: string) => void;
  onOpenExternalWikiPage?: (
    kbId: string,
    pagePath: string,
    section?: string,
  ) => void;
  onOpenExternalScenario?: (kbId: string, pagePath?: string) => void;
  onNotify?: (message: string, tone?: "info" | "success" | "error") => void;
}

type GraphMode = "wiki" | "business";
type BizPanelMode = "impact" | "list" | null;
type EpistemicRelation =
  | "supersedes"
  | "contradicts"
  | "corroborates"
  | "extends"
  | "complements"
  | "links_to";
type RelationFilter = "all" | "supersedes" | "contradicts" | "reinforce";

type ActiveImpactQuery = {
  target: string;
  targetKind: ImpactTargetKind;
  direction: GraphDirection;
  maxDepth: 1 | 2 | 3 | 4;
};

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
  supersedes: { label: "替代", color: "#256FE8", group: "supersedes" },
  contradicts: { label: "冲突", color: "#C0221A", group: "contradicts" },
  corroborates: { label: "印证", color: "#00C352", group: "reinforce" },
  extends: { label: "扩展", color: "#00C352", group: "reinforce" },
  complements: { label: "补充", color: "#00C352", group: "reinforce" },
};
const REL_FILTERS: ReadonlyArray<[RelationFilter, string, string?]> = [
  ["all", "全部"],
  ["supersedes", "替代", "#256FE8"],
  ["contradicts", "冲突", "#C0221A"],
  ["reinforce", "增强", "#00C352"],
];
const BIZ_NODE_META: Record<
  BusinessNodeKind,
  { label: string; color: string }
> = {
  domain: { label: "业务域", color: "#1A56C4" },
  scenario: { label: "业务场景", color: "#256FE8" },
  shared_capability: { label: "共享能力", color: "#00C352" },
  page: { label: "知识文档", color: "#475569" },
  symbol: { label: "代码标识", color: "#64748B" },
  event: { label: "消息事件", color: "#D97706" },
  config_flag: { label: "配置/开关", color: "#C0221A" },
  repo: { label: "代码仓库", color: "#0F766E" },
};
const BIZ_EDGE_META: Record<
  BusinessEdgeType,
  { label: string; color: string; dashed?: boolean }
> = {
  owns_scenario: { label: "归属场景", color: "#1A56C4" },
  calls: { label: "调用", color: "#475569" },
  publishes: { label: "发布事件", color: "#00C352" },
  consumes: { label: "消费事件", color: "#D97706" },
  depends_on_scenario: {
    label: "依赖场景",
    color: "#256FE8",
    dashed: true,
  },
  uses_shared_capability: { label: "使用共享能力", color: "#00C352" },
  gated_by: { label: "开关管控", color: "#C0221A", dashed: true },
};
const IMPACT_DIRECTIONS: ReadonlyArray<GraphDirection> = [
  "reverse",
  "forward",
  "both",
];
const DIRECTION_LABEL: Record<GraphDirection, string> = {
  reverse: "反向影响",
  forward: "正向影响",
  both: "双向",
};
const TARGET_KIND_LABEL: Record<ImpactTargetKind, string> = {
  auto: "自动识别",
  file: "代码文件",
  symbol: "代码符号",
  event: "消息事件",
  config_flag: "配置/开关",
  scenario: "业务场景",
  shared_capability: "共享能力",
};
const IMPACT_TARGET_KIND_SET = new Set<string>(IMPACT_TARGET_KINDS);
const TARGET_KIND_ITEMS = IMPACT_TARGET_KINDS.map((kind) => ({
  value: kind,
  label: TARGET_KIND_LABEL[kind],
}));
const IMPACT_DEPTH_ITEMS = [
  { value: "1", label: "1 跳" },
  { value: "2", label: "2 跳" },
  { value: "3", label: "3 跳" },
  { value: "4", label: "4 跳" },
];
const BIZ_STATE_LABEL: Record<string, string> = {
  ready: "已就绪",
  review: "待复核",
  draft: "草稿",
  deprecated: "已废弃",
  historical: "已归档",
};
const DOC_BACKED_BIZ_KINDS = new Set<BusinessNodeKind>([
  "domain",
  "shared_capability",
  "page",
]);
const canOpenBizNode = (node: BusinessGraphNode) =>
  node.kind === "scenario"
    ? Boolean(node.path || node.kbId)
    : Boolean(
        node.path &&
        (DOC_BACKED_BIZ_KINDS.has(node.kind) || /\.md$/i.test(node.path)),
      );
const canOpenConsumer = (item: ImpactedConsumer) =>
  item.kind === "scenario"
    ? Boolean(item.path)
    : Boolean(
        item.path &&
        (DOC_BACKED_BIZ_KINDS.has(item.kind) || /\.md$/i.test(item.path)),
      );
const PALETTE = [
  "#1A56C4",
  "#256FE8",
  "#00C352",
  "#475569",
  "#D97706",
  "#C0221A",
  "#0F766E",
  "#64748B",
] as const;
const TYPE_COLORS: Record<string, string> = {
  "orientation-guide": "#1A56C4",
  overview: "#1A56C4",
  section: "#00C352",
  concept: "#256FE8",
  reference: "#D97706",
  guide: "#00C352",
  architecture: "#475569",
  runbook: "#C0221A",
  tutorial: "#B45309",
  api: "#0F766E",
};
const AA = [
  [0.88, 0.14, 0.62, 0.44],
  [0.92, 0.14, 0.72, 0.56],
] as const;
const S = {
  col: "flex h-full min-h-0 flex-col bg-surface-subtle/50",
  surfD:
    "border-white/12 bg-[#111318]/85 text-[#F3F5F8] backdrop-blur-md shadow-[0_0_0_1px_rgba(255,255,255,0.06),0_12px_32px_-8px_rgba(0,0,0,0.52)]",
  surfL:
    "apple-glass border-border-subtle text-foreground shadow-[var(--shadow-popover)]",
  cBtnD:
    "size-7 rounded-[7px] text-[#F3F5F8]/80 transition-[background-color,color,transform,scale] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.97] motion-reduce:active:scale-100 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-white/12 [@media(hover:hover)_and_(pointer:fine)]:hover:text-[#F3F5F8]",
  cBtnL:
    "size-7 rounded-[7px] text-text-secondary transition-[background-color,color,transform,scale] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.97] motion-reduce:active:scale-100 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
};

const clamp = (v: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, v));
const normalizeBizDepth = (v?: number): 1 | 2 | 3 => {
  if (v === 1 || v === 2 || v === 3) return v;
  if (typeof v === "number" && Number.isFinite(v))
    return clamp(Math.round(v), 1, 3) as 1 | 2 | 3;
  return 2;
};
const normalizeImpactDepth = (v?: number): 1 | 2 | 3 | 4 => {
  if (v === 1 || v === 2 || v === 3 || v === 4) return v;
  if (typeof v === "number" && Number.isFinite(v))
    return clamp(Math.round(v), 1, 4) as 1 | 2 | 3 | 4;
  return 3;
};
const normalizeTargetKind = (v?: string): ImpactTargetKind =>
  v && IMPACT_TARGET_KIND_SET.has(v) ? (v as ImpactTargetKind) : "auto";
const normalizeDirection = (v?: string): GraphDirection =>
  v === "forward" || v === "both" || v === "reverse" ? v : "reverse";
const isAccessDeniedError = (err: unknown) =>
  err instanceof ApiClientError && (err.status === 401 || err.status === 403);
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
  const ink = (c: string) => (dark && c === "#1A56C4" ? "#7DB2FF" : c);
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
  ctx.fillStyle = dk("#FAFAFB", "#0B0D12");
  ctx.fillRect(0, 0, w, h);

  const step = 32 * cam.zoom;
  if (step >= 14) {
    ctx.fillStyle = dk("rgba(15,39,92,0.08)", "rgba(255,255,255,0.08)");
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
    const acc = e.accentColor ? ink(e.accentColor) : null;

    ctx.beginPath();
    ctx.setLineDash(e.dashed ? [5, 4] : []);
    ctx.moveTo(e.source.x, e.source.y);
    ctx.lineTo(e.target.x, e.target.y);
    ctx.lineWidth = (hl ? (acc ? 1.8 : 1.5) : e.strong ? 1.15 : 0.9) * inv;
    ctx.strokeStyle = acc
      ? md.hexToRgba(acc, AA[dark ? 1 : 0][hl ? 0 : dim ? 1 : e.strong ? 2 : 3])
      : hl
        ? dk("rgba(17,19,24,0.56)", "rgba(255,255,255,0.78)")
        : dim
          ? dk("rgba(15,39,92,0.06)", "rgba(255,255,255,0.07)")
          : dk("rgba(15,39,92,0.14)", "rgba(255,255,255,0.22)");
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
          : md.hexToRgba(acc, 0.78)
        : dk("#111318", "#E5E7EB");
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
    const nc = ink(n.color);

    if (focus)
      dot(
        n.x,
        n.y,
        n.r + 7,
        md.hexToRgba(nc, n.deprecated ? 0.14 : dark ? 0.3 : 0.16),
      );
    else if (!dim && dark && !n.deprecated)
      dot(n.x, n.y, n.r + 3.5, md.hexToRgba(nc, 0.14));

    const fill = dim
      ? md.hexToRgba(nc, n.deprecated ? 0.14 : 0.2)
      : n.deprecated
        ? md.hexToRgba(nc, 0.45)
        : nc;
    const ring = focus
      ? dk("#111318", "#ffffff")
      : n.deprecated
        ? dk("rgba(15,39,92,0.3)", "rgba(255,255,255,0.24)")
        : dk("rgba(255,255,255,0.96)", "rgba(255,255,255,0.35)");
    dot(n.x, n.y, n.r, fill, ring, focus ? 2 : 1.4);

    if (n.deprecated) {
      ctx.save();
      ctx.setLineDash([3, 3]);
      dot(
        n.x,
        n.y,
        n.r + 3,
        undefined,
        dim
          ? dk("rgba(15,39,92,0.16)", "rgba(255,255,255,0.16)")
          : dk("rgba(15,39,92,0.42)", "rgba(203,213,225,0.55)"),
        1.15,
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
        ? dk("rgba(250,250,251,0.84)", "rgba(17,19,24,0.7)")
        : dk("rgba(255,255,255,0.94)", "rgba(17,19,24,0.86)");
      ctx.fill();
      ctx.lineWidth = inv;
      ctx.strokeStyle = focus
        ? nc
        : dk("rgba(15,39,92,0.09)", "rgba(255,255,255,0.14)");
      ctx.stroke();
      ctx.fillStyle = n.deprecated
        ? dk("#6E7480", "rgba(255,255,255,0.62)")
        : dk("#0B0D12", "#FFFFFF");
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
  const {
    config,
    kb,
    kbAccessDenied,
    onKbAccessDenied,
    onRetryKbAccess,
    initialMode,
    initialScope,
    initialRoot,
    initialDepth,
    initialTarget,
    initialTargetKind,
    initialDirection,
    initialImpactDepth,
    onSyncGraphRoute,
    onOpenInWiki,
    onOpenWikiPage,
    onOpenScenarioPage,
    onOpenExternalWikiPage,
    onOpenExternalScenario,
    onNotify,
  } = p;

  const openWikiPage = (pagePath: string, section?: string) => {
    const fn = onOpenWikiPage ?? onOpenInWiki;
    if (fn) fn(pagePath, section);
  };
  const openCurrentScenario = (pagePath: string) => {
    if (onOpenScenarioPage) onOpenScenarioPage(pagePath);
    else if (onOpenExternalScenario) onOpenExternalScenario(kb.id, pagePath);
    else openWikiPage(pagePath);
  };
  const openExternalWiki = (
    targetKbId: string,
    pagePath: string,
    section?: string,
  ) => {
    if (onOpenExternalWikiPage)
      onOpenExternalWikiPage(targetKbId, pagePath, section);
    else onNotify?.(`无法跳转至跨库文档 ${targetKbId}/${pagePath}`, "info");
  };
  const openExternalScenario = (targetKbId: string, pagePath?: string) => {
    if (onOpenExternalScenario) onOpenExternalScenario(targetKbId, pagePath);
    else if (pagePath && onOpenExternalWikiPage)
      onOpenExternalWikiPage(targetKbId, pagePath);
    else
      onNotify?.(
        `无法跳转至跨库场景 ${targetKbId}${pagePath ? `/${pagePath}` : ""}`,
        "info",
      );
  };
  const openBizTarget = (node: BusinessGraphNode) => {
    if (!canOpenBizNode(node)) return;
    const targetKbId = node.kbId;
    const isCrossKb = Boolean(targetKbId && targetKbId !== kb.id);
    if (isCrossKb && targetKbId) {
      if (node.kind === "scenario") openExternalScenario(targetKbId, node.path);
      else if (node.path) openExternalWiki(targetKbId, node.path);
      return;
    }
    if (node.kind === "scenario" && node.path) {
      openCurrentScenario(node.path);
      return;
    }
    if (node.path) openWikiPage(node.path);
  };

  const initialTrimmedTarget = initialTarget?.trim() ?? "";
  const queryClient = useQueryClient();
  const deniedScope = `${getApiConnectionScope(config)}\0${kb.id}`;
  const [localDeniedScope, setLocalDeniedScope] = useState<string | null>(null);
  const lastDeniedSigRef = useRef("");
  const shellKbDenied = Boolean(kbAccessDenied);
  const prevShellDeniedRef = useRef(shellKbDenied);
  const prevDeniedScopeRef = useRef(deniedScope);
  const accessDenied = shellKbDenied || localDeniedScope === deniedScope;
  const impactFamilyKey = useMemo(
    () =>
      [getApiConnectionScope(config), "kb", kb.id, "graph", "impact"] as const,
    [config, kb.id],
  );
  const [mode, setMode] = useState<GraphMode>(() =>
    initialMode === "business" || Boolean(initialTrimmedTarget)
      ? "business"
      : "wiki",
  );
  const [hovered, setHovered] = useState<SimNode | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [copiedRepoKey, setCopiedRepoKey] = useState<string | null>(null);
  const [bizPanel, setBizPanel] = useState<BizPanelMode>(() =>
    initialTrimmedTarget ? "impact" : null,
  );
  const [bizOpts, setBizOpts] = useState(() => ({
    includeWorkspace: initialScope === "workspace",
    depth: normalizeBizDepth(initialDepth),
    rootId: initialRoot?.trim() || null,
    edgeTypes: [] as BusinessEdgeType[],
    nodeKinds: [] as BusinessNodeKind[],
  }));
  const [impactDraft, setImpactDraft] = useState(() => ({
    target: initialTrimmedTarget,
    targetKind: normalizeTargetKind(initialTargetKind),
    direction: normalizeDirection(initialDirection),
    maxDepth: normalizeImpactDepth(initialImpactDepth),
  }));
  const [activeImpact, setActiveImpact] = useState<ActiveImpactQuery | null>(
    () =>
      initialTrimmedTarget
        ? {
            target: initialTrimmedTarget,
            targetKind: normalizeTargetKind(initialTargetKind),
            direction: normalizeDirection(initialDirection),
            maxDepth: normalizeImpactDepth(initialImpactDepth),
          }
        : null,
  );

  const [ui, setUi] = useState({
    search: "",
    type: ALL_TYPES,
    rel: "all" as RelationFilter,
    dark: false,
    selectedId: null as string | null,
    hubOpen: false,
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
  const needsFitRef = useRef(false);
  const copyTimerRef = useRef<number | null>(null);
  const modeRef = useRef<GraphMode>(mode);
  modeRef.current = mode;
  const activeImpactRef = useRef<ActiveImpactQuery | null>(activeImpact);
  activeImpactRef.current = activeImpact;
  const filterOpenRef = useRef(filterOpen);
  filterOpenRef.current = filterOpen;

  simRef.current.dark = ui.dark;
  simRef.current.selectedId = ui.selectedId;
  simRef.current.relFilter = mode === "wiki" ? ui.rel : "all";

  const copyRepoText = useCallback(
    (key: string, text: string) => {
      if (!text || !navigator?.clipboard?.writeText) return;
      void navigator.clipboard.writeText(text).then(
        () => {
          setCopiedRepoKey(key);
          if (copyTimerRef.current !== null)
            window.clearTimeout(copyTimerRef.current);
          copyTimerRef.current = window.setTimeout(() => {
            setCopiedRepoKey((cur) => (cur === key ? null : cur));
          }, 1800);
        },
        () => onNotify?.("复制失败，请允许浏览器访问剪贴板", "error"),
      );
    },
    [onNotify],
  );

  const syncRoute = useCallback(
    (overrides?: {
      mode?: GraphMode;
      includeWorkspace?: boolean;
      rootId?: string | null;
      depth?: 1 | 2 | 3;
      target?: string;
      targetKind?: ImpactTargetKind;
      direction?: GraphDirection;
      impactDepth?: 1 | 2 | 3 | 4;
    }) => {
      const nextMode = overrides?.mode ?? mode;
      const nextWorkspace =
        overrides?.includeWorkspace ?? bizOpts.includeWorkspace;
      const nextRoot =
        overrides && "rootId" in overrides ? overrides.rootId : bizOpts.rootId;
      const nextDepth = overrides?.depth ?? bizOpts.depth;
      const nextTarget =
        overrides && "target" in overrides
          ? overrides.target
          : (activeImpact?.target ?? "");
      const nextTargetKind =
        overrides?.targetKind ??
        activeImpact?.targetKind ??
        impactDraft.targetKind;
      const nextDirection =
        overrides?.direction ??
        activeImpact?.direction ??
        impactDraft.direction;
      const nextImpactDepth =
        overrides?.impactDepth ??
        activeImpact?.maxDepth ??
        impactDraft.maxDepth;

      const urlMode = nextMode === "business" ? "business" : "links";
      const urlScope = nextWorkspace ? "workspace" : "kb";
      if (nextMode !== "business") {
        onSyncGraphRoute?.(urlMode, urlScope, {});
        return;
      }
      const cleanTarget = nextTarget?.trim() || undefined;
      const extras: GraphRouteExtras = {
        ...(nextRoot ? { root: nextRoot } : {}),
        ...(nextDepth !== 2 ? { depth: nextDepth } : {}),
        ...(cleanTarget
          ? {
              target: cleanTarget,
              targetKind: nextTargetKind,
              direction: nextDirection,
              impactDepth: nextImpactDepth,
            }
          : nextImpactDepth !== 3
            ? { impactDepth: nextImpactDepth }
            : {}),
      };
      onSyncGraphRoute?.(urlMode, urlScope, extras);
    },
    [
      mode,
      bizOpts.includeWorkspace,
      bizOpts.rootId,
      bizOpts.depth,
      activeImpact,
      impactDraft.targetKind,
      impactDraft.direction,
      impactDraft.maxDepth,
      onSyncGraphRoute,
    ],
  );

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

  const bizQueryParams = useMemo(
    () => ({
      includeWorkspace: bizOpts.includeWorkspace,
      depth: bizOpts.depth,
      ...(bizOpts.rootId ? { rootId: bizOpts.rootId } : {}),
      ...(bizOpts.edgeTypes.length ? { edgeTypes: bizOpts.edgeTypes } : {}),
    }),
    [
      bizOpts.includeWorkspace,
      bizOpts.depth,
      bizOpts.rootId,
      bizOpts.edgeTypes,
    ],
  );

  const wikiGraphQuery = useQuery({
    ...kbWikiGraphQuery(config, kb.id),
    enabled: !accessDenied && mode === "wiki",
  });
  const bizGraphQuery = useQuery({
    ...kbBusinessGraphQuery(config, kb.id, bizQueryParams),
    enabled: !accessDenied && mode === "business",
  });
  const { refetch: refetchWikiGraph } = wikiGraphQuery;
  const { refetch: refetchBizGraph } = bizGraphQuery;

  const impactTarget = activeImpact?.target.trim() ?? "";
  const impactEnabled =
    !accessDenied && mode === "business" && Boolean(impactTarget);
  const impactParams = useMemo(
    () => ({
      target: impactTarget,
      targetKind: activeImpact?.targetKind ?? "auto",
      direction: activeImpact?.direction ?? "reverse",
      maxDepth: activeImpact?.maxDepth ?? 3,
      includeWorkspace: bizOpts.includeWorkspace,
    }),
    [
      impactTarget,
      activeImpact?.targetKind,
      activeImpact?.direction,
      activeImpact?.maxDepth,
      bizOpts.includeWorkspace,
    ],
  );
  const impactQuery = useQuery({
    ...kbImpactQuery(config, kb.id, impactParams),
    enabled: impactEnabled,
  });
  const { refetch: refetchImpact } = impactQuery;

  const wikiTerminal =
    wikiGraphQuery.isError && isTerminalAccessError(wikiGraphQuery.error);
  const bizTerminal =
    bizGraphQuery.isError && isTerminalAccessError(bizGraphQuery.error);
  const impactTerminal =
    impactEnabled &&
    impactQuery.isError &&
    isTerminalAccessError(impactQuery.error);
  const wikiDeniedNow =
    !accessDenied &&
    mode === "wiki" &&
    !wikiGraphQuery.isFetching &&
    wikiGraphQuery.isError &&
    isAccessDeniedError(wikiGraphQuery.error);
  const bizDeniedNow =
    !accessDenied &&
    mode === "business" &&
    !bizGraphQuery.isFetching &&
    bizGraphQuery.isError &&
    isAccessDeniedError(bizGraphQuery.error);
  const impactDeniedNow =
    impactEnabled &&
    !impactQuery.isFetching &&
    impactQuery.isError &&
    isAccessDeniedError(impactQuery.error);
  const kbDenied =
    accessDenied || wikiDeniedNow || bizDeniedNow || impactDeniedNow;

  const rawGraph =
    kbDenied || wikiTerminal ? null : (wikiGraphQuery.data ?? null);
  const graph = useMemo(() => {
    if (!rawGraph) return null;
    const nodes = rawGraph.nodes.filter(
      (n) =>
        n.type.toLowerCase() !== "section" &&
        !/(?:^|\/)index(?:\.md)?$/i.test(n.id),
    );
    const kept = new Set(nodes.map((n) => n.id));
    const keptTypes = new Set(nodes.map((n) => n.type));
    return {
      ...rawGraph,
      types: rawGraph.types.filter((t) => keptTypes.has(t)),
      nodes: nodes.map((n) => ({
        ...n,
        links: n.links.filter((id) => kept.has(id)),
        backlinks: n.backlinks.filter((id) => kept.has(id)),
      })),
      edges: rawGraph.edges.filter(
        (e) => kept.has(e.source) && kept.has(e.target),
      ),
    };
  }, [rawGraph]);
  const bizGraph =
    kbDenied || bizTerminal ? null : (bizGraphQuery.data ?? null);
  const activeGraphQuery = mode === "wiki" ? wikiGraphQuery : bizGraphQuery;
  const activeGraphData = mode === "wiki" ? graph : bizGraph;
  const activeGraphTerminal = mode === "wiki" ? wikiTerminal : bizTerminal;
  const graphBusy = !kbDenied && activeGraphQuery.isFetching;
  const loading =
    !kbDenied &&
    (activeGraphQuery.isPending || activeGraphQuery.isFetching) &&
    activeGraphData === null;
  const failure =
    !kbDenied &&
    !activeGraphQuery.isFetching &&
    activeGraphQuery.isError &&
    (activeGraphData === null || activeGraphTerminal)
      ? activeGraphQuery.error instanceof Error &&
        activeGraphQuery.error.message.trim()
        ? activeGraphQuery.error.message
        : mode === "wiki"
          ? "请检查连接后重试。"
          : "无法加载业务知识图谱。"
      : "";
  const graphRefreshWarning =
    !kbDenied &&
    !activeGraphQuery.isFetching &&
    activeGraphQuery.isError &&
    !activeGraphTerminal &&
    activeGraphData !== null
      ? activeGraphQuery.error instanceof Error &&
        activeGraphQuery.error.message.trim()
        ? activeGraphQuery.error.message
        : "图谱刷新失败，当前保留上次加载的数据。"
      : "";

  const impactData =
    impactEnabled && !kbDenied && !impactTerminal
      ? (impactQuery.data ?? null)
      : null;
  const impactLoading =
    !kbDenied && impactEnabled && impactQuery.isFetching && impactData === null;
  const impactRefreshing =
    !kbDenied && impactEnabled && impactQuery.isFetching && impactData !== null;
  const impactError =
    !kbDenied &&
    impactEnabled &&
    !impactQuery.isFetching &&
    impactQuery.isError &&
    (impactData === null || impactTerminal)
      ? impactQuery.error instanceof Error && impactQuery.error.message.trim()
        ? impactQuery.error.message
        : "影响分析失败"
      : "";
  const impactRefreshWarning =
    !kbDenied &&
    impactEnabled &&
    !impactQuery.isFetching &&
    impactQuery.isError &&
    !impactTerminal &&
    impactData !== null
      ? impactQuery.error instanceof Error && impactQuery.error.message.trim()
        ? impactQuery.error.message
        : "影响分析刷新失败，当前保留上次结果。"
      : "";

  useEffect(() => {
    if (prevDeniedScopeRef.current === deniedScope) return;
    prevDeniedScopeRef.current = deniedScope;
    lastDeniedSigRef.current = "";
    setLocalDeniedScope(null);
  }, [deniedScope]);

  useEffect(() => {
    const wasShellDenied = prevShellDeniedRef.current;
    prevShellDeniedRef.current = shellKbDenied;
    if (wasShellDenied && !shellKbDenied) {
      lastDeniedSigRef.current = "";
      setLocalDeniedScope(null);
      void queryClient.resetQueries({
        queryKey: qk.kbWikiGraph(config, kb.id),
        predicate: (q) => isAccessDeniedError(q.state.error),
      });
      void queryClient.resetQueries({
        queryKey: qk.kbBusinessGraph(config, kb.id),
        predicate: (q) => isAccessDeniedError(q.state.error),
      });
      void queryClient.resetQueries({
        queryKey: impactFamilyKey,
        predicate: (q) => isAccessDeniedError(q.state.error),
      });
    }
  }, [shellKbDenied, queryClient, config, kb.id, impactFamilyKey]);

  useEffect(() => {
    if (!shellKbDenied) return;
    simRef.current.nodes = [];
    simRef.current.edges = [];
    setHovered(null);
    patch({ selectedId: null });
  }, [shellKbDenied, patch]);

  const deniedParts: string[] = [];
  if (wikiDeniedNow) {
    deniedParts.push(
      `wiki:${wikiGraphQuery.errorUpdatedAt}:${wikiGraphQuery.errorUpdateCount}`,
    );
  }
  if (bizDeniedNow) {
    deniedParts.push(
      `biz:${bizGraphQuery.errorUpdatedAt}:${bizGraphQuery.errorUpdateCount}`,
    );
  }
  if (impactDeniedNow) {
    deniedParts.push(
      `impact:${impactQuery.errorUpdatedAt}:${impactQuery.errorUpdateCount}`,
    );
  }
  const deniedSig = deniedParts.join("|");

  useEffect(() => {
    if (!deniedSig || deniedSig === lastDeniedSigRef.current) return;
    lastDeniedSigRef.current = deniedSig;
    purgeQueryFamily(queryClient, qk.kbWikiGraph(config, kb.id));
    purgeQueryFamily(queryClient, qk.kbBusinessGraph(config, kb.id));
    purgeQueryFamily(queryClient, impactFamilyKey);
    purgeKbCache(queryClient, config, kb.id);
    simRef.current.nodes = [];
    simRef.current.edges = [];
    setHovered(null);
    patch({ selectedId: null });
    setLocalDeniedScope(deniedScope);
    onKbAccessDenied?.();
  }, [
    deniedSig,
    queryClient,
    config,
    kb.id,
    impactFamilyKey,
    deniedScope,
    patch,
    onKbAccessDenied,
  ]);

  useEffect(() => {
    if (!wikiTerminal || wikiDeniedNow) return;
    purgeQueryData(queryClient, qk.kbWikiGraph(config, kb.id));
    if (modeRef.current === "wiki") {
      simRef.current.nodes = [];
      simRef.current.edges = [];
      setHovered(null);
      patch({ selectedId: null });
    }
  }, [
    wikiTerminal,
    wikiDeniedNow,
    wikiGraphQuery.errorUpdatedAt,
    queryClient,
    config,
    kb.id,
    patch,
  ]);

  useEffect(() => {
    if (!bizTerminal || bizDeniedNow) return;
    purgeQueryData(
      queryClient,
      qk.kbBusinessGraph(config, kb.id, bizQueryParams),
    );
    if (modeRef.current === "business") {
      simRef.current.nodes = [];
      simRef.current.edges = [];
      setHovered(null);
      patch({ selectedId: null });
    }
  }, [
    bizTerminal,
    bizDeniedNow,
    bizGraphQuery.errorUpdatedAt,
    queryClient,
    config,
    kb.id,
    bizQueryParams,
    patch,
  ]);

  useEffect(() => {
    if (!impactTerminal || impactDeniedNow) return;
    purgeQueryData(queryClient, qk.kbImpact(config, kb.id, impactParams));
  }, [
    impactTerminal,
    impactDeniedNow,
    impactQuery.errorUpdatedAt,
    queryClient,
    config,
    kb.id,
    impactParams,
  ]);

  useEffect(() => {
    if (mode === "wiki" && graph) {
      setUi((s) =>
        s.selectedId && !graph.nodes.some((n) => n.id === s.selectedId)
          ? { ...s, selectedId: null }
          : s,
      );
    } else if (mode === "business" && bizGraph) {
      setUi((s) =>
        s.selectedId && !bizGraph.nodes.some((n) => n.id === s.selectedId)
          ? { ...s, selectedId: null }
          : s,
      );
    }
  }, [mode, graph, bizGraph]);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null)
        window.clearTimeout(copyTimerRef.current);
    },
    [kb.id],
  );

  const prevRouteRef = useRef({
    mode: initialMode,
    scope: initialScope,
    root: initialRoot,
    depth: initialDepth,
    target: initialTarget,
    targetKind: initialTargetKind,
    direction: initialDirection,
    impactDepth: initialImpactDepth,
  });

  useEffect(() => {
    const prev = prevRouteRef.current;
    const nextTrimmedTarget = initialTarget?.trim() ?? "";
    const modeChanged = prev.mode !== initialMode;
    const scopeChanged = prev.scope !== initialScope;
    const rootChanged = prev.root !== initialRoot;
    const depthChanged = prev.depth !== initialDepth;
    const impactDepthChanged = prev.impactDepth !== initialImpactDepth;
    const impactRouteChanged =
      prev.target !== initialTarget ||
      prev.targetKind !== initialTargetKind ||
      prev.direction !== initialDirection ||
      impactDepthChanged;

    prev.mode = initialMode;
    prev.scope = initialScope;
    prev.root = initialRoot;
    prev.depth = initialDepth;
    prev.target = initialTarget;
    prev.targetKind = initialTargetKind;
    prev.direction = initialDirection;
    prev.impactDepth = initialImpactDepth;

    if (modeChanged || (impactRouteChanged && nextTrimmedTarget)) {
      const nextMode: GraphMode =
        initialMode === "business" || Boolean(nextTrimmedTarget)
          ? "business"
          : "wiki";
      if (modeRef.current !== nextMode) {
        setMode(nextMode);
        setHovered(null);
        patch({ selectedId: null });
      }
    }
    if (scopeChanged) {
      const nextWorkspace = initialScope === "workspace";
      setBizOpts((s) =>
        s.includeWorkspace === nextWorkspace
          ? s
          : { ...s, includeWorkspace: nextWorkspace },
      );
    }
    if (rootChanged) {
      const nextRoot = initialRoot?.trim() || null;
      setBizOpts((s) =>
        s.rootId === nextRoot ? s : { ...s, rootId: nextRoot },
      );
    }
    if (depthChanged) {
      const nextDepth = normalizeBizDepth(initialDepth);
      setBizOpts((s) =>
        s.depth === nextDepth ? s : { ...s, depth: nextDepth },
      );
    }
    if (impactDepthChanged) {
      const nextImpactDepth = normalizeImpactDepth(initialImpactDepth);
      setImpactDraft((d) =>
        d.maxDepth === nextImpactDepth
          ? d
          : { ...d, maxDepth: nextImpactDepth },
      );
    }
    if (impactRouteChanged) {
      const nextKind = normalizeTargetKind(initialTargetKind);
      const nextDir = normalizeDirection(initialDirection);
      const nextImpactDepth = normalizeImpactDepth(initialImpactDepth);
      const cur = activeImpactRef.current;
      const matchesCurrent =
        (cur?.target ?? "") === nextTrimmedTarget &&
        (!nextTrimmedTarget ||
          (cur?.targetKind === nextKind &&
            cur?.direction === nextDir &&
            cur?.maxDepth === nextImpactDepth));
      if (!matchesCurrent) {
        if (nextTrimmedTarget) {
          setImpactDraft((d) => ({
            ...d,
            target: nextTrimmedTarget,
            targetKind: nextKind,
            direction: nextDir,
            maxDepth: nextImpactDepth,
          }));
          setActiveImpact({
            target: nextTrimmedTarget,
            targetKind: nextKind,
            direction: nextDir,
            maxDepth: nextImpactDepth,
          });
          setBizPanel("impact");
        } else {
          setActiveImpact(null);
          setImpactDraft((d) => ({
            ...d,
            target: "",
            targetKind: nextKind,
            direction: nextDir,
            maxDepth: nextImpactDepth,
          }));
          patch({ selectedId: null });
        }
      }
    }
  }, [
    initialMode,
    initialScope,
    initialRoot,
    initialDepth,
    initialTarget,
    initialTargetKind,
    initialDirection,
    initialImpactDepth,
    patch,
  ]);

  const reloadCurrent = useCallback(() => {
    if (mode === "wiki") void refetchWikiGraph();
    else void refetchBizGraph();
  }, [mode, refetchWikiGraph, refetchBizGraph]);

  useEffect(() => {
    const sim = simRef.current;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (
        /^(INPUT|TEXTAREA|SELECT)$/.test(t?.tagName ?? "") ||
        t?.isContentEditable ||
        t?.closest("[role='dialog'], [role='listbox'], [role='menu']")
      )
        return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "Escape") {
        if (!filterOpenRef.current) patch({ selectedId: null });
        return;
      }
      if (!canvasRef.current) return;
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
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (sim.rafId !== null) {
        window.cancelAnimationFrame(sim.rafId);
        sim.rafId = null;
      }
    };
  }, [draw, patch]);

  const { nodeMap, hubNodes, orphanNodes, relCounts, edgeRels, typeCounts } =
    useMemo(() => {
      const nodes = graph?.nodes ?? [];
      const counts = {
        supersedes: 0,
        contradicts: 0,
        reinforce: 0,
        typedTotal: 0,
      };
      const byPair = new Map<string, EpistemicRelation>();
      const byType = new Map<string, number>();
      for (const n of nodes) byType.set(n.type, (byType.get(n.type) ?? 0) + 1);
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
        typeCounts: byType,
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
    const kindSet =
      bizOpts.nodeKinds.length > 0 ? new Set(bizOpts.nodeKinds) : null;
    return (bizGraph?.nodes ?? []).filter(
      (n) =>
        (!kindSet || kindSet.has(n.kind)) &&
        (!q ||
          `${n.label} ${n.id} ${n.path ?? ""} ${n.repository ?? ""} ${n.owner ?? ""} ${n.kbName ?? ""}`
            .toLowerCase()
            .includes(q)),
    );
  }, [bizGraph, bizOpts.nodeKinds, ui.search]);

  const visibleIds = useMemo(
    () =>
      new Set(
        mode === "wiki"
          ? matchedWiki.map((n) => n.id)
          : matchedBiz.map((n) => n.id),
      ),
    [mode, matchedWiki, matchedBiz],
  );

  const hasWikiNodes = (graph?.nodes.length ?? 0) > 0;
  const hasBizNodes = (bizGraph?.nodes.length ?? 0) > 0;
  const hasNodes = mode === "wiki" ? hasWikiNodes : hasBizNodes;

  useEffect(() => {
    if (mode === "wiki") {
      if (!graph) return;
      initWikiSim(simRef.current, graph, canvasRef.current);
      needsFitRef.current = !canvasRef.current;
      if (canvasRef.current) draw();
    } else {
      if (!bizGraph) return;
      initBusinessSim(simRef.current, bizGraph, kb.id, canvasRef.current);
      needsFitRef.current = !canvasRef.current;
      if (canvasRef.current) draw();
    }
  }, [mode, graph, bizGraph, kb.id, draw]);

  useEffect(() => {
    simRef.current.visible = visibleIds;
    draw();
  }, [visibleIds, ui.rel, ui.dark, ui.selectedId, mode, draw]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const canvas = canvasRef.current;
    const obs = new ResizeObserver(() => {
      const curCanvas = canvasRef.current;
      if (!curCanvas) return;
      if (needsFitRef.current && simRef.current.nodes.length > 0) {
        fitGraphView(simRef.current, curCanvas);
        needsFitRef.current = false;
      }
      draw();
    });
    obs.observe(container);
    if (canvas) obs.observe(canvas);
    if (canvas && simRef.current.nodes.length > 0) {
      if (needsFitRef.current) {
        fitGraphView(simRef.current, canvas);
        needsFitRef.current = false;
      }
      draw();
    }
    return () => obs.disconnect();
  }, [mode, loading, hasNodes, draw]);

  const selectedBiz =
    mode === "business" && ui.selectedId
      ? (bizNodeMap.get(ui.selectedId) ?? null)
      : null;

  const triggerImpactQuery = (
    target: string,
    targetKind: ImpactTargetKind,
    direction: GraphDirection,
    sync = true,
    maxDepth: 1 | 2 | 3 | 4 = impactDraft.maxDepth,
  ) => {
    const trimmed = target.trim();
    if (!trimmed) return;
    setImpactDraft((d) => ({
      ...d,
      target: trimmed,
      targetKind,
      direction,
      maxDepth,
    }));
    const nextQuery: ActiveImpactQuery = {
      target: trimmed,
      targetKind,
      direction,
      maxDepth,
    };
    const cur = activeImpactRef.current;
    if (
      cur &&
      cur.target === nextQuery.target &&
      cur.targetKind === nextQuery.targetKind &&
      cur.direction === nextQuery.direction &&
      cur.maxDepth === nextQuery.maxDepth
    ) {
      void refetchImpact();
    } else {
      setActiveImpact(nextQuery);
    }
    setBizPanel("impact");
    if (sync)
      syncRoute({
        target: trimmed,
        targetKind,
        direction,
        impactDepth: maxDepth,
      });
  };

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
    });
    if (mode === "business") {
      if (!visibleIds.has(id)) setBizOpts((s) => ({ ...s, nodeKinds: [] }));
      triggerImpactQuery(id, "auto", impactDraft.direction, true);
    }
    const sim = simRef.current.nodes.find((n) => n.id === id);
    if (sim) {
      simRef.current.cam = {
        x: sim.x,
        y: sim.y,
        zoom: Math.max(simRef.current.cam.zoom, 1.05),
      };
      needsFitRef.current = false;
      draw();
    }
  };

  const locateOnCanvas = (id: string) => {
    const sim = simRef.current.nodes.find((n) => n.id === id);
    patch({
      selectedId: id,
      ...(!visibleIds.has(id) ? { search: "" } : {}),
    });
    if (mode === "business" && !visibleIds.has(id))
      setBizOpts((s) => ({ ...s, nodeKinds: [] }));
    if (sim) {
      simRef.current.cam = {
        x: sim.x,
        y: sim.y,
        zoom: Math.max(simRef.current.cam.zoom, 1.05),
      };
      needsFitRef.current = false;
    }
    draw();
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
        if (hit) {
          patch({ selectedId: hit.id });
          if (mode === "business")
            triggerImpactQuery(hit.id, "auto", impactDraft.direction, true);
        } else {
          patch({ selectedId: null });
        }
      }
      draw();
    },
    onDoubleClick: (e: React.MouseEvent<HTMLCanvasElement>) => {
      const w = toWorld(e.clientX, e.clientY);
      const hit = hitNode(w.x, w.y);
      if (!hit) return;
      if (mode === "wiki") {
        openWikiPage(`${hit.id}.md`);
      } else {
        const bn = bizNodeMap.get(hit.id);
        if (bn && canOpenBizNode(bn)) openBizTarget(bn);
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
  const wikiFilterCount =
    (ui.type !== ALL_TYPES ? 1 : 0) + (ui.rel !== "all" ? 1 : 0);
  const bizFilterCount =
    bizOpts.nodeKinds.length +
    bizOpts.edgeTypes.length +
    (bizOpts.depth !== 2 ? 1 : 0) +
    (bizOpts.rootId ? 1 : 0);
  const activeFilterCount = mode === "wiki" ? wikiFilterCount : bizFilterCount;
  const isFiltering =
    mode === "wiki"
      ? ui.search.trim().length > 0 || wikiFilterCount > 0
      : ui.search.trim().length > 0 || bizFilterCount > 0;
  const dark = ui.dark;
  const surf = dark ? S.surfD : S.surfL;
  const cBtn = dark ? S.cBtnD : S.cBtnL;
  const selMeta = selectedWiki ? readNodeMeta(selectedWiki) : null;
  const selTc = selectedWiki
    ? colorForType(selectedWiki.type, graph?.types)
    : "";
  const closeWikiSel = () => patch({ selectedId: null });
  const openReplaced = () => {
    const id = selMeta?.supersededBy ?? "";
    if (nodeMap.has(id)) focusNode(id);
    else openWikiPage(id.endsWith(".md") ? id : `${id}.md`);
  };

  const resetWikiFilters = (clearSearch = true) =>
    patch({
      ...(clearSearch ? { search: "" } : {}),
      type: ALL_TYPES,
      rel: "all",
      selectedId: null,
    });
  const resetBizFilters = (clearSearch = true) => {
    patch({ ...(clearSearch ? { search: "" } : {}), selectedId: null });
    setBizOpts((s) => ({
      ...s,
      depth: 2,
      rootId: null,
      edgeTypes: [],
      nodeKinds: [],
    }));
    syncRoute({ rootId: null, depth: 2 });
  };

  const toggleBizNodeKind = (kind: BusinessNodeKind) => {
    patch({ selectedId: null });
    setBizOpts((prev) => ({
      ...prev,
      nodeKinds: prev.nodeKinds.includes(kind)
        ? prev.nodeKinds.filter((item) => item !== kind)
        : [...prev.nodeKinds, kind],
    }));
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
    setFilterOpen(false);
    patch({ selectedId: null, search: "" });
    if (nextMode === "wiki") {
      setActiveImpact(null);
    }
    setMode(nextMode);
    syncRoute({
      mode: nextMode,
      ...(nextMode === "wiki" ? { target: "" } : {}),
    });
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
    <div className="mb-5 flex flex-col gap-4 border-b border-border-subtle pb-5">
      {selGroups.map(([key, ids, isOut, label]) => (
        <div key={key} className="flex flex-col gap-1">
          <div className="flex items-center gap-1.5 text-[12px] font-semibold text-foreground">
            {isOut ? (
              <ArrowUpRight
                size={13}
                className="text-accent-foreground"
                aria-hidden
              />
            ) : (
              <ArrowDownLeft size={13} className="text-ok" aria-hidden />
            )}
            <span>{label}</span>
          </div>
          <div className="flex flex-col divide-y divide-border-subtle">
            {ids.map((id) => {
              const target = nodeMap.get(id);
              const rel = edgeRels.get(
                isOut
                  ? `${selectedWiki.id}\n${id}`
                  : `${id}\n${selectedWiki.id}`,
              );
              const badge = rel ? relMeta(rel) : null;
              return (
                <button
                  key={id}
                  type="button"
                  className="flex w-full cursor-pointer items-center justify-between gap-2 px-1.5 py-2 text-left text-[13px] font-medium text-foreground transition-[background-color,color] duration-[160ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface/80 [@media(hover:hover)_and_(pointer:fine)]:hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--ring)]"
                  onClick={() => focusNode(id)}
                >
                  <span
                    className="min-w-0 truncate"
                    title={target?.title ?? id}
                  >
                    {target?.title ?? id}
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {badge && (
                      <span
                        className="rounded-[6px] px-1.5 py-0.5 text-[12px] font-medium"
                        style={tint(badge.color, 0.1)}
                      >
                        {badge.label}
                      </span>
                    )}
                    {target && (
                      <span className="text-[12px] font-normal text-muted-foreground">
                        {md.localizeOkfType(target.type)}
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );

  const selectedWikiView = selectedWiki && (
    <div className={S.col}>
      <div className="flex flex-col gap-3 border-b border-border-subtle bg-surface-subtle/50 px-5 py-4">
        <div className="flex items-start justify-between gap-2.5">
          <div className="min-w-0 flex-1">
            <div className="mb-1.5 flex flex-wrap items-center gap-2">
              <span
                className="inline-flex items-center gap-1.5 rounded-[6px] px-2 py-0.5 text-[12px] font-semibold"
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
                <span className="inline-flex items-center rounded-[6px] border border-dashed border-border-strong bg-surface px-1.5 py-0.5 text-[12px] font-medium text-muted-foreground">
                  已废弃
                </span>
              )}
              <span className="font-mono text-[12px] tabular-nums text-muted-foreground">
                {selectedWiki.links.length + selectedWiki.backlinks.length}{" "}
                项关联
              </span>
            </div>
            <h2 className="m-0 text-[15px] font-semibold leading-snug tracking-normal text-foreground">
              {selectedWiki.title}
            </h2>
            {selMeta?.deprecated && selMeta.supersededBy && (
              <div className="mt-1.5 flex items-center gap-1.5 text-[12px] text-muted-foreground">
                <span>被</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={openReplaced}
                  className="h-auto min-w-0 shrink rounded px-0.5 py-0 text-[12px] font-medium text-accent-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-transparent [@media(hover:hover)_and_(pointer:fine)]:hover:text-accent-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:underline"
                >
                  {nodeMap.get(selMeta.supersededBy)?.title ??
                    selMeta.supersededBy}
                </Button>
                <span>替代</span>
              </div>
            )}
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={closeWikiSel}
            aria-label="关闭节点详情侧栏"
          >
            <X size={15} aria-hidden />
          </Button>
        </div>
        {selectedWiki.description && (
          <p className="m-0 text-[13px] leading-relaxed text-text-secondary">
            {selectedWiki.description}
          </p>
        )}
        {selectedWiki.tags.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {selectedWiki.tags.map((t) => (
              <span
                key={t}
                className="rounded-[6px] bg-surface px-2 py-0.5 text-[12px] font-medium text-text-secondary ring-1 ring-inset ring-border-subtle"
              >
                #{t}
              </span>
            ))}
          </div>
        )}
        <Button
          size="sm"
          className="w-full"
          onClick={() => openWikiPage(`${selectedWiki.id}.md`)}
        >
          <BookOpen size={13} aria-hidden />
          {md.isRawPath(selectedWiki.id) ? "查看原文" : "阅读完整文档"}
        </Button>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="px-5 py-4 pb-8">
          {selLinks}
          <div className="mb-2 text-[12px] font-semibold text-text-secondary">
            内容预览
          </div>
          {md.isRawPath(selectedWiki.id) ? (
            <pre className="whitespace-pre-wrap text-[12px] leading-5 [overflow-wrap:anywhere]">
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
                else openWikiPage(tp, sec);
              }}
            />
          )}
        </div>
      </ScrollArea>
    </div>
  );

  const impactWorkbenchView = (
    <div className={S.col}>
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border-subtle/70 bg-surface-subtle/50 px-4">
        <div className="flex min-w-0 items-center gap-1.5 text-[12px] font-semibold text-foreground">
          <GitFork
            size={13}
            className="shrink-0 text-accent-foreground"
            aria-hidden
          />
          <span className="truncate">正向 / 反向影响检视</span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {hasBizNodes && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="h-7 px-2 text-[12px] text-text-secondary"
              aria-label="返回业务实体列表"
              onClick={() => setBizPanel("list")}
            >
              <ArrowLeft size={12} aria-hidden />
              列表
            </Button>
          )}
          {activeImpact && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="重新分析影响"
              disabled={impactLoading || impactRefreshing}
              onClick={() => void refetchImpact()}
            >
              <RefreshCw
                size={12}
                className={
                  impactLoading || impactRefreshing ? "animate-spin" : ""
                }
                aria-hidden
              />
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="关闭影响分析工作台"
            onClick={() => {
              setBizPanel(null);
              patch({ selectedId: null });
            }}
          >
            <X size={14} aria-hidden />
          </Button>
        </div>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-4 px-4 py-4 pb-8">
          {selectedBiz && (
            <section className="flex flex-col gap-2.5 border-b border-border-subtle pb-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
                    <span
                      className="inline-flex items-center gap-1.5 rounded-[6px] px-2 py-0.5 text-[12px] font-semibold"
                      style={tint(BIZ_NODE_META[selectedBiz.kind].color, 0.12)}
                    >
                      <span
                        className="size-1.5 rounded-full"
                        style={{
                          backgroundColor:
                            BIZ_NODE_META[selectedBiz.kind].color,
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
                      <Badge variant="secondary">
                        {BIZ_STATE_LABEL[selectedBiz.state] ??
                          selectedBiz.state}
                      </Badge>
                    )}
                    {bizGraph?.layers[selectedBiz.id] !== undefined && (
                      <span className="font-mono text-[12px] tabular-nums text-muted-foreground">
                        L{bizGraph.layers[selectedBiz.id]}
                      </span>
                    )}
                  </div>
                  <h2 className="m-0 text-[15px] font-semibold leading-snug tracking-normal wrap-anywhere text-foreground">
                    {selectedBiz.label}
                  </h2>
                  {(selectedBiz.path || selectedBiz.repository) && (
                    <p className="mt-1 mb-0 font-mono text-[12px] text-muted-foreground wrap-anywhere">
                      {selectedBiz.path ?? selectedBiz.repository}
                    </p>
                  )}
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="取消选中业务节点"
                  onClick={() => patch({ selectedId: null })}
                >
                  <X size={14} aria-hidden />
                </Button>
              </div>
              {(selectedBiz.owner ||
                selectedBiz.environments?.length ||
                selectedBiz.chainIds?.length) && (
                <div className="flex flex-wrap gap-1.5 text-[12px] text-text-secondary">
                  {selectedBiz.owner && (
                    <Badge variant="secondary">
                      负责人: {selectedBiz.owner}
                    </Badge>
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
                {canOpenBizNode(selectedBiz) && (
                  <Button
                    type="button"
                    size="xs"
                    className="flex-1"
                    title={
                      selectedBiz.kbId && selectedBiz.kbId !== kb.id
                        ? `${selectedBiz.kbId}/${selectedBiz.path ?? ""}`
                        : selectedBiz.path
                    }
                    onClick={() => openBizTarget(selectedBiz)}
                  >
                    {selectedBiz.kind === "scenario" ? (
                      <Route size={13} aria-hidden />
                    ) : (
                      <BookOpen size={13} aria-hidden />
                    )}
                    {selectedBiz.kind === "scenario" ? "打开场景" : "打开文档"}
                    {selectedBiz.kbId && selectedBiz.kbId !== kb.id && (
                      <ArrowUpRight size={12} aria-hidden />
                    )}
                  </Button>
                )}
                <Button
                  type="button"
                  size="xs"
                  variant={
                    bizOpts.rootId === selectedBiz.id ? "secondary" : "outline"
                  }
                  className="flex-1 tabular-nums"
                  onClick={() => {
                    const nextRoot =
                      bizOpts.rootId === selectedBiz.id ? null : selectedBiz.id;
                    setBizOpts((prev) => ({ ...prev, rootId: nextRoot }));
                    syncRoute({ rootId: nextRoot });
                  }}
                >
                  <Crosshair size={13} aria-hidden />
                  {bizOpts.rootId === selectedBiz.id
                    ? "恢复全图"
                    : `中心展开 (${bizOpts.depth}跳)`}
                </Button>
              </div>
            </section>
          )}

          <form
            className="flex min-w-0 flex-col gap-2.5 border-b border-border-subtle pb-4"
            onSubmit={(e) => {
              e.preventDefault();
              const trimmed = impactDraft.target.trim();
              if (!trimmed) return;
              patch({
                selectedId: bizNodeMap.has(trimmed) ? trimmed : null,
              });
              triggerImpactQuery(
                trimmed,
                impactDraft.targetKind,
                impactDraft.direction,
                true,
              );
            }}
          >
            <div className="flex flex-col gap-1">
              <label
                htmlFor="graph-impact-target"
                className="text-[12px] font-medium text-text-secondary"
              >
                目标文件 / 符号 / 事件 / 开关 / 场景 / 共享能力
              </label>
              <InputGroup className="h-8 bg-surface">
                <Search
                  size={13}
                  className="shrink-0 text-muted-foreground"
                  aria-hidden
                />
                <Input
                  id="graph-impact-target"
                  aria-label="图谱影响目标"
                  className="h-7 font-mono text-[12px]"
                  value={impactDraft.target}
                  onValueChange={(target) => {
                    setImpactDraft((d) => ({ ...d, target }));
                    if (!target.trim()) {
                      setActiveImpact(null);
                      patch({ selectedId: null });
                      syncRoute({ target: "" });
                    }
                  }}
                  placeholder="例如 refund.completed、gray_refund_v2 或代码路径"
                />
                <InputClear aria-label="清空影响目标">
                  <X size={11} aria-hidden />
                </InputClear>
              </InputGroup>
            </div>

            <div className="grid grid-cols-[minmax(0,1fr)_90px] gap-2">
              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-[12px] font-medium text-muted-foreground">
                  目标类型
                </span>
                <Sel.Select<string>
                  value={impactDraft.targetKind}
                  items={TARGET_KIND_ITEMS}
                  onValueChange={(v) => {
                    if (!v) return;
                    const nextKind = normalizeTargetKind(v);
                    setImpactDraft((d) => ({ ...d, targetKind: nextKind }));
                    if (
                      activeImpact &&
                      activeImpact.target === impactDraft.target.trim()
                    ) {
                      setActiveImpact((prev) =>
                        prev ? { ...prev, targetKind: nextKind } : prev,
                      );
                      syncRoute({ targetKind: nextKind });
                    }
                  }}
                >
                  <Sel.SelectTrigger
                    aria-label="目标类型"
                    className="h-8 text-[12px]"
                  >
                    <Sel.SelectValue />
                  </Sel.SelectTrigger>
                  <Sel.SelectContent>
                    {TARGET_KIND_ITEMS.map((item) => (
                      <Sel.SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </Sel.SelectItem>
                    ))}
                  </Sel.SelectContent>
                </Sel.Select>
              </div>
              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-[12px] font-medium text-muted-foreground">
                  最大跳数
                </span>
                <Sel.Select<string>
                  value={String(impactDraft.maxDepth)}
                  items={IMPACT_DEPTH_ITEMS}
                  onValueChange={(v) => {
                    if (!v) return;
                    const nextDepth = normalizeImpactDepth(Number(v));
                    setImpactDraft((d) => ({ ...d, maxDepth: nextDepth }));
                    if (activeImpact) {
                      setActiveImpact((prev) =>
                        prev ? { ...prev, maxDepth: nextDepth } : prev,
                      );
                    }
                    syncRoute({ impactDepth: nextDepth });
                  }}
                >
                  <Sel.SelectTrigger
                    aria-label="影响分析跳数"
                    className="h-8 text-[12px]"
                  >
                    <Sel.SelectValue />
                  </Sel.SelectTrigger>
                  <Sel.SelectContent>
                    {IMPACT_DEPTH_ITEMS.map((item) => (
                      <Sel.SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </Sel.SelectItem>
                    ))}
                  </Sel.SelectContent>
                </Sel.Select>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              <SegmentedControl
                aria-label="影响追溯方向"
                value={impactDraft.direction}
                onValueChange={(v) => {
                  if (v !== "reverse" && v !== "forward" && v !== "both")
                    return;
                  setImpactDraft((d) => ({ ...d, direction: v }));
                  if (activeImpact) {
                    setActiveImpact((prev) =>
                      prev ? { ...prev, direction: v } : prev,
                    );
                    syncRoute({ direction: v });
                  }
                }}
              >
                {IMPACT_DIRECTIONS.map((dir) => (
                  <SegmentedControlItem
                    key={dir}
                    value={dir}
                    className="px-2 py-1 text-[12px]"
                  >
                    {DIRECTION_LABEL[dir]}
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
              <Button
                type="submit"
                size="xs"
                className="min-w-[82px]"
                disabled={
                  !impactDraft.target.trim() ||
                  impactLoading ||
                  impactRefreshing
                }
              >
                {impactLoading || impactRefreshing ? "分析中…" : "分析影响"}
              </Button>
            </div>
          </form>

          <section aria-live="polite" className="space-y-3 text-[12px]">
            {impactRefreshWarning && (
              <div
                role="alert"
                className="flex items-center justify-between gap-2 rounded-[8px] border border-warn-border bg-warn-bg px-3 py-2 text-[12px] text-warn"
              >
                <span className="min-w-0 truncate" title={impactRefreshWarning}>
                  影响分析刷新失败，当前保留上次结果。
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  className="h-6 shrink-0 bg-surface px-2"
                  onClick={() => void refetchImpact()}
                >
                  重试
                </Button>
              </div>
            )}
            {impactLoading ? (
              <div className="space-y-2 py-2">
                <Skeleton className="h-5 w-2/3" />
                <Skeleton className="h-14 w-full" />
                <Skeleton className="h-14 w-full" />
              </div>
            ) : impactError ? (
              <p role="alert" className="m-0 text-[12px] text-destructive">
                {impactError}
              </p>
            ) : impactData ? (
              <>
                <div className="flex flex-wrap items-center gap-1">
                  <Badge variant="accent">
                    {DIRECTION_LABEL[impactData.direction]}
                  </Badge>
                  <Badge variant="outline" className="tabular-nums">
                    起点 {impactData.resolvedNodeIds.length}
                  </Badge>
                  <Badge variant="outline" className="tabular-nums">
                    业务域 {impactData.impactedDomains.length}
                  </Badge>
                  <Badge variant="outline" className="tabular-nums">
                    场景 {impactData.impactedScenarios.length}
                  </Badge>
                  <Badge variant="outline" className="tabular-nums">
                    调用/消费方 {impactData.impactedConsumers.length}
                  </Badge>
                  <Badge variant="outline" className="tabular-nums">
                    共享能力 {impactData.impactedSharedCapabilities.length}
                  </Badge>
                  <Badge variant="outline" className="tabular-nums">
                    仓库 {impactData.impactedRepos.length}
                  </Badge>
                </div>

                {!impactData.resolvedNodeIds.length && (
                  <p className="m-0 rounded-[10px] bg-surface/80 px-3.5 py-2.5 text-[12px] text-muted-foreground ring-1 ring-inset ring-border-subtle">
                    在当前图谱范围内未匹配到目标节点。可尝试勾选「跨库工作区」或切换目标类型后重新分析。
                  </p>
                )}

                {!!impactData.impactedDomains.length && (
                  <div className="space-y-1.5">
                    <h3 className="m-0 text-[12px] font-semibold tabular-nums text-foreground">
                      受影响业务域（{impactData.impactedDomains.length}）
                    </h3>
                    <div className="flex flex-wrap gap-1.5">
                      {impactData.impactedDomains.map((d) => (
                        <div
                          key={d.nodeId}
                          className="inline-flex max-w-full items-stretch overflow-hidden rounded-[6px] border border-accent-border bg-accent text-[12px] font-medium text-accent-foreground"
                        >
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            title={`${d.kbId}/${d.path}`}
                            onClick={() =>
                              d.kbId === kb.id
                                ? openWikiPage(d.path)
                                : openExternalWiki(d.kbId, d.path)
                            }
                            className="h-auto min-w-0 flex-1 flex-wrap justify-start gap-x-1 gap-y-0.5 whitespace-normal rounded-none px-2 py-1 text-left text-[12px] font-medium text-accent-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent-border/35 [@media(hover:hover)_and_(pointer:fine)]:hover:text-accent-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:underline"
                          >
                            <span className="max-w-full break-words">
                              {d.title}
                            </span>
                            {d.kbName && d.kbId !== kb.id && (
                              <span className="max-w-full truncate opacity-85">
                                · {d.kbName}
                              </span>
                            )}
                            {d.owner && (
                              <span className="shrink-0 opacity-80">
                                ({d.owner})
                              </span>
                            )}
                            <span className="shrink-0 font-mono text-[12px] tabular-nums opacity-85">
                              {d.hops}跳
                            </span>
                            {d.kbId !== kb.id && (
                              <ArrowUpRight
                                size={11}
                                className="shrink-0"
                                aria-hidden
                              />
                            )}
                          </Button>
                          {bizNodeMap.has(d.nodeId) && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              aria-label={`在图谱中定位 ${d.title}`}
                              title="在图谱中定位"
                              onClick={() => locateOnCanvas(d.nodeId)}
                              className="h-auto min-h-6 w-6 shrink-0 self-stretch rounded-none border-l border-accent-border text-accent-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent-border/45 [@media(hover:hover)_and_(pointer:fine)]:hover:text-accent-foreground"
                            >
                              <Crosshair size={11} aria-hidden />
                            </Button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {!!impactData.impactedScenarios.length && (
                  <div className="space-y-1.5">
                    <h3 className="m-0 text-[12px] font-semibold tabular-nums text-foreground">
                      受影响场景（{impactData.impactedScenarios.length}）
                    </h3>
                    <div className="divide-y divide-border-subtle border-y border-border-subtle">
                      {impactData.impactedScenarios.map((sc) => (
                        <div
                          key={sc.nodeId}
                          className="space-y-1.5 px-1.5 py-2 transition-[background-color] duration-[160ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface/75"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-1.5">
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                title={`${sc.kbId}/${sc.path}`}
                                onClick={() =>
                                  sc.kbId === kb.id
                                    ? openCurrentScenario(sc.path)
                                    : openExternalScenario(sc.kbId, sc.path)
                                }
                                className="h-auto min-w-0 shrink justify-start gap-1 rounded px-0.5 py-0 text-left text-[12px] font-medium text-accent-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-transparent [@media(hover:hover)_and_(pointer:fine)]:hover:text-accent-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:underline"
                              >
                                <span className="truncate">{sc.title}</span>
                                {sc.kbId !== kb.id && (
                                  <ArrowUpRight
                                    size={12}
                                    className="shrink-0"
                                    aria-hidden
                                  />
                                )}
                              </Button>
                              {bizNodeMap.has(sc.nodeId) && (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-sm"
                                  aria-label={`在图谱中定位 ${sc.title}`}
                                  title="在图谱中定位"
                                  onClick={() => locateOnCanvas(sc.nodeId)}
                                  className="size-5 shrink-0 rounded text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
                                >
                                  <Crosshair size={11} aria-hidden />
                                </Button>
                              )}
                            </div>
                            <span className="shrink-0 font-mono text-[12px] tabular-nums text-muted-foreground">
                              {sc.hops}跳
                            </span>
                          </div>
                          {(sc.kbId !== kb.id ||
                            sc.domain ||
                            sc.affectedChains.length > 0 ||
                            sc.viaEdges.length > 0) && (
                            <div className="flex flex-wrap items-center gap-1">
                              {sc.kbId !== kb.id && (
                                <Badge variant="outline">
                                  跨库: {sc.kbName ?? sc.kbId}
                                </Badge>
                              )}
                              {sc.domain && (
                                <span className="text-[12px] text-muted-foreground">
                                  {sc.domain}
                                </span>
                              )}
                              {sc.affectedChains.map((cid) => (
                                <Badge key={cid} variant="accent">
                                  链路: {cid}
                                </Badge>
                              ))}
                              {sc.viaEdges.map((et) => (
                                <span
                                  key={et}
                                  className="rounded-[6px] px-1.5 py-0.5 text-[12px] font-medium"
                                  style={tint(BIZ_EDGE_META[et].color, 0.12)}
                                >
                                  {BIZ_EDGE_META[et].label}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {!!impactData.impactedConsumers.length && (
                  <div className="space-y-1.5">
                    <h3 className="m-0 text-[12px] font-semibold tabular-nums text-foreground">
                      调用方 / MQ 消费方（{impactData.impactedConsumers.length}
                      ）
                    </h3>
                    <div className="divide-y divide-border-subtle border-y border-border-subtle">
                      {impactData.impactedConsumers.map((item) => {
                        const docClickable = canOpenConsumer(item);
                        const inGraph = bizNodeMap.has(item.nodeId);
                        const isCross = Boolean(
                          item.kbId && item.kbId !== kb.id,
                        );
                        return (
                          <div
                            key={item.nodeId}
                            className="space-y-1 px-1.5 py-2 transition-[background-color] duration-[160ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface/75"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-1.5">
                                {docClickable && item.path ? (
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="xs"
                                    title={
                                      item.kbId
                                        ? `${item.kbId}/${item.path}`
                                        : item.path
                                    }
                                    onClick={() => {
                                      const pth = item.path;
                                      if (!pth) return;
                                      if (item.kind === "scenario") {
                                        if (isCross && item.kbId)
                                          openExternalScenario(item.kbId, pth);
                                        else openCurrentScenario(pth);
                                      } else if (isCross && item.kbId) {
                                        openExternalWiki(item.kbId, pth);
                                      } else {
                                        openWikiPage(pth);
                                      }
                                    }}
                                    className="h-auto min-w-0 shrink justify-start gap-1 rounded px-0.5 py-0 text-left text-[12px] font-medium text-accent-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-transparent [@media(hover:hover)_and_(pointer:fine)]:hover:text-accent-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:underline"
                                  >
                                    <span className="truncate">
                                      {item.label}
                                    </span>
                                    {isCross && (
                                      <ArrowUpRight
                                        size={12}
                                        className="shrink-0"
                                        aria-hidden
                                      />
                                    )}
                                  </Button>
                                ) : inGraph ? (
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="xs"
                                    title={item.label}
                                    onClick={() => focusNode(item.nodeId)}
                                    className="h-auto min-w-0 shrink justify-start rounded px-0.5 py-0 text-left text-[12px] font-medium text-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-transparent [@media(hover:hover)_and_(pointer:fine)]:hover:text-accent-foreground"
                                  >
                                    <span className="truncate">
                                      {item.label}
                                    </span>
                                  </Button>
                                ) : (
                                  <span
                                    title={item.label}
                                    className="truncate font-medium text-foreground"
                                  >
                                    {item.label}
                                  </span>
                                )}
                                {docClickable && inGraph && (
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-sm"
                                    aria-label={`在图谱中定位 ${item.label}`}
                                    title="在图谱中定位"
                                    onClick={() => locateOnCanvas(item.nodeId)}
                                    className="size-5 shrink-0 rounded text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
                                  >
                                    <Crosshair size={11} aria-hidden />
                                  </Button>
                                )}
                              </div>
                              <span className="shrink-0 font-mono text-[12px] tabular-nums text-muted-foreground">
                                {item.hops}跳
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-1">
                              <span
                                className="rounded-[6px] px-1.5 py-0.5 text-[12px] font-medium"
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
                                <code className="rounded-[5px] bg-surface px-1.5 py-0.25 font-mono text-[12px] text-text-secondary ring-1 ring-inset ring-border-subtle">
                                  {item.topic}
                                </code>
                              )}
                            </div>
                            {(item.repository || item.path) && (
                              <div className="font-mono text-[12px] text-muted-foreground wrap-anywhere">
                                {[item.repository, item.path]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {!!impactData.impactedSharedCapabilities.length && (
                  <div className="space-y-1.5">
                    <h3 className="m-0 text-[12px] font-semibold tabular-nums text-foreground">
                      受影响共享能力（
                      {impactData.impactedSharedCapabilities.length}）
                    </h3>
                    <div className="flex flex-wrap gap-1.5">
                      {impactData.impactedSharedCapabilities.map((cap) => (
                        <div
                          key={cap.nodeId}
                          className="inline-flex max-w-full items-stretch overflow-hidden rounded-[6px] border border-ok-border bg-ok-bg text-[12px] font-medium text-ok"
                        >
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            title={`${cap.kbId}/${cap.path}`}
                            onClick={() =>
                              cap.kbId === kb.id
                                ? openWikiPage(cap.path)
                                : openExternalWiki(cap.kbId, cap.path)
                            }
                            className="h-auto min-w-0 flex-1 flex-wrap justify-start gap-x-1 gap-y-0.5 whitespace-normal rounded-none px-2 py-1 text-left text-[12px] font-medium text-ok [@media(hover:hover)_and_(pointer:fine)]:hover:bg-ok-border/35 [@media(hover:hover)_and_(pointer:fine)]:hover:text-ok [@media(hover:hover)_and_(pointer:fine)]:hover:underline"
                          >
                            <span className="max-w-full break-words">
                              {cap.title}
                            </span>
                            {cap.kbId !== kb.id && (
                              <span className="max-w-full truncate opacity-85">
                                ({cap.kbName ?? cap.kbId})
                              </span>
                            )}
                            <span className="shrink-0 font-mono text-[12px] tabular-nums opacity-85">
                              {cap.hops}跳
                            </span>
                            {cap.kbId !== kb.id && (
                              <ArrowUpRight
                                size={11}
                                className="shrink-0"
                                aria-hidden
                              />
                            )}
                          </Button>
                          {bizNodeMap.has(cap.nodeId) && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              aria-label={`在图谱中定位 ${cap.title}`}
                              title="在图谱中定位"
                              onClick={() => locateOnCanvas(cap.nodeId)}
                              className="h-auto min-h-6 w-6 shrink-0 self-stretch rounded-none border-l border-ok-border text-ok [@media(hover:hover)_and_(pointer:fine)]:hover:bg-ok-border/45 [@media(hover:hover)_and_(pointer:fine)]:hover:text-ok"
                            >
                              <Crosshair size={11} aria-hidden />
                            </Button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {!!impactData.impactedRepos.length && (
                  <div className="space-y-1.5">
                    <h3 className="m-0 text-[12px] font-semibold tabular-nums text-foreground">
                      涉及代码仓库（{impactData.impactedRepos.length}）
                    </h3>
                    <div className="divide-y divide-border-subtle border-y border-border-subtle">
                      {impactData.impactedRepos.map((repo) => {
                        const copyKey = `repo:${repo.nodeId}`;
                        const copied = copiedRepoKey === copyKey;
                        return (
                          <div
                            key={repo.nodeId}
                            className="flex min-w-0 items-center justify-between gap-2 px-1.5 py-2 transition-[background-color] duration-[160ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface/75"
                          >
                            <span
                              title={repo.repository}
                              className="min-w-0 flex-1 truncate font-mono text-[12px] font-medium text-foreground"
                            >
                              {middleTruncate(repo.repository, 40)}
                            </span>
                            <div className="flex shrink-0 items-center gap-1.5">
                              <span className="font-mono text-[12px] tabular-nums text-muted-foreground">
                                {repo.hops}跳
                              </span>
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                className="h-6 min-w-[58px] px-1.5 text-[12px] text-text-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
                                aria-label={`复制仓库地址 ${repo.repository}`}
                                onClick={() =>
                                  copyRepoText(copyKey, repo.repository)
                                }
                              >
                                {copied ? (
                                  <>
                                    <Check
                                      size={11}
                                      className="text-ok"
                                      aria-hidden
                                    />
                                    已复制
                                  </>
                                ) : (
                                  <>
                                    <Copy size={11} aria-hidden />
                                    复制
                                  </>
                                )}
                              </Button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {!!impactData.traversalPaths.length && (
                  <Collapsible className="border-border-subtle bg-surface/75">
                    <CollapsibleTrigger className="group justify-between font-medium text-foreground">
                      <span className="tabular-nums">
                        跳数追溯路径（{impactData.traversalPaths.length} 条）
                      </span>
                      <ChevronDown
                        size={13}
                        className="shrink-0 text-muted-foreground transition-transform duration-[160ms] ease-[var(--ease-out)] group-data-open:rotate-180 motion-reduce:transition-none"
                        aria-hidden
                      />
                    </CollapsibleTrigger>
                    <CollapsiblePanel className="bg-surface-subtle/50 p-2.5">
                      <div className="space-y-1.5 font-mono text-[12px] text-text-secondary">
                        {impactData.traversalPaths.map((tp) => {
                          const pathKey = `${tp.targetNodeId}->${tp.impactedNodeId}:${tp.hops}:${tp.steps.map((s) => `${s.from}:${s.edgeType}:${s.to}`).join("|")}`;
                          return (
                            <div key={pathKey} className="wrap-anywhere">
                              <span className="mr-1 tabular-nums text-muted-foreground">
                                [{tp.hops}跳]
                              </span>
                              {tp.steps.map((st, si) => (
                                <span
                                  key={`${st.from}-${st.edgeType}-${st.to}-${st.chainId ?? ""}-${si}`}
                                >
                                  {si === 0 && (
                                    <span>
                                      {bizNodeMap.get(st.from)?.label ??
                                        st.from}
                                    </span>
                                  )}
                                  <span className="mx-1 text-accent-foreground">
                                    —[{BIZ_EDGE_META[st.edgeType].label}
                                    {st.chainId ? `#${st.chainId}` : ""}]→
                                  </span>
                                  <span>
                                    {bizNodeMap.get(st.to)?.label ?? st.to}
                                  </span>
                                </span>
                              ))}
                            </div>
                          );
                        })}
                      </div>
                    </CollapsiblePanel>
                  </Collapsible>
                )}

                {impactData.resolvedNodeIds.length > 0 &&
                  !impactData.impactedDomains.length &&
                  !impactData.impactedScenarios.length &&
                  !impactData.impactedConsumers.length &&
                  !impactData.impactedSharedCapabilities.length &&
                  !impactData.impactedRepos.length && (
                    <p className="m-0 text-[12px] text-muted-foreground">
                      在当前方向（{DIRECTION_LABEL[impactData.direction]}）和{" "}
                      {activeImpact?.maxDepth ?? impactDraft.maxDepth}{" "}
                      跳内没有更多受影响节点。
                    </p>
                  )}
              </>
            ) : (
              <p className="m-0 py-6 text-center text-[12px] leading-relaxed text-muted-foreground">
                点击画布或实体列表中的业务节点，或在上方输入代码文件、符号、MQ
                事件、配置开关、场景或共享能力以分析正向与反向变更影响。
              </p>
            )}
          </section>

          {selectedBiz &&
            (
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
                  className="flex flex-col gap-1 border-t border-border-subtle pt-3.5"
                >
                  <div className="flex items-center gap-1.5 text-[12px] font-semibold text-foreground">
                    {isOut ? (
                      <ArrowUpRight
                        size={13}
                        className="text-accent-foreground"
                        aria-hidden
                      />
                    ) : (
                      <ArrowDownLeft
                        size={13}
                        className="text-ok"
                        aria-hidden
                      />
                    )}
                    <span>{label}</span>
                  </div>
                  <div className="flex flex-col divide-y divide-border-subtle">
                    {edges.map((edge) => {
                      const peerId = isOut ? edge.to : edge.from;
                      const peer = bizNodeMap.get(peerId);
                      const em = BIZ_EDGE_META[edge.type];
                      return (
                        <button
                          key={edge.id}
                          type="button"
                          className="flex w-full cursor-pointer items-center justify-between gap-2 px-1.5 py-2 text-left text-[13px] font-medium text-foreground transition-[background-color,color] duration-[160ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface/80 [@media(hover:hover)_and_(pointer:fine)]:hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--ring)]"
                          onClick={() => peer && focusNode(peer.id)}
                        >
                          <span
                            className="min-w-0 truncate"
                            title={peer?.label ?? peerId}
                          >
                            {peer?.label ?? peerId}
                          </span>
                          <span className="flex shrink-0 items-center gap-1.5">
                            <span
                              className="rounded-[6px] px-1.5 py-0.5 text-[12px] font-medium"
                              style={tint(em.color, 0.12)}
                            >
                              {em.label}
                            </span>
                            {edge.chainId && (
                              <span className="font-mono text-[12px] text-muted-foreground">
                                #{edge.chainId}
                              </span>
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </section>
              ))}
        </div>
      </ScrollArea>
    </div>
  );

  const wikiHubView =
    graph && hasWikiNodes ? (
      <div className={S.col}>
        <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border-subtle/70 bg-surface-subtle/50 px-4">
          <span className="text-[12px] font-semibold text-text-secondary">
            {isFiltering ? "匹配的节点" : "关联排行"}
          </span>
          <span className="font-mono text-[12px] tabular-nums text-muted-foreground">
            {matchedWiki.length} 个节点
          </span>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="关闭节点列表"
            onClick={() => patch({ hubOpen: false })}
          >
            <X size={14} aria-hidden />
          </Button>
        </div>
        {!isFiltering && orphanNodes.length > 0 && (
          <div className="border-b border-border-subtle px-4 py-2.5">
            <div className="flex flex-col gap-1.5 rounded-[8px] bg-warn-bg px-3 py-2 ring-1 ring-inset ring-warn-border/75">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[12px] font-medium text-warn">
                  <AlertCircle size={13} aria-hidden />
                  <span className="tabular-nums">
                    {orphanNodes.length} 篇孤立文档尚未建立互链
                  </span>
                </div>
                {orphanNodes.length > 4 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => patch({ orphansOpen: !ui.orphansOpen })}
                    className="h-auto shrink-0 rounded px-1 py-0 text-[12px] font-medium text-warn [@media(hover:hover)_and_(pointer:fine)]:hover:bg-transparent [@media(hover:hover)_and_(pointer:fine)]:hover:text-warn [@media(hover:hover)_and_(pointer:fine)]:hover:underline"
                  >
                    {ui.orphansOpen
                      ? "收起"
                      : `展开全部 (${orphanNodes.length})`}
                  </Button>
                )}
              </div>
              <div className="flex max-h-36 flex-wrap gap-1 overflow-y-auto">
                {(ui.orphansOpen ? orphanNodes : orphanNodes.slice(0, 4)).map(
                  (n) => (
                    <Button
                      key={n.id}
                      variant="ghost"
                      size="xs"
                      className="h-5 rounded-[6px] bg-surface/85 px-1.5 text-[12px] text-warn [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface"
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
          <div className="divide-y divide-border-subtle">
            {!matchedWiki.length && (
              <PageState title="没有匹配的节点">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => resetWikiFilters()}
                >
                  重置筛选条件
                </Button>
              </PageState>
            )}
            {hubNodes
              .filter((n) => visibleIds.has(n.id))
              .map((n) => (
                <button
                  key={n.id}
                  type="button"
                  className={cn(
                    "flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-2.5 text-left transition-[background-color,box-shadow] duration-[160ms] ease-[var(--ease-out)] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--ring)]",
                    ui.selectedId === n.id
                      ? "bg-surface-active text-foreground"
                      : "[@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface/80",
                  )}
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
                    <span
                      className="truncate text-[13px] font-medium text-foreground"
                      title={n.title}
                    >
                      {n.title}
                    </span>
                  </div>
                  <span className="shrink-0 whitespace-nowrap font-mono text-[12px] tabular-nums text-muted-foreground">
                    {n.links.length + n.backlinks.length} 关联
                  </span>
                </button>
              ))}
          </div>
        </ScrollArea>
      </div>
    ) : null;

  const bizListView = (
    <div className={S.col}>
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border-subtle/70 bg-surface-subtle/50 px-4">
        <span className="text-[12px] font-semibold text-text-secondary">
          业务实体列表
        </span>
        <span className="font-mono text-[12px] tabular-nums text-muted-foreground">
          {matchedBiz.length} 个节点
        </span>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="关闭业务节点列表"
          onClick={() => setBizPanel(null)}
        >
          <X size={14} aria-hidden />
        </Button>
      </div>
      {bizGraph && (
        <div className="flex flex-wrap gap-1 border-b border-border-subtle bg-surface-subtle/30 px-4 py-2 text-[12px] text-muted-foreground">
          <Badge variant="outline" className="tabular-nums">
            {bizGraph.scope.mode === "workspace"
              ? `工作区跨库 (${bizGraph.scope.kbIds.length} 个库)`
              : "当前知识库"}
          </Badge>
          {BUSINESS_NODE_KINDS.filter(
            (k) => (bizGraph.countsByKind[k] ?? 0) > 0,
          ).map((k) => (
            <span
              key={k}
              className="rounded-[6px] px-1.5 py-0.5 font-medium tabular-nums"
              style={tint(BIZ_NODE_META[k].color, 0.1)}
            >
              {BIZ_NODE_META[k].label} {bizGraph.countsByKind[k]}
            </span>
          ))}
        </div>
      )}
      <ScrollArea className="min-h-0 flex-1">
        {loading ? (
          <div className="space-y-2.5 p-4">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
          </div>
        ) : failure ? (
          <PageState
            title="未能加载业务知识图谱"
            description={failure}
            retry={reloadCurrent}
          />
        ) : !hasBizNodes ? (
          <PageState
            icon={<Layers size={20} />}
            title="还没有可展示的业务图谱节点"
            description="创建业务域、业务场景或共享能力文档后，这里会呈现域、场景、事件、开关与仓库间的有向业务关系。"
          >
            {bizFilterCount > 0 ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => resetBizFilters()}
              >
                重置筛选
              </Button>
            ) : (
              <Button
                size="sm"
                variant="outline"
                onClick={() => openWikiPage("")}
              >
                <BookOpen size={13} aria-hidden />
                前往知识文档
              </Button>
            )}
          </PageState>
        ) : (
          <div className="divide-y divide-border-subtle">
            {!matchedBiz.length && (
              <PageState title="没有匹配的业务节点">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => resetBizFilters()}
                >
                  重置筛选
                </Button>
              </PageState>
            )}
            {bizHubNodes
              .filter((n) => visibleIds.has(n.id))
              .map((n) => {
                const deg =
                  (bizOutMap.get(n.id)?.length ?? 0) +
                  (bizInMap.get(n.id)?.length ?? 0);
                const selected = ui.selectedId === n.id;
                return (
                  <button
                    key={n.id}
                    type="button"
                    aria-pressed={selected}
                    className={cn(
                      "flex w-full cursor-pointer items-center justify-between gap-2 px-4 py-2.5 text-left transition-[background-color,box-shadow] duration-[160ms] ease-[var(--ease-out)] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--ring)]",
                      selected
                        ? "bg-surface-active text-foreground"
                        : "[@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface/80",
                    )}
                    onClick={() => focusNode(n.id)}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className="size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: BIZ_NODE_META[n.kind].color }}
                        aria-hidden
                      />
                      <span
                        className="truncate text-[13px] font-medium text-foreground"
                        title={n.label}
                      >
                        {n.label}
                      </span>
                    </div>
                    <span className="flex shrink-0 items-center gap-1.5">
                      {n.kbId && n.kbId !== kb.id && (
                        <Badge
                          variant="outline"
                          title={n.kbName ?? n.kbId}
                          className="max-w-[120px] truncate text-[12px]"
                        >
                          {n.kbName ? `跨库: ${n.kbName}` : "跨库"}
                        </Badge>
                      )}
                      <span className="whitespace-nowrap font-mono text-[12px] tabular-nums text-muted-foreground">
                        {deg} 边
                      </span>
                    </span>
                  </button>
                );
              })}
          </div>
        )}
      </ScrollArea>
    </div>
  );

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

  const hoverTip = hovered && (
    <div
      ref={tooltipRef}
      className={cn(
        "pointer-events-none absolute top-0 left-0 z-6 max-w-[260px] rounded-[10px] border px-3 py-2 will-change-transform",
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
              "shrink-0 rounded-[4px] border border-dashed px-1 py-0.25 text-[12px] font-medium",
              dark
                ? "border-white/25 text-white/70"
                : "border-border-strong text-muted-foreground",
            )}
          >
            {mode === "wiki" ? "已废弃" : "已归档"}
          </span>
        )}
      </div>
      {mode === "wiki" && hovered.deprecated && hovered.supersededBy && (
        <div
          className={cn(
            "mt-0.5 truncate text-[12px]",
            dark ? "text-[#7DB2FF]" : "text-accent-foreground",
          )}
        >
          被 {nodeMap.get(hovered.supersededBy)?.title ?? hovered.supersededBy}{" "}
          替代
        </div>
      )}
      {mode === "business" && hovered.subtitle && (
        <div
          className={cn(
            "mt-0.5 truncate text-[12px]",
            dark ? "text-white/75" : "text-text-secondary",
          )}
        >
          {hovered.subtitle}
        </div>
      )}
      <div
        className={cn(
          "mt-0.5 flex justify-between gap-2.5 text-[12px]",
          dark ? "text-white/70" : "text-muted-foreground",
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
        "absolute right-4 bottom-4 z-5 inline-flex items-center gap-0.5 rounded-[10px] border p-1",
        surf,
      )}
    >
      <span
        ref={zoomRef}
        className={cn(
          "px-2 font-mono text-[12px] tabular-nums",
          dark ? "text-white/70" : "text-muted-foreground",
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
        className={cn(
          "mx-1 h-4 w-px",
          dark ? "bg-white/14" : "bg-border-subtle",
        )}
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
        dark ? "bg-[#0B0D12]" : "bg-[#FAFAFB]",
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
          className="h-full bg-surface"
          title={mode === "wiki" ? "未能加载知识图谱" : "未能加载业务知识图谱"}
          description={failure}
          retry={reloadCurrent}
        />
      ) : !hasNodes ? (
        <PageState
          className="h-full bg-surface"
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
          {mode === "business" && bizFilterCount > 0 ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => resetBizFilters()}
            >
              重置筛选
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              onClick={() => openWikiPage("")}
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
          {isFiltering && matchedCount === 0 && (
            <div className="pointer-events-none absolute inset-0 z-5 flex items-center justify-center p-6">
              <div className="pointer-events-auto flex flex-col items-center gap-2.5 rounded-[10px] border border-border-subtle apple-glass px-5 py-4 text-center shadow-[var(--shadow-popover)]">
                <div className="text-[13px] font-semibold text-foreground">
                  没有匹配的图谱节点
                </div>
                <p className="m-0 text-[12px] tabular-nums text-muted-foreground">
                  当前筛选条件下命中 0 / {totalCount} 个节点
                </p>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() =>
                    mode === "wiki" ? resetWikiFilters() : resetBizFilters()
                  }
                >
                  重置筛选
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

  const filterPopover = (
    <Popover open={filterOpen} onOpenChange={setFilterOpen}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={mode === "business" ? "筛选业务图谱" : "筛选知识图谱"}
            className={cn(
              "h-7 gap-1.5 px-2.5 text-[12px]",
              activeFilterCount > 0 &&
                "border-accent-border bg-accent text-accent-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:border-accent-border [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent",
            )}
          >
            <SlidersHorizontal size={13} aria-hidden />
            <span>筛选</span>
            {activeFilterCount > 0 && (
              <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 font-mono text-[12px] font-semibold tabular-nums text-primary-foreground">
                {activeFilterCount}
              </span>
            )}
          </Button>
        }
      />
      <PopoverContent
        align="start"
        className="w-[388px] max-w-[calc(100vw-2rem)] p-4"
      >
        <div className="flex items-center justify-between gap-2">
          <PopoverTitle>
            {mode === "business" ? "业务图谱筛选" : "图谱筛选"}
          </PopoverTitle>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={activeFilterCount === 0}
            onClick={() =>
              mode === "business"
                ? resetBizFilters(false)
                : resetWikiFilters(false)
            }
          >
            重置筛选
          </Button>
        </div>

        {mode === "business" ? (
          <div className="flex flex-col gap-3.5">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[12px] font-medium text-foreground">
                <span>实体类型</span>
                <span className="tabular-nums text-[12px] text-muted-foreground">
                  {bizOpts.nodeKinds.length > 0
                    ? `已选 ${bizOpts.nodeKinds.length} / ${BUSINESS_NODE_KINDS.length}`
                    : "全部显示"}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {BUSINESS_NODE_KINDS.map((kind) => {
                  const checked = bizOpts.nodeKinds.includes(kind);
                  const meta = BIZ_NODE_META[kind];
                  const cnt = bizGraph?.countsByKind[kind] ?? 0;
                  return (
                    <label
                      key={kind}
                      className={cn(
                        "flex cursor-pointer items-center justify-between gap-1.5 rounded-[8px] border px-2 py-1.5 text-[12px] transition-[background-color,border-color,color] duration-[140ms] ease-[var(--ease-out)]",
                        checked
                          ? "border-accent-border/60 bg-accent/70 text-foreground"
                          : "border-transparent bg-transparent text-text-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover",
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <Checkbox
                          aria-label={`实体类型 ${meta.label}`}
                          checked={checked}
                          onCheckedChange={() => toggleBizNodeKind(kind)}
                        />
                        <span
                          className="size-2 shrink-0 rounded-full"
                          style={{ backgroundColor: meta.color }}
                          aria-hidden
                        />
                        <span className="truncate font-medium">
                          {meta.label}
                        </span>
                      </span>
                      <span className="shrink-0 font-mono text-[12px] tabular-nums text-muted-foreground">
                        {cnt}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5 border-t border-border-subtle pt-3">
              <div className="flex items-center justify-between text-[12px] font-medium text-foreground">
                <span>关系类型</span>
                <span className="tabular-nums text-[12px] text-muted-foreground">
                  {bizOpts.edgeTypes.length > 0
                    ? `已选 ${bizOpts.edgeTypes.length} / ${BUSINESS_EDGE_TYPES.length}`
                    : "全部关系"}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {BUSINESS_EDGE_TYPES.map((et) => {
                  const checked = bizOpts.edgeTypes.includes(et);
                  const meta = BIZ_EDGE_META[et];
                  const cnt = bizGraph?.countsByEdgeType[et] ?? 0;
                  return (
                    <label
                      key={et}
                      className={cn(
                        "flex cursor-pointer items-center justify-between gap-1.5 rounded-[8px] border px-2 py-1.5 text-[12px] transition-[background-color,border-color,color] duration-[140ms] ease-[var(--ease-out)]",
                        checked
                          ? "border-accent-border/60 bg-accent/70 text-foreground"
                          : "border-transparent bg-transparent text-text-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover",
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <Checkbox
                          aria-label={`关系类型 ${meta.label}`}
                          checked={checked}
                          onCheckedChange={() => toggleBizEdge(et)}
                        />
                        <span
                          className="size-2 shrink-0 rounded-full"
                          style={{ backgroundColor: meta.color }}
                          aria-hidden
                        />
                        <span className="truncate font-medium">
                          {meta.label}
                        </span>
                      </span>
                      <span className="shrink-0 font-mono text-[12px] tabular-nums text-muted-foreground">
                        {cnt}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-border-subtle pt-3">
              <div className="min-w-0 text-[12px] font-medium text-foreground">
                图谱浏览深度
              </div>
              <SegmentedControl
                aria-label="选择业务图谱跳数深度"
                value={String(bizOpts.depth)}
                onValueChange={(v) => {
                  if (v !== "1" && v !== "2" && v !== "3") return;
                  const nextDepth = Number(v) as 1 | 2 | 3;
                  setBizOpts((s) => ({ ...s, depth: nextDepth }));
                  syncRoute({ depth: nextDepth });
                }}
              >
                {["1", "2", "3"].map((d) => (
                  <SegmentedControlItem
                    key={d}
                    value={d}
                    className="px-2.5 py-1 text-[12px] tabular-nums"
                  >
                    {d} 跳
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
            </div>

            {bizOpts.rootId && (
              <div className="flex items-center justify-between gap-2 rounded-[8px] border border-accent-border bg-accent px-2.5 py-1.5 text-[12px] text-accent-foreground">
                <span className="min-w-0 truncate">
                  中心视图:{" "}
                  {bizNodeMap.get(bizOpts.rootId)?.label ?? bizOpts.rootId}
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  className="h-6 px-1.5 text-[12px] text-accent-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent"
                  onClick={() => {
                    setBizOpts((s) => ({ ...s, rootId: null }));
                    syncRoute({ rootId: null });
                  }}
                >
                  退出中心视图
                </Button>
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-3.5">
            {graph && graph.types.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[12px] font-medium text-foreground">
                  文档类型
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant={ui.type === ALL_TYPES ? "secondary" : "outline"}
                    className="tabular-nums"
                    onClick={() => filter({ type: ALL_TYPES })}
                  >
                    全部 ({graph.nodes.length})
                  </Button>
                  {graph.types.map((t) => (
                    <Button
                      key={t}
                      type="button"
                      size="xs"
                      variant={ui.type === t ? "secondary" : "outline"}
                      className={cn(
                        "gap-1.5 tabular-nums",
                        ui.type === t &&
                          "border-accent-border bg-accent text-accent-foreground",
                      )}
                      onClick={() =>
                        filter({ type: ui.type === t ? ALL_TYPES : t })
                      }
                    >
                      <span
                        className="size-2 rounded-full"
                        style={{
                          backgroundColor: colorForType(t, graph.types),
                        }}
                        aria-hidden
                      />
                      <span>{md.localizeOkfType(t)}</span>
                      <span className="font-mono text-[12px] opacity-80">
                        {typeCounts.get(t) ?? 0}
                      </span>
                    </Button>
                  ))}
                </div>
              </div>
            )}
            {relCounts.typedTotal > 0 && (
              <div className="space-y-1.5 border-t border-border-subtle pt-3">
                <div className="text-[12px] font-medium text-foreground">
                  语义关系
                </div>
                <SegmentedControl
                  aria-label="按语义关系筛选"
                  value={ui.rel}
                  onValueChange={(v) => {
                    if (
                      v === "all" ||
                      v === "supersedes" ||
                      v === "contradicts" ||
                      v === "reinforce"
                    )
                      filter({ rel: v });
                  }}
                >
                  {REL_FILTERS.map(([val, label, dotColor]) => {
                    const cnt = val === "all" ? 0 : relCounts[val];
                    return (
                      <SegmentedControlItem
                        key={val}
                        value={val}
                        className="px-2 py-1 text-[12px]"
                      >
                        {dotColor && (
                          <span
                            className="size-1.5 rounded-full"
                            style={{ backgroundColor: dotColor }}
                            aria-hidden
                          />
                        )}
                        <span>{label}</span>
                        {cnt > 0 && (
                          <span className="font-mono text-[12px] tabular-nums text-muted-foreground">
                            {cnt}
                          </span>
                        )}
                      </SegmentedControlItem>
                    );
                  })}
                </SegmentedControl>
              </div>
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );

  const showDesktopRight =
    mode === "business"
      ? bizPanel !== null
      : Boolean(selectedWiki || (ui.hubOpen && hasWikiNodes));
  const desktopRightPanel =
    mode === "business"
      ? bizPanel === "impact"
        ? impactWorkbenchView
        : bizListView
      : (selectedWikiView ?? wikiHubView);

  const wikiRightActive = Boolean(selectedWiki || ui.hubOpen);
  const bizImpactActive = bizPanel === "impact";
  const bizListActive = bizPanel === "list";

  const countText = hasNodes
    ? `${totalCount} 节点 · ${edgeCount} 关系`
    : undefined;

  const openDocFn = onOpenInWiki ?? onOpenWikiPage;
  const headerActions = (
    <div className="flex items-center gap-1.5">
      {openDocFn && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => openDocFn("")}
          aria-label="返回文档"
        >
          <ArrowLeft size={14} aria-hidden />
          文档
        </Button>
      )}
      <TipBtn
        tip="刷新图谱"
        variant="ghost"
        size="icon-sm"
        aria-disabled={graphBusy}
        className={graphBusy ? "opacity-50" : undefined}
        onClick={() => {
          if (!graphBusy) reloadCurrent();
        }}
        aria-label="刷新知识图谱"
      >
        <RefreshCw
          size={13}
          className={graphBusy ? "animate-spin" : ""}
          aria-hidden
        />
      </TipBtn>
    </div>
  );

  const workspaceBody = (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {graphRefreshWarning && (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-warn-border bg-warn-bg px-4 py-2 text-[12px] text-warn"
        >
          <span className="min-w-0 truncate" title={graphRefreshWarning}>
            {mode === "wiki" ? "知识图谱" : "业务知识图谱"}
            刷新失败，当前保留上次加载的数据。
          </span>
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="h-6 shrink-0 bg-surface px-2"
            onClick={reloadCurrent}
          >
            重试
          </Button>
        </div>
      )}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <R.ResizablePanelGroup
          orientation="horizontal"
          className="min-h-0 flex-1"
        >
          <R.ResizablePanel id="graph-canvas" minSize="42%">
            {canvasStage}
          </R.ResizablePanel>
          {showDesktopRight && desktopRightPanel && (
            <>
              <R.ResizableHandle aria-label="调整图谱与右侧面板宽度" />
              <R.ResizablePanel
                id="graph-inspector"
                defaultSize={
                  mode === "business" && bizPanel === "impact"
                    ? "420px"
                    : "340px"
                }
                minSize="300px"
                maxSize="540px"
              >
                {desktopRightPanel}
              </R.ResizablePanel>
            </>
          )}
        </R.ResizablePanelGroup>
      </div>
    </div>
  );

  const handleRetryKbAccess = () => {
    lastDeniedSigRef.current = "";
    setLocalDeniedScope(null);
    void queryClient.resetQueries({
      queryKey: qk.kbWikiGraph(config, kb.id),
      predicate: (q) => isAccessDeniedError(q.state.error),
    });
    void queryClient.resetQueries({
      queryKey: qk.kbBusinessGraph(config, kb.id),
      predicate: (q) => isAccessDeniedError(q.state.error),
    });
    void queryClient.resetQueries({
      queryKey: impactFamilyKey,
      predicate: (q) => isAccessDeniedError(q.state.error),
    });
    onRetryKbAccess?.();
    void recoverKbCache(queryClient, config, kb.id);
  };

  if (kbDenied) {
    return (
      <PageShell>
        <PageHeader
          icon={mode === "wiki" ? <Network size={16} /> : <Layers size={16} />}
          title={mode === "wiki" ? "知识图谱" : "业务知识图谱"}
          meta={kb.name}
        />
        <PageState
          title="没有访问权限"
          description="当前账号没有查看此知识库图谱数据的权限，请联系工作区管理员或重试。"
          retry={handleRetryKbAccess}
        />
      </PageShell>
    );
  }

  return (
    <PageShell>
      <PageHeader
        className="min-h-[44px] py-1.5"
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
      <Tabs
        value={mode}
        onValueChange={(v) => {
          if (v === "wiki" || v === "business") switchMode(v);
        }}
        className="min-h-0 flex-1 overflow-hidden"
      >
        <PageToolbar className="apple-glass min-h-[40px] gap-2 border-b border-border-subtle/70 bg-surface/90 py-1.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <TabsList aria-label="图谱模式切换" className="h-7">
              <TabsTab value="wiki" className="h-full px-2.5 text-[12px]">
                文档链接图谱
              </TabsTab>
              <TabsTab value="business" className="h-full px-2.5 text-[12px]">
                业务知识图谱
              </TabsTab>
            </TabsList>

            {mode === "business" && (
              <label
                className={cn(
                  "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[8px] border px-2.5 text-[12px] font-medium transition-[background-color,border-color,color] duration-[120ms] ease-[var(--ease-out)]",
                  bizOpts.includeWorkspace
                    ? "border-accent-border bg-accent text-accent-foreground"
                    : "border-border-subtle bg-surface text-text-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:border-border-strong [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-subtle",
                )}
              >
                <Checkbox
                  aria-label="工作区跨库图谱"
                  checked={bizOpts.includeWorkspace}
                  onCheckedChange={(checked) => {
                    const nextWorkspace = !!checked;
                    setBizOpts((s) => ({
                      ...s,
                      includeWorkspace: nextWorkspace,
                    }));
                    syncRoute({ includeWorkspace: nextWorkspace });
                  }}
                />
                <span>跨库工作区</span>
              </label>
            )}

            {(mode === "business" ||
              (hasWikiNodes &&
                ((graph?.types.length ?? 0) > 0 ||
                  relCounts.typedTotal > 0))) &&
              filterPopover}

            {mode === "business" && bizOpts.rootId && (
              <Button
                type="button"
                size="xs"
                variant="secondary"
                onClick={() => {
                  setBizOpts((s) => ({ ...s, rootId: null }));
                  syncRoute({ rootId: null });
                }}
              >
                <X size={12} aria-hidden />
                退出中心视图
              </Button>
            )}
          </div>

          <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
            {(mode === "business" || hasWikiNodes) && (
              <InputGroup className="h-7 w-[220px] bg-surface">
                <Search
                  size={13}
                  className="shrink-0 text-muted-foreground"
                  aria-hidden
                />
                <Input
                  aria-label={
                    mode === "business" ? "筛选业务图谱节点" : "筛选图谱节点"
                  }
                  className="h-6 text-[13px]"
                  value={ui.search}
                  onValueChange={(search) => filter({ search })}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === "Escape") filter({ search: "" });
                    if (e.key === "Enter") {
                      if (mode === "wiki" && matchedWiki.length > 0) {
                        e.preventDefault();
                        focusNode(matchedWiki[0].id);
                      } else if (mode === "business" && matchedBiz.length > 0) {
                        e.preventDefault();
                        focusNode(matchedBiz[0].id);
                      }
                    }
                  }}
                  placeholder={
                    mode === "business"
                      ? "筛选实体、仓库或负责人"
                      : "筛选节点或标签，回车定位"
                  }
                />
                <InputClear
                  aria-label={
                    mode === "business" ? "清空业务节点筛选" : "清空节点筛选"
                  }
                >
                  <X size={11} aria-hidden />
                </InputClear>
              </InputGroup>
            )}

            {mode === "business" ? (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-pressed={bizImpactActive}
                  className={cn(
                    "h-7 px-2.5 text-[12px]",
                    bizImpactActive &&
                      "border-accent-border bg-accent text-accent-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:border-accent-border [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent",
                  )}
                  onClick={() =>
                    setBizPanel((cur) => (cur === "impact" ? null : "impact"))
                  }
                >
                  <GitFork size={13} aria-hidden />
                  变更影响
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-pressed={bizListActive}
                  className={cn(
                    "h-7 px-2.5 text-[12px]",
                    bizListActive &&
                      "border-accent-border bg-accent text-accent-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:border-accent-border [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent",
                  )}
                  onClick={() =>
                    setBizPanel((cur) => (cur === "list" ? null : "list"))
                  }
                >
                  <List size={13} aria-hidden />
                  实体列表
                </Button>
              </>
            ) : (
              hasWikiNodes && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-pressed={wikiRightActive}
                  className={cn(
                    "h-7 px-2.5 text-[12px]",
                    wikiRightActive &&
                      "border-accent-border bg-accent text-accent-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:border-accent-border [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent",
                  )}
                  onClick={() => {
                    if (selectedWiki)
                      patch({ selectedId: null, hubOpen: false });
                    else patch({ hubOpen: !ui.hubOpen });
                  }}
                >
                  {wikiRightActive ? (
                    <PanelRightClose size={13} aria-hidden />
                  ) : (
                    <PanelRightOpen size={13} aria-hidden />
                  )}
                  <span>
                    {selectedWiki
                      ? "节点详情"
                      : isFiltering
                        ? "节点列表"
                        : "关联排行"}
                  </span>
                </Button>
              )
            )}
          </div>
        </PageToolbar>

        <TabsPanel
          value="wiki"
          className={
            mode === "wiki"
              ? "flex min-h-0 flex-1 flex-col overflow-hidden"
              : "hidden"
          }
        >
          {mode === "wiki" ? workspaceBody : null}
        </TabsPanel>
        <TabsPanel
          value="business"
          className={
            mode === "business"
              ? "flex min-h-0 flex-1 flex-col overflow-hidden"
              : "hidden"
          }
        >
          {mode === "business" ? workspaceBody : null}
        </TabsPanel>
      </Tabs>
    </PageShell>
  );
}
