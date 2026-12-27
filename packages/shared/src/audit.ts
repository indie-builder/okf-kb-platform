import { z } from "zod";
import { PaginationMetaSchema } from "./common.js";
import { RbacRoleSchema } from "./tenant.js";

export const SERVER_ROLES = ["all", "api", "worker"] as const;
export const ServerRoleSchema = z.enum(SERVER_ROLES);
export type ServerRole = z.infer<typeof ServerRoleSchema>;

export const STORAGE_MODES = ["sqlite", "postgres"] as const;
export const StorageModeSchema = z.enum(STORAGE_MODES);
export type StorageMode = z.infer<typeof StorageModeSchema>;

export const AUTH_TYPES = [
  "session",
  "api_key",
  "dev_fallback",
  "system",
] as const;
export const AuthTypeSchema = z.enum(AUTH_TYPES);
export type AuthType = z.infer<typeof AuthTypeSchema>;

export const AuditLogSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  actorKeyId: z.string().min(1).nullable(),
  actorUserId: z.string().min(1).nullable().optional(),
  actorEmail: z.string().min(1).nullable().optional(),
  authType: AuthTypeSchema.optional(),
  actorRole: RbacRoleSchema,
  action: z.string().min(1),
  resourceType: z.string().min(1),
  resourceId: z.string().min(1).nullable(),
  requestId: z.string().min(1).nullable(),
  traceId: z.string().min(1).nullable().optional(),
  metadata: z.record(z.string(), z.unknown()),
  createdAt: z.string().min(1),
});
export type AuditLog = z.infer<typeof AuditLogSchema>;
export const AuditLogRecordSchema = AuditLogSchema;
export type AuditLogRecordDto = AuditLog;

export const AuditLogListResponseSchema = z.object({
  logs: z.array(AuditLogSchema),
  pagination: PaginationMetaSchema.optional(),
});
export type AuditLogListResponse = z.infer<typeof AuditLogListResponseSchema>;

export const HealthCheckStatusSchema = z.object({
  ok: z.boolean(),
  configured: z.boolean().optional(),
  latencyMs: z.number().optional(),
  url: z.string().optional(),
  detail: z.string().optional(),
});
export type HealthCheckStatus = z.infer<typeof HealthCheckStatusSchema>;

export const HealthLiveResponseSchema = z.object({
  status: z.literal("ok"),
  uptimeSeconds: z.number(),
});
export type HealthLiveResponse = z.infer<typeof HealthLiveResponseSchema>;

export const HealthReadyResponseSchema = z.object({
  status: z.enum(["ok", "degraded"]),
  runtime: z.literal("bun"),
  role: ServerRoleSchema,
  storageMode: StorageModeSchema,
  version: z.string().min(1),
  checks: z.object({
    database: HealthCheckStatusSchema,
    redis: HealthCheckStatusSchema,
    docreader: HealthCheckStatusSchema,
  }),
});
export type HealthReadyResponse = z.infer<typeof HealthReadyResponseSchema>;

export const StandardErrorDetailSchema = z.object({
  code: z.string().min(1),
  message: z.string().min(1),
  requestId: z.string().min(1).optional(),
  traceId: z.string().min(1).optional(),
  details: z.unknown().optional(),
});
export type StandardErrorDetail = z.infer<typeof StandardErrorDetailSchema>;

export const StandardErrorEnvelopeSchema = z.object({
  error: StandardErrorDetailSchema,
});
export type StandardErrorEnvelope = z.infer<typeof StandardErrorEnvelopeSchema>;
