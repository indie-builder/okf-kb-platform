import path from "node:path";
import { parseFrontmatterFields, splitFrontmatter } from "./frontmatter.js";
import {
  FsOkfStorage,
  normalizeVirtualPath,
  type OkfStorageBackend,
} from "./storage.js";

const EXCLUDED_FILES = new Set(["INSTRUCTIONS.md", "log.md"]);
const MARKDOWN_LINK = /\]\(([^)\s]+\.md)(?:#[^)]*)?\)/gu;

export interface WikiMeta {
  type?: string;
  title?: string;
  description?: string;
  tags?: string[];
}

export interface WikiNode {
  id: string;
  title: string;
  type: string;
  description: string;
  tags: string[];
  body: string;
  size: number;
  links: string[];
  backlinks: string[];
}

export interface WikiEdge {
  source: string;
  target: string;
}

export interface WikiGraph {
  root: string;
  generatedAt: string;
  types: string[];
  nodes: WikiNode[];
  edges: WikiEdge[];
}

export interface BuildGraphOptions {
  rootName?: string;
  rootPath?: string;
}

export function toNodeId(rootPath: string, filePath: string): string {
  const normalizedRoot = normalizeVirtualPath(rootPath);
  const normalizedFile = normalizeVirtualPath(filePath);
  return path.posix
    .relative(normalizedRoot, normalizedFile)
    .replace(/\.md$/iu, "");
}

export function extractMarkdownLinks(body: string): string[] {
  return [...body.matchAll(MARKDOWN_LINK)].map((match) => match[1]);
}

export async function buildGraphFromStorage(
  backend: OkfStorageBackend,
  options: BuildGraphOptions = {},
): Promise<WikiGraph> {
  const rootPath = normalizeVirtualPath(options.rootPath ?? "/");
  const files = (await collectMarkdownPaths(backend, rootPath)).sort((a, b) =>
    a.localeCompare(b),
  );
  const nodes = await Promise.all(
    files.map((file) => readNode(backend, file, rootPath)),
  );
  const edges = linkNodes(nodes, rootPath);

  return {
    root:
      options.rootName ??
      (rootPath === "/" ? "wiki" : path.posix.basename(rootPath)),
    generatedAt: new Date().toISOString(),
    types: [...new Set(nodes.map((node) => node.type))].sort(),
    nodes,
    edges,
  };
}

export async function buildGraph(wikiRoot: string): Promise<WikiGraph> {
  const resolved = path.resolve(wikiRoot);
  const storage = new FsOkfStorage(resolved);
  return buildGraphFromStorage(storage, {
    rootName: path.basename(resolved),
    rootPath: "/",
  });
}

async function collectMarkdownPaths(
  backend: OkfStorageBackend,
  dirPath: string,
): Promise<string[]> {
  const entries = await backend.list(dirPath);
  const out: string[] = [];

  for (const entry of entries) {
    const name = path.posix.basename(entry.path);
    if (!name || name.startsWith(".")) continue;
    if (entry.isDir) {
      out.push(...(await collectMarkdownPaths(backend, entry.path)));
    } else if (
      name.toLowerCase().endsWith(".md") &&
      !EXCLUDED_FILES.has(name)
    ) {
      out.push(entry.path);
    }
  }
  return out;
}

async function readNode(
  backend: OkfStorageBackend,
  filePath: string,
  rootPath: string,
): Promise<WikiNode> {
  const raw = await backend.read(filePath);
  const fields = parseFrontmatterFields(raw) ?? {};
  const { body } = splitFrontmatter(raw);
  const meta = readMeta(fields);
  const baseName = path.posix.basename(filePath);
  const isIndex = baseName === "index.md";
  const title =
    meta.title ??
    (isIndex ? sectionTitle(filePath, rootPath) : firstHeading(body)) ??
    path.posix.basename(filePath, ".md");

  return {
    id: toNodeId(rootPath, filePath),
    title,
    type: meta.type ?? (isIndex ? "Section" : "Reference"),
    description: meta.description ?? "",
    tags: meta.tags ?? [],
    body,
    size: body.length,
    links: [],
    backlinks: [],
  };
}

function linkNodes(nodes: WikiNode[], rootPath: string): WikiEdge[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const edges: WikiEdge[] = [];
  const seen = new Set<string>();

  for (const node of nodes) {
    const fileDir = path.posix.dirname(
      path.posix.join(rootPath, `${node.id}.md`),
    );
    for (const link of extractMarkdownLinks(node.body)) {
      if (/^[a-z][a-z0-9+.-]*:/iu.test(link)) continue;
      let decodedLink: string;
      try {
        decodedLink = decodeURIComponent(link);
      } catch {
        decodedLink = link;
      }
      const resolvedTarget = path.posix.resolve(fileDir, decodedLink);
      const target = toNodeId(rootPath, resolvedTarget);
      const targetNode = byId.get(target);
      const key = `${node.id}\n${target}`;
      if (!targetNode || target === node.id || seen.has(key)) continue;
      seen.add(key);
      edges.push({ source: node.id, target });
      node.links.push(target);
      targetNode.backlinks.push(node.id);
    }
  }

  return edges;
}

function readMeta(fields: Record<string, unknown>): WikiMeta {
  const scalar = (value: unknown): string | undefined =>
    typeof value === "string" && value.trim() ? value.trim() : undefined;
  const tags = Array.isArray(fields.tags)
    ? fields.tags.filter((item): item is string => typeof item === "string")
    : typeof fields.tags === "string" && fields.tags.trim()
      ? [fields.tags.trim()]
      : undefined;

  return {
    type: scalar(fields.type),
    title: scalar(fields.title),
    description: scalar(fields.description),
    tags,
  };
}

function firstHeading(body: string): string | undefined {
  return /^#\s+(.+)$/mu.exec(body)?.[1].trim();
}

function sectionTitle(filePath: string, rootPath: string): string {
  const dir = path.posix.dirname(filePath);
  const name = dir === rootPath ? "Home" : path.posix.basename(dir);
  return name.charAt(0).toUpperCase() + name.slice(1);
}
