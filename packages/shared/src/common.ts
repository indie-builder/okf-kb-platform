import { z } from "zod";
import { E, arr as a, ew, lit, lo, o, obj, pi, trim } from "./_z.js";
import type { I } from "./_z.js";
import { AuthTypeSchema, RbacRoleSchema } from "./tenant.js";
export { AUTH_TYPES, AuthTypeSchema, type AuthType } from "./tenant.js";

const [errorCodes, rawErrorCodeSchema] = E(
  "bad_request validation_error unauthorized forbidden not_found conflict payload_too_large unprocessable_entity rate_limited bad_gateway service_unavailable gateway_timeout internal_error version_conflict proposal_required proposal_changed rebase_required dependency_drift",
);
export const ERROR_CODES = errorCodes;
export const ErrorCodeSchema = rawErrorCodeSchema.meta({ id: "ErrorCode" });
export type ErrorCode = I<typeof ErrorCodeSchema>;
export const [SORT_ORDERS, SortOrderSchema] = E("asc desc");
export type SortOrder = I<typeof SortOrderSchema>;
export const PaginationQuerySchema = o(
  "page:pi? offset:nni? cursor:s1? sortBy:s1? q:s?",
  {
    pageSize: pi.max(100).optional(),
    limit: pi.max(100).optional(),
    sortOrder: SortOrderSchema.optional(),
  },
);
export type PaginationQuery = I<typeof PaginationQuerySchema>;
export const PaginationMetaSchema = o(
  "page:pi pageSize:pi total:nni totalPages:nni hasNext:b hasPrev:b nextCursor:s~",
);
export type PaginationMeta = I<typeof PaginationMetaSchema>;

export const [SERVER_ROLES, ServerRoleSchema] = E("all api worker");
export type ServerRole = I<typeof ServerRoleSchema>;
export const [STORAGE_MODES, StorageModeSchema] = E("postgres");
export type StorageMode = I<typeof StorageModeSchema>;
export const AuditLogSchema = o(
  "id:s1 workspaceId:s1 actorKeyId:s1~ actorUserId:s1~? actorEmail:s1~? action:s1 resourceType:s1 resourceId:s1~ requestId:s1~ traceId:s1~? metadata:rec createdAt:s1",
  { authType: AuthTypeSchema.optional(), actorRole: RbacRoleSchema },
);
export type AuditLog = I<typeof AuditLogSchema>;
export const AuditLogRecordSchema = AuditLogSchema;
export type AuditLogRecordDto = AuditLog;
export const AuditLogListResponseSchema = obj({
  logs: a(AuditLogSchema),
  pagination: PaginationMetaSchema.optional(),
});
export type AuditLogListResponse = I<typeof AuditLogListResponseSchema>;
export const HealthCheckStatusSchema = o(
  "ok:b configured:b? latencyMs:n? url:s? detail:s? backend:s? bucket:s? endpoint:s?",
).meta({ id: "HealthCheckStatus" });
export type HealthCheckStatus = I<typeof HealthCheckStatusSchema>;
export const HealthLiveResponseSchema = o("uptimeSeconds:n", {
  status: lit("ok"),
});
export type HealthLiveResponse = I<typeof HealthLiveResponseSchema>;
export const HealthReadyCapabilitiesSchema = o(
  "okfVersion:s1 epistemicGraph:b bm25:b",
);
export type HealthReadyCapabilities = I<typeof HealthReadyCapabilitiesSchema>;
export const HealthReadyResponseSchema = o("version:s1", {
  status: ew("ok degraded"),
  runtime: lit("bun"),
  role: ServerRoleSchema,
  storageMode: StorageModeSchema,
  checks: obj({
    database: HealthCheckStatusSchema,
    redis: HealthCheckStatusSchema,
    docreader: HealthCheckStatusSchema,
    objectStore: HealthCheckStatusSchema.optional(),
  }),
  capabilities: HealthReadyCapabilitiesSchema.optional(),
}).meta({ id: "HealthReadyResponse" });
export type HealthReadyResponse = I<typeof HealthReadyResponseSchema>;
export const StandardErrorDetailSchema = o(
  "message:s1 requestId:s1? traceId:s1?",
  {
    code: ErrorCodeSchema,
    details: z.unknown().optional(),
    currentVersionHash: z.string().nullable().optional(),
  },
);
export type StandardErrorDetail = I<typeof StandardErrorDetailSchema>;
export const StandardErrorEnvelopeSchema = obj({
  error: StandardErrorDetailSchema,
}).meta({ id: "StandardErrorEnvelope" });
export type StandardErrorEnvelope = I<typeof StandardErrorEnvelopeSchema>;

export const DocreaderPageSchema = o("page_number:pi text:s");
export type DocreaderPage = I<typeof DocreaderPageSchema>;
export const DocreaderMetadataSchema = lo(
  "page_count:nni char_count:nni parser:s1",
);
export type DocreaderMetadata = I<typeof DocreaderMetadataSchema>;
export const DocreaderParseResponseSchema = o(
  "filename:s1 mime_type:s1 markdown:s",
  { pages: a(DocreaderPageSchema), metadata: DocreaderMetadataSchema },
);
export type DocreaderParseResponse = I<typeof DocreaderParseResponseSchema>;
const drJson = o("filename:s1 content_base64:s1 mime_type:s1?");
export const DocreaderParseJsonRequestSchema = drJson;
export type DocreaderParseJsonRequest = I<typeof drJson>;
export const DocreaderHealthResponseSchema = o(
  "status:s1 service:s1 supported_formats:s1A",
);
export type DocreaderHealthResponse = I<typeof DocreaderHealthResponseSchema>;

export const KnowledgeRequestSchema = o(
  "id:s1 kbId:s1 question:s1 answer:s~ sourcePage:s~ createdAt:s1 updatedAt:s1",
);
export type KnowledgeRequest = I<typeof KnowledgeRequestSchema>;
export const RequestKnowledgeInputSchema = o("question:t2000");
export const ReplyToRequestInputSchema = o("answer:t50000 sourcePage:page?");
export type ReplyToRequestInput = I<typeof ReplyToRequestInputSchema>;
export const RequestStatusSchema = ew("open answered");
export type RequestStatus = I<typeof RequestStatusSchema>;
export const KnowledgeRequestListSchema = obj({
  items: a(KnowledgeRequestSchema),
  pagination: PaginationMetaSchema,
});
export type KnowledgeRequestList = I<typeof KnowledgeRequestListSchema>;

export const KbFaqSchema = o(
  "id:s1 kbId:s1 workspaceId:s1 question:s1 similarQuestions:sA answer:s1 sourcePage:s~? tags:sA enabled:b hitCount:nni createdBy:s~? createdAt:s1 updatedAt:s1",
);
export type KbFaq = I<typeof KbFaqSchema>;
export const CreateKbFaqInputSchema = o(
  "question:t2000 answer:t50000 sourcePage:d1000~? enabled:b?",
  {
    similarQuestions: a(trim(2000)).max(50).optional(),
    tags: a(trim(100)).max(50).optional(),
  },
);
export type CreateKbFaqInput = I<typeof CreateKbFaqInputSchema>;
export const UpdateKbFaqInputSchema = CreateKbFaqInputSchema.partial();
export type UpdateKbFaqInput = I<typeof UpdateKbFaqInputSchema>;
export const KbFaqListResponseSchema = obj({
  items: a(KbFaqSchema),
  pagination: PaginationMetaSchema,
});
export type KbFaqListResponse = I<typeof KbFaqListResponseSchema>;
export const [USAGE_EVENT_KINDS, UsageEventKindSchema] = E("compile qa");
export type UsageEventKind = I<typeof UsageEventKindSchema>;
export const UsageKindBreakdownSchema = o(
  "count:nni inputTokens:nni outputTokens:nni totalTokens:nni",
  { kind: UsageEventKindSchema },
);
export type UsageKindBreakdown = I<typeof UsageKindBreakdownSchema>;
export const UsageKbBreakdownSchema = o(
  "kbId:s1 totalEvents:nni totalTokens:nni",
);
export type UsageKbBreakdown = I<typeof UsageKbBreakdownSchema>;
export const WorkspaceUsageSummarySchema = o(
  "workspaceId:s1 periodDays:pi totalEvents:nni totalInputTokens:nni totalOutputTokens:nni totalTokens:nni monthlyQuotaTokens:nni quotaExceeded:b",
  { byKind: a(UsageKindBreakdownSchema), byKb: a(UsageKbBreakdownSchema) },
);
export type WorkspaceUsageSummary = I<typeof WorkspaceUsageSummarySchema>;
