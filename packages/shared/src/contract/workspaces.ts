import { oc } from "@orpc/contract";
import { openapi } from "@orpc/openapi";
import { z } from "zod";
import {
  AuditLogSchema,
  PaginationMetaSchema,
  WorkspaceUsageSummarySchema,
} from "../common.js";
import {
  AddWorkspaceMemberInputSchema,
  ApiKeySchema,
  AuthTypeSchema,
  CreateApiKeyInputSchema,
  CreateKnowledgeBaseInputSchema,
  CreateWorkspaceInputSchema,
  CreateWorkspaceInvitationInputSchema,
  KnowledgeBaseSchema,
  RbacRoleSchema,
  TransferOwnershipInputSchema,
  UpdateWorkspaceInputSchema,
  UpdateWorkspaceMemberRoleInputSchema,
  WorkspaceInvitationSchema,
  WorkspaceMemberSchema,
  WorkspaceSchema,
} from "../tenant.js";
import {
  DeletedResponseSchema,
  IdempotencyHeadersSchema,
  namedSchema,
  PaginationQuerySchema,
  v1Contract,
  v1MutationContract,
  withIdempotencyResponseHeader,
} from "./common.js";

const ws = v1Contract.meta(openapi({ tags: ["Workspaces"] }));
const wsMutation = v1MutationContract.meta(openapi({ tags: ["Workspaces"] }));
const id = z.string().min(1);
const nonNegInt = z.number().int().nonnegative();

const WsIdParamsSchema = z.object({ wsId: id });
const WorkspaceUsageQuerySchema = z.object({ days: z.string().optional() });
const AuditLogsQuerySchema = PaginationQuerySchema.extend({
  role: RbacRoleSchema.optional(),
  authType: AuthTypeSchema.optional(),
});

export const PaginationMetaModelSchema = namedSchema(
  "PaginationMeta",
  PaginationMetaSchema,
);
export const WorkspaceModelSchema = namedSchema("Workspace", WorkspaceSchema);
export const WorkspaceMemberModelSchema = namedSchema(
  "WorkspaceMember",
  WorkspaceMemberSchema,
);
export const WorkspaceInvitationModelSchema = namedSchema(
  "WorkspaceInvitation",
  WorkspaceInvitationSchema,
);
export const ApiKeyModelSchema = namedSchema("ApiKey", ApiKeySchema);
export const CreateWorkspaceApiKeyResponseSchema = namedSchema(
  "CreateWorkspaceApiKeyResponse",
  z.object({
    apiKey: ApiKeyModelSchema,
    secretKey: id,
    key: id,
  }),
);
export const AuditLogModelSchema = namedSchema("AuditLog", AuditLogSchema);
export const KnowledgeBaseModelSchema = namedSchema(
  "KnowledgeBase",
  KnowledgeBaseSchema,
);
export const KbStatsModelSchema = namedSchema(
  "KbStats",
  z.object({
    pageCount: nonNegInt,
    sourceCount: nonNegInt,
    claimIssueCount: nonNegInt,
    scenarioReviewCount: nonNegInt.optional(),
    expiredPageCount: nonNegInt.optional(),
    draftPageCount: nonNegInt.optional(),
    pendingSourceCount: nonNegInt,
    errorSourceCount: nonNegInt,
    failedConnectionCount: nonNegInt.optional(),
    partialConnectionCount: nonNegInt.optional(),
    openProposalCount: nonNegInt.optional(),
    openRequestCount: nonNegInt.optional(),
    myRequestCount: nonNegInt.optional(),
    myAnsweredCount: nonNegInt.optional(),
    openFeedbackCount: nonNegInt.optional(),
    lastJobStatus: z.string().nullable(),
    lastCompiledAt: z.string().nullable(),
  }),
);
export const KbWithStatsModelSchema = namedSchema(
  "KbWithStats",
  KnowledgeBaseSchema.extend({ stats: KbStatsModelSchema }),
);
export const WorkspaceOverviewSummaryModelSchema = namedSchema(
  "WorkspaceOverviewSummary",
  z.object({
    kbCount: nonNegInt,
    totalSources: nonNegInt,
    totalPages: nonNegInt,
    totalClaimIssues: nonNegInt,
    memberCount: nonNegInt,
    apiKeyCount: nonNegInt,
  }),
);
export const WorkspaceOverviewModelSchema = namedSchema(
  "WorkspaceOverview",
  z.object({
    workspace: WorkspaceModelSchema,
    summary: WorkspaceOverviewSummaryModelSchema,
    kbs: z.array(KbWithStatsModelSchema),
  }),
);
export const WorkspaceUsageSummaryModelSchema = namedSchema(
  "WorkspaceUsageSummary",
  WorkspaceUsageSummarySchema,
);

export const workspacesContract = oc.router({
  list: ws
    .meta(
      openapi({
        method: "GET",
        path: "/workspaces",
        summary: "List accessible workspaces (paginated)",
        successDescription: "Workspaces list with pagination",
      }),
    )
    .input(z.object({ query: PaginationQuerySchema.optional() }).optional())
    .output(
      z.object({
        workspaces: z.array(WorkspaceModelSchema),
        pagination: PaginationMetaModelSchema,
      }),
    ),

  create: wsMutation
    .meta(
      openapi({
        method: "POST",
        path: "/workspaces",
        summary: "Create workspace",
        successStatus: 201,
        successDescription: "Workspace created",
        spec: withIdempotencyResponseHeader,
      }),
    )
    .input(
      z.object({
        headers: IdempotencyHeadersSchema.optional(),
        body: CreateWorkspaceInputSchema,
      }),
    )
    .output(z.object({ workspace: WorkspaceModelSchema })),

  get: ws
    .meta(
      openapi({
        method: "GET",
        path: "/workspaces/{wsId}",
        summary: "Get workspace with members",
        successDescription: "Workspace and members",
      }),
    )
    .input(z.object({ params: WsIdParamsSchema }))
    .output(
      z.object({
        workspace: WorkspaceModelSchema,
        members: z.array(WorkspaceMemberModelSchema),
      }),
    ),

  update: wsMutation
    .meta(
      openapi({
        method: "PATCH",
        path: "/workspaces/{wsId}",
        summary: "Update workspace name or description",
        successDescription: "Updated workspace",
      }),
    )
    .input(
      z.object({
        params: WsIdParamsSchema,
        body: UpdateWorkspaceInputSchema,
      }),
    )
    .output(z.object({ workspace: WorkspaceModelSchema })),

  delete: wsMutation
    .meta(
      openapi({
        method: "DELETE",
        path: "/workspaces/{wsId}",
        summary: "Delete workspace and all associated KBs and storage",
        successDescription: "Workspace deleted",
      }),
    )
    .input(z.object({ params: WsIdParamsSchema }))
    .output(DeletedResponseSchema),

  transferOwnership: wsMutation
    .meta(
      openapi({
        method: "POST",
        path: "/workspaces/{wsId}/transfer-ownership",
        summary: "Atomically transfer workspace ownership to another member",
        successDescription: "Updated workspace members",
      }),
    )
    .input(
      z.object({
        params: WsIdParamsSchema,
        body: TransferOwnershipInputSchema,
      }),
    )
    .output(z.object({ members: z.array(WorkspaceMemberModelSchema) })),

  overview: ws
    .meta(
      openapi({
        method: "GET",
        path: "/workspaces/{wsId}/overview",
        summary:
          "Get workspace project overview with aggregated KPI summary and per-KB stats",
        successDescription: "Workspace overview with summary KPIs and KB stats",
      }),
    )
    .input(z.object({ params: WsIdParamsSchema }))
    .output(WorkspaceOverviewModelSchema),

  usage: ws
    .meta(
      openapi({
        method: "GET",
        path: "/workspaces/{wsId}/usage",
        summary: "Get workspace token usage summary and monthly quota status",
        successDescription: "Workspace usage summary",
      }),
    )
    .input(
      z.object({
        params: WsIdParamsSchema,
        query: WorkspaceUsageQuerySchema.optional(),
      }),
    )
    .output(WorkspaceUsageSummaryModelSchema),

  listInvitations: ws
    .meta(
      openapi({
        method: "GET",
        path: "/workspaces/{wsId}/invitations",
        summary: "List pending workspace invitations",
        successDescription: "Pending invitations",
      }),
    )
    .input(z.object({ params: WsIdParamsSchema }))
    .output(z.object({ invitations: z.array(WorkspaceInvitationModelSchema) })),

  createInvitation: wsMutation
    .meta(
      openapi({
        method: "POST",
        path: "/workspaces/{wsId}/invitations",
        summary: "Create a 7-day workspace invitation link",
        successStatus: 201,
        successDescription: "Invitation and one-time inviteUrl",
      }),
    )
    .input(
      z.object({
        params: WsIdParamsSchema,
        body: CreateWorkspaceInvitationInputSchema,
      }),
    )
    .output(
      z.object({
        invitation: WorkspaceInvitationModelSchema,
        inviteUrl: id,
      }),
    ),

  revokeInvitation: wsMutation
    .meta(
      openapi({
        method: "DELETE",
        path: "/workspaces/{wsId}/invitations/{inviteId}",
        summary: "Revoke a pending workspace invitation",
        successDescription: "Invitation revoked",
      }),
    )
    .input(z.object({ params: z.object({ wsId: id, inviteId: id }) }))
    .output(z.object({ revoked: z.literal(true) })),

  addMember: wsMutation
    .meta(
      openapi({
        method: "POST",
        path: "/workspaces/{wsId}/members",
        summary: "Add workspace member",
        successStatus: 201,
        successDescription: "Member added",
      }),
    )
    .input(
      z.object({
        params: WsIdParamsSchema,
        body: AddWorkspaceMemberInputSchema,
      }),
    )
    .output(z.object({ member: WorkspaceMemberModelSchema })),

  updateMemberRole: wsMutation
    .meta(
      openapi({
        method: "PATCH",
        path: "/workspaces/{wsId}/members/{memberId}",
        summary: "Update workspace member RBAC role",
        successDescription: "Role updated",
      }),
    )
    .input(
      z.object({
        params: z.object({ wsId: id, memberId: id }),
        body: UpdateWorkspaceMemberRoleInputSchema,
      }),
    )
    .output(z.object({ member: WorkspaceMemberModelSchema })),

  removeMember: wsMutation
    .meta(
      openapi({
        method: "DELETE",
        path: "/workspaces/{wsId}/members/{memberId}",
        summary: "Remove workspace member",
        successDescription: "Member removed",
      }),
    )
    .input(z.object({ params: z.object({ wsId: id, memberId: id }) }))
    .output(DeletedResponseSchema),

  listApiKeys: ws
    .meta(
      openapi({
        method: "GET",
        path: "/workspaces/{wsId}/api-keys",
        summary: "List active workspace API keys",
        successDescription: "API keys",
      }),
    )
    .input(
      z.object({
        params: WsIdParamsSchema,
        query: PaginationQuerySchema.optional(),
      }),
    )
    .output(
      z.object({
        apiKeys: z.array(ApiKeyModelSchema),
        pagination: PaginationMetaModelSchema,
      }),
    ),

  createApiKey: wsMutation
    .meta(
      openapi({
        method: "POST",
        path: "/workspaces/{wsId}/api-keys",
        summary: "Create scoped workspace API key",
        successStatus: 201,
        successDescription: "API key and one-time secretKey",
      }),
    )
    .input(
      z.object({
        params: WsIdParamsSchema,
        body: CreateApiKeyInputSchema,
      }),
    )
    .output(CreateWorkspaceApiKeyResponseSchema),

  revokeApiKey: wsMutation
    .meta(
      openapi({
        method: "DELETE",
        path: "/workspaces/{wsId}/api-keys/{keyId}",
        summary: "Revoke workspace API key",
        successDescription: "Revoked",
      }),
    )
    .input(z.object({ params: z.object({ wsId: id, keyId: id }) }))
    .output(DeletedResponseSchema),

  listAuditLogs: ws
    .meta(
      openapi({
        method: "GET",
        path: "/workspaces/{wsId}/audit-logs",
        summary: "List workspace audit logs (paginated)",
        successDescription: "Audit log list with pagination",
      }),
    )
    .input(
      z.object({
        params: WsIdParamsSchema,
        query: AuditLogsQuerySchema.optional(),
      }),
    )
    .output(
      z.object({
        logs: z.array(AuditLogModelSchema),
        pagination: PaginationMetaModelSchema,
      }),
    ),

  listKbs: ws
    .meta(
      openapi({
        method: "GET",
        path: "/workspaces/{wsId}/kbs",
        summary: "List knowledge bases in workspace",
        successDescription: "Knowledge bases",
      }),
    )
    .input(
      z.object({
        params: WsIdParamsSchema,
        query: PaginationQuerySchema.optional(),
      }),
    )
    .output(
      z.object({
        kbs: z.array(KnowledgeBaseModelSchema),
        pagination: PaginationMetaModelSchema,
      }),
    ),

  createKb: wsMutation
    .meta(
      openapi({
        method: "POST",
        path: "/workspaces/{wsId}/kbs",
        summary: "Create OKF v0.3 knowledge base",
        successStatus: 201,
        successDescription: "Knowledge base created",
        spec: withIdempotencyResponseHeader,
      }),
    )
    .input(
      z.object({
        params: WsIdParamsSchema,
        headers: IdempotencyHeadersSchema.optional(),
        body: CreateKnowledgeBaseInputSchema,
      }),
    )
    .output(z.object({ kb: KnowledgeBaseModelSchema })),
});
