import { z } from "zod";
import { AuthTypeSchema } from "./audit.js";
import {
  ApiKeyScopeSchema,
  PermissionSchema,
  RbacRoleSchema,
  WorkspaceSchema,
} from "./tenant.js";

export const SYSTEM_ROLES = ["platform_admin", "user"] as const;
export const SystemRoleSchema = z.enum(SYSTEM_ROLES);
export type SystemRole = z.infer<typeof SystemRoleSchema>;

export const USER_STATUSES = ["active", "disabled"] as const;
export const UserStatusSchema = z.enum(USER_STATUSES);
export type UserStatus = z.infer<typeof UserStatusSchema>;

export const SESSION_CLIENT_TYPES = ["web", "cli"] as const;
export const SessionClientTypeSchema = z.enum(SESSION_CLIENT_TYPES);
export type SessionClientType = z.infer<typeof SessionClientTypeSchema>;

export const AUTH_REGISTRATION_MODES = [
  "invite_only",
  "open",
  "disabled",
] as const;
export const AuthRegistrationModeSchema = z.enum(AUTH_REGISTRATION_MODES);
export type AuthRegistrationMode = z.infer<typeof AuthRegistrationModeSchema>;

export const INVITATION_ROLES = ["admin", "editor", "viewer"] as const;
export const InvitationRoleSchema = z.enum(INVITATION_ROLES);
export type InvitationRole = z.infer<typeof InvitationRoleSchema>;

export const PasswordSchema = z.string().min(10).max(128);

export const UserSchema = z.object({
  id: z.string().min(1),
  email: z.string().email(),
  name: z.string().min(1),
  avatarUrl: z.string().min(1).nullable().optional(),
  systemRole: SystemRoleSchema,
  status: UserStatusSchema,
  lastLoginAt: z.string().min(1).nullable().optional(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type User = z.infer<typeof UserSchema>;

export const SessionInfoSchema = z.object({
  id: z.string().min(1),
  clientType: SessionClientTypeSchema,
  userAgent: z.string().nullable().optional(),
  ipAddress: z.string().nullable().optional(),
  lastSeenAt: z.string().min(1),
  expiresAt: z.string().min(1),
  createdAt: z.string().min(1),
  current: z.boolean().optional(),
});
export type SessionInfo = z.infer<typeof SessionInfoSchema>;

export const WorkspaceInvitationSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  email: z.string().email(),
  role: InvitationRoleSchema,
  invitedByUserId: z.string().min(1).nullable().optional(),
  expiresAt: z.string().min(1),
  acceptedAt: z.string().min(1).nullable().optional(),
  revokedAt: z.string().min(1).nullable().optional(),
  createdAt: z.string().min(1),
});
export type WorkspaceInvitation = z.infer<typeof WorkspaceInvitationSchema>;

export const CreateWorkspaceInvitationInputSchema = z.object({
  email: z.string().email(),
  role: InvitationRoleSchema,
});
export type CreateWorkspaceInvitationInput = z.infer<
  typeof CreateWorkspaceInvitationInputSchema
>;

export const AuthStatusSchema = z.object({
  authRequired: z.boolean(),
  setupRequired: z.boolean(),
  registrationMode: AuthRegistrationModeSchema,
  allowWorkspaceCreate: z.boolean(),
  providers: z.array(z.string()),
});
export type AuthStatus = z.infer<typeof AuthStatusSchema>;

export const AuthPrincipalInfoSchema = z.object({
  kind: AuthTypeSchema,
  systemRole: SystemRoleSchema,
  apiKeyId: z.string().min(1).optional(),
  scopes: z.array(ApiKeyScopeSchema).nullable().optional(),
  allowedKbIds: z.array(z.string().min(1)).nullable().optional(),
});
export type AuthPrincipalInfo = z.infer<typeof AuthPrincipalInfoSchema>;

export const AuthMeWorkspaceSchema = WorkspaceSchema.extend({
  role: RbacRoleSchema,
  permissions: z.array(PermissionSchema),
});
export type AuthMeWorkspace = z.infer<typeof AuthMeWorkspaceSchema>;

export const AuthMeResponseSchema = z.object({
  principal: AuthPrincipalInfoSchema,
  user: UserSchema.nullable(),
  workspaces: z.array(AuthMeWorkspaceSchema),
});
export type AuthMeResponse = z.infer<typeof AuthMeResponseSchema>;

export const SetupInputSchema = z.object({
  email: z.string().email(),
  name: z.string().min(1).max(120),
  password: PasswordSchema,
  workspaceName: z.string().min(1).max(120).optional(),
});
export type SetupInput = z.infer<typeof SetupInputSchema>;

export const LoginInputSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1).max(128),
  clientType: SessionClientTypeSchema.optional(),
});
export type LoginInput = z.infer<typeof LoginInputSchema>;

export const RegisterInputSchema = z.object({
  email: z.string().email(),
  name: z.string().min(1).max(120),
  password: PasswordSchema,
});
export type RegisterInput = z.infer<typeof RegisterInputSchema>;

export const AcceptInvitationInputSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  password: PasswordSchema.optional(),
});
export type AcceptInvitationInput = z.infer<typeof AcceptInvitationInputSchema>;

export const UpdateProfileInputSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  avatarUrl: z.string().url().max(2048).nullable().optional(),
});
export type UpdateProfileInput = z.infer<typeof UpdateProfileInputSchema>;

export const ChangePasswordInputSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: PasswordSchema,
});
export type ChangePasswordInput = z.infer<typeof ChangePasswordInputSchema>;

export const AdminUpdateUserInputSchema = z.object({
  status: UserStatusSchema.optional(),
  systemRole: SystemRoleSchema.optional(),
});
export type AdminUpdateUserInput = z.infer<typeof AdminUpdateUserInputSchema>;
