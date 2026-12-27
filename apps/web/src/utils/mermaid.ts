import { escapeHtml } from "./markdown";

interface FlowchartNode {
  id: string;
  label: string;
  shape: "rect" | "round" | "diamond";
}

interface FlowchartEdge {
  from: string;
  to: string;
  label?: string;
  dashed: boolean;
}

function parseNodeToken(raw: string): FlowchartNode | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const patterns: Array<{
    re: RegExp;
    shape: FlowchartNode["shape"];
  }> = [
    { re: /^([A-Za-z0-9_.-]+)\(\((.+)\)\)$/, shape: "round" },
    { re: /^([A-Za-z0-9_.-]+)\(\[(.+)\]\)$/, shape: "round" },
    { re: /^([A-Za-z0-9_.-]+)\((.+)\)$/, shape: "round" },
    { re: /^([A-Za-z0-9_.-]+)\{(.+)\}$/, shape: "diamond" },
    { re: /^([A-Za-z0-9_.-]+)\[(.+)\]$/, shape: "rect" },
    { re: /^([A-Za-z0-9_.-]+)$/, shape: "rect" },
  ];

  for (const { re, shape } of patterns) {
    const m = re.exec(trimmed);
    if (m) {
      const id = m[1];
      const rawLabel = (m[2] ?? id).trim().replace(/^["']|["']$/g, "");
      return { id, label: rawLabel || id, shape };
    }
  }
  return null;
}

export function renderMermaidSvg(source: string): string | null {
  const lines = source
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("%%"));

  if (lines.length === 0) return null;

  const headerMatch = /^(?:graph|flowchart)\s+(TD|TB|LR|RL|BT)\b/i.exec(
    lines[0],
  );
  if (!headerMatch) return null;

  const dir = headerMatch[1].toUpperCase();
  const horizontal = dir === "LR" || dir === "RL";
  const reversed = dir === "RL" || dir === "BT";

  const nodes = new Map<string, FlowchartNode>();
  const edges: FlowchartEdge[] = [];

  const registerNode = (token: FlowchartNode) => {
    const existing = nodes.get(token.id);
    if (!existing) {
      nodes.set(token.id, token);
    } else if (existing.label === existing.id && token.label !== token.id) {
      nodes.set(token.id, token);
    }
  };

  const edgeRegex = /^(.+?)\s*(-->|-\.->|==>|---)\s*(?:\|([^|]+)\|\s*)?(.+)$/;
  const labeledEdgeRegex = /^(.+?)\s*--\s*([^->]+?)\s*-->\s*(.+)$/;

  for (const line of lines.slice(1)) {
    const clean = line.replace(/;+$/, "").trim();
    if (
      !clean ||
      /^(?:subgraph|end|classDef|class|style|linkStyle|click)\b/i.test(clean)
    ) {
      continue;
    }

    const labeledMatch = labeledEdgeRegex.exec(clean);
    if (labeledMatch) {
      const left = parseNodeToken(labeledMatch[1]);
      const right = parseNodeToken(labeledMatch[3]);
      if (left && right) {
        registerNode(left);
        registerNode(right);
        edges.push({
          from: left.id,
          to: right.id,
          label: labeledMatch[2].trim(),
          dashed: false,
        });
      }
      continue;
    }

    const edgeMatch = edgeRegex.exec(clean);
    if (edgeMatch) {
      const left = parseNodeToken(edgeMatch[1]);
      const right = parseNodeToken(edgeMatch[4]);
      if (left && right) {
        registerNode(left);
        registerNode(right);
        edges.push({
          from: left.id,
          to: right.id,
          label: edgeMatch[3]?.trim(),
          dashed: edgeMatch[2] === "-.->",
        });
      }
      continue;
    }

    const standalone = parseNodeToken(clean);
    if (standalone) {
      registerNode(standalone);
    }
  }

  if (nodes.size === 0 || nodes.size > 40) return null;

  const nodeList = Array.from(nodes.values());
  const inDegree = new Map<string, number>(nodeList.map((n) => [n.id, 0]));
  const adj = new Map<string, string[]>(nodeList.map((n) => [n.id, []]));

  for (const e of edges) {
    adj.get(e.from)?.push(e.to);
    inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
  }

  const level = new Map<string, number>();
  const queue = nodeList
    .filter((n) => (inDegree.get(n.id) ?? 0) === 0)
    .map((n) => n.id);
  if (queue.length === 0) queue.push(nodeList[0].id);

  for (const id of queue) level.set(id, 0);

  let guard = 0;
  while (queue.length > 0 && guard < 500) {
    guard += 1;
    const current = queue.shift();
    if (!current) break;
    const curLevel = level.get(current) ?? 0;
    for (const next of adj.get(current) ?? []) {
      const candidate = curLevel + 1;
      if ((level.get(next) ?? -1) < candidate && candidate < nodeList.length) {
        level.set(next, candidate);
        queue.push(next);
      }
    }
  }

  for (const n of nodeList) {
    if (!level.has(n.id)) level.set(n.id, 0);
  }

  const maxLevel = Math.max(0, ...Array.from(level.values()));
  const layers = new Map<number, FlowchartNode[]>();
  for (const n of nodeList) {
    const rawL = level.get(n.id) ?? 0;
    const finalL = reversed ? maxLevel - rawL : rawL;
    const bucket = layers.get(finalL) ?? [];
    bucket.push(n);
    layers.set(finalL, bucket);
  }

  const nodeW = 148;
  const nodeH = 42;
  const gapX = horizontal ? 64 : 36;
  const gapY = horizontal ? 30 : 54;
  const pad = 24;

  const maxLayerSize = Math.max(
    1,
    ...Array.from(layers.values()).map((b) => b.length),
  );
  const layerCount = maxLevel + 1;

  const totalW = horizontal
    ? pad * 2 + layerCount * nodeW + (layerCount - 1) * gapX
    : pad * 2 + maxLayerSize * nodeW + (maxLayerSize - 1) * gapX;
  const totalH = horizontal
    ? pad * 2 + maxLayerSize * nodeH + (maxLayerSize - 1) * gapY
    : pad * 2 + layerCount * nodeH + (layerCount - 1) * gapY;

  const pos = new Map<string, { x: number; y: number }>();

  for (let l = 0; l <= maxLevel; l += 1) {
    const bucket = layers.get(l) ?? [];
    bucket.forEach((node, idx) => {
      if (horizontal) {
        const layerH = bucket.length * nodeH + (bucket.length - 1) * gapY;
        const startY = (totalH - layerH) / 2;
        pos.set(node.id, {
          x: pad + l * (nodeW + gapX) + nodeW / 2,
          y: startY + idx * (nodeH + gapY) + nodeH / 2,
        });
      } else {
        const layerW = bucket.length * nodeW + (bucket.length - 1) * gapX;
        const startX = (totalW - layerW) / 2;
        pos.set(node.id, {
          x: startX + idx * (nodeW + gapX) + nodeW / 2,
          y: pad + l * (nodeH + gapY) + nodeH / 2,
        });
      }
    });
  }

  const markerId = `m-arrow-${Math.abs(source.length * 31 + nodes.size)}`;

  const edgeSvg = edges
    .map((e) => {
      const a = pos.get(e.from);
      const b = pos.get(e.to);
      if (!a || !b) return "";

      const x1 = horizontal ? a.x + (b.x >= a.x ? nodeW / 2 : -nodeW / 2) : a.x;
      const y1 = horizontal ? a.y : a.y + (b.y >= a.y ? nodeH / 2 : -nodeH / 2);
      const x2 = horizontal
        ? b.x + (b.x >= a.x ? -nodeW / 2 - 4 : nodeW / 2 + 4)
        : b.x;
      const y2 = horizontal
        ? b.y
        : b.y + (b.y >= a.y ? -nodeH / 2 - 4 : nodeH / 2 + 4);

      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2;
      const pathD = horizontal
        ? `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`
        : `M ${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2}`;

      const dashAttr = e.dashed ? ' stroke-dasharray="5 4"' : "";
      const labelEl = e.label
        ? `<rect x="${mx - Math.min(54, e.label.length * 5 + 8)}" y="${my - 10}" width="${Math.min(108, e.label.length * 10 + 16)}" height="20" rx="6" fill="#FFFFFF" stroke="#E5E7EB" /><text x="${mx}" y="${my + 4}" text-anchor="middle" font-size="11" fill="#4B5563">${escapeHtml(e.label.slice(0, 18))}</text>`
        : "";

      return `<path d="${pathD}" fill="none" stroke="#64748B" stroke-width="1.5"${dashAttr} marker-end="url(#${markerId})" />${labelEl}`;
    })
    .join("");

  const nodeSvg = nodeList
    .map((n) => {
      const p = pos.get(n.id);
      if (!p) return "";
      const x = p.x - nodeW / 2;
      const y = p.y - nodeH / 2;
      const displayLabel =
        n.label.length > 16 ? `${n.label.slice(0, 15)}…` : n.label;
      if (n.shape === "diamond") {
        const pts = `${p.x},${y - 4} ${x + nodeW + 4},${p.y} ${p.x},${y + nodeH + 4} ${x - 4},${p.y}`;
        return `<polygon points="${pts}" fill="#E6F0FF" stroke="#3782FF" stroke-width="1.4" /><text x="${p.x}" y="${p.y + 4}" text-anchor="middle" font-size="12" font-weight="600" fill="#0F0F10">${escapeHtml(displayLabel)}</text>`;
      }
      const rx = n.shape === "round" ? 21 : 10;
      return `<rect x="${x}" y="${y}" width="${nodeW}" height="${nodeH}" rx="${rx}" fill="#F8FAFC" stroke="#3782FF" stroke-width="1.4" /><text x="${p.x}" y="${p.y + 4}" text-anchor="middle" font-size="12" font-weight="600" fill="#0F0F10">${escapeHtml(displayLabel)}</text>`;
    })
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${totalH}" width="${totalW}" height="${totalH}" role="img" aria-label="Mermaid 流程图"><defs><marker id="${markerId}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#64748B" /></marker></defs>${edgeSvg}${nodeSvg}</svg>`;
}
