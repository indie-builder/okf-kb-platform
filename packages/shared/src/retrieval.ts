import { z } from "zod";
import { ClaimEvidenceSchema, InspectedClaimSchema } from "./claims.js";
import { OkfSourceSchema } from "./okf.js";

export const RETRIEVAL_LIMITS = Object.freeze({
  queryCharacters: 2_000,
  questionCharacters: 4_000,
  sourcePathHints: 20,
  sourcePathCharacters: 500,
  searchResults: 20,
  defaultSearchResults: 5,
  pageCharacters: 1_000,
  sectionAnchors: 20,
  sectionAnchorCharacters: 500,
  excerptCharacters: 600,
  queryTerms: 64,
});

export const KbSearchModeSchema = z.enum(["bm25", "exact", "hybrid"]);
export type KbSearchMode = z.infer<typeof KbSearchModeSchema>;

export const KbSearchRequestSchema = z.object({
  kbId: z.string().min(1).optional(),
  workspaceId: z.string().min(1).optional(),
  query: z.string().trim().min(1).max(RETRIEVAL_LIMITS.queryCharacters),
  paths: z
    .array(z.string().min(1).max(RETRIEVAL_LIMITS.sourcePathCharacters))
    .max(RETRIEVAL_LIMITS.sourcePathHints)
    .optional(),
  limit: z.number().int().min(1).max(RETRIEVAL_LIMITS.searchResults).optional(),
  mode: KbSearchModeSchema.optional(),
});
export type KbSearchRequest = z.infer<typeof KbSearchRequestSchema>;

export const KbSearchResultSchema = z.object({
  kind: z.enum(["section", "source_chunk"]),
  kbId: z.string().min(1),
  kbName: z.string().min(1).optional(),
  page: z.string().min(1),
  section: z.string().min(1),
  ref: z.array(z.string().min(1)).min(1),
  title: z.string(),
  heading: z.string().optional(),
  description: z.string().optional(),
  content: z.string(),
  score: z.number(),
  sources: z.array(z.string().min(1)).optional(),
  sourceId: z.string().min(1).optional(),
  chunkIndex: z.number().int().nonnegative().optional(),
  status: z.string().min(1).optional(),
  supersededBy: z.string().min(1).optional(),
});
export type KbSearchResult = z.infer<typeof KbSearchResultSchema>;

export const KbSearchResponseSchema = z.object({
  results: z.array(KbSearchResultSchema),
  total: z.number().int().nonnegative(),
  hybridUsed: z.boolean().optional(),
  reranked: z.boolean().optional(),
});
export type KbSearchResponse = z.infer<typeof KbSearchResponseSchema>;

export const KbReadRequestSchema = z.object({
  kbId: z.string().min(1),
  page: z.string().min(1).max(RETRIEVAL_LIMITS.pageCharacters),
  sections: z
    .array(z.string().min(1).max(RETRIEVAL_LIMITS.sectionAnchorCharacters))
    .min(1)
    .max(RETRIEVAL_LIMITS.sectionAnchors),
  includeProvenance: z.boolean().optional(),
});
export type KbReadRequest = z.infer<typeof KbReadRequestSchema>;

export const KbReadSectionSchema = z.object({
  section: z.string().min(1),
  heading: z.string().optional(),
  content: z.string(),
});
export type KbReadSection = z.infer<typeof KbReadSectionSchema>;

export const KbReadProvenanceClaimSchema = z.object({
  id: z.string().min(1),
  statement: z.string().min(1).optional(),
  evidence: z.array(ClaimEvidenceSchema),
});
export type KbReadProvenanceClaim = z.infer<typeof KbReadProvenanceClaimSchema>;

export const KbReadProvenanceSchema = z.object({
  sources: z.array(OkfSourceSchema),
  claims: z.array(KbReadProvenanceClaimSchema),
});
export type KbReadProvenance = z.infer<typeof KbReadProvenanceSchema>;

export const KbReadResponseSchema = z.object({
  kbId: z.string().min(1),
  page: z.string().min(1),
  title: z.string().optional(),
  sections: z.array(KbReadSectionSchema),
  provenance: KbReadProvenanceSchema.optional(),
});
export type KbReadResponse = z.infer<typeof KbReadResponseSchema>;

export const CITATION_TRUST_STATUSES = [
  "verified",
  "generated",
  "stale",
  "unresolved",
] as const;
export const CitationTrustStatusSchema = z.enum(CITATION_TRUST_STATUSES);
export type CitationTrustStatus = z.infer<typeof CitationTrustStatusSchema>;

export const KbCitationSchema = z.object({
  index: z.number().int().positive().optional(),
  kbId: z.string().min(1).optional(),
  kbName: z.string().min(1).optional(),
  kbMode: z.enum(["docs", "code", "hybrid"]).optional(),
  page: z.string().min(1),
  section: z.string().min(1).optional(),
  heading: z.string().min(1).optional(),
  ref: z.string().min(1),
  title: z.string().optional(),
  excerpt: z.string().optional(),
  trustStatus: CitationTrustStatusSchema.optional(),
  verifiedAt: z.string().min(1).optional(),
  generatedAt: z.string().min(1).optional(),
  sources: z.array(z.string().min(1)).optional(),
});
export type KbCitation = z.infer<typeof KbCitationSchema>;

export const KbAskMessageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().min(1),
});
export type KbAskMessage = z.infer<typeof KbAskMessageSchema>;

export const KbAskRequestSchema = z.object({
  kbId: z.string().min(1),
  workspaceId: z.string().min(1).optional(),
  question: z.string().trim().min(1).max(RETRIEVAL_LIMITS.questionCharacters),
  maxTurns: z.number().int().min(1).max(20).optional(),
  mode: z.enum(["auto", "claude-agent-sdk", "fallback"]).optional(),
  conversationHistory: z.array(KbAskMessageSchema).optional(),
});
export type KbAskRequest = z.infer<typeof KbAskRequestSchema>;

export const KbAskStreamEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("tool_call"),
    tool: z.string().min(1),
    input: z.record(z.string(), z.unknown()),
  }),
  z.object({
    type: z.literal("tool_result"),
    tool: z.string().min(1),
    summary: z.string(),
  }),
  z.object({
    type: z.literal("delta"),
    text: z.string(),
  }),
  z.object({
    type: z.literal("citations"),
    citations: z.array(KbCitationSchema),
  }),
  z.object({
    type: z.literal("done"),
    answer: z.string(),
    citations: z.array(KbCitationSchema),
    mode: z.enum(["claude-agent-sdk", "extractive-fallback"]),
  }),
  z.object({
    type: z.literal("error"),
    message: z.string(),
  }),
]);
export type KbAskStreamEvent = z.infer<typeof KbAskStreamEventSchema>;

export const BatchReadItemInputSchema = z.object({
  kbId: z.string().min(1),
  page: z.string().min(1).max(RETRIEVAL_LIMITS.pageCharacters),
  sections: z
    .array(z.string().min(1).max(RETRIEVAL_LIMITS.sectionAnchorCharacters))
    .max(RETRIEVAL_LIMITS.sectionAnchors)
    .optional(),
  includeProvenance: z.boolean().optional(),
});
export type BatchReadItemInput = z.infer<typeof BatchReadItemInputSchema>;

export const BatchReadRequestSchema = z.object({
  items: z.array(BatchReadItemInputSchema).min(1).max(30),
  maxTokens: z.number().int().min(200).max(32_000).optional(),
});
export type BatchReadRequest = z.infer<typeof BatchReadRequestSchema>;

export const BatchReadItemResultSchema = z.object({
  kbId: z.string().min(1),
  kbName: z.string().min(1),
  page: z.string().min(1),
  title: z.string(),
  section: z.string().min(1).optional(),
  heading: z.string().optional(),
  content: z.string(),
  tokens: z.number().int().nonnegative(),
  truncated: z.boolean(),
  trustStatus: CitationTrustStatusSchema.optional(),
  sources: z.array(z.string().min(1)).optional(),
  claims: z.array(InspectedClaimSchema).optional(),
});
export type BatchReadItemResult = z.infer<typeof BatchReadItemResultSchema>;

export const BatchReadResponseSchema = z.object({
  items: z.array(BatchReadItemResultSchema),
  totalTokens: z.number().int().nonnegative(),
  maxTokens: z.number().int().positive(),
  truncated: z.boolean(),
  omittedCount: z.number().int().nonnegative(),
});
export type BatchReadResponse = z.infer<typeof BatchReadResponseSchema>;

export const ContextPackMatchReasonSchema = z.enum([
  "file_match",
  "search_match",
  "neighbor",
]);
export type ContextPackMatchReason = z.infer<
  typeof ContextPackMatchReasonSchema
>;

export const ContextPackRequestSchema = z.object({
  workspaceId: z.string().min(1).optional(),
  kbId: z.string().min(1).optional(),
  kbIds: z.array(z.string().min(1)).optional(),
  query: z.string().max(RETRIEVAL_LIMITS.queryCharacters).optional(),
  activeFiles: z
    .array(z.string().min(1).max(RETRIEVAL_LIMITS.sourcePathCharacters))
    .max(100)
    .optional(),
  gitDiff: z.string().max(200_000).optional(),
  maxTokens: z.number().int().min(200).max(32_000).optional(),
  includeGraphNeighbors: z.boolean().optional(),
  includeProvenance: z.boolean().optional(),
});
export type ContextPackRequest = z.infer<typeof ContextPackRequestSchema>;

export const ContextPackBudgetSchema = z.object({
  maxTokens: z.number().int().positive(),
  usedTokens: z.number().int().nonnegative(),
  truncated: z.boolean(),
});
export type ContextPackBudget = z.infer<typeof ContextPackBudgetSchema>;

export const ContextPackMatchedPageSchema = z.object({
  kbId: z.string().min(1),
  kbName: z.string().min(1),
  page: z.string().min(1),
  title: z.string(),
  reason: ContextPackMatchReasonSchema,
  score: z.number(),
  sections: z.array(z.string().min(1)),
  trustStatus: CitationTrustStatusSchema.optional(),
  relation: z.string().min(1).optional(),
  epistemicAlert: z.enum(["supersedes", "contradicts"]).optional(),
});
export type ContextPackMatchedPage = z.infer<
  typeof ContextPackMatchedPageSchema
>;

export const ContextPackNeighborPageSchema = z.object({
  kbId: z.string().min(1),
  page: z.string().min(1),
  title: z.string(),
  description: z.string().optional(),
  relation: z.string().min(1).optional(),
  epistemicAlert: z.enum(["supersedes", "contradicts"]).optional(),
});
export type ContextPackNeighborPage = z.infer<
  typeof ContextPackNeighborPageSchema
>;

export const ContextPackResponseSchema = z.object({
  packedMarkdown: z.string(),
  budget: ContextPackBudgetSchema,
  matchedPages: z.array(ContextPackMatchedPageSchema),
  neighborPages: z.array(ContextPackNeighborPageSchema),
  citations: z.array(KbCitationSchema),
  warnings: z.array(z.string()),
});
export type ContextPackResponse = z.infer<typeof ContextPackResponseSchema>;
