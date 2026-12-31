import { createHash } from "node:crypto";
import path from "node:path";
import { parseAttestedComputation } from "./computations.js";
import * as FM from "./frontmatter.js";
import { extractMarkdownLinks } from "./markdown.js";
import { decodeStrictBase64, normRel } from "./storage.js";

export interface OkfVizFileInput {
  path: string;
  content: string;
  encoding?: "utf8" | "base64";
  sha256?: string;
  sizeBytes?: number;
}

export interface RenderOkfVizInput {
  kbId: string;
  kbName?: string;
  headSha?: string;
  okfVersion?: string;
  files: ReadonlyArray<OkfVizFileInput>;
}

export interface RenderOkfVizResult {
  html: string;
  cspHeader: string;
}

type SafeRasterMime = "image/png" | "image/jpeg" | "image/webp";

interface VizConceptNode {
  path: string;
  title: string;
  type: string;
  description: string;
  tags: string[];
  aliases: string[];
  status: string;
  trustTier: FM.OkfTrustTier;
  freshness: "fresh" | "stale";
  staleAfter: string;
  verifiedCount: number;
  sourceCount: number;
  links: string[];
  backlinks: string[];
  bodyPreview: string;
}

interface VizEdge {
  source: string;
  target: string;
  relation: string;
}

interface VizComputationItem {
  pagePath: string;
  title: string;
  runtime: string;
  computationSource: string;
  computationPath: string;
  computationDigest: string;
  contractDigest: string;
  trustTier: FM.OkfTrustTier;
  freshness: "fresh" | "stale";
  executorResource: string;
  executorReceiptFields: string[];
  attesterResource: string;
  parameters: Array<{
    name: string;
    type: string;
    required: boolean;
    description: string;
    defaultText: string;
  }>;
  issues: string[];
  warnings: string[];
}

interface VizAssetItem {
  path: string;
  kind: "concept" | "reserved" | "asset";
  encoding: "utf8" | "base64";
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  previewBlockedReason: string;
  previewDataUrl?: string;
}

const EPISTEMIC_FM_KEYS: ReadonlyArray<readonly [string, string]> = [
  ["x-kc-supersedes", "supersedes"],
  ["x-kc-contradicts", "contradicts"],
  ["x-kc-corroborates", "corroborates"],
  ["x-kc-extends", "extends"],
  ["x-kc-complements", "complements"],
  ["supersedes", "supersedes"],
  ["contradicts", "contradicts"],
  ["corroborates", "corroborates"],
  ["extends", "extends"],
  ["complements", "complements"],
  ["superseded_by", "superseded_by"],
];

const UNSAFE_PREVIEW_EXTS = new Set([
  ".svg",
  ".svgz",
  ".html",
  ".htm",
  ".xhtml",
  ".xml",
]);

const MAX_BODY_PREVIEW_CHARS = 8000;
const MAX_RASTER_PREVIEW_BYTES = 2 * 1024 * 1024;

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;")
    .replace(/'/gu, "&#39;");
}

function escapeEmbeddedJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</gu, "\\u003c")
    .replace(/>/gu, "\\u003e")
    .replace(/&/gu, "\\u0026")
    .replace(/\u2028/gu, "\\u2028")
    .replace(/\u2029/gu, "\\u2029");
}

function sha256Base64(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("base64");
}

function sha256HexBytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function detectSafeRasterMime(
  relPath: string,
  bytes: Uint8Array,
): SafeRasterMime | null {
  const ext = path.posix.extname(relPath).toLowerCase();
  if (
    ext === ".png" &&
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (
    (ext === ".jpg" || ext === ".jpeg") &&
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return "image/jpeg";
  }
  if (
    ext === ".webp" &&
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

function guessAssetMime(relPath: string, encoding: "utf8" | "base64"): string {
  const ext = path.posix.extname(relPath).toLowerCase();
  if (ext === ".md") return "text/markdown";
  if (ext === ".sql") return "application/sql";
  if (ext === ".json") return "application/json";
  if (ext === ".yaml" || ext === ".yml") return "application/yaml";
  if (ext === ".png") return "image/png";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  if (ext === ".svg" || ext === ".svgz") return "image/svg+xml";
  if (ext === ".html" || ext === ".htm" || ext === ".xhtml") return "text/html";
  if (ext === ".xml") return "application/xml";
  if (ext === ".pdf") return "application/pdf";
  return encoding === "utf8" ? "text/plain" : "application/octet-stream";
}

function decodeFileBytes(file: OkfVizFileInput): {
  bytes: Uint8Array;
  validBase64: boolean;
} {
  if (file.encoding === "base64") {
    try {
      return { bytes: decodeStrictBase64(file.content), validBase64: true };
    } catch {
      return { bytes: new Uint8Array(0), validBase64: false };
    }
  }
  return {
    bytes: new Uint8Array(Buffer.from(file.content, "utf8")),
    validBase64: true,
  };
}

const VIZ_STYLE = `*{box-sizing:border-box}
body{margin:0;background:#F7F8FA;color:#111827;font-family:ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;font-size:13px;line-height:1.5}
.topbar{background:#FFFFFF;border-bottom:1px solid #E5E7EB;padding:14px 20px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px}
.brand{display:flex;flex-direction:column;gap:2px}
.brand h1{margin:0;font-size:16px;font-weight:600;color:#111827}
.meta-row{display:flex;flex-wrap:wrap;gap:8px;color:#6B7280;font-size:12px;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace}
.stats{display:flex;flex-wrap:wrap;gap:8px}
.stat{background:#F3F4F6;border:1px solid #E5E7EB;border-radius:6px;padding:4px 10px;font-size:12px;color:#374151}
.tabs{background:#FFFFFF;border-bottom:1px solid #E5E7EB;padding:0 20px;display:flex;gap:4px}
.tab{background:transparent;border:none;border-bottom:2px solid transparent;padding:10px 14px;cursor:pointer;font-size:13px;font-weight:500;color:#4B5563}
.tab.active{color:#111827;border-bottom-color:#2563EB}
.panel{padding:16px 20px;max-width:1440px;margin:0 auto}
.hidden{display:none}
.split{display:grid;grid-template-columns:320px 1fr;gap:16px;align-items:start}
@media (max-width:900px){.split{grid-template-columns:1fr}}
.card{background:#FFFFFF;border:1px solid #E5E7EB;border-radius:8px;padding:14px}
.search{width:100%;padding:8px 10px;border:1px solid #D1D5DB;border-radius:6px;font-size:13px;margin-bottom:10px;color:#111827;background:#FFFFFF}
.tree-list{display:flex;flex-direction:column;gap:4px;max-height:70vh;overflow:auto}
.tree-item{text-align:left;width:100%;background:#FFFFFF;border:1px solid #E5E7EB;border-radius:6px;padding:8px 10px;cursor:pointer;display:flex;flex-direction:column;gap:4px}
.tree-item:hover{background:#F9FAFB}
.tree-item.selected{border-color:#2563EB;background:#EFF6FF}
.item-title{font-weight:600;color:#111827;font-size:13px}
.item-path{font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:11px;color:#6B7280;word-break:break-all}
.badges{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.badge{display:inline-flex;align-items:center;padding:2px 7px;border-radius:999px;font-size:11px;font-weight:500;border:1px solid #E5E7EB;background:#F3F4F6;color:#374151}
.badge-human{background:#ECFDF5;border-color:#A7F3D0;color:#065F46}
.badge-machine{background:#EFF6FF;border-color:#BFDBFE;color:#1E40AF}
.badge-unverified{background:#F3F4F6;border-color:#D1D5DB;color:#4B5563}
.badge-fresh{background:#F0FDF4;border-color:#BBF7D0;color:#166534}
.badge-stale{background:#FFFBEB;border-color:#FDE68A;color:#92400E}
.badge-error{background:#FEF2F2;border-color:#FECACA;color:#991B1B}
.detail-head{display:flex;flex-direction:column;gap:8px;padding-bottom:12px;border-bottom:1px solid #E5E7EB;margin-bottom:12px}
.detail-head h2{margin:0;font-size:17px;color:#111827}
.section-label{font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.04em;color:#6B7280;margin:12px 0 6px}
.link-chips{display:flex;flex-wrap:wrap;gap:6px}
.link-btn{background:#F9FAFB;border:1px solid #D1D5DB;border-radius:6px;padding:3px 8px;font-size:12px;color:#1D4ED8;cursor:pointer;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace}
.link-btn:hover{background:#EFF6FF}
.body-pre{background:#F9FAFB;border:1px solid #E5E7EB;border-radius:6px;padding:12px;white-space:pre-wrap;word-break:break-word;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:12px;max-height:48vh;overflow:auto;margin:0}
.graph-wrap{display:grid;grid-template-columns:1fr 320px;gap:16px;align-items:start}
@media (max-width:960px){.graph-wrap{grid-template-columns:1fr}}
.graph-canvas{width:100%;height:540px;border:1px solid #E5E7EB;border-radius:8px;background:#FFFFFF;display:block;cursor:pointer}
.legend{display:flex;flex-wrap:wrap;gap:10px;margin-top:8px;font-size:12px;color:#4B5563}
.table{width:100%;border-collapse:collapse;font-size:12px}
.table th,.table td{border-bottom:1px solid #E5E7EB;padding:8px 10px;text-align:left;vertical-align:top}
.table th{background:#F9FAFB;color:#374151;font-weight:600}
.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:11px;word-break:break-all}
.comp-list{display:flex;flex-direction:column;gap:12px}
.asset-thumb{max-width:140px;max-height:90px;border:1px solid #E5E7EB;border-radius:4px;display:block;margin-bottom:4px;background:#F9FAFB}
.download-link{font-size:12px;color:#2563EB;text-decoration:none}
.download-link:hover{text-decoration:underline}
.muted{color:#6B7280;font-size:12px}`;

const VIZ_SCRIPT_BODY = `(() => {
  const SAFE_RASTER_RE = /^data:image\\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/u;
  const app = document.getElementById("okf-viz-app");
  if (!app) return;
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const trustBadgeClass = (tier) =>
    tier === "human-reviewed"
      ? "badge badge-human"
      : tier === "machine-confirmed"
        ? "badge badge-machine"
        : "badge badge-unverified";
  const freshBadgeClass = (freshness) =>
    freshness === "stale" ? "badge badge-stale" : "badge badge-fresh";
  const conceptByPath = new Map(DATA.concepts.map((c) => [c.path, c]));
  let selectedPath = DATA.concepts.length ? DATA.concepts[0].path : "";
  let activeTab = "concepts";
  let searchQuery = "";
  let graphSelectedPath = selectedPath;
  let graphPositions = [];

  const topbar = el("header", "topbar");
  const brand = el("div", "brand");
  brand.appendChild(el("h1", "", DATA.kbName || DATA.kbId));
  const metaRow = el("div", "meta-row");
  metaRow.appendChild(el("span", "", "KB: " + DATA.kbId));
  metaRow.appendChild(el("span", "", "OKF v" + DATA.okfVersion));
  if (DATA.headSha) {
    metaRow.appendChild(el("span", "", "HEAD: " + DATA.headSha.slice(0, 12)));
  }
  brand.appendChild(metaRow);
  topbar.appendChild(brand);

  const stats = el("div", "stats");
  stats.appendChild(el("span", "stat", "Concepts: " + DATA.concepts.length));
  stats.appendChild(el("span", "stat", "Links: " + DATA.edges.length));
  stats.appendChild(el("span", "stat", "Computations: " + DATA.computations.length));
  stats.appendChild(el("span", "stat", "Files: " + DATA.assets.length));
  topbar.appendChild(stats);
  app.appendChild(topbar);

  const tabsNav = el("nav", "tabs");
  const tabDefs = [
    ["concepts", "Concepts (" + DATA.concepts.length + ")"],
    ["graph", "Link Graph (" + DATA.edges.length + ")"],
    ["computations", "Computations (" + DATA.computations.length + ")"],
    ["assets", "Asset Inventory (" + DATA.assets.length + ")"],
  ];
  const tabButtons = new Map();
  const panels = new Map();

  const conceptsPanel = el("section", "panel");
  const graphPanel = el("section", "panel hidden");
  const computationsPanel = el("section", "panel hidden");
  const assetsPanel = el("section", "panel hidden");
  panels.set("concepts", conceptsPanel);
  panels.set("graph", graphPanel);
  panels.set("computations", computationsPanel);
  panels.set("assets", assetsPanel);

  const switchTab = (id) => {
    activeTab = id;
    for (const [key, btn] of tabButtons) {
      btn.className = key === id ? "tab active" : "tab";
    }
    for (const [key, panel] of panels) {
      panel.className = key === id ? "panel" : "panel hidden";
    }
    if (id === "graph") renderGraph();
  };

  for (const [id, label] of tabDefs) {
    const btn = el("button", id === activeTab ? "tab active" : "tab", label);
    btn.type = "button";
    btn.addEventListener("click", () => switchTab(id));
    tabButtons.set(id, btn);
    tabsNav.appendChild(btn);
  }
  app.appendChild(tabsNav);
  app.appendChild(conceptsPanel);
  app.appendChild(graphPanel);
  app.appendChild(computationsPanel);
  app.appendChild(assetsPanel);

  const conceptSplit = el("div", "split");
  const sidebarCard = el("div", "card");
  const searchInput = el("input", "search");
  searchInput.type = "search";
  searchInput.placeholder = "Filter concepts by title, path, type, tag...";
  const treeList = el("div", "tree-list");
  sidebarCard.appendChild(searchInput);
  sidebarCard.appendChild(treeList);
  const detailCard = el("div", "card");
  conceptSplit.appendChild(sidebarCard);
  conceptSplit.appendChild(detailCard);
  conceptsPanel.appendChild(conceptSplit);

  const renderConceptDetail = () => {
    detailCard.textContent = "";
    const item = conceptByPath.get(selectedPath);
    if (!item) {
      detailCard.appendChild(el("p", "muted", "No concept document selected."));
      return;
    }
    const head = el("div", "detail-head");
    head.appendChild(el("h2", "", item.title));
    head.appendChild(el("div", "item-path", item.path));
    const badges = el("div", "badges");
    badges.appendChild(el("span", "badge", item.type));
    badges.appendChild(el("span", trustBadgeClass(item.trustTier), item.trustTier));
    badges.appendChild(el("span", freshBadgeClass(item.freshness), item.freshness));
    if (item.status) badges.appendChild(el("span", "badge", "status: " + item.status));
    if (item.staleAfter) badges.appendChild(el("span", "badge", "stale_after: " + item.staleAfter));
    badges.appendChild(el("span", "badge", "sources: " + item.sourceCount));
    badges.appendChild(el("span", "badge", "verifications: " + item.verifiedCount));
    head.appendChild(badges);
    if (item.description) {
      head.appendChild(el("div", "muted", item.description));
    }
    detailCard.appendChild(head);

    if (item.tags.length) {
      detailCard.appendChild(el("div", "section-label", "Tags"));
      const tagRow = el("div", "badges");
      for (const t of item.tags) tagRow.appendChild(el("span", "badge", t));
      detailCard.appendChild(tagRow);
    }
    if (item.aliases.length) {
      detailCard.appendChild(el("div", "section-label", "Aliases"));
      const aliasRow = el("div", "badges");
      for (const a of item.aliases) aliasRow.appendChild(el("span", "badge", a));
      detailCard.appendChild(aliasRow);
    }
    if (item.links.length) {
      detailCard.appendChild(el("div", "section-label", "Outbound Links (" + item.links.length + ")"));
      const row = el("div", "link-chips");
      for (const target of item.links) {
        const b = el("button", "link-btn", target);
        b.type = "button";
        b.addEventListener("click", () => {
          selectedPath = target;
          graphSelectedPath = target;
          renderConceptTree();
          renderConceptDetail();
        });
        row.appendChild(b);
      }
      detailCard.appendChild(row);
    }
    if (item.backlinks.length) {
      detailCard.appendChild(el("div", "section-label", "Inbound Backlinks (" + item.backlinks.length + ")"));
      const row = el("div", "link-chips");
      for (const src of item.backlinks) {
        const b = el("button", "link-btn", src);
        b.type = "button";
        b.addEventListener("click", () => {
          selectedPath = src;
          graphSelectedPath = src;
          renderConceptTree();
          renderConceptDetail();
        });
        row.appendChild(b);
      }
      detailCard.appendChild(row);
    }
    detailCard.appendChild(el("div", "section-label", "Markdown Body Preview"));
    detailCard.appendChild(el("pre", "body-pre", item.bodyPreview || "(empty body)"));
  };

  const renderConceptTree = () => {
    treeList.textContent = "";
    const q = searchQuery.trim().toLowerCase();
    const filtered = DATA.concepts.filter((c) => {
      if (!q) return true;
      return (
        c.path.toLowerCase().includes(q) ||
        c.title.toLowerCase().includes(q) ||
        c.type.toLowerCase().includes(q) ||
        c.tags.some((t) => t.toLowerCase().includes(q)) ||
        c.aliases.some((a) => a.toLowerCase().includes(q))
      );
    });
    if (!filtered.length) {
      treeList.appendChild(el("p", "muted", "No matching concepts."));
      return;
    }
    for (const c of filtered) {
      const btn = el("button", c.path === selectedPath ? "tree-item selected" : "tree-item");
      btn.type = "button";
      btn.appendChild(el("div", "item-title", c.title));
      btn.appendChild(el("div", "item-path", c.path));
      const row = el("div", "badges");
      row.appendChild(el("span", "badge", c.type));
      row.appendChild(el("span", trustBadgeClass(c.trustTier), c.trustTier));
      row.appendChild(el("span", freshBadgeClass(c.freshness), c.freshness));
      btn.appendChild(row);
      btn.addEventListener("click", () => {
        selectedPath = c.path;
        graphSelectedPath = c.path;
        renderConceptTree();
        renderConceptDetail();
      });
      treeList.appendChild(btn);
    }
  };

  searchInput.addEventListener("input", () => {
    searchQuery = searchInput.value;
    renderConceptTree();
  });

  const graphWrap = el("div", "graph-wrap");
  const graphLeft = el("div", "card");
  const canvas = el("canvas", "graph-canvas");
  const legend = el("div", "legend");
  legend.appendChild(el("span", "badge badge-human", "human-reviewed"));
  legend.appendChild(el("span", "badge badge-machine", "machine-confirmed"));
  legend.appendChild(el("span", "badge badge-unverified", "unverified"));
  legend.appendChild(el("span", "badge badge-stale", "stale ring"));
  graphLeft.appendChild(canvas);
  graphLeft.appendChild(legend);
  const graphInspector = el("div", "card");
  graphWrap.appendChild(graphLeft);
  graphWrap.appendChild(graphInspector);
  graphPanel.appendChild(graphWrap);

  const renderGraphInspector = () => {
    graphInspector.textContent = "";
    const node = conceptByPath.get(graphSelectedPath);
    if (!node) {
      graphInspector.appendChild(el("p", "muted", "Click a node on the graph to inspect it."));
      return;
    }
    graphInspector.appendChild(el("div", "item-title", node.title));
    graphInspector.appendChild(el("div", "item-path", node.path));
    const badges = el("div", "badges");
    badges.appendChild(el("span", "badge", node.type));
    badges.appendChild(el("span", trustBadgeClass(node.trustTier), node.trustTier));
    badges.appendChild(el("span", freshBadgeClass(node.freshness), node.freshness));
    graphInspector.appendChild(badges);
    const openBtn = el("button", "link-btn", "Open Concept Detail");
    openBtn.type = "button";
    openBtn.addEventListener("click", () => {
      selectedPath = node.path;
      switchTab("concepts");
      renderConceptTree();
      renderConceptDetail();
    });
    graphInspector.appendChild(el("div", "section-label", "Navigation"));
    graphInspector.appendChild(openBtn);
    graphInspector.appendChild(el("div", "section-label", "Connections"));
    graphInspector.appendChild(
      el("div", "muted", "Outbound: " + node.links.length + " | Inbound: " + node.backlinks.length),
    );
  };

  const renderGraph = () => {
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(360, Math.floor(rect.width || 720));
    const height = Math.max(360, Math.floor(rect.height || 540));
    const dpr = window.devicePixelRatio || 1;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const nodes = DATA.concepts;
    graphPositions = [];
    if (!nodes.length) {
      ctx.fillStyle = "#6B7280";
      ctx.font = "13px sans-serif";
      ctx.fillText("No concept documents in bundle.", 20, 32);
      renderGraphInspector();
      return;
    }
    const cx = width / 2;
    const cy = height / 2;
    const radius = Math.max(60, Math.min(width, height) * 0.36);
    const posMap = new Map();
    nodes.forEach((n, idx) => {
      const angle = (Math.PI * 2 * idx) / nodes.length - Math.PI / 2;
      const x = nodes.length === 1 ? cx : cx + Math.cos(angle) * radius;
      const y = nodes.length === 1 ? cy : cy + Math.sin(angle) * radius;
      const entry = { path: n.path, title: n.title, trustTier: n.trustTier, freshness: n.freshness, x, y };
      graphPositions.push(entry);
      posMap.set(n.path, entry);
    });
    for (const edge of DATA.edges) {
      const a = posMap.get(edge.source);
      const b = posMap.get(edge.target);
      if (!a || !b) continue;
      const highlighted = edge.source === graphSelectedPath || edge.target === graphSelectedPath;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.strokeStyle = highlighted ? "#2563EB" : "#CBD5E1";
      ctx.lineWidth = highlighted ? 1.8 : 1;
      ctx.stroke();
    }
    for (const p of graphPositions) {
      const isSel = p.path === graphSelectedPath;
      const fill =
        p.trustTier === "human-reviewed"
          ? "#10B981"
          : p.trustTier === "machine-confirmed"
            ? "#2563EB"
            : "#64748B";
      if (p.freshness === "stale" || isSel) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, isSel ? 13 : 11, 0, Math.PI * 2);
        ctx.strokeStyle = isSel ? "#1D4ED8" : "#D97706";
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(p.x, p.y, 8, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.fillStyle = "#111827";
      ctx.font = isSel ? "600 11px sans-serif" : "11px sans-serif";
      const label = p.title.length > 22 ? p.title.slice(0, 21) + "..." : p.title;
      ctx.fillText(label, p.x + 12, p.y + 4);
    }
    renderGraphInspector();
  };

  canvas.addEventListener("click", (evt) => {
    const rect = canvas.getBoundingClientRect();
    const x = evt.clientX - rect.left;
    const y = evt.clientY - rect.top;
    for (const p of graphPositions) {
      const dx = p.x - x;
      const dy = p.y - y;
      if (dx * dx + dy * dy <= 196) {
        graphSelectedPath = p.path;
        renderGraph();
        return;
      }
    }
  });

  const renderComputations = () => {
    computationsPanel.textContent = "";
    if (!DATA.computations.length) {
      const card = el("div", "card");
      card.appendChild(el("p", "muted", "No Attested Computation contracts found in this bundle."));
      computationsPanel.appendChild(card);
      return;
    }
    const list = el("div", "comp-list");
    for (const c of DATA.computations) {
      const card = el("div", "card");
      card.appendChild(el("div", "item-title", c.title));
      card.appendChild(el("div", "item-path", c.pagePath));
      const badges = el("div", "badges");
      badges.appendChild(el("span", "badge", "runtime: " + (c.runtime || "missing")));
      badges.appendChild(el("span", "badge", "source: " + c.computationSource));
      badges.appendChild(el("span", trustBadgeClass(c.trustTier), c.trustTier));
      badges.appendChild(el("span", freshBadgeClass(c.freshness), c.freshness));
      card.appendChild(badges);
      const kv = el("div", "mono");
      kv.textContent =
        "contractDigest=" +
        c.contractDigest +
        (c.computationDigest ? " | computationDigest=" + c.computationDigest : "") +
        (c.computationPath ? " | file=" + c.computationPath : "");
      card.appendChild(el("div", "section-label", "Digests & Source"));
      card.appendChild(kv);
      if (c.executorResource || c.attesterResource || c.executorReceiptFields.length) {
        card.appendChild(el("div", "section-label", "Execution & Attestation"));
        const line = el("div", "muted");
        const parts = [];
        if (c.executorResource) parts.push("executor: " + c.executorResource);
        if (c.executorReceiptFields.length) parts.push("receipt: " + c.executorReceiptFields.join(", "));
        if (c.attesterResource) parts.push("attester: " + c.attesterResource);
        line.textContent = parts.join(" | ");
        card.appendChild(line);
      }
      if (c.parameters.length) {
        card.appendChild(el("div", "section-label", "Parameters"));
        const tbl = el("table", "table");
        const thead = el("thead");
        const hr = el("tr");
        for (const h of ["Name", "Type", "Required", "Default", "Description"]) {
          hr.appendChild(el("th", "", h));
        }
        thead.appendChild(hr);
        tbl.appendChild(thead);
        const tbody = el("tbody");
        for (const p of c.parameters) {
          const tr = el("tr");
          tr.appendChild(el("td", "mono", p.name));
          tr.appendChild(el("td", "mono", p.type));
          tr.appendChild(el("td", "", p.required ? "yes" : "no"));
          tr.appendChild(el("td", "mono", p.defaultText));
          tr.appendChild(el("td", "", p.description));
          tbody.appendChild(tr);
        }
        tbl.appendChild(tbody);
        card.appendChild(tbl);
      }
      if (c.issues.length) {
        card.appendChild(el("div", "section-label", "Issues"));
        const row = el("div", "badges");
        for (const msg of c.issues) row.appendChild(el("span", "badge badge-error", msg));
        card.appendChild(row);
      }
      if (c.warnings.length) {
        card.appendChild(el("div", "section-label", "Warnings"));
        const row = el("div", "badges");
        for (const msg of c.warnings) row.appendChild(el("span", "badge badge-stale", msg));
        card.appendChild(row);
      }
      list.appendChild(card);
    }
    computationsPanel.appendChild(list);
  };

  const renderAssets = () => {
    assetsPanel.textContent = "";
    const card = el("div", "card");
    const tbl = el("table", "table");
    const thead = el("thead");
    const hr = el("tr");
    for (const h of ["Path", "Kind", "MIME", "Encoding", "Size", "SHA-256", "Preview"]) {
      hr.appendChild(el("th", "", h));
    }
    thead.appendChild(hr);
    tbl.appendChild(thead);
    const tbody = el("tbody");
    for (const a of DATA.assets) {
      const tr = el("tr");
      tr.appendChild(el("td", "mono", a.path));
      tr.appendChild(el("td", "", a.kind));
      tr.appendChild(el("td", "mono", a.mimeType));
      tr.appendChild(el("td", "", a.encoding));
      tr.appendChild(el("td", "mono", String(a.sizeBytes)));
      const shaTd = el("td", "mono", a.sha256.slice(0, 16));
      shaTd.title = a.sha256;
      tr.appendChild(shaTd);
      const prevTd = el("td");
      if (a.previewDataUrl && SAFE_RASTER_RE.test(a.previewDataUrl)) {
        const img = el("img", "asset-thumb");
        img.src = a.previewDataUrl;
        img.alt = a.path;
        prevTd.appendChild(img);
        const dl = el("a", "download-link", "Download");
        dl.href = a.previewDataUrl;
        dl.download = a.path.split("/").pop() || "asset";
        prevTd.appendChild(dl);
      } else if (a.previewBlockedReason) {
        prevTd.appendChild(el("span", "muted", a.previewBlockedReason));
      } else {
        prevTd.appendChild(el("span", "muted", "-"));
      }
      tr.appendChild(prevTd);
      tbody.appendChild(tr);
    }
    tbl.appendChild(tbody);
    card.appendChild(tbl);
    assetsPanel.appendChild(card);
  };

  renderConceptTree();
  renderConceptDetail();
  renderComputations();
  renderAssets();
})();`;

export function renderOkfVizHtml(input: RenderOkfVizInput): RenderOkfVizResult {
  const sortedFiles = [...input.files]
    .map((f) => ({
      ...f,
      relPath: normRel(f.path),
      encoding: f.encoding ?? ("utf8" as const),
    }))
    .filter((f) => Boolean(f.relPath))
    .sort((a, b) => a.relPath.localeCompare(b.relPath));

  const decodedByPath = new Map<
    string,
    {
      file: (typeof sortedFiles)[number];
      bytes: Uint8Array;
      validBase64: boolean;
    }
  >();
  for (const file of sortedFiles) {
    const decoded = decodeFileBytes(file);
    decodedByPath.set(file.relPath, { file, ...decoded });
  }

  const conceptFiles = sortedFiles.filter(
    (f) =>
      f.encoding !== "base64" &&
      FM.isWikiConceptPath(f.relPath) &&
      FM.isOkfConceptDocument(f.relPath, f.content),
  );
  const conceptPaths = new Set(conceptFiles.map((f) => f.relPath));
  const now = new Date();
  const edges: VizEdge[] = [];
  const edgeKeys = new Set<string>();
  const linksByPage = new Map<string, Set<string>>();
  const backlinksByPage = new Map<string, Set<string>>();
  for (const cp of conceptPaths) {
    linksByPage.set(cp, new Set());
    backlinksByPage.set(cp, new Set());
  }

  const addEdge = (source: string, target: string, relation: string) => {
    if (source === target || !conceptPaths.has(target)) return;
    linksByPage.get(source)?.add(target);
    backlinksByPage.get(target)?.add(source);
    const key = `${source}\0${target}\0${relation}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push({ source, target, relation });
  };

  const concepts: VizConceptNode[] = [];
  const computations: VizComputationItem[] = [];
  const readBundleFile = (relPath: string): Uint8Array | string | undefined => {
    const entry = decodedByPath.get(relPath);
    if (!entry) return undefined;
    return entry.file.encoding === "base64" ? entry.bytes : entry.file.content;
  };
  const hasBundleFile = (relPath: string): boolean =>
    decodedByPath.has(relPath);

  for (const file of conceptFiles) {
    const { block, body } = FM.splitFrontmatter(file.content);
    const fm = FM.parseFrontmatterBlock(block) ?? {};
    const title = FM.isNonEmpty(fm.title)
      ? fm.title.trim()
      : FM.deriveMinimalFrontmatter(body, file.relPath).title;
    const type = FM.isNonEmpty(fm.type) ? fm.type.trim() : "Reference";
    const description = FM.isNonEmpty(fm.description)
      ? fm.description.trim()
      : "";
    const tags = FM.readTags(fm.tags, true);
    const aliases = FM.readAliases(fm.aliases);
    const status = FM.isNonEmpty(fm.status) ? fm.status.trim() : "";
    const staleAfter = FM.isNonEmpty(fm.stale_after)
      ? fm.stale_after.trim()
      : "";
    const trustTier = FM.deriveTrustTier(fm);
    const freshness = FM.isStaleOkf(fm, now) ? "stale" : "fresh";
    const verifiedCount = FM.asRecArr(fm.verified).length;
    const sourceCount = FM.asRecArr(fm.sources).length;

    for (const rawTarget of extractMarkdownLinks(body)) {
      const target = FM.resolveOkfPath(
        rawTarget,
        file.relPath,
        true,
        conceptPaths,
      );
      if (target) addEdge(file.relPath, target, "links_to");
    }
    for (const [fmKey, relation] of EPISTEMIC_FM_KEYS) {
      for (const rawTarget of FM.readTags(fm[fmKey], true)) {
        const target = FM.resolveOkfPath(
          rawTarget,
          file.relPath,
          true,
          conceptPaths,
        );
        if (target) addEdge(file.relPath, target, relation);
      }
    }

    const parsedComp = parseAttestedComputation(file.relPath, file.content, {
      readBundleFile,
      hasBundleFile,
      now,
    });
    if (parsedComp) {
      computations.push({
        pagePath: parsedComp.pagePath,
        title: parsedComp.title,
        runtime: parsedComp.runtime,
        computationSource: parsedComp.computationSource,
        computationPath: parsedComp.computationPath ?? "",
        computationDigest: parsedComp.computationDigest ?? "",
        contractDigest: parsedComp.contractDigest,
        trustTier: parsedComp.trustTier,
        freshness: parsedComp.freshness,
        executorResource: parsedComp.executorResource ?? "",
        executorReceiptFields: parsedComp.executorReceiptFields,
        attesterResource: parsedComp.attesterResource ?? "",
        parameters: parsedComp.parameters.map((p) => ({
          name: p.name,
          type: p.type,
          required: p.required,
          description: p.description ?? "",
          defaultText:
            p.default !== undefined ? JSON.stringify(p.default) : "-",
        })),
        issues: parsedComp.issues,
        warnings: parsedComp.warnings,
      });
    }

    concepts.push({
      path: file.relPath,
      title,
      type,
      description,
      tags,
      aliases,
      status,
      trustTier,
      freshness,
      staleAfter,
      verifiedCount,
      sourceCount,
      links: [],
      backlinks: [],
      bodyPreview: body.trim().slice(0, MAX_BODY_PREVIEW_CHARS),
    });
  }

  for (const c of concepts) {
    c.links = [...(linksByPage.get(c.path) ?? [])].sort(FM.cmp);
    c.backlinks = [...(backlinksByPage.get(c.path) ?? [])].sort(FM.cmp);
  }

  const assets: VizAssetItem[] = sortedFiles.map((file) => {
    const entry = decodedByPath.get(file.relPath)!;
    const sizeBytes = file.sizeBytes ?? entry.bytes.byteLength;
    const sha256 = file.sha256 ?? sha256HexBytes(entry.bytes);
    const kind: VizAssetItem["kind"] = conceptPaths.has(file.relPath)
      ? "concept"
      : FM.isReservedBundleFile(file.relPath)
        ? "reserved"
        : "asset";
    const ext = path.posix.extname(file.relPath).toLowerCase();
    const mimeType = guessAssetMime(file.relPath, file.encoding);
    let previewDataUrl: string | undefined;
    let previewBlockedReason = "";
    if (UNSAFE_PREVIEW_EXTS.has(ext)) {
      previewBlockedReason = "Preview disabled for active/vector markup";
    } else if (
      entry.validBase64 &&
      entry.bytes.byteLength > 0 &&
      entry.bytes.byteLength <= MAX_RASTER_PREVIEW_BYTES
    ) {
      const safeRaster = detectSafeRasterMime(file.relPath, entry.bytes);
      if (safeRaster) {
        previewDataUrl = `data:${safeRaster};base64,${Buffer.from(entry.bytes).toString("base64")}`;
      }
    }
    return {
      path: file.relPath,
      kind,
      encoding: file.encoding,
      mimeType,
      sizeBytes,
      sha256,
      previewBlockedReason,
      ...(previewDataUrl !== undefined ? { previewDataUrl } : {}),
    };
  });

  const payload = {
    kbId: input.kbId,
    kbName: input.kbName ?? input.kbId,
    headSha: input.headSha ?? "",
    okfVersion: input.okfVersion ?? FM.OKF_VERSION,
    concepts,
    edges,
    computations,
    assets,
  };

  const scriptContent = `const DATA = ${escapeEmbeddedJson(payload)};\n${VIZ_SCRIPT_BODY}`;
  const styleHash = sha256Base64(VIZ_STYLE);
  const scriptHash = sha256Base64(scriptContent);
  const cspHeader = `default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'sha256-${styleHash}'; script-src 'sha256-${scriptHash}'; img-src data:;`;
  const titleText = escapeHtmlText(
    `${input.kbName || input.kbId} — OKF v${input.okfVersion ?? FM.OKF_VERSION} Visualizer`,
  );

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${cspHeader}">
<title>${titleText}</title>
<style>${VIZ_STYLE}</style>
</head>
<body>
<div id="okf-viz-app"></div>
<script>${scriptContent}</script>
</body>
</html>
`;

  return { html, cspHeader };
}
