import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  Maximize2,
  Moon,
  RefreshCw,
  Search,
  Sun,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getGraph } from "@/api";
import { MarkdownView } from "@/components/MarkdownView";
import { Button } from "@/components/ui/button";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { ApiConfig, KnowledgeBase, WikiGraph, WikiNode } from "@/types";
import { colorForType, hexToRgba, normalizeWikiPath } from "@/utils/markdown";

interface GraphViewProps {
  config: ApiConfig;
  kb: KnowledgeBase;
  onOpenInWiki: (pagePath: string, section?: string) => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

interface SimNode {
  id: string;
  title: string;
  type: string;
  description: string;
  tags: string[];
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
}

interface Camera {
  x: number;
  y: number;
  zoom: number;
}

const ALPHA_MIN = 0.003;
const ENERGY_EPSILON = 0.02;
const SETTLE_FRAME_LIMIT = 12;
const ALL_TYPES_VALUE = "__all__";

function isAnchorNode(node: WikiNode): boolean {
  const lower = node.id.toLowerCase();
  return lower === "index" || lower === "quickstart" || lower === "readme";
}

function computeNodeRadius(size: number, anchor: boolean): number {
  return 7 + Math.min(9, (size || 0) / 520) + (anchor ? 4 : 0);
}

export function GraphView({
  config,
  kb,
  onOpenInWiki,
  onNotify,
}: GraphViewProps) {
  const [graph, setGraph] = useState<WikiGraph | null>(null);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState(ALL_TYPES_VALUE);
  const [darkCanvas, setDarkCanvas] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredInfo, setHoveredInfo] = useState<{
    node: WikiNode;
    clientX: number;
    clientY: number;
  } | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const simNodesRef = useRef<SimNode[]>([]);
  const simEdgesRef = useRef<SimEdge[]>([]);
  const alphaRef = useRef(0);
  const settledFramesRef = useRef(0);
  const rafIdRef = useRef<number | null>(null);
  const cameraRef = useRef<Camera>({ x: 0, y: 0, zoom: 1 });
  const hoveredIdRef = useRef<string | null>(null);
  const selectedIdRef = useRef<string | null>(null);
  const draggingNodeRef = useRef<SimNode | null>(null);
  const panningRef = useRef<{
    startX: number;
    startY: number;
    camX: number;
    camY: number;
  } | null>(null);
  const pointerMovedRef = useRef(false);
  const visibleSetRef = useRef<Set<string>>(new Set());
  const darkCanvasRef = useRef(darkCanvas);
  const needsDrawRef = useRef(false);

  darkCanvasRef.current = darkCanvas;
  selectedIdRef.current = selectedId;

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
        err instanceof Error ? err.message : "Failed to load knowledge graph",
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

  const typeFilterItems = useMemo(
    () => [
      { value: ALL_TYPES_VALUE, label: "All OKF types" },
      ...(graph?.types ?? []).map((t) => ({ value: t, label: t })),
    ],
    [graph],
  );

  const visibleIds = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const out = new Set<string>();
    for (const node of graph?.nodes ?? []) {
      const hay =
        `${node.title} ${node.id} ${node.tags.join(" ")}`.toLowerCase();
      const okQuery = !q || hay.includes(q);
      const okType = typeFilter === ALL_TYPES_VALUE || node.type === typeFilter;
      if (okQuery && okType) out.add(node.id);
    }
    return out;
  }, [graph, searchQuery, typeFilter]);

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
          const repulse = (2600 / distSq) * alpha;
          const fx = (dx / dist) * repulse;
          const fy = (dy / dist) * repulse;
          a.vx -= fx;
          a.vy -= fy;
          b.vx += fx;
          b.vy += fy;

          const minDist = a.r + b.r + 18;
          if (dist < minDist) {
            const push = ((minDist - dist) / dist) * 0.35;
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
        const ideal = 115;
        const pull = (dist - ideal) * 0.055 * alpha;
        const fx = (dx / dist) * pull;
        const fy = (dy / dist) * pull;
        edge.source.vx += fx;
        edge.source.vy += fy;
        edge.target.vx -= fx;
        edge.target.vy -= fy;
      }

      let totalEnergy = 0;
      for (const node of nodes) {
        if (node === draggingNodeRef.current) {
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

      if (draggingNodeRef.current !== null) {
        settledFramesRef.current = 0;
      } else if (avgEnergy < ENERGY_EPSILON) {
        settledFramesRef.current += 1;
      } else {
        settledFramesRef.current = 0;
      }

      if (
        draggingNodeRef.current === null &&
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
    const activeId = hoveredIdRef.current ?? selectedIdRef.current;

    const neighbors = new Set<string>();
    if (activeId) {
      neighbors.add(activeId);
      for (const e of edges) {
        if (e.source.id === activeId) neighbors.add(e.target.id);
        if (e.target.id === activeId) neighbors.add(e.source.id);
      }
    }

    ctx.save();
    ctx.scale(dpr, dpr);

    ctx.fillStyle = dark ? "#0F0F10" : "#F3F4F6";
    ctx.fillRect(0, 0, width, height);

    const gridStep = 32 * cam.zoom;
    if (gridStep >= 14) {
      ctx.fillStyle = dark
        ? "rgba(255, 255, 255, 0.08)"
        : "rgba(15, 15, 16, 0.08)";
      const offsetX =
        (((width / 2 - cam.x * cam.zoom) % gridStep) + gridStep) % gridStep;
      const offsetY =
        (((height / 2 - cam.y * cam.zoom) % gridStep) + gridStep) % gridStep;
      for (let gx = offsetX; gx < width; gx += gridStep) {
        for (let gy = offsetY; gy < height; gy += gridStep) {
          ctx.fillRect(gx, gy, 1.2, 1.2);
        }
      }
    }

    ctx.translate(width / 2, height / 2);
    ctx.scale(cam.zoom, cam.zoom);
    ctx.translate(-cam.x, -cam.y);

    for (const edge of edges) {
      const bothVisible =
        visible.has(edge.source.id) && visible.has(edge.target.id);
      const isHighlighted =
        activeId !== null &&
        (edge.source.id === activeId || edge.target.id === activeId);
      const dimmed = !bothVisible || (activeId !== null && !isHighlighted);

      ctx.beginPath();
      ctx.moveTo(edge.source.x, edge.source.y);
      ctx.lineTo(edge.target.x, edge.target.y);
      ctx.lineWidth = isHighlighted
        ? 1.8 / Math.sqrt(cam.zoom)
        : 1 / Math.sqrt(cam.zoom);
      ctx.strokeStyle = isHighlighted
        ? dark
          ? "rgba(55, 130, 255, 0.9)"
          : "rgba(37, 111, 232, 0.85)"
        : dimmed
          ? dark
            ? "rgba(255, 255, 255, 0.07)"
            : "rgba(15, 15, 16, 0.06)"
          : dark
            ? "rgba(255, 255, 255, 0.22)"
            : "rgba(15, 15, 16, 0.2)";
      ctx.stroke();

      if (isHighlighted) {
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
        ctx.fillStyle = dark ? "#3782FF" : "#256FE8";
        ctx.fill();
      }
    }

    for (const node of nodes) {
      const isVisible = visible.has(node.id);
      const isSelected = node.id === selectedIdRef.current;
      const isHovered = node.id === hoveredIdRef.current;
      const isNeighbor = activeId !== null && neighbors.has(node.id);
      const dimmed = !isVisible || (activeId !== null && !isNeighbor);

      if (isSelected || isHovered) {
        ctx.beginPath();
        ctx.arc(node.x, node.y, node.r + 6, 0, Math.PI * 2);
        ctx.fillStyle = hexToRgba(node.color, dark ? 0.28 : 0.2);
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(node.x, node.y, node.r, 0, Math.PI * 2);
      ctx.fillStyle = dimmed ? hexToRgba(node.color, 0.2) : node.color;
      ctx.fill();

      ctx.lineWidth = isSelected || isHovered ? 2.2 : 1.2;
      ctx.strokeStyle =
        isSelected || isHovered
          ? dark
            ? "#ffffff"
            : "#0f172a"
          : dark
            ? "rgba(15, 23, 42, 0.85)"
            : "rgba(255, 255, 255, 0.9)";
      ctx.stroke();

      const showLabel =
        isVisible &&
        (node.anchor ||
          isSelected ||
          isHovered ||
          isNeighbor ||
          nodes.length <= 28 ||
          cam.zoom >= 1.15);

      if (showLabel) {
        const fontSize = Math.max(10, Math.min(13, 12 / Math.sqrt(cam.zoom)));
        ctx.font = `${isSelected || isHovered || node.anchor ? 600 : 500} ${fontSize}px Poppins, "Source Han Sans SC", -apple-system, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        const label =
          node.title.length > 26 ? `${node.title.slice(0, 25)}...` : node.title;
        const labelY = node.y + node.r + 5;
        ctx.lineWidth = 3;
        ctx.strokeStyle = dark
          ? "rgba(15, 15, 16, 0.92)"
          : "rgba(243, 244, 246, 0.92)";
        ctx.strokeText(label, node.x, labelY);
        ctx.fillStyle = dimmed
          ? dark
            ? "rgba(255, 255, 255, 0.3)"
            : "rgba(15, 15, 16, 0.35)"
          : dark
            ? "#FFFFFF"
            : "#0F0F10";
        ctx.fillText(label, node.x, labelY);
      }
    }

    ctx.restore();
  }, []);

  const scheduleFrame = useCallback(() => {
    needsDrawRef.current = true;
    if (rafIdRef.current !== null) return;
    const tick = () => {
      rafIdRef.current = null;
      const simulating =
        alphaRef.current >= ALPHA_MIN || draggingNodeRef.current !== null;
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
        draggingNodeRef.current !== null ||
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
  }, [visibleIds, darkCanvas, selectedId, scheduleFrame]);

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
    const spanX = Math.max(120, maxX - minX + 120);
    const spanY = Math.max(120, maxY - minY + 120);
    const zoom = Math.min(
      1.6,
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
        const radius = anchor ? 0 : 28 * Math.sqrt(index + 1);
        const angle = index * goldenAngle;
        return {
          ...node,
          color: colorForType(node.type, data.types),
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
        if (source && target) edges.push({ source, target });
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
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
      const n = nodes[i];
      const dx = worldX - n.x;
      const dy = worldY - n.y;
      const hitRadius = n.r + 5 / cameraRef.current.zoom;
      if (dx * dx + dy * dy <= hitRadius * hitRadius) return n;
    }
    return null;
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const world = screenToWorld(event.clientX, event.clientY);
    const hit = findNodeAt(world.x, world.y);
    pointerMovedRef.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
    if (hit) {
      draggingNodeRef.current = hit;
      settledFramesRef.current = 0;
      alphaRef.current = Math.max(alphaRef.current, 0.25);
      scheduleFrame();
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
      pointerMovedRef.current = true;
      draggingNodeRef.current.x = world.x;
      draggingNodeRef.current.y = world.y;
      settledFramesRef.current = 0;
      alphaRef.current = Math.max(alphaRef.current, 0.2);
      scheduleFrame();
      return;
    }
    if (panningRef.current) {
      const dx = event.clientX - panningRef.current.startX;
      const dy = event.clientY - panningRef.current.startY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) pointerMovedRef.current = true;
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
    if (nextHover !== hoveredIdRef.current) {
      hoveredIdRef.current = nextHover;
      scheduleFrame();
    }
    if (hit) {
      const rect = containerRef.current?.getBoundingClientRect();
      setHoveredInfo({
        node: hit,
        clientX: event.clientX - (rect?.left ?? 0),
        clientY: event.clientY - (rect?.top ?? 0),
      });
    } else {
      setHoveredInfo(null);
    }
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const wasDragging = draggingNodeRef.current;
    draggingNodeRef.current = null;
    panningRef.current = null;
    if (!pointerMovedRef.current) {
      if (wasDragging) {
        setSelectedId(wasDragging.id);
      } else {
        const world = screenToWorld(event.clientX, event.clientY);
        const hit = findNodeAt(world.x, world.y);
        setSelectedId(hit ? hit.id : null);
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

  const focusNode = (id: string) => {
    setSelectedId(id);
    const sim = simNodesRef.current.find((n) => n.id === id);
    if (sim) {
      cameraRef.current = {
        x: sim.x,
        y: sim.y,
        zoom: Math.max(cameraRef.current.zoom, 1.05),
      };
      scheduleFrame();
    }
  };

  const zoomBy = (factor: number) => {
    cameraRef.current = {
      ...cameraRef.current,
      zoom: Math.min(3.5, Math.max(0.25, cameraRef.current.zoom * factor)),
    };
    scheduleFrame();
  };

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden max-[860px]:flex-col">
      <div
        className="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-[#0F0F10]"
        ref={containerRef}
      >
        <div className="pointer-events-none absolute inset-x-3 top-3 z-4 flex flex-wrap items-center gap-2 [&>*]:pointer-events-auto">
          <InputGroup className="w-[240px]">
            <Search
              size={13}
              className="shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              aria-label="Filter graph nodes"
              value={searchQuery}
              onValueChange={setSearchQuery}
              placeholder="Filter nodes by title or tag..."
            />
            <InputClear aria-label="Clear graph node filter">
              <X size={12} aria-hidden="true" />
            </InputClear>
          </InputGroup>

          <Select
            items={typeFilterItems}
            value={typeFilter}
            onValueChange={(val) => {
              if (typeof val === "string" && val) setTypeFilter(val);
            }}
          >
            <SelectTrigger
              aria-label="Filter graph by OKF type"
              className="w-[164px]"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {typeFilterItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <div className="ml-auto inline-flex gap-1">
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="outline"
                    size="icon-sm"
                    onClick={() => zoomBy(1.22)}
                    aria-label="Zoom in graph"
                  >
                    <ZoomIn size={14} aria-hidden="true" />
                  </Button>
                }
              />
              <TooltipContent>Zoom in</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="outline"
                    size="icon-sm"
                    onClick={() => zoomBy(0.82)}
                    aria-label="Zoom out graph"
                  >
                    <ZoomOut size={14} aria-hidden="true" />
                  </Button>
                }
              />
              <TooltipContent>Zoom out</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="outline"
                    size="icon-sm"
                    onClick={fitView}
                    aria-label="Fit graph to view"
                  >
                    <Maximize2 size={14} aria-hidden="true" />
                  </Button>
                }
              />
              <TooltipContent>Fit graph to view</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="outline"
                    size="icon-sm"
                    onClick={() => {
                      if (graph) initSimulation(graph);
                    }}
                    aria-label="Re-layout force graph"
                  >
                    <RefreshCw size={14} aria-hidden="true" />
                  </Button>
                }
              />
              <TooltipContent>Re-layout force graph</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="outline"
                    size="icon-sm"
                    onClick={() => setDarkCanvas((d) => !d)}
                    aria-label="Toggle light or dark graph canvas"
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
                {darkCanvas
                  ? "Switch to light canvas"
                  : "Switch to dark canvas"}
              </TooltipContent>
            </Tooltip>
          </div>
        </div>

        {loading ? (
          <div className="flex h-full items-center justify-center text-[13px] text-slate-400">
            Building OKF knowledge graph...
          </div>
        ) : !graph || graph.nodes.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center text-slate-400">
            <h3 className="m-0 text-[15px] font-semibold text-slate-100">
              No pages to graph yet
            </h3>
            <p className="m-0 text-[13px]">
              Add or compile OKF pages with Markdown links to visualize the
              knowledge graph.
            </p>
          </div>
        ) : (
          <>
            <canvas
              ref={canvasRef}
              className="block size-full cursor-grab active:cursor-grabbing"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerLeave={() => {
                hoveredIdRef.current = null;
                setHoveredInfo(null);
                scheduleFrame();
              }}
              onWheel={handleWheel}
            />

            {hoveredInfo && (
              <div
                className="pointer-events-none absolute z-6 max-w-[220px] rounded-xl border border-[#303032] bg-[#161617] px-3 py-2 text-white shadow-[0_12px_28px_-4px_rgba(0,0,0,0.45)]"
                style={{
                  left: Math.min(
                    hoveredInfo.clientX + 14,
                    (containerRef.current?.clientWidth ?? 600) - 220,
                  ),
                  top: Math.max(58, hoveredInfo.clientY - 12),
                }}
              >
                <div className="text-[13px] font-semibold">
                  {hoveredInfo.node.title}
                </div>
                <div className="mt-0.5 flex justify-between gap-2.5 text-xs text-white/70">
                  <span>{hoveredInfo.node.type}</span>
                  <span className="tabular-nums">
                    {hoveredInfo.node.links.length} out /{" "}
                    {hoveredInfo.node.backlinks.length} in
                  </span>
                </div>
              </div>
            )}

            <div className="absolute bottom-3 left-3 z-4 flex max-w-[calc(100%-24px)] flex-col gap-1.5">
              <div className="inline-flex w-fit items-center gap-3 rounded-lg border border-[#303032] bg-[#161617]/90 px-2.5 py-1 text-xs tabular-nums text-white/75">
                <span>Drag nodes to reposition</span>
                <span>Scroll to zoom</span>
                <span>
                  {graph.nodes.length} nodes / {graph.edges.length} edges
                </span>
              </div>
              {graph.types.length > 0 && (
                <div className="flex flex-wrap gap-1.5 rounded-xl border border-border bg-card/95 p-2">
                  {graph.types.map((t) => {
                    const active = typeFilter === t;
                    return (
                      <Button
                        key={t}
                        variant="ghost"
                        size="xs"
                        className={cn(
                          "h-6 gap-1.5 border border-transparent px-2 text-xs",
                          active &&
                            "border-[#bfdbfe] bg-accent text-accent-foreground",
                        )}
                        onClick={() =>
                          setTypeFilter((prev) =>
                            prev === t ? ALL_TYPES_VALUE : t,
                          )
                        }
                      >
                        <span
                          className="size-2.5 rounded-[3px]"
                          style={{
                            backgroundColor: colorForType(t, graph.types),
                          }}
                          aria-hidden="true"
                        />
                        <span>{t}</span>
                      </Button>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {selectedNode && (
        <aside className="flex w-[440px] shrink-0 flex-col border-l border-border bg-card max-[1120px]:w-[360px] max-[860px]:h-[48%] max-[860px]:w-full max-[860px]:border-t max-[860px]:border-l-0">
          <div className="flex items-start justify-between gap-2.5 border-b border-border px-4 py-3.5">
            <div className="min-w-0">
              <h2 className="m-0 mb-0.5 text-base font-bold text-foreground">
                {selectedNode.title}
              </h2>
              <div className="flex items-center gap-2">
                <span
                  className="text-xs font-semibold"
                  style={{
                    color: colorForType(selectedNode.type, graph?.types),
                  }}
                >
                  {selectedNode.type}
                </span>
                <span className="font-mono text-xs text-muted-foreground">
                  {selectedNode.id}.md
                </span>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                size="xs"
                onClick={() => onOpenInWiki(`${selectedNode.id}.md`)}
              >
                <ExternalLink size={13} aria-hidden="true" />
                Open in Wiki
              </Button>
              <Button
                variant="outline"
                size="icon-sm"
                onClick={() => setSelectedId(null)}
                aria-label="Close graph node reader"
              >
                <X size={14} aria-hidden="true" />
              </Button>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 pb-8">
            {selectedNode.description && (
              <p className="m-0 mb-4 text-sm leading-relaxed text-muted-foreground">
                {selectedNode.description}
              </p>
            )}

            {(selectedNode.links.length > 0 ||
              selectedNode.backlinks.length > 0) && (
              <div className="mb-4 flex flex-col gap-2.5 rounded-lg border border-border bg-background p-3">
                {selectedNode.links.length > 0 && (
                  <div className="flex flex-col gap-1.5">
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-muted-foreground">
                      <ArrowRight size={12} aria-hidden="true" />
                      Links ({selectedNode.links.length})
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {selectedNode.links.map((id) => (
                        <Button
                          key={id}
                          variant="outline"
                          size="xs"
                          onClick={() => focusNode(id)}
                        >
                          {nodeMap.get(id)?.title ?? id}
                        </Button>
                      ))}
                    </div>
                  </div>
                )}

                {selectedNode.backlinks.length > 0 && (
                  <div className="flex flex-col gap-1.5">
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-muted-foreground">
                      <ArrowLeft size={12} aria-hidden="true" />
                      Backlinks ({selectedNode.backlinks.length})
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {selectedNode.backlinks.map((id) => (
                        <Button
                          key={id}
                          variant="outline"
                          size="xs"
                          onClick={() => focusNode(id)}
                        >
                          {nodeMap.get(id)?.title ?? id}
                        </Button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            <MarkdownView
              markdown={selectedNode.body}
              currentPath={`${selectedNode.id}.md`}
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
        </aside>
      )}
    </div>
  );
}
