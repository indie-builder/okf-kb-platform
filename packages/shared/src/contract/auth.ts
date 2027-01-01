import { oc } from "@orpc/contract";
import { openapi } from "@orpc/openapi";
import { z } from "zod";
import {
  AcceptInvitationInputSchema,
  AdminUpdateUserInputSchema,
  AuthMeWorkspaceSchema,
  AuthPrincipalInfoSchema,
  AuthStatusSchema,
  ChangePasswordInputSchema,
  InvitationRoleSchema,
  LoginInputSchema,
  RegisterInputSchema,
  SessionInfoSchema,
  SetupInputSchema,
  UpdateProfileInputSchema,
  UserSchema,
} from "../tenant.js";
import {
  namedSchema,
  optionalJsonBody,
  PaginationQuerySchema,
  publicV1Contract,
  publicV1MutationContract,
  v1Contract,
  v1MutationContract,
} from "./common.js";
import {
  PaginationMetaModelSchema,
  WorkspaceMemberModelSchema,
  WorkspaceModelSchema,
} from "./workspaces.js";

const publicAuth = publicV1Contract.meta(openapi({ tags: ["Auth"] }));
const publicAuthMutation = publicV1MutationContract.meta(
  openapi({ tags: ["Auth"] }),
);
const authed = v1Contract.meta(openapi({ tags: ["Auth"] }));
const authedMutation = v1MutationContract.meta(openapi({ tags: ["Auth"] }));
const admin = v1Contract.meta(openapi({ tags: ["Admin"] }));
const adminMutation = v1MutationContract.meta(openapi({ tags: ["Admin"] }));
const id = z.string().min(1);

export const UserModelSchema = namedSchema("User", UserSchema);
export const AuthStatusModelSchema = namedSchema(
  "AuthStatus",
  AuthStatusSchema,
);
export const AuthPrincipalInfoModelSchema = namedSchema(
  "AuthPrincipalInfo",
  AuthPrincipalInfoSchema,
);
export const AuthMeWorkspaceModelSchema = namedSchema(
  "AuthMeWorkspace",
  AuthMeWorkspaceSchema,
);
export const AuthSessionModelSchema = namedSchema(
  "AuthSession",
  SessionInfoSchema,
);
export const AuthMeResponseModelSchema = namedSchema(
  "AuthMeResponse",
  z.object({
    principal: AuthPrincipalInfoModelSchema,
    user: UserModelSchema.nullable(),
    workspaces: z.array(AuthMeWorkspaceModelSchema),
  }),
);
export const AuthLoginResponseSchema = namedSchema(
  "AuthLoginResponse",
  z.object({
    token: id.optional(),
    user: UserModelSchema,
    workspaces: z.array(AuthMeWorkspaceModelSchema),
  }),
);
export const InvitationPreviewSchema = namedSchema(
  "InvitationPreview",
  z.object({
    workspaceName: z.string(),
    role: InvitationRoleSchema,
    emailMasked: z.string(),
    expiresAt: z.string(),
    userExists: z.boolean(),
  }),
);

export const authContract = oc.router({
  status: publicAuth
    .meta(
      openapi({
        method: "GET",
        path: "/auth/status",
        summary:
          "Get authentication mode, setup state, and registration policy",
        successDescription: "Auth status",
      }),
    )
    .output(AuthStatusModelSchema),

  setup: publicAuthMutation
    .meta(
      openapi({
        method: "POST",
        path: "/auth/setup",
        summary: "Complete one-time first-run platform admin setup",
        successStatus: 201,
        successDescription: "Platform admin created and signed in",
      }),
    )
    .input(z.object({ body: SetupInputSchema }))
    .output(
      z.object({
        user: UserModelSchema,
        workspace: WorkspaceModelSchema,
      }),
    ),

  login: publicAuthMutation
    .meta(
      openapi({
        method: "POST",
        path: "/auth/login",
        summary:
          "Authenticate with email and password (web sets okf_session cookie; cli returns bearer token)",
        successDescription: "Authenticated user and workspaces",
      }),
    )
    .input(z.object({ body: LoginInputSchema }))
    .output(AuthLoginResponseSchema),

  register: publicAuthMutation
    .meta(
      openapi({
        method: "POST",
        path: "/auth/register",
        summary: "Register a new user account",
        successStatus: 201,
        successDescription: "User and personal workspace created",
      }),
    )
    .input(z.object({ body: RegisterInputSchema }))
    .output(
      z.object({
        user: UserModelSchema,
        workspace: WorkspaceModelSchema,
      }),
    ),

  inspectInvitation: publicAuth
    .meta(
      openapi({
        method: "GET",
        path: "/auth/invitations/{token}",
        summary: "Inspect a pending workspace invitation by raw token",
        successDescription: "Masked invitation metadata",
      }),
    )
    .input(z.object({ params: z.object({ token: id }) }))
    .output(InvitationPreviewSchema),

  acceptInvitation: publicAuthMutation
    .meta(
      openapi({
        method: "POST",
        path: "/auth/invitations/{token}/accept",
        summary: "Accept a workspace invitation and sign in",
        requestBodyHint: "json",
        successDescription: "Invitation accepted",
      }),
    )
    .input(
      z.object({
        params: z.object({ token: id }),
        body: optionalJsonBody(AcceptInvitationInputSchema),
      }),
    )
    .output(
      z.object({
        user: UserModelSchema,
        workspace: WorkspaceModelSchema,
        member: WorkspaceMemberModelSchema,
      }),
    ),

  me: authed
    .meta(
      openapi({
        method: "GET",
        path: "/auth/me",
        summary:
          "Inspect active principal, user profile, and accessible workspaces with effective permissions",
        successDescription: "Principal, user, and workspaces",
      }),
    )
    .output(AuthMeResponseModelSchema),

  logout: authedMutation
    .meta(
      openapi({
        method: "POST",
        path: "/auth/logout",
        summary: "Revoke current session and clear okf_session cookie",
        requestBodyHint: "none",
        successDescription: "Logged out",
      }),
    )
    .output(z.object({ ok: z.literal(true) })),

  logoutAll: authedMutation
    .meta(
      openapi({
        method: "POST",
        path: "/auth/logout-all",
        summary: "Revoke all active sessions for the current user",
        requestBodyHint: "none",
        successDescription: "Revoked session count",
      }),
    )
    .output(z.object({ revokedCount: z.number().int().nonnegative() })),

  listSessions: authed
    .meta(
      openapi({
        method: "GET",
        path: "/auth/sessions",
        summary: "List active sessions for the current user",
        successDescription: "Active sessions",
      }),
    )
    .output(z.object({ sessions: z.array(AuthSessionModelSchema) })),

  revokeSession: authedMutation
    .meta(
      openapi({
        method: "DELETE",
        path: "/auth/sessions/{sessionId}",
        summary: "Revoke a specific session owned by the current user",
        successDescription: "Session revoked",
      }),
    )
    .input(z.object({ params: z.object({ sessionId: id }) }))
    .output(z.object({ revoked: z.literal(true) })),

  updateProfile: authedMutation
    .meta(
      openapi({
        method: "PATCH",
        path: "/users/me",
        summary: "Update current user display name or avatar URL",
        successDescription: "Updated user",
      }),
    )
    .input(z.object({ body: UpdateProfileInputSchema }))
    .output(z.object({ user: UserModelSchema })),

  changePassword: authedMutation
    .meta(
      openapi({
        method: "POST",
        path: "/users/me/password",
        summary:
          "Change current user password and revoke all other active sessions",
        successDescription: "Password updated",
      }),
    )
    .input(z.object({ body: ChangePasswordInputSchema }))
    .output(z.object({ ok: z.literal(true) })),

  listAdminUsers: admin
    .meta(
      openapi({
        method: "GET",
        path: "/admin/users",
        summary: "List all users (platform_admin only, paginated)",
        successDescription: "Users list with pagination",
      }),
    )
    .input(z.object({ query: PaginationQuerySchema.optional() }).optional())
    .output(
      z.object({
        users: z.array(UserModelSchema),
        pagination: PaginationMetaModelSchema,
      }),
    ),

  updateAdminUser: adminMutation
    .meta(
      openapi({
        method: "PATCH",
        path: "/admin/users/{userId}",
        summary: "Update user status or systemRole (platform_admin only)",
        successDescription: "Updated user",
      }),
    )
    .input(
      z.object({
        params: z.object({ userId: id }),
        body: AdminUpdateUserInputSchema,
      }),
    )
    .output(z.object({ user: UserModelSchema })),
});
