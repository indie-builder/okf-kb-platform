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
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { getGraph } from "@/api";
import { PageHeader, PageShell } from "@/components/layout/PageShell";
import { MarkdownView } from "@/components/MarkdownView";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { ApiConfig, KnowledgeBase, WikiGraph, WikiNode } from "@/types";
import {
  hexToRgba,
  localizeOkfType,
  normalizeWikiPath,
} from "@/utils/markdown";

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

interface SimNode {
  id: string;
  title: string;
  type: string;
  description: string;
  tags: string[];
  status?: string;
  supersededBy?: string;
  deprecated: boolean;
  body: string;
  size: number;
  links: string[];
  backlinks: string[];
  color: string;
  anchor: boolean;
  r: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
}

interface SimEdge {
  source: SimNode;
  target: SimNode;
  relation: EpistemicRelation;
}

interface Camera {
  x: number;
  y: number;
  zoom: number;
}

interface DragState {
  node: SimNode;
  startX: number;
  startY: number;
  moved: boolean;
}

const ALPHA_MIN = 0.003;
const ENERGY_EPSILON = 0.02;
const SETTLE_FRAME_LIMIT = 12;
const DRAG_DEADZONE_PX = 3;
const ALL_TYPES_VALUE = "__all__";
const MAX_FIT_ZOOM = 1.05;

const DEPRECATED_STATUSES = new Set(["deprecated", "archived", "superseded"]);

const VALID_EPISTEMIC_RELATIONS = new Set<EpistemicRelation>([
  "supersedes",
  "contradicts",
  "corroborates",
  "extends",
  "complements",
  "links_to",
]);

const RELATION_FILTER_OPTIONS: ReadonlyArray<{
  value: RelationFilter;
  label: string;
  dotColor?: string;
}> = [
  { value: "all", label: "全部" },
  { value: "supersedes", label: "替代", dotColor: "#4F46E5" },
  { value: "contradicts", label: "冲突", dotColor: "#DC2626" },
  { value: "reinforce", label: "增强", dotColor: "#0D9488" },
];

function readOptionalString(record: object, key: string): string | undefined {
  const value = (record as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : undefined;
}

function readNodeSemanticMeta(node: WikiNode): {
  status?: string;
  supersededBy?: string;
  deprecated: boolean;
} {
  const status = readOptionalString(node, "status");
  const supersededBy = readOptionalString(node, "supersededBy");
  const deprecated = status
    ? DEPRECATED_STATUSES.has(status.toLowerCase())
    : false;
  return { status, supersededBy, deprecated };
}

function readEdgeRelation(edge: WikiGraph["edges"][number]): EpistemicRelation {
  const raw = readOptionalString(edge, "relation");
  if (raw && VALID_EPISTEMIC_RELATIONS.has(raw as EpistemicRelation)) {
    return raw as EpistemicRelation;
  }
  return "links_to";
}

function matchesRelationFilter(
  relation: EpistemicRelation,
  filter: RelationFilter,
): boolean {
  if (filter === "all") return true;
  if (filter === "supersedes") return relation === "supersedes";
  if (filter === "contradicts") return relation === "contradicts";
  return (
    relation === "corroborates" ||
    relation === "extends" ||
    relation === "complements"
  );
}

function formatRelationBadge(relation: EpistemicRelation): string | null {
  if (relation === "supersedes") return "替代";
  if (relation === "contradicts") return "冲突";
  if (relation === "corroborates") return "印证";
  if (relation === "extends") return "扩展";
  if (relation === "complements") return "补充";
  return null;
}

function relationAccentColor(relation: EpistemicRelation): string | null {
  if (relation === "supersedes") return "#4F46E5";
  if (relation === "contradicts") return "#DC2626";
  if (
    relation === "corroborates" ||
    relation === "extends" ||
    relation === "complements"
  ) {
    return "#0D9488";
  }
  return null;
}

const GRAPH_TYPE_PALETTE = [
  "#3B82F6",
  "#0D9488",
  "#7C3AED",
  "#D97706",
  "#E11D48",
  "#0284C7",
  "#059669",
  "#6366F1",
] as const;

const GRAPH_TYPE_COLORS: Record<string, string> = {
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

function graphColorForType(type: string, allTypes?: readonly string[]): string {
  const known = GRAPH_TYPE_COLORS[type.trim().toLowerCase()];
  if (known) return known;
  if (allTypes) {
    const idx = allTypes.indexOf(type);
    if (idx >= 0) return GRAPH_TYPE_PALETTE[idx % GRAPH_TYPE_PALETTE.length];
  }
  let hash = 0;
  for (let i = 0; i < type.length; i += 1) {
    hash = (hash * 31 + type.charCodeAt(i)) >>> 0;
  }
  return GRAPH_TYPE_PALETTE[hash % GRAPH_TYPE_PALETTE.length];
}

function isAnchorNode(node: WikiNode): boolean {
  const lower = node.id.toLowerCase();
  return lower === "index" || lower === "quickstart" || lower === "readme";
}

function computeNodeRadius(size: number, anchor: boolean): number {
  return 5.5 + Math.min(6, (size || 0) / 900) + (anchor ? 2.5 : 0);
}

export function GraphView({
  config,
  kb,
  modeSwitcher,
  onOpenInWiki,
  onNotify,
}: GraphViewProps) {
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(min-width: 1080px)").matches
      : true,
  );
  const [graph, setGraph] = useState<WikiGraph | null>(null);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState(ALL_TYPES_VALUE);
  const [relationFilter, setRelationFilter] = useState<RelationFilter>("all");
  const [darkCanvas, setDarkCanvas] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hubPanelOpen, setHubPanelOpen] = useState(false);
  const [mobilePanelOpen, setMobilePanelOpen] = useState(false);
  const [orphansExpanded, setOrphansExpanded] = useState(false);
  const [hoveredNode, setHoveredNode] = useState<WikiNode | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const zoomLabelRef = useRef<HTMLSpanElement | null>(null);
  const hoverPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  const simNodesRef = useRef<SimNode[]>([]);
  const simEdgesRef = useRef<SimEdge[]>([]);
  const alphaRef = useRef(0);
  const settledFramesRef = useRef(0);
  const rafIdRef = useRef<number | null>(null);
  const cameraRef = useRef<Camera>({ x: 0, y: 0, zoom: 1 });
  const hoveredIdRef = useRef<string | null>(null);
  const selectedIdRef = useRef<string | null>(null);
  const draggingNodeRef = useRef<DragState | null>(null);
  const panningRef = useRef<{
    startX: number;
    startY: number;
    camX: number;
    camY: number;
  } | null>(null);
  const pointerMovedRef = useRef(false);
  const visibleSetRef = useRef<Set<string>>(new Set());
  const relationFilterRef = useRef<RelationFilter>("all");
  const darkCanvasRef = useRef(darkCanvas);
  const needsDrawRef = useRef(false);

  darkCanvasRef.current = darkCanvas;
  selectedIdRef.current = selectedId;
  relationFilterRef.current = relationFilter;

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1080px)");
    const onChange = (event: MediaQueryListEvent) => {
      setIsDesktop(event.matches);
      if (event.matches) setMobilePanelOpen(false);
    };
    setIsDesktop(media.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  const loadGraphData = useCallback(async () => {
    setLoading(true);
    try {
      const data = await getGraph(config, kb.id);
      setGraph(data);
      setSelectedId((prev) =>
        prev && data.nodes.some((n) => n.id === prev) ? prev : null,
      );
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "加载知识图谱失败",
        "error",
      );
    } finally {
      setLoading(false);
    }
  }, [config, kb.id, onNotify]);

  useEffect(() => {
    void loadGraphData();
  }, [loadGraphData]);

  const nodeMap = useMemo(
    () => new Map((graph?.nodes ?? []).map((n) => [n.id, n])),
    [graph],
  );

  const selectedNode = useMemo(
    () => (selectedId ? (nodeMap.get(selectedId) ?? null) : null),
    [selectedId, nodeMap],
  );

  const hubNodes = useMemo(() => {
    const list = [...(graph?.nodes ?? [])];
    list.sort(
      (a, b) =>
        b.links.length +
        b.backlinks.length -
        (a.links.length + a.backlinks.length),
    );
    return list.slice(0, 12);
  }, [graph]);

  const orphanNodes = useMemo(
    () =>
      (graph?.nodes ?? []).filter(
        (n) => n.links.length === 0 && n.backlinks.length === 0,
      ),
    [graph],
  );

  const matchedNodes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return (graph?.nodes ?? []).filter((node) => {
      const hay =
        `${node.title} ${node.id} ${node.tags.join(" ")}`.toLowerCase();
      const okQuery = !q || hay.includes(q);
      const okType = typeFilter === ALL_TYPES_VALUE || node.type === typeFilter;
      return okQuery && okType;
    });
  }, [graph, searchQuery, typeFilter]);

  const visibleIds = useMemo(
    () => new Set(matchedNodes.map((node) => node.id)),
    [matchedNodes],
  );

  const relationCounts = useMemo(() => {
    const counts = {
      supersedes: 0,
      contradicts: 0,
      reinforce: 0,
      typedTotal: 0,
    };
    for (const edge of graph?.edges ?? []) {
      const relation = readEdgeRelation(edge);
      if (relation === "supersedes") {
        counts.supersedes += 1;
        counts.typedTotal += 1;
      } else if (relation === "contradicts") {
        counts.contradicts += 1;
        counts.typedTotal += 1;
      } else if (
        relation === "corroborates" ||
        relation === "extends" ||
        relation === "complements"
      ) {
        counts.reinforce += 1;
        counts.typedTotal += 1;
      }
    }
    return counts;
  }, [graph]);

  const edgeRelationsByPair = useMemo(() => {
    const map = new Map<string, EpistemicRelation>();
    for (const edge of graph?.edges ?? []) {
      const relation = readEdgeRelation(edge);
      if (relation !== "links_to") {
        map.set(`${edge.source}\n${edge.target}`, relation);
      }
    }
    return map;
  }, [graph]);

  const selectedSemantic = useMemo(
    () => (selectedNode ? readNodeSemanticMeta(selectedNode) : null),
    [selectedNode],
  );

  const hoveredSemantic = useMemo(
    () => (hoveredNode ? readNodeSemanticMeta(hoveredNode) : null),
    [hoveredNode],
  );

  const isFiltering =
    searchQuery.trim().length > 0 ||
    typeFilter !== ALL_TYPES_VALUE ||
    relationFilter !== "all";

  const stepPhysics = useCallback((iterations: number): number => {
    const nodes = simNodesRef.current;
    const edges = simEdgesRef.current;
    const count = nodes.length;
    if (count === 0) {
      alphaRef.current = 0;
      return 0;
    }

    const cutoffSq = count > 250 ? 160000 : Infinity;
    let avgEnergy = 0;

    for (let iter = 0; iter < iterations; iter += 1) {
      const alpha = alphaRef.current;
      if (alpha < ALPHA_MIN) {
        alphaRef.current = 0;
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
          let distSq = dx * dx + dy * dy;
          if (distSq > cutoffSq) continue;
          if (distSq < 1) {
            dx = (i - j || 1) * 0.5;
            dy = 0.5;
            distSq = dx * dx + dy * dy;
          }
          const dist = Math.sqrt(distSq);
          const repulse = (6800 / distSq) * alpha;
          const fx = (dx / dist) * repulse;
          const fy = (dy / dist) * repulse;
          a.vx -= fx;
          a.vy -= fy;
          b.vx += fx;
          b.vy += fy;

          const minDist = a.r + b.r + 88;
          if (dist < minDist) {
            const push = ((minDist - dist) / dist) * 0.45;
            a.vx -= dx * push;
            a.vy -= dy * push;
            b.vx += dx * push;
            b.vy += dy * push;
          }
        }
      }

      for (const edge of edges) {
        const dx = edge.target.x - edge.source.x;
        const dy = edge.target.y - edge.source.y;
        const dist = Math.sqrt(dx * dx + dy * dy) || 1;
        const ideal = 210;
        const pull = (dist - ideal) * 0.045 * alpha;
        const fx = (dx / dist) * pull;
        const fy = (dy / dist) * pull;
        edge.source.vx += fx;
        edge.source.vy += fy;
        edge.target.vx -= fx;
        edge.target.vy -= fy;
      }

      const activeDragNode = draggingNodeRef.current?.moved
        ? draggingNodeRef.current.node
        : null;
      let totalEnergy = 0;
      for (const node of nodes) {
        if (node === activeDragNode) {
          node.vx = 0;
          node.vy = 0;
          continue;
        }
        node.vx *= 0.84;
        node.vy *= 0.84;
        node.x += node.vx;
        node.y += node.vy;
        totalEnergy += node.vx * node.vx + node.vy * node.vy;
      }

      avgEnergy = totalEnergy / count;
      alphaRef.current *= 0.988;

      if (activeDragNode !== null) {
        settledFramesRef.current = 0;
      } else if (avgEnergy < ENERGY_EPSILON) {
        settledFramesRef.current += 1;
      } else {
        settledFramesRef.current = 0;
      }

      if (
        activeDragNode === null &&
        (alphaRef.current < ALPHA_MIN ||
          settledFramesRef.current >= SETTLE_FRAME_LIMIT)
      ) {
        alphaRef.current = 0;
        for (const node of nodes) {
          node.vx = 0;
          node.vy = 0;
        }
        break;
      }
    }

    return avgEnergy;
  }, []);

  const drawCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (width === 0 || height === 0) return;

    if (
      canvas.width !== Math.round(width * dpr) ||
      canvas.height !== Math.round(height * dpr)
    ) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }

    const dark = darkCanvasRef.current;
    const cam = cameraRef.current;
    const nodes = simNodesRef.current;
    const edges = simEdgesRef.current;
    const visible = visibleSetRef.current;
    const activeRelationFilter = relationFilterRef.current;
    const activeId = hoveredIdRef.current ?? selectedIdRef.current;

    const filteredEdges =
      activeRelationFilter === "all"
        ? edges
        : edges.filter((e) =>
            matchesRelationFilter(e.relation, activeRelationFilter),
          );

    const relationConnectedIds = new Set<string>();
    if (activeRelationFilter !== "all") {
      for (const e of filteredEdges) {
        if (visible.has(e.source.id) && visible.has(e.target.id)) {
          relationConnectedIds.add(e.source.id);
          relationConnectedIds.add(e.target.id);
        }
      }
    }

    const neighbors = new Set<string>();
    if (activeId) {
      neighbors.add(activeId);
      for (const e of filteredEdges) {
        if (e.source.id === activeId) neighbors.add(e.target.id);
        if (e.target.id === activeId) neighbors.add(e.source.id);
      }
    }

    ctx.save();
    ctx.scale(dpr, dpr);

    ctx.fillStyle = dark ? "#0F0F10" : "#F8FAFC";
    ctx.fillRect(0, 0, width, height);

    const gridStep = 32 * cam.zoom;
    if (gridStep >= 14) {
      ctx.fillStyle = dark
        ? "rgba(255, 255, 255, 0.08)"
        : "rgba(15, 23, 42, 0.09)";
      const offsetX =
        (((width / 2 - cam.x * cam.zoom) % gridStep) + gridStep) % gridStep;
      const offsetY =
        (((height / 2 - cam.y * cam.zoom) % gridStep) + gridStep) % gridStep;
      for (let gx = offsetX; gx < width; gx += gridStep) {
        for (let gy = offsetY; gy < height; gy += gridStep) {
          ctx.fillRect(gx, gy, 1.25, 1.25);
        }
      }
    }

    ctx.translate(width / 2, height / 2);
    ctx.scale(cam.zoom, cam.zoom);
    ctx.translate(-cam.x, -cam.y);

    for (const edge of filteredEdges) {
      const bothVisible =
        visible.has(edge.source.id) && visible.has(edge.target.id);
      const isHighlighted =
        activeId !== null &&
        (edge.source.id === activeId || edge.target.id === activeId);
      const dimmed = !bothVisible || (activeId !== null && !isHighlighted);
      const accent = relationAccentColor(edge.relation);

      ctx.beginPath();
      if (edge.relation === "supersedes") {
        ctx.setLineDash([5, 4]);
      } else {
        ctx.setLineDash([]);
      }
      ctx.moveTo(edge.source.x, edge.source.y);
      ctx.lineTo(edge.target.x, edge.target.y);
      ctx.lineWidth = isHighlighted
        ? (accent ? 2 : 1.8) / Math.sqrt(cam.zoom)
        : (edge.relation === "contradicts" || edge.relation === "supersedes"
            ? 1.35
            : 1.1) / Math.sqrt(cam.zoom);

      if (accent) {
        ctx.strokeStyle = isHighlighted
          ? hexToRgba(accent, dark ? 0.95 : 0.92)
          : dimmed
            ? hexToRgba(accent, dark ? 0.14 : 0.16)
            : hexToRgba(
                accent,
                edge.relation === "supersedes" ||
                  edge.relation === "contradicts"
                  ? dark
                    ? 0.76
                    : 0.72
                  : dark
                    ? 0.62
                    : 0.56,
              );
      } else {
        ctx.strokeStyle = isHighlighted
          ? dark
            ? "rgba(55, 130, 255, 0.9)"
            : "rgba(37, 111, 232, 0.85)"
          : dimmed
            ? dark
              ? "rgba(255, 255, 255, 0.07)"
              : "rgba(148, 163, 184, 0.16)"
            : dark
              ? "rgba(255, 255, 255, 0.22)"
              : "rgba(100, 116, 139, 0.30)";
      }
      ctx.stroke();
      ctx.setLineDash([]);

      const showArrow =
        isHighlighted || (edge.relation === "supersedes" && !dimmed);
      if (showArrow) {
        const dx = edge.target.x - edge.source.x;
        const dy = edge.target.y - edge.source.y;
        const len = Math.sqrt(dx * dx + dy * dy) || 1;
        const tipX = edge.target.x - (dx / len) * (edge.target.r + 3);
        const tipY = edge.target.y - (dy / len) * (edge.target.r + 3);
        const angle = Math.atan2(dy, dx);
        const arrowLen = 7;
        ctx.beginPath();
        ctx.moveTo(tipX, tipY);
        ctx.lineTo(
          tipX - arrowLen * Math.cos(angle - Math.PI / 6),
          tipY - arrowLen * Math.sin(angle - Math.PI / 6),
        );
        ctx.lineTo(
          tipX - arrowLen * Math.cos(angle + Math.PI / 6),
          tipY - arrowLen * Math.sin(angle + Math.PI / 6),
        );
        ctx.closePath();
        ctx.fillStyle = accent
          ? isHighlighted
            ? accent
            : hexToRgba(accent, 0.82)
          : dark
            ? "#3782FF"
            : "#256FE8";
        ctx.fill();
      }
    }

    for (const node of nodes) {
      const isVisible = visible.has(node.id);
      const isSelected = node.id === selectedIdRef.current;
      const isHovered = node.id === hoveredIdRef.current;
      const isNeighbor = activeId !== null && neighbors.has(node.id);
      const inRelationScope =
        activeRelationFilter === "all" || relationConnectedIds.has(node.id);
      const dimmed =
        !isVisible || !inRelationScope || (activeId !== null && !isNeighbor);

      if (isSelected || isHovered) {
        ctx.beginPath();
        ctx.arc(node.x, node.y, node.r + 7, 0, Math.PI * 2);
        ctx.fillStyle = hexToRgba(
          node.color,
          node.deprecated ? 0.14 : dark ? 0.3 : 0.22,
        );
        ctx.fill();
      } else if (!dimmed && dark && !node.deprecated) {
        ctx.beginPath();
        ctx.arc(node.x, node.y, node.r + 3.5, 0, Math.PI * 2);
        ctx.fillStyle = hexToRgba(node.color, 0.14);
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(node.x, node.y, node.r, 0, Math.PI * 2);
      ctx.fillStyle = dimmed
        ? hexToRgba(node.color, node.deprecated ? 0.14 : 0.22)
        : node.deprecated
          ? hexToRgba(node.color, 0.48)
          : node.color;
      ctx.fill();

      ctx.lineWidth = isSelected || isHovered ? 2.2 : 1.4;
      ctx.strokeStyle =
        isSelected || isHovered
          ? dark
            ? "#ffffff"
            : "#0f172a"
          : node.deprecated
            ? dark
              ? "rgba(255, 255, 255, 0.24)"
              : "rgba(100, 116, 139, 0.45)"
            : dark
              ? "rgba(255, 255, 255, 0.35)"
              : "rgba(255, 255, 255, 0.95)";
      ctx.stroke();

      if (node.deprecated) {
        ctx.save();
        ctx.beginPath();
        ctx.setLineDash([3, 3]);
        ctx.arc(node.x, node.y, node.r + 3, 0, Math.PI * 2);
        ctx.lineWidth = 1.25;
        ctx.strokeStyle = dimmed
          ? dark
            ? "rgba(255, 255, 255, 0.16)"
            : "rgba(100, 116, 139, 0.2)"
          : dark
            ? "rgba(203, 213, 225, 0.55)"
            : "rgba(100, 116, 139, 0.62)";
        ctx.stroke();
        ctx.restore();
      }

      const showLabel =
        isVisible &&
        (activeRelationFilter !== "all"
          ? relationConnectedIds.has(node.id) || isSelected || isHovered
          : node.anchor ||
            isSelected ||
            isHovered ||
            isNeighbor ||
            nodes.length <= 28 ||
            cam.zoom >= 1.15);

      if (showLabel) {
        const fontSize = Math.max(10.5, Math.min(13, 12 / Math.sqrt(cam.zoom)));
        ctx.font = `${isSelected || isHovered || node.anchor ? 600 : 500} ${fontSize}px Poppins, "Source Han Sans SC", -apple-system, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const label =
          node.title.length > 22 ? `${node.title.slice(0, 21)}...` : node.title;
        const metrics = ctx.measureText(label);
        const padX = 7 / Math.sqrt(cam.zoom);
        const pillH = fontSize + 7 / Math.sqrt(cam.zoom);
        const pillW = metrics.width + padX * 2;
        const pillX = node.x - pillW / 2;
        const pillY = node.y + node.r + 6 / Math.sqrt(cam.zoom);
        const radius = pillH / 2;

        ctx.beginPath();
        ctx.roundRect(pillX, pillY, pillW, pillH, radius);
        ctx.fillStyle = dimmed
          ? dark
            ? "rgba(15, 15, 16, 0.45)"
            : "rgba(255, 255, 255, 0.5)"
          : node.deprecated
            ? dark
              ? "rgba(15, 15, 16, 0.66)"
              : "rgba(255, 255, 255, 0.72)"
            : dark
              ? "rgba(15, 15, 16, 0.86)"
              : "rgba(255, 255, 255, 0.92)";
        ctx.fill();
        ctx.lineWidth = 1 / Math.sqrt(cam.zoom);
        ctx.strokeStyle =
          isSelected || isHovered
            ? node.color
            : dark
              ? "rgba(255, 255, 255, 0.14)"
              : "rgba(15, 15, 16, 0.12)";
        ctx.stroke();

        ctx.fillStyle = dimmed
          ? dark
            ? "rgba(255, 255, 255, 0.35)"
            : "rgba(15, 15, 16, 0.35)"
          : node.deprecated
            ? dark
              ? "rgba(255, 255, 255, 0.62)"
              : "rgba(71, 85, 105, 0.78)"
            : dark
              ? "#FFFFFF"
              : "#0F0F10";
        ctx.fillText(label, node.x, pillY + pillH / 2);
      }
    }

    if (zoomLabelRef.current) {
      zoomLabelRef.current.textContent = `${Math.round(cam.zoom * 100)}%`;
    }

    ctx.restore();
  }, []);

  const scheduleFrame = useCallback(() => {
    needsDrawRef.current = true;
    if (rafIdRef.current !== null) return;
    const tick = () => {
      rafIdRef.current = null;
      const draggingMoved = draggingNodeRef.current?.moved ?? false;
      const simulating = alphaRef.current >= ALPHA_MIN || draggingMoved;
      if (simulating) {
        stepPhysics(1);
        needsDrawRef.current = true;
      }
      if (needsDrawRef.current) {
        drawCanvas();
        needsDrawRef.current = false;
      }
      if (
        alphaRef.current >= ALPHA_MIN ||
        draggingMoved ||
        needsDrawRef.current
      ) {
        rafIdRef.current = window.requestAnimationFrame(tick);
      }
    };
    rafIdRef.current = window.requestAnimationFrame(tick);
  }, [drawCanvas, stepPhysics]);

  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    visibleSetRef.current = visibleIds;
    scheduleFrame();
  }, [visibleIds, relationFilter, darkCanvas, selectedId, scheduleFrame]);

  const fitView = useCallback(() => {
    const canvas = canvasRef.current;
    const nodes = simNodesRef.current;
    if (!canvas || nodes.length === 0) {
      cameraRef.current = { x: 0, y: 0, zoom: 1 };
      scheduleFrame();
      return;
    }
    const width = canvas.clientWidth || 800;
    const height = canvas.clientHeight || 540;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const n of nodes) {
      if (n.x - n.r < minX) minX = n.x - n.r;
      if (n.x + n.r > maxX) maxX = n.x + n.r;
      if (n.y - n.r < minY) minY = n.y - n.r;
      if (n.y + n.r > maxY) maxY = n.y + n.r;
    }
    const spanX = Math.max(240, maxX - minX + 180);
    const spanY = Math.max(200, maxY - minY + 180);
    const zoom = Math.min(
      MAX_FIT_ZOOM,
      Math.max(0.35, Math.min(width / spanX, height / spanY)),
    );
    cameraRef.current = {
      x: (minX + maxX) / 2,
      y: (minY + maxY) / 2,
      zoom,
    };
    scheduleFrame();
  }, [scheduleFrame]);

  const initSimulation = useCallback(
    (data: WikiGraph) => {
      const goldenAngle = Math.PI * (3 - Math.sqrt(5));
      const nodes: SimNode[] = data.nodes.map((node, index) => {
        const anchor = isAnchorNode(node);
        const semantic = readNodeSemanticMeta(node);
        const radius = anchor ? 0 : 95 * Math.sqrt(index + 1);
        const angle = index * goldenAngle;
        return {
          ...node,
          status: semantic.status,
          supersededBy: semantic.supersededBy,
          deprecated: semantic.deprecated,
          color: graphColorForType(node.type, data.types),
          anchor,
          r: computeNodeRadius(node.size, anchor),
          x: Math.cos(angle) * radius,
          y: Math.sin(angle) * radius,
          vx: 0,
          vy: 0,
        };
      });

      const byId = new Map(nodes.map((n) => [n.id, n]));
      const edges: SimEdge[] = [];
      for (const edge of data.edges) {
        const source = byId.get(edge.source);
        const target = byId.get(edge.target);
        if (source && target) {
          edges.push({ source, target, relation: readEdgeRelation(edge) });
        }
      }

      simNodesRef.current = nodes;
      simEdgesRef.current = edges;
      alphaRef.current = 1;
      settledFramesRef.current = 0;

      const reduced = window.matchMedia(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      const warmup = reduced ? 180 : nodes.length > 300 ? 24 : 65;
      stepPhysics(warmup);
      fitView();
      scheduleFrame();
    },
    [fitView, scheduleFrame, stepPhysics],
  );

  useEffect(() => {
    if (!graph) return;
    initSimulation(graph);
  }, [graph, initSimulation]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;
    const observer = new ResizeObserver(() => {
      scheduleFrame();
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [scheduleFrame]);

  const screenToWorld = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const cam = cameraRef.current;
    return {
      x: (clientX - rect.left - rect.width / 2) / cam.zoom + cam.x,
      y: (clientY - rect.top - rect.height / 2) / cam.zoom + cam.y,
    };
  };

  const findNodeAt = (worldX: number, worldY: number): SimNode | null => {
    const nodes = simNodesRef.current;
    const visible = visibleSetRef.current;
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
      const n = nodes[i];
      if (!visible.has(n.id)) continue;
      const dx = worldX - n.x;
      const dy = worldY - n.y;
      const hitRadius = n.r + 5 / cameraRef.current.zoom;
      if (dx * dx + dy * dy <= hitRadius * hitRadius) return n;
    }
    return null;
  };

  const positionTooltip = (clientX: number, clientY: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    const containerW = rect?.width ?? 600;
    const containerH = rect?.height ?? 420;
    const tipW = tooltipRef.current?.offsetWidth || 230;
    const tipH = tooltipRef.current?.offsetHeight || 68;
    const rawX = clientX - (rect?.left ?? 0) + 14;
    const rawY = clientY - (rect?.top ?? 0) - 12;
    const x = Math.max(
      12,
      Math.min(rawX, Math.max(12, containerW - tipW - 12)),
    );
    const y = Math.max(
      12,
      Math.min(rawY, Math.max(12, containerH - tipH - 12)),
    );
    hoverPosRef.current = { x, y };
    if (tooltipRef.current) {
      tooltipRef.current.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
    }
  };

  const handleDoubleClick = (event: React.MouseEvent<HTMLCanvasElement>) => {
    const world = screenToWorld(event.clientX, event.clientY);
    const hit = findNodeAt(world.x, world.y);
    if (hit) {
      onOpenInWiki(`${hit.id}.md`);
    }
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const world = screenToWorld(event.clientX, event.clientY);
    const hit = findNodeAt(world.x, world.y);
    pointerMovedRef.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
    if (hit) {
      draggingNodeRef.current = {
        node: hit,
        startX: event.clientX,
        startY: event.clientY,
        moved: false,
      };
    } else {
      panningRef.current = {
        startX: event.clientX,
        startY: event.clientY,
        camX: cameraRef.current.x,
        camY: cameraRef.current.y,
      };
    }
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const world = screenToWorld(event.clientX, event.clientY);
    if (draggingNodeRef.current) {
      const drag = draggingNodeRef.current;
      const dist = Math.hypot(
        event.clientX - drag.startX,
        event.clientY - drag.startY,
      );
      if (!drag.moved && dist <= DRAG_DEADZONE_PX) {
        return;
      }
      drag.moved = true;
      pointerMovedRef.current = true;
      drag.node.x = world.x;
      drag.node.y = world.y;
      settledFramesRef.current = 0;
      alphaRef.current = Math.max(alphaRef.current, 0.22);
      scheduleFrame();
      return;
    }
    if (panningRef.current) {
      const dx = event.clientX - panningRef.current.startX;
      const dy = event.clientY - panningRef.current.startY;
      if (Math.hypot(dx, dy) > DRAG_DEADZONE_PX) {
        pointerMovedRef.current = true;
      }
      cameraRef.current = {
        ...cameraRef.current,
        x: panningRef.current.camX - dx / cameraRef.current.zoom,
        y: panningRef.current.camY - dy / cameraRef.current.zoom,
      };
      scheduleFrame();
      return;
    }
    const hit = findNodeAt(world.x, world.y);
    const nextHover = hit ? hit.id : null;
    if (hit) {
      positionTooltip(event.clientX, event.clientY);
    }
    if (nextHover !== hoveredIdRef.current) {
      hoveredIdRef.current = nextHover;
      setHoveredNode(hit);
      scheduleFrame();
    }
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const wasDragging = draggingNodeRef.current;
    draggingNodeRef.current = null;
    panningRef.current = null;
    if (!pointerMovedRef.current) {
      if (wasDragging) {
        setSelectedId(wasDragging.node.id);
        if (!isDesktop) setMobilePanelOpen(true);
      } else {
        const world = screenToWorld(event.clientX, event.clientY);
        const hit = findNodeAt(world.x, world.y);
        setSelectedId(hit ? hit.id : null);
        if (hit && !isDesktop) setMobilePanelOpen(true);
      }
    }
    scheduleFrame();
  };

  const handleWheel = (event: React.WheelEvent<HTMLCanvasElement>) => {
    event.preventDefault();
    const factor = event.deltaY < 0 ? 1.12 : 0.89;
    const cam = cameraRef.current;
    const nextZoom = Math.min(3.5, Math.max(0.25, cam.zoom * factor));
    const before = screenToWorld(event.clientX, event.clientY);
    cameraRef.current = { ...cam, zoom: nextZoom };
    const after = screenToWorld(event.clientX, event.clientY);
    cameraRef.current = {
      x: cam.x + (before.x - after.x),
      y: cam.y + (before.y - after.y),
      zoom: nextZoom,
    };
    scheduleFrame();
  };

  const focusNode = useCallback(
    (id: string) => {
      setSelectedId(id);
      if (!isDesktop) setMobilePanelOpen(true);
      const sim = simNodesRef.current.find((n) => n.id === id);
      if (sim) {
        cameraRef.current = {
          x: sim.x,
          y: sim.y,
          zoom: Math.max(cameraRef.current.zoom, 1.05),
        };
        scheduleFrame();
      }
    },
    [isDesktop, scheduleFrame],
  );

  const zoomBy = useCallback(
    (factor: number) => {
      cameraRef.current = {
        ...cameraRef.current,
        zoom: Math.min(3.5, Math.max(0.25, cameraRef.current.zoom * factor)),
      };
      scheduleFrame();
    },
    [scheduleFrame],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        target?.isContentEditable
      ) {
        return;
      }
      if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        zoomBy(1.22);
      } else if (event.key === "-" || event.key === "_") {
        event.preventDefault();
        zoomBy(0.82);
      } else if (event.key === "0") {
        event.preventDefault();
        fitView();
      } else if (event.key === "Escape") {
        setSelectedId(null);
        setMobilePanelOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [zoomBy, fitView]);

  const visibleOrphans = orphansExpanded
    ? orphanNodes
    : orphanNodes.slice(0, 4);

  const rightPanelContent = selectedNode ? (
    <div className="flex h-full min-h-0 flex-col bg-white">
      <div className="flex flex-col gap-3 border-b border-[#EAECEF] px-5 py-4">
        <div className="flex items-start justify-between gap-2.5">
          <div className="min-w-0 flex-1">
            <div className="mb-1.5 flex flex-wrap items-center gap-2">
              <span
                className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11.5px] font-semibold"
                style={{
                  backgroundColor: hexToRgba(
                    graphColorForType(selectedNode.type, graph?.types),
                    0.12,
                  ),
                  color: graphColorForType(selectedNode.type, graph?.types),
                }}
              >
                <span
                  className="size-1.5 rounded-full"
                  style={{
                    backgroundColor: graphColorForType(
                      selectedNode.type,
                      graph?.types,
                    ),
                  }}
                  aria-hidden="true"
                />
                {localizeOkfType(selectedNode.type)}
              </span>
              {selectedSemantic?.deprecated && (
                <span className="inline-flex items-center rounded-md border border-dashed border-[#CBD5E1] bg-[#F8FAFC] px-1.5 py-0.5 text-[11px] font-medium text-[#64748B]">
                  已废弃
                </span>
              )}
              <span className="font-mono text-[11.5px] tabular-nums text-[#6B7280]">
                {selectedNode.links.length + selectedNode.backlinks.length}{" "}
                项关联
              </span>
            </div>
            <h2 className="m-0 text-[16px] font-bold leading-snug tracking-[-0.015em] text-[#0F0F10]">
              {selectedNode.title}
            </h2>
            {selectedSemantic?.deprecated && selectedSemantic.supersededBy && (
              <div className="mt-1.5 flex items-center gap-1.5 text-[12px] text-[#64748B]">
                <span>被</span>
                <button
                  type="button"
                  onClick={() => {
                    const replacementId = selectedSemantic.supersededBy ?? "";
                    if (nodeMap.has(replacementId)) {
                      focusNode(replacementId);
                    } else {
                      onOpenInWiki(
                        replacementId.endsWith(".md")
                          ? replacementId
                          : `${replacementId}.md`,
                      );
                    }
                  }}
                  className="cursor-pointer font-medium text-[#4F46E5] hover:underline"
                >
                  {nodeMap.get(selectedSemantic.supersededBy)?.title ??
                    selectedSemantic.supersededBy}
                </button>
                <span>替代</span>
              </div>
            )}
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => {
              setSelectedId(null);
              if (!isDesktop) setMobilePanelOpen(false);
            }}
            aria-label="关闭节点详情侧栏"
          >
            <X size={15} aria-hidden="true" />
          </Button>
        </div>

        {selectedNode.description && (
          <p className="m-0 text-[13px] leading-relaxed text-[#4B5563]">
            {selectedNode.description}
          </p>
        )}

        {selectedNode.tags.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {selectedNode.tags.map((tag) => (
              <span
                key={tag}
                className="rounded-md bg-[#F3F4F6] px-2 py-0.5 text-[11px] font-medium text-[#4B5563]"
              >
                #{tag}
              </span>
            ))}
          </div>
        )}

        <Button
          size="sm"
          className="w-full"
          onClick={() => onOpenInWiki(`${selectedNode.id}.md`)}
        >
          <BookOpen size={13} aria-hidden="true" />
          阅读完整文档
        </Button>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="px-5 py-4 pb-8">
          {(selectedNode.links.length > 0 ||
            selectedNode.backlinks.length > 0) && (
            <div className="mb-5 flex flex-col gap-4 border-b border-[#EAECEF] pb-5">
              {selectedNode.links.length > 0 && (
                <div className="flex flex-col gap-1">
                  <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[#0F0F10]">
                    <ArrowUpRight
                      size={13}
                      className="text-[#3782FF]"
                      aria-hidden="true"
                    />
                    <span>引用文档（出链 {selectedNode.links.length}）</span>
                  </div>
                  <div className="flex flex-col divide-y divide-[#F1F2F4]">
                    {selectedNode.links.map((id) => {
                      const target = nodeMap.get(id);
                      const relation = edgeRelationsByPair.get(
                        `${selectedNode.id}\n${id}`,
                      );
                      const relationLabel = relation
                        ? formatRelationBadge(relation)
                        : null;
                      const relationColor = relation
                        ? relationAccentColor(relation)
                        : null;
                      return (
                        <Button
                          key={id}
                          variant="ghost"
                          className="h-auto w-full justify-between gap-2 rounded-none px-1.5 py-2 text-left text-[12.5px] font-medium text-[#0F0F10] hover:bg-[#FAFAFB] hover:text-[#1B5FD6]"
                          onClick={() => focusNode(id)}
                        >
                          <span className="truncate">
                            {target?.title ?? id}
                          </span>
                          <span className="flex shrink-0 items-center gap-1.5">
                            {relationLabel && relationColor && (
                              <span
                                className="rounded px-1.5 py-0.5 text-[10.5px] font-medium"
                                style={{
                                  backgroundColor: hexToRgba(
                                    relationColor,
                                    0.1,
                                  ),
                                  color: relationColor,
                                }}
                              >
                                {relationLabel}
                              </span>
                            )}
                            {target && (
                              <span className="text-[11px] font-normal text-[#6B7280]">
                                {localizeOkfType(target.type)}
                              </span>
                            )}
                          </span>
                        </Button>
                      );
                    })}
                  </div>
                </div>
              )}

              {selectedNode.backlinks.length > 0 && (
                <div className="flex flex-col gap-1">
                  <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[#0F0F10]">
                    <ArrowDownLeft
                      size={13}
                      className="text-[#00C352]"
                      aria-hidden="true"
                    />
                    <span>
                      反向引用（入链 {selectedNode.backlinks.length}）
                    </span>
                  </div>
                  <div className="flex flex-col divide-y divide-[#F1F2F4]">
                    {selectedNode.backlinks.map((id) => {
                      const target = nodeMap.get(id);
                      const relation = edgeRelationsByPair.get(
                        `${id}\n${selectedNode.id}`,
                      );
                      const relationLabel = relation
                        ? formatRelationBadge(relation)
                        : null;
                      const relationColor = relation
                        ? relationAccentColor(relation)
                        : null;
                      return (
                        <Button
                          key={id}
                          variant="ghost"
                          className="h-auto w-full justify-between gap-2 rounded-none px-1.5 py-2 text-left text-[12.5px] font-medium text-[#0F0F10] hover:bg-[#FAFAFB] hover:text-[#1B5FD6]"
                          onClick={() => focusNode(id)}
                        >
                          <span className="truncate">
                            {target?.title ?? id}
                          </span>
                          <span className="flex shrink-0 items-center gap-1.5">
                            {relationLabel && relationColor && (
                              <span
                                className="rounded px-1.5 py-0.5 text-[10.5px] font-medium"
                                style={{
                                  backgroundColor: hexToRgba(
                                    relationColor,
                                    0.1,
                                  ),
                                  color: relationColor,
                                }}
                              >
                                {relationLabel}
                              </span>
                            )}
                            {target && (
                              <span className="text-[11px] font-normal text-[#6B7280]">
                                {localizeOkfType(target.type)}
                              </span>
                            )}
                          </span>
                        </Button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="mb-2 text-[12px] font-semibold text-[#4B5563]">
            内容预览
          </div>
          <MarkdownView
            markdown={selectedNode.body}
            currentPath={`${selectedNode.id}.md`}
            omitLeadingTitle={selectedNode.title}
            omitLeadingDescription={selectedNode.description}
            compact
            onNavigateWiki={(targetPath, section) => {
              const targetId = normalizeWikiPath(targetPath).replace(
                /\.md$/i,
                "",
              );
              if (nodeMap.has(targetId)) {
                focusNode(targetId);
              } else {
                onOpenInWiki(targetPath, section);
              }
            }}
          />
        </div>
      </ScrollArea>
    </div>
  ) : graph && graph.nodes.length > 0 ? (
    <div className="flex h-full min-h-0 flex-col bg-white">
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
                <AlertCircle size={13} aria-hidden="true" />
                <span>{orphanNodes.length} 篇孤立文档尚未建立互链</span>
              </div>
              {orphanNodes.length > 4 && (
                <button
                  type="button"
                  onClick={() => setOrphansExpanded((prev) => !prev)}
                  className="shrink-0 cursor-pointer text-[11px] font-medium text-[#9A4A00] hover:underline"
                >
                  {orphansExpanded
                    ? "收起"
                    : `展开全部 (${orphanNodes.length})`}
                </button>
              )}
            </div>
            <div className="flex max-h-36 flex-wrap gap-1 overflow-y-auto">
              {visibleOrphans.map((node) => (
                <Button
                  key={node.id}
                  variant="ghost"
                  size="xs"
                  className="h-5 rounded bg-white/85 px-1.5 text-[11px] text-[#9A4A00] hover:bg-white"
                  onClick={() => focusNode(node.id)}
                >
                  {node.title}
                </Button>
              ))}
            </div>
          </div>
        </div>
      )}

      <ScrollArea className="min-h-0 flex-1">
        <div className="divide-y divide-[#EAECEF]">
          {hubNodes.map((node) => {
            const degree = node.links.length + node.backlinks.length;
            return (
              <Button
                key={node.id}
                variant="ghost"
                className="flex h-auto w-full items-center justify-between gap-3 rounded-none px-4 py-2.5 text-left hover:bg-[#FAFAFB]"
                onClick={() => focusNode(node.id)}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className="size-2 shrink-0 rounded-full"
                    style={{
                      backgroundColor: graphColorForType(
                        node.type,
                        graph.types,
                      ),
                    }}
                    aria-hidden="true"
                  />
                  <span className="truncate text-[13px] font-medium text-[#0F0F10]">
                    {node.title}
                  </span>
                </div>
                <span className="shrink-0 whitespace-nowrap font-mono text-[12px] tabular-nums text-[#6B7280]">
                  {degree} 关联
                </span>
              </Button>
            );
          })}
        </div>
      </ScrollArea>
    </div>
  ) : null;

  const canvasArea = (
    <div
      className={cn(
        "relative h-full min-h-0 min-w-0 flex-1 overflow-hidden",
        darkCanvas ? "bg-[#0F0F10]" : "bg-[#F8FAFC]",
      )}
      ref={containerRef}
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
      ) : !graph || graph.nodes.length === 0 ? (
        <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center text-[#6B7280]">
          <Network size={28} className="text-[#9CA3AF]" aria-hidden="true" />
          <h3
            className={cn(
              "m-0 text-[15px] font-semibold",
              darkCanvas ? "text-white" : "text-[#0F0F10]",
            )}
          >
            当前知识库尚无图谱节点
          </h3>
          <p className="m-0 max-w-md text-[13px]">
            新增或编译包含页面互链的知识文档后，将自动呈现知识拓扑关系。
          </p>
          <Button size="sm" onClick={() => onOpenInWiki("")}>
            <BookOpen size={13} aria-hidden="true" />
            前往知识文档
          </Button>
        </div>
      ) : (
        <>
          <canvas
            ref={canvasRef}
            aria-label={`${kb.name} 知识图谱画布，包含 ${graph.nodes.length} 个节点和 ${graph.edges.length} 条关系`}
            className="block size-full cursor-grab active:cursor-grabbing"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onDoubleClick={handleDoubleClick}
            onPointerLeave={() => {
              hoveredIdRef.current = null;
              setHoveredNode(null);
              scheduleFrame();
            }}
            onWheel={handleWheel}
          />

          {graph.types.length > 0 && (
            <div
              aria-label="按文档类型筛选图谱"
              className={cn(
                "absolute top-3.5 left-4 z-5 flex max-w-[calc(100%-2rem)] items-center gap-1 overflow-x-auto rounded-xl border p-1 backdrop-blur-sm",
                darkCanvas
                  ? "border-[#303032] bg-[#161617]/90 shadow-[0_8px_24px_-4px_rgba(0,0,0,0.45)]"
                  : "border-[#EAECEF] bg-white/92 shadow-[0_8px_24px_-4px_rgba(15,15,16,0.08)]",
              )}
            >
              <Button
                variant="ghost"
                size="xs"
                className={cn(
                  "h-6 shrink-0 rounded-lg px-2 text-[11.5px]",
                  typeFilter === ALL_TYPES_VALUE
                    ? darkCanvas
                      ? "bg-white/15 font-medium text-white"
                      : "bg-[#ECEFF4] font-medium text-[#0F0F10]"
                    : darkCanvas
                      ? "text-white/70 hover:bg-white/10 hover:text-white"
                      : "text-[#4B5563] hover:bg-[#F3F4F6] hover:text-[#0F0F10]",
                )}
                onClick={() => setTypeFilter(ALL_TYPES_VALUE)}
              >
                全部 ({graph.nodes.length})
              </Button>
              {graph.types.map((t) => {
                const active = typeFilter === t;
                return (
                  <Button
                    key={t}
                    variant="ghost"
                    size="xs"
                    className={cn(
                      "h-6 shrink-0 gap-1.5 rounded-lg px-2 text-[11.5px]",
                      active
                        ? "bg-[#E6F0FF] font-medium text-[#1B5FD6] hover:bg-[#E6F0FF]"
                        : darkCanvas
                          ? "text-white/75 hover:bg-white/10 hover:text-white"
                          : "text-[#4B5563] hover:bg-[#F3F4F6] hover:text-[#0F0F10]",
                    )}
                    onClick={() =>
                      setTypeFilter((prev) =>
                        prev === t ? ALL_TYPES_VALUE : t,
                      )
                    }
                  >
                    <span
                      className="size-2 rounded-[3px]"
                      style={{
                        backgroundColor: graphColorForType(t, graph.types),
                      }}
                      aria-hidden="true"
                    />
                    <span>{localizeOkfType(t)}</span>
                  </Button>
                );
              })}
            </div>
          )}

          {isFiltering && matchedNodes.length === 0 && (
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
                  onClick={() => {
                    setSearchQuery("");
                    setTypeFilter(ALL_TYPES_VALUE);
                    setRelationFilter("all");
                  }}
                >
                  重置筛选条件
                </Button>
              </div>
            </div>
          )}

          {hoveredNode && (
            <div
              ref={tooltipRef}
              className={cn(
                "pointer-events-none absolute top-0 left-0 z-6 max-w-[260px] rounded-xl border px-3 py-2 will-change-transform",
                darkCanvas
                  ? "border-[#303032] bg-[#161617] text-white shadow-[0_12px_28px_-4px_rgba(0,0,0,0.45)]"
                  : "border-[#EAECEF] bg-white text-[#0F0F10] shadow-[0_12px_28px_-4px_rgba(15,15,16,0.14)]",
              )}
              style={{
                transform: `translate3d(${Math.round(hoverPosRef.current.x)}px, ${Math.round(hoverPosRef.current.y)}px, 0)`,
              }}
            >
              <div className="flex items-center gap-1.5">
                <div className="truncate text-[13px] font-semibold">
                  {hoveredNode.title}
                </div>
                {hoveredSemantic?.deprecated && (
                  <span
                    className={cn(
                      "shrink-0 rounded border border-dashed px-1 py-0.25 text-[10px] font-medium",
                      darkCanvas
                        ? "border-white/25 text-white/70"
                        : "border-[#CBD5E1] text-[#64748B]",
                    )}
                  >
                    已废弃
                  </span>
                )}
              </div>
              {hoveredSemantic?.deprecated && hoveredSemantic.supersededBy && (
                <div
                  className={cn(
                    "mt-0.5 truncate text-[11px]",
                    darkCanvas ? "text-[#A5B4FC]" : "text-[#4F46E5]",
                  )}
                >
                  被{" "}
                  {nodeMap.get(hoveredSemantic.supersededBy)?.title ??
                    hoveredSemantic.supersededBy}{" "}
                  替代
                </div>
              )}
              <div
                className={cn(
                  "mt-0.5 flex justify-between gap-2.5 text-[11.5px]",
                  darkCanvas ? "text-white/70" : "text-[#6B7280]",
                )}
              >
                <span>{localizeOkfType(hoveredNode.type)}</span>
                <span className="font-mono tabular-nums">
                  出链 {hoveredNode.links.length} · 入链{" "}
                  {hoveredNode.backlinks.length}
                </span>
              </div>
            </div>
          )}

          <div
            aria-label="图谱画布控制"
            className={cn(
              "absolute right-4 bottom-4 z-5 inline-flex items-center gap-0.5 rounded-xl border p-1",
              darkCanvas
                ? "border-[#303032] bg-[#161617]/95 shadow-[0_8px_24px_-4px_rgba(0,0,0,0.5)]"
                : "border-[#EAECEF] bg-white/95 shadow-[0_8px_24px_-4px_rgba(15,15,16,0.12)]",
            )}
          >
            <span
              ref={zoomLabelRef}
              className={cn(
                "px-2 font-mono text-[11px] tabular-nums",
                darkCanvas ? "text-white/65" : "text-[#6B7280]",
              )}
            >
              100%
            </span>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className={cn(
                      "size-7 rounded-lg",
                      darkCanvas
                        ? "text-white/80 hover:bg-[#262626] hover:text-white"
                        : "text-[#4B5563] hover:bg-[#F3F4F6] hover:text-[#0F0F10]",
                    )}
                    onClick={() => zoomBy(1.22)}
                    aria-label="放大图谱"
                  >
                    <ZoomIn size={14} aria-hidden="true" />
                  </Button>
                }
              />
              <TooltipContent>放大 (+)</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className={cn(
                      "size-7 rounded-lg",
                      darkCanvas
                        ? "text-white/80 hover:bg-[#262626] hover:text-white"
                        : "text-[#4B5563] hover:bg-[#F3F4F6] hover:text-[#0F0F10]",
                    )}
                    onClick={() => zoomBy(0.82)}
                    aria-label="缩小图谱"
                  >
                    <ZoomOut size={14} aria-hidden="true" />
                  </Button>
                }
              />
              <TooltipContent>缩小 (-)</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className={cn(
                      "size-7 rounded-lg",
                      darkCanvas
                        ? "text-white/80 hover:bg-[#262626] hover:text-white"
                        : "text-[#4B5563] hover:bg-[#F3F4F6] hover:text-[#0F0F10]",
                    )}
                    onClick={fitView}
                    aria-label="自适应画布"
                  >
                    <Maximize2 size={14} aria-hidden="true" />
                  </Button>
                }
              />
              <TooltipContent>适应画布 (0)</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className={cn(
                      "size-7 rounded-lg",
                      darkCanvas
                        ? "text-white/80 hover:bg-[#262626] hover:text-white"
                        : "text-[#4B5563] hover:bg-[#F3F4F6] hover:text-[#0F0F10]",
                    )}
                    onClick={() => {
                      if (graph) initSimulation(graph);
                    }}
                    aria-label="重新计算力导向布局"
                  >
                    <Sparkles size={14} aria-hidden="true" />
                  </Button>
                }
              />
              <TooltipContent>重新布局</TooltipContent>
            </Tooltip>

            <div
              className={cn(
                "mx-1 h-4 w-px",
                darkCanvas ? "bg-[#303032]" : "bg-[#EAECEF]",
              )}
              aria-hidden="true"
            />

            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className={cn(
                      "size-7 rounded-lg",
                      darkCanvas
                        ? "text-white/80 hover:bg-[#262626] hover:text-white"
                        : "text-[#4B5563] hover:bg-[#F3F4F6] hover:text-[#0F0F10]",
                    )}
                    onClick={() => setDarkCanvas((d) => !d)}
                    aria-label={darkCanvas ? "切换浅色画布" : "切换深色画布"}
                  >
                    {darkCanvas ? (
                      <Sun size={14} aria-hidden="true" />
                    ) : (
                      <Moon size={14} aria-hidden="true" />
                    )}
                  </Button>
                }
              />
              <TooltipContent>
                {darkCanvas ? "浅色画布" : "深色画布"}
              </TooltipContent>
            </Tooltip>
          </div>
        </>
      )}
    </div>
  );

  const showDesktopRightPanel =
    isDesktop &&
    Boolean(selectedNode || (hubPanelOpen && graph && graph.nodes.length > 0));

  const rightPanelActive = isDesktop
    ? Boolean(selectedNode || hubPanelOpen)
    : mobilePanelOpen;

  return (
    <PageShell>
      <PageHeader
        icon={modeSwitcher ? <BookOpen size={16} /> : <Network size={16} />}
        title={modeSwitcher ? "知识文档" : "知识图谱"}
        count={
          !modeSwitcher && graph
            ? `${graph.nodes.length} 节点 · ${graph.edges.length} 关系`
            : undefined
        }
        meta={
          <>
            {modeSwitcher}
            {modeSwitcher && graph && (
              <span className="shrink-0 rounded-full bg-[#F3F4F6] px-2 py-0.5 font-mono text-[12px] font-medium tabular-nums text-[#6B7280]">
                {graph.nodes.length} 节点 · {graph.edges.length} 关系
              </span>
            )}
            {isFiltering && graph ? (
              <Badge
                variant={matchedNodes.length === 0 ? "warning" : "accent"}
                className="font-mono tabular-nums"
              >
                {matchedNodes.length} / {graph.nodes.length} 节点
              </Badge>
            ) : !modeSwitcher ? (
              <span className="text-[12px] text-[#6B7280]">{kb.name}</span>
            ) : null}
          </>
        }
        actions={
          <>
            {modeSwitcher && (
              <span className="hidden max-[640px]:inline-flex">
                {modeSwitcher}
              </span>
            )}
            {graph && graph.nodes.length > 0 && (
              <div
                role="group"
                aria-label="按语义关系筛选"
                className="inline-flex h-7 items-center rounded-lg border border-[#EAECEF] bg-[#F8FAFC] p-0.5 max-[780px]:hidden"
              >
                {RELATION_FILTER_OPTIONS.map((option) => {
                  const active = relationFilter === option.value;
                  const count =
                    option.value === "supersedes"
                      ? relationCounts.supersedes
                      : option.value === "contradicts"
                        ? relationCounts.contradicts
                        : option.value === "reinforce"
                          ? relationCounts.reinforce
                          : 0;
                  const showCount =
                    relationCounts.typedTotal > 0 &&
                    option.value !== "all" &&
                    count > 0;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setRelationFilter(option.value)}
                      className={cn(
                        "inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-2 text-[11.5px] transition-colors",
                        active
                          ? "bg-white font-medium text-[#0F0F10] shadow-[0_1px_2px_rgba(15,23,42,0.06)]"
                          : "text-[#64748B] hover:text-[#0F0F10]",
                      )}
                    >
                      {option.dotColor && (
                        <span
                          className="size-1.5 rounded-full"
                          style={{ backgroundColor: option.dotColor }}
                          aria-hidden="true"
                        />
                      )}
                      <span>{option.label}</span>
                      {showCount && (
                        <span className="font-mono text-[10.5px] tabular-nums text-[#6B7280]">
                          {count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
            <InputGroup className="h-7 w-[220px] bg-white max-[640px]:w-[150px]">
              <Search
                size={13}
                className="shrink-0 text-[#6B7280]"
                aria-hidden="true"
              />
              <Input
                aria-label="筛选图谱节点"
                className="h-7 text-[12.5px]"
                value={searchQuery}
                onValueChange={setSearchQuery}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && matchedNodes.length > 0) {
                    event.preventDefault();
                    focusNode(matchedNodes[0].id);
                  }
                }}
                placeholder="筛选节点或标签 (↵定位)..."
              />
              <InputClear aria-label="清空节点筛选">
                <X size={11} aria-hidden="true" />
              </InputClear>
            </InputGroup>

            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="outline"
                    size="icon-sm"
                    disabled={loading}
                    onClick={() => void loadGraphData()}
                    aria-label="刷新知识图谱"
                  >
                    <RefreshCw
                      size={13}
                      className={loading ? "animate-spin" : ""}
                      aria-hidden="true"
                    />
                  </Button>
                }
              />
              <TooltipContent>刷新图谱</TooltipContent>
            </Tooltip>

            {graph && graph.nodes.length > 0 && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant={rightPanelActive ? "secondary" : "outline"}
                      size="xs"
                      onClick={() => {
                        if (isDesktop) {
                          if (selectedNode) {
                            setSelectedId(null);
                            setHubPanelOpen(false);
                          } else {
                            setHubPanelOpen((prev) => !prev);
                          }
                        } else {
                          setMobilePanelOpen((prev) => !prev);
                        }
                      }}
                      aria-pressed={rightPanelActive}
                      aria-label={
                        selectedNode ? "切换节点详情" : "切换关联排行"
                      }
                    >
                      {rightPanelActive ? (
                        <PanelRightClose size={13} aria-hidden="true" />
                      ) : (
                        <PanelRightOpen size={13} aria-hidden="true" />
                      )}
                      <span className="max-[640px]:hidden">
                        {selectedNode ? "节点详情" : "关联排行"}
                      </span>
                    </Button>
                  }
                />
                <TooltipContent>
                  {selectedNode ? "收起节点详情" : "关联排行"}
                </TooltipContent>
              </Tooltip>
            )}
          </>
        }
      />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {isDesktop ? (
          <ResizablePanelGroup
            orientation="horizontal"
            className="min-h-0 flex-1"
          >
            <ResizablePanel id="graph-canvas" minSize="50%">
              {canvasArea}
            </ResizablePanel>
            {showDesktopRightPanel && (
              <>
                <ResizableHandle />
                <ResizablePanel
                  id="graph-inspector"
                  defaultSize={selectedNode ? "390px" : "320px"}
                  minSize="280px"
                  maxSize="520px"
                >
                  {rightPanelContent}
                </ResizablePanel>
              </>
            )}
          </ResizablePanelGroup>
        ) : (
          canvasArea
        )}
      </div>

      {!isDesktop && (
        <Sheet
          open={mobilePanelOpen && rightPanelContent !== null}
          onOpenChange={(open) => {
            setMobilePanelOpen(open);
            if (!open && selectedNode) setSelectedId(null);
          }}
        >
          <SheetContent
            side="right"
            showCloseButton={false}
            className="w-[360px] max-w-[92vw] gap-0 p-0"
          >
            <SheetHeader className="sr-only">
              <SheetTitle>
                {selectedNode ? selectedNode.title : "关联排行"}
              </SheetTitle>
              <SheetDescription>查看节点详情与关联排行</SheetDescription>
            </SheetHeader>
            {rightPanelContent}
          </SheetContent>
        </Sheet>
      )}
    </PageShell>
  );
}
