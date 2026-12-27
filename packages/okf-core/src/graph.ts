import path from "node:path";
import { parseFrontmatterFields, splitFrontmatter } from "./frontmatter.js";
import {
  FsOkfStorage,
  normalizeVirtualPath,
  type OkfStorageBackend,
} from "./storage.js";

const EXCLUDED_FILES = new Set(["INSTRUCTIONS.md", "log.md"]);
const MARKDOWN_LINK = /\]\(([^)\s]+\.md)(?:#[^)]*)?\)/gu;
const WIKILINK = /\[\[([^\]\n]+)\]\]/gu;
const EXTERNAL_SCHEME = /^[a-z][a-z0-9+.-]*:/iu;

export const EPISTEMIC_RELATIONS = [
  "supersedes",
  "contradicts",
  "corroborates",
  "extends",
  "complements",
  "links_to",
] as const;

export type EpistemicRelation = (typeof EPISTEMIC_RELATIONS)[number];

export const EPISTEMIC_EDGE_WEIGHTS: Record<EpistemicRelation, number> = {
  supersedes: 0.85,
  contradicts: 0.48,
  corroborates: 0.42,
  extends: 0.38,
  complements: 0.28,
  links_to: 0.1,
};

export const LIFECYCLE_DEMOTION_MULTIPLIER = 0.4;

const DEMOTED_OKF_STATUSES = new Set(["deprecated", "archived", "superseded"]);

const FRONTMATTER_EPISTEMIC_RELATIONS = [
  "supersedes",
  "contradicts",
  "corroborates",
  "extends",
  "complements",
] as const;

type FrontmatterEpistemicRelation =
  (typeof FRONTMATTER_EPISTEMIC_RELATIONS)[number];

interface NodeEpistemicRefs {
  relations: Record<FrontmatterEpistemicRelation, string[]>;
  supersededBy: string[];
}

interface ParsedWikiNode {
  node: WikiNode;
  epistemicRefs: NodeEpistemicRefs;
}

export interface WikiMeta {
  type?: string;
  title?: string;
  description?: string;
  tags?: string[];
  status?: string;
  supersededBy?: string;
}

export interface WikiNode {
  id: string;
  title: string;
  type: string;
  description: string;
  tags: string[];
  status?: string;
  supersededBy?: string;
  body: string;
  size: number;
  links: string[];
  backlinks: string[];
}

export interface WikiEdge {
  source: string;
  target: string;
  relation?: EpistemicRelation;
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

export function isDemotedOkfStatus(status?: string): boolean {
  if (!status) return false;
  return DEMOTED_OKF_STATUSES.has(status.trim().toLowerCase());
}

export function toNodeId(rootPath: string, filePath: string): string {
  const normalizedRoot = normalizeVirtualPath(rootPath);
  const normalizedFile = normalizeVirtualPath(filePath);
  return path.posix
    .relative(normalizedRoot, normalizedFile)
    .replace(/\.md$/iu, "");
}

export function extractMarkdownLinks(body: string): string[] {
  const markdownLinks = [...body.matchAll(MARKDOWN_LINK)].map(
    (match) => match[1] ?? "",
  );
  const wikiLinks = [...body.matchAll(WIKILINK)]
    .map((match) => parseWikilinkTarget(match[1] ?? ""))
    .filter((target): target is string => target.length > 0);
  return [...markdownLinks, ...wikiLinks].filter((link) => link.length > 0);
}

export async function buildGraphFromStorage(
  backend: OkfStorageBackend,
  options: BuildGraphOptions = {},
): Promise<WikiGraph> {
  const rootPath = normalizeVirtualPath(options.rootPath ?? "/");
  const files = (await collectMarkdownPaths(backend, rootPath)).sort((a, b) =>
    a.localeCompare(b),
  );
  const parsedNodes = await Promise.all(
    files.map((file) => readNode(backend, file, rootPath)),
  );
  const edges = linkNodes(parsedNodes, rootPath);
  const nodes = parsedNodes.map((entry) => entry.node);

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
): Promise<ParsedWikiNode> {
  const raw = await backend.read(filePath);
  const fields = parseFrontmatterFields(raw) ?? {};
  const { body } = splitFrontmatter(raw);
  const meta = readMeta(fields);
  const epistemicRefs = readEpistemicRefs(fields);
  const baseName = path.posix.basename(filePath);
  const isIndex = baseName === "index.md";
  const title =
    meta.title ??
    (isIndex ? sectionTitle(filePath, rootPath) : firstHeading(body)) ??
    path.posix.basename(filePath, ".md");

  return {
    node: {
      id: toNodeId(rootPath, filePath),
      title,
      type: meta.type ?? (isIndex ? "Section" : "Reference"),
      description: meta.description ?? "",
      tags: meta.tags ?? [],
      ...(meta.status ? { status: meta.status } : {}),
      ...(meta.supersededBy ? { supersededBy: meta.supersededBy } : {}),
      body,
      size: body.length,
      links: [],
      backlinks: [],
    },
    epistemicRefs,
  };
}

function linkNodes(
  parsedNodes: ParsedWikiNode[],
  rootPath: string,
): WikiEdge[] {
  const byId = new Map(parsedNodes.map((entry) => [entry.node.id, entry.node]));
  const byBaseName = new Map<string, string>();
  for (const { node } of parsedNodes) {
    const baseName = path.posix.basename(node.id).toLowerCase();
    if (!byBaseName.has(baseName)) {
      byBaseName.set(baseName, node.id);
    }
  }

  const edges: WikiEdge[] = [];
  const seenTyped = new Set<string>();
  const seenPair = new Set<string>();
  const linkSets = new Map<string, Set<string>>();
  const backlinkSets = new Map<string, Set<string>>();

  const addEdge = (
    sourceId: string,
    targetId: string,
    relation: EpistemicRelation,
  ): void => {
    if (sourceId === targetId) return;
    const sourceNode = byId.get(sourceId);
    const targetNode = byId.get(targetId);
    if (!sourceNode || !targetNode) return;

    const pairKey = `${sourceId}\n${targetId}`;
    if (relation === "links_to" && seenPair.has(pairKey)) return;

    const typedKey = `${pairKey}\n${relation}`;
    if (seenTyped.has(typedKey)) return;

    seenTyped.add(typedKey);
    seenPair.add(pairKey);
    edges.push({ source: sourceId, target: targetId, relation });

    let sourceLinks = linkSets.get(sourceId);
    if (!sourceLinks) {
      sourceLinks = new Set();
      linkSets.set(sourceId, sourceLinks);
    }
    if (!sourceLinks.has(targetId)) {
      sourceLinks.add(targetId);
      sourceNode.links.push(targetId);
    }

    let targetBacklinks = backlinkSets.get(targetId);
    if (!targetBacklinks) {
      targetBacklinks = new Set();
      backlinkSets.set(targetId, targetBacklinks);
    }
    if (!targetBacklinks.has(sourceId)) {
      targetBacklinks.add(sourceId);
      targetNode.backlinks.push(sourceId);
    }
  };

  for (const { node, epistemicRefs } of parsedNodes) {
    const fileDir = path.posix.dirname(
      path.posix.join(rootPath, `${node.id}.md`),
    );

    for (const relation of FRONTMATTER_EPISTEMIC_RELATIONS) {
      for (const rawRef of epistemicRefs.relations[relation]) {
        const target = resolveGraphTarget(
          rawRef,
          fileDir,
          rootPath,
          byId,
          byBaseName,
        );
        if (target) {
          addEdge(node.id, target, relation);
        }
      }
    }

    let resolvedPrimarySupersededBy: string | undefined;
    for (const rawRef of epistemicRefs.supersededBy) {
      const replacementId = resolveGraphTarget(
        rawRef,
        fileDir,
        rootPath,
        byId,
        byBaseName,
      );
      if (replacementId && replacementId !== node.id) {
        if (!resolvedPrimarySupersededBy) {
          resolvedPrimarySupersededBy = replacementId;
        }
        addEdge(replacementId, node.id, "supersedes");
      }
    }
    if (resolvedPrimarySupersededBy) {
      node.supersededBy = resolvedPrimarySupersededBy;
    }
  }

  for (const { node } of parsedNodes) {
    const fileDir = path.posix.dirname(
      path.posix.join(rootPath, `${node.id}.md`),
    );
    for (const link of extractMarkdownLinks(node.body)) {
      const target = resolveGraphTarget(
        link,
        fileDir,
        rootPath,
        byId,
        byBaseName,
      );
      if (target) {
        addEdge(node.id, target, "links_to");
      }
    }
  }

  return edges;
}

function resolveGraphTarget(
  rawRef: string,
  fileDir: string,
  rootPath: string,
  byId: ReadonlyMap<string, WikiNode>,
  byBaseName: ReadonlyMap<string, string>,
): string | undefined {
  const trimmed = rawRef.trim();
  if (!trimmed || EXTERNAL_SCHEME.test(trimmed)) return undefined;
  const withoutFragment =
    trimmed.split("#", 1)[0]?.split("?", 1)[0]?.trim() ?? "";
  if (!withoutFragment) return undefined;

  let decodedLink: string;
  try {
    decodedLink = decodeURIComponent(withoutFragment);
  } catch {
    decodedLink = withoutFragment;
  }

  const resolvedTarget = decodedLink.startsWith("/")
    ? path.posix.normalize(decodedLink)
    : path.posix.resolve(fileDir, decodedLink);
  const relativeId = toNodeId(rootPath, resolvedTarget);
  if (byId.has(relativeId)) return relativeId;

  const rootId = decodedLink.replace(/^\/+/u, "").replace(/\.md$/iu, "");
  if (byId.has(rootId)) return rootId;

  if (!rootId.includes("/")) {
    const baseMatch = byBaseName.get(rootId.toLowerCase());
    if (baseMatch && byId.has(baseMatch)) return baseMatch;
  }

  return undefined;
}

function parseWikilinkTarget(rawInner: string): string {
  const withoutAlias = rawInner.split(/\\?\|/u, 1)[0] ?? "";
  const withoutFragment = withoutAlias.split("#", 1)[0] ?? "";
  return withoutFragment.trim();
}

function normalizeFrontmatterRef(raw: string): string {
  const trimmed = raw.trim();
  const wikiMatch = /^\[\[([^\]]+)\]\]$/u.exec(trimmed);
  return wikiMatch ? parseWikilinkTarget(wikiMatch[1] ?? "") : trimmed;
}

function readStringList(value: unknown): string[] {
  if (typeof value === "string") {
    const normalized = normalizeFrontmatterRef(value);
    return normalized ? [normalized] : [];
  }
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === "string")
      .map((item) => normalizeFrontmatterRef(item))
      .filter((item) => item.length > 0);
  }
  return [];
}

function readEpistemicRefs(fields: Record<string, unknown>): NodeEpistemicRefs {
  const relations: Record<FrontmatterEpistemicRelation, string[]> = {
    supersedes: [
      ...readStringList(fields.supersedes),
      ...readStringList(fields["x-kc-supersedes"]),
    ],
    contradicts: [
      ...readStringList(fields.contradicts),
      ...readStringList(fields["x-kc-contradicts"]),
    ],
    corroborates: [
      ...readStringList(fields.corroborates),
      ...readStringList(fields["x-kc-corroborates"]),
    ],
    extends: [
      ...readStringList(fields.extends),
      ...readStringList(fields["x-kc-extends"]),
    ],
    complements: [
      ...readStringList(fields.complements),
      ...readStringList(fields["x-kc-complements"]),
    ],
  };

  const supersededBy = [
    ...readStringList(fields.superseded_by),
    ...readStringList(fields["x-kc-superseded_by"]),
    ...readStringList(fields["x-kc-superseded-by"]),
  ];

  return { relations, supersededBy };
}

function readMeta(fields: Record<string, unknown>): WikiMeta {
  const scalar = (value: unknown): string | undefined =>
    typeof value === "string" && value.trim() ? value.trim() : undefined;
  const tags = Array.isArray(fields.tags)
    ? fields.tags.filter((item): item is string => typeof item === "string")
    : typeof fields.tags === "string" && fields.tags.trim()
      ? [fields.tags.trim()]
      : undefined;
  const supersededByList = [
    ...readStringList(fields.superseded_by),
    ...readStringList(fields["x-kc-superseded_by"]),
    ...readStringList(fields["x-kc-superseded-by"]),
  ];

  return {
    type: scalar(fields.type),
    title: scalar(fields.title),
    description: scalar(fields.description),
    tags,
    status: scalar(fields.status),
    supersededBy: supersededByList[0],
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
