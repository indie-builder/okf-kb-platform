import { oc } from "@orpc/contract";
import { openapi } from "@orpc/openapi";
import { z } from "zod";
import { CompileJobSchema } from "../okf.js";
import {
  BatchReadRequestSchema,
  BatchReadResponseSchema,
  ContextPackRequestSchema,
  ContextPackResponseSchema,
  KbReadRequestSchema,
  KbReadResponseSchema,
  KbSearchResponseSchema,
  KbSearchTrustSchema,
  RETRIEVAL_LIMITS,
} from "../retrieval.js";
import { namedSchema, v1Contract, v1MutationContract } from "./common.js";

const s1 = z.string().min(1);
const CompileJobModelSchema = namedSchema("CompileJob", CompileJobSchema);

export const CompileJobResponseSchema = namedSchema(
  "CompileJobResponse",
  z.object({
    job: CompileJobModelSchema,
  }),
);

export const KbSearchWireModeSchema = z.enum([
  "graph",
  "bm25",
  "exact",
  "hybrid",
]);

export const KbSearchWireRequestSchema = namedSchema(
  "KbSearchWireRequest",
  z.object({
    kbId: s1.optional(),
    kbIds: z.array(s1).optional(),
    workspaceId: s1.optional(),
    query: z.string().trim().min(1).max(RETRIEVAL_LIMITS.queryCharacters),
    paths: z
      .array(s1.max(RETRIEVAL_LIMITS.sourcePathCharacters))
      .max(RETRIEVAL_LIMITS.sourcePathHints)
      .optional(),
    limit: z
      .number()
      .int()
      .min(1)
      .max(RETRIEVAL_LIMITS.searchResults)
      .optional(),
    mode: KbSearchWireModeSchema.optional(),
    expandHops: z.union([z.literal(0), z.literal(1)]).optional(),
    includeRaw: z.boolean().optional(),
    trust: KbSearchTrustSchema.optional(),
  }),
);

const TAGS = ["Retrieval & Q&A"];

export const retrievalContract = oc.router({
  getCompileJob: v1Contract
    .meta(
      openapi({
        method: "GET",
        path: "/jobs/{jobId}",
        operationId: "retrieval.getCompileJob",
        tags: TAGS,
        summary: "Get compile job status",
      }),
    )
    .input(
      z.object({
        params: z.object({ jobId: s1 }),
      }),
    )
    .output(CompileJobResponseSchema),

  search: v1MutationContract
    .meta(
      openapi({
        method: "POST",
        path: "/search",
        operationId: "retrieval.search",
        tags: TAGS,
        summary:
          "Pure OKF v0.3 multi-field BM25 + 1-hop typed epistemic graph search (graph, bm25, exact, or hybrid) over OKF H2 sections",
      }),
    )
    .input(
      z.object({
        body: KbSearchWireRequestSchema,
      }),
    )
    .output(namedSchema("KbSearchResponse", KbSearchResponseSchema)),

  read: v1MutationContract
    .meta(
      openapi({
        method: "POST",
        path: "/read",
        operationId: "retrieval.read",
        tags: TAGS,
        summary:
          "Read exact H2 sections with optional OKF source and claim provenance",
      }),
    )
    .input(
      z.object({
        body: namedSchema("KbReadRequest", KbReadRequestSchema),
      }),
    )
    .output(namedSchema("KbReadResponse", KbReadResponseSchema)),

  readBatch: v1MutationContract
    .meta(
      openapi({
        method: "POST",
        path: "/read/batch",
        operationId: "retrieval.readBatch",
        tags: TAGS,
        summary:
          "Batch-read multiple OKF pages or sections with deduplication and maxTokens budget trimming",
      }),
    )
    .input(
      z.object({
        body: namedSchema("BatchReadRequest", BatchReadRequestSchema),
      }),
    )
    .output(namedSchema("BatchReadResponse", BatchReadResponseSchema)),

  packContext: v1MutationContract
    .meta(
      openapi({
        method: "POST",
        path: "/context/pack",
        operationId: "retrieval.packContext",
        tags: TAGS,
        summary:
          "Assemble progressive L0-L3 token-budgeted OKF context from activeFiles, gitDiff, scenario, and/or query",
      }),
    )
    .input(
      z.object({
        body: namedSchema("ContextPackRequest", ContextPackRequestSchema),
      }),
    )
    .output(namedSchema("ContextPackResponse", ContextPackResponseSchema)),
});
