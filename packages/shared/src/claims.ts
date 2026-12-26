import { z } from "zod";
import { OkfActorEventSchema } from "./okf.js";

export const ClaimEvidenceSchema = z.object({
  resource: z.string().min(1),
  version: z.string().min(1),
});
export type ClaimEvidence = z.infer<typeof ClaimEvidenceSchema>;

export const ProposedClaimEvidenceSchema = z.object({
  resource: z.string().min(1),
});
export type ProposedClaimEvidence = z.infer<typeof ProposedClaimEvidenceSchema>;

export const ClaimSchema = z.object({
  id: z.string().min(1),
  statement: z.string().min(1),
  evidence: z.array(ClaimEvidenceSchema).min(1),
});
export type Claim = z.infer<typeof ClaimSchema>;

export const GroundingIssueKindSchema = z.enum(["stale", "unresolved"]);
export type GroundingIssueKind = z.infer<typeof GroundingIssueKindSchema>;

export const GroundingIssueSchema = z.object({
  page: z.string().min(1),
  kind: GroundingIssueKindSchema,
  claimId: z.string().min(1),
  resources: z.array(z.string().min(1)),
});
export type GroundingIssue = z.infer<typeof GroundingIssueSchema>;

export const AddClaimOperationSchema = z.object({
  op: z.literal("add"),
  statement: z.string().min(1),
  evidence: z.array(ProposedClaimEvidenceSchema).min(1),
});

export const ConfirmClaimOperationSchema = z.object({
  op: z.literal("confirm"),
  id: z.string().min(1),
});

export const UpdateClaimOperationSchema = z.object({
  op: z.literal("update"),
  id: z.string().min(1),
  statement: z.string().min(1).optional(),
  evidence: z.array(ProposedClaimEvidenceSchema).min(1).optional(),
});

export const RetractClaimOperationSchema = z.object({
  op: z.literal("retract"),
  id: z.string().min(1),
});

export const ClaimOperationSchema = z.discriminatedUnion("op", [
  AddClaimOperationSchema,
  ConfirmClaimOperationSchema,
  UpdateClaimOperationSchema,
  RetractClaimOperationSchema,
]);
export type ClaimOperation = z.infer<typeof ClaimOperationSchema>;

export const ClaimReconciliationInputSchema = z.object({
  page: z.string().min(1),
  operations: z.array(ClaimOperationSchema).min(1),
});
export type ClaimReconciliationInput = z.infer<
  typeof ClaimReconciliationInputSchema
>;

export const PageClaimsSchema = z.object({
  schemaVersion: z.number().int().positive(),
  pageVersion: z.string().min(1),
  claims: z.array(ClaimSchema),
  verification: OkfActorEventSchema.optional(),
});
export type PageClaims = z.infer<typeof PageClaimsSchema>;

export const InspectedClaimIssueSchema = z.object({
  kind: GroundingIssueKindSchema,
  resources: z.array(z.string().min(1)),
});
export type InspectedClaimIssue = z.infer<typeof InspectedClaimIssueSchema>;

export const InspectedClaimSchema = z.object({
  id: z.string().min(1),
  statement: z.string().min(1),
  evidence: z.array(z.string().min(1)),
  issue: InspectedClaimIssueSchema.optional(),
});
export type InspectedClaim = z.infer<typeof InspectedClaimSchema>;
