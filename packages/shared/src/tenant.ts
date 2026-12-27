import { z } from "zod";
import { KbQaConfigSchema } from "./chat.js";

export const RBAC_ROLES = ["owner", "admin", "editor", "viewer"] as const;
export const RbacRoleSchema = z.enum(RBAC_ROLES);
export type RbacRole = z.infer<typeof RbacRoleSchema>;

export const PERMISSIONS = [
  "workspace:read",
  "workspace:update",
  "workspace:delete",
  "workspace:transfer",
  "member:manage",
  "apikey:manage",
  "audit:read",
  "kb:read",
  "kb:create",
  "kb:update",
  "kb:delete",
  "page:write",
  "source:write",
  "compile:run",
  "sync:read",
  "sync:manage",
] as const;
export const PermissionSchema = z.enum(PERMISSIONS);
export type Permission = z.infer<typeof PermissionSchema>;

export const API_KEY_SCOPES = [
  "kb:read",
  "kb:write",
  "kb:compile",
  "kb:admin",
  "sync:manage",
  "audit:read",
  "workspace:admin",
  "workspace:owner",
] as const;
export const ApiKeyScopeSchema = z.enum(API_KEY_SCOPES);
export type ApiKeyScope = z.infer<typeof ApiKeyScopeSchema>;

export const KNOWLEDGE_BASE_MODES = ["docs", "code", "hybrid"] as const;
export const KnowledgeBaseModeSchema = z.enum(KNOWLEDGE_BASE_MODES);
export type KnowledgeBaseMode = z.infer<typeof KnowledgeBaseModeSchema>;

export const WorkspaceSchema = z.object({
  id: z.string().min(1),
  slug: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type Workspace = z.infer<typeof WorkspaceSchema>;

export const CreateWorkspaceInputSchema = z.object({
  name: z.string().min(1).max(120),
  slug: z
    .string()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .optional(),
  description: z.string().max(1000).optional(),
});
export type CreateWorkspaceInput = z.infer<typeof CreateWorkspaceInputSchema>;

export const UpdateWorkspaceInputSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(1000).optional(),
});
export type UpdateWorkspaceInput = z.infer<typeof UpdateWorkspaceInputSchema>;

export const WorkspaceMemberSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  userId: z.string().min(1),
  email: z.string().email(),
  name: z.string().min(1).optional(),
  role: RbacRoleSchema,
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type WorkspaceMember = z.infer<typeof WorkspaceMemberSchema>;

export const AddWorkspaceMemberInputSchema = z.object({
  userId: z.string().min(1).optional(),
  email: z.string().email(),
  name: z.string().min(1).max(120).optional(),
  role: RbacRoleSchema,
});
export type AddWorkspaceMemberInput = z.infer<
  typeof AddWorkspaceMemberInputSchema
>;

export const UpdateWorkspaceMemberRoleInputSchema = z.object({
  role: RbacRoleSchema,
});
export type UpdateWorkspaceMemberRoleInput = z.infer<
  typeof UpdateWorkspaceMemberRoleInputSchema
>;

export const TransferOwnershipInputSchema = z.object({
  targetMemberId: z.string().min(1),
  demoteSelfTo: z.enum(["admin", "editor"]).optional(),
});
export type TransferOwnershipInput = z.infer<
  typeof TransferOwnershipInputSchema
>;

export const KnowledgeBaseSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  slug: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
  mode: KnowledgeBaseModeSchema,
  language: z.string().min(1),
  storagePath: z.string().min(1).optional(),
  gitBranch: z.string().min(1).optional(),
  pageCount: z.number().int().nonnegative().optional(),
  qaConfig: KbQaConfigSchema.optional(),
  protectStablePages: z.boolean().optional(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type KnowledgeBase = z.infer<typeof KnowledgeBaseSchema>;

export const CreateKnowledgeBaseInputSchema = z.object({
  name: z.string().min(1).max(120),
  slug: z
    .string()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .optional(),
  description: z.string().max(1000).optional(),
  mode: KnowledgeBaseModeSchema.optional(),
  language: z.string().min(1).max(32).optional(),
  qaConfig: KbQaConfigSchema.optional(),
});
export type CreateKnowledgeBaseInput = z.infer<
  typeof CreateKnowledgeBaseInputSchema
>;

export const UpdateKnowledgeBaseInputSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(1000).optional(),
  mode: KnowledgeBaseModeSchema.optional(),
  language: z.string().min(1).max(32).optional(),
  qaConfig: KbQaConfigSchema.optional(),
  protectStablePages: z.boolean().optional(),
});
export type UpdateKnowledgeBaseInput = z.infer<
  typeof UpdateKnowledgeBaseInputSchema
>;

export const ApiKeySchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  name: z.string().min(1),
  prefix: z.string().min(1),
  role: RbacRoleSchema,
  createdByUserId: z.string().min(1).optional(),
  scopes: z.array(ApiKeyScopeSchema).optional(),
  allowedKbIds: z.array(z.string().min(1)).optional(),
  lastUsedAt: z.string().min(1).optional(),
  expiresAt: z.string().min(1).optional(),
  revokedAt: z.string().min(1).optional(),
  createdAt: z.string().min(1),
});
export type ApiKey = z.infer<typeof ApiKeySchema>;
export const ApiKeyRecordSchema = ApiKeySchema;
export type ApiKeyRecord = ApiKey;

export const CreateApiKeyInputSchema = z.object({
  name: z.string().min(1).max(120),
  role: RbacRoleSchema.optional(),
  scopes: z.array(ApiKeyScopeSchema).optional(),
  allowedKbIds: z.array(z.string().min(1)).optional(),
  expiresAt: z.string().min(1).optional(),
});
export type CreateApiKeyInput = z.infer<typeof CreateApiKeyInputSchema>;

export const CreateApiKeyResponseSchema = z.object({
  apiKey: ApiKeySchema,
  secretKey: z.string().min(1),
});
export type CreateApiKeyResponse = z.infer<typeof CreateApiKeyResponseSchema>;
