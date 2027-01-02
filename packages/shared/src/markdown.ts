import type { OkfTrustTier } from "./okf.js";
import type { EpistemicEdgeType } from "./retrieval.js";

const FRONTMATTER_BLOCK_RE =
  /^\ufeff?---[ \t]*\n(?:---[ \t]*(?:\n|$)|[\s\S]*?\n---[ \t]*(?:\n|$))/u;

export type FrontmatterIssue = {
  code: string;
  line?: number;
  message: string;
};

export type EpistemicRelation = EpistemicEdgeType;

export interface WikiNode {
  id: string;
  title: string;
  type: string;
  description: string;
  tags: string[];
  aliases: string[];
  trustTier: OkfTrustTier;
  isStale: boolean;
  staleAfterMs?: number;
  generatedAt?: string;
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

export const isRawPath = (path: string): boolean => /^\/?raw\//iu.test(path);

export const normalizeWikiPath = (path: string): string =>
  path.replace(/^\/+/u, "").replace(/\/+/gu, "/");

export const slugifyHeadingText = (text: string): string =>
  text
    .toLowerCase()
    .trim()
    .replace(/\r\n?/gu, "\n")
    .replace(/[^\p{L}\p{M}\p{N}_\s-]|\p{Variation_Selector}/gu, "")
    .replace(/\s/gu, "-");

export const stripFrontmatter = (md: string): string => {
  const norm = md.replace(/\r\n/gu, "\n");
  const match = FRONTMATTER_BLOCK_RE.exec(norm);
  const body = match ? norm.slice(match[0].length) : norm;
  return body.trim() ? body.replace(/^(?:[ \t]*\n)+/u, "") : "";
};
