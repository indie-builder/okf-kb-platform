import { E, arr as a, ew, o, obj, s } from "./_z.js";
import type { I } from "./_z.js";
import { KbQaConfigSchema } from "./retrieval.js";

export const [AUTH_TYPES, AuthTypeSchema] = E(
  "session api_key dev_fallback system",
);
export type AuthType = I<typeof AuthTypeSchema>;

export const AUDIT_ACTIONS: Record<string, string> = {
  "workspace.create": "创建工作区",
  "kb.create": "新建知识库",
  "kb.update": "更新知识库配置",
  "kb.delete": "删除知识库",
  "page.upsert": "保存并提交 OKF 文档",
  "page.delete": "删除 OKF 文档",
  "page.rollback": "回滚文档版本",
  "source.create": "接入新资料源",
  "source.sync": "同步数据源",
  "source.delete": "移除数据源",
  "compile.trigger": "触发 OKF v0.3 编译",
  "sync_connection.create": "接入外部平台同步",
  "sync_connection.update": "更新同步连接配置",
  "sync_connection.delete": "删除外部同步连接",
  "sync_connection.run": "执行外部平台同步",
  "member.add": "添加工作区成员",
  "member.update": "调整成员权限",
  "member.role_update": "调整成员角色",
  "member.remove": "移除工作区成员",
  "api_key.create": "创建 API 密钥",
  "api_key.delete": "吊销 API 密钥",
  "api_key.revoke": "吊销 API 密钥",
  "workspace.update": "更新工作区配置",
  "workspace.delete": "删除工作区",
  "workspace.transfer_ownership": "转让工作区所有权",
  "member.invite_create": "发送成员邀请",
  "member.invite_accept": "成员接受邀请",
  "member.invite_revoke": "撤销成员邀请",
  "kb.import_okf": "导入 OKF 知识包",
  "kb.migrate_v03": "升级知识包格式",
  "kb.reindex": "重建知识库索引",
  "page.move": "移动或重命名文档",
  "page.verify": "核验文档",
  "page.publish": "核验并发布草稿",
  "page.claims_update": "更新引用依据",
  "request.submit": "提交知识需求",
  "request.reply": "回复知识需求",
  "faq.create": "新建标准问答",
  "faq.update": "更新标准问答",
  "faq.delete": "删除标准问答",
  "proposal.create": "提交修订提案",
  "proposal.approve": "批准修订提案",
  "proposal.reject": "驳回修订提案",
  "auth.setup": "设置初始管理员",
  "auth.login": "登录",
  "auth.logout": "退出登录",
  "auth.register": "创建账号",
  "auth.login_failed": "登录失败",
  "auth.login_locked": "登录已锁定",
  "auth.logout_all": "退出全部会话",
  "auth.password_change": "修改密码",
};

export const [RBAC_ROLES, RbacRoleSchema] = E("owner admin editor viewer");
export type RbacRole = I<typeof RbacRoleSchema>;
export const [PERMISSIONS, PermissionSchema] = E(
  "workspace:read workspace:update workspace:delete workspace:transfer member:manage apikey:manage audit:read kb:read kb:create kb:update kb:delete page:write source:write compile:run sync:read sync:manage attestation:record attestation:approve",
);
export type Permission = I<typeof PermissionSchema>;
export const [API_KEY_SCOPES, ApiKeyScopeSchema] = E(
  "kb:read kb:write kb:compile kb:admin sync:manage audit:read workspace:admin workspace:owner attestation:record attestation:approve",
);
export type ApiKeyScope = I<typeof ApiKeyScopeSchema>;
export const [KNOWLEDGE_BASE_MODES, KnowledgeBaseModeSchema] =
  E("docs code hybrid");
export type KnowledgeBaseMode = I<typeof KnowledgeBaseModeSchema>;
const scopesO = a(ApiKeyScopeSchema).optional();

export const WorkspaceSchema = o(
  "id:s1 slug:s1 name:s1 description:s? createdAt:s1 updatedAt:s1",
);
export type Workspace = I<typeof WorkspaceSchema>;
export const CreateWorkspaceInputSchema = o(
  "name:n120 slug:slug? description:d1000?",
);
export type CreateWorkspaceInput = I<typeof CreateWorkspaceInputSchema>;
export const UpdateWorkspaceInputSchema = CreateWorkspaceInputSchema.omit({
  slug: true,
}).partial();
export type UpdateWorkspaceInput = I<typeof UpdateWorkspaceInputSchema>;
export const WorkspaceMemberSchema = o(
  "id:s1 workspaceId:s1 userId:s1 email:email name:s1? createdAt:s1 updatedAt:s1",
  { role: RbacRoleSchema },
);
export type WorkspaceMember = I<typeof WorkspaceMemberSchema>;
export const AddWorkspaceMemberInputSchema = o(
  "userId:s1? email:email name:n120?",
  { role: RbacRoleSchema },
);
export type AddWorkspaceMemberInput = I<typeof AddWorkspaceMemberInputSchema>;
const updRole = obj({ role: RbacRoleSchema });
export const UpdateWorkspaceMemberRoleInputSchema = updRole;
export type UpdateWorkspaceMemberRoleInput = I<typeof updRole>;
export const TransferOwnershipInputSchema = o("targetMemberId:s1", {
  demoteSelfTo: ew("admin editor").optional(),
});
export type TransferOwnershipInput = I<typeof TransferOwnershipInputSchema>;
export const KnowledgeBaseSchema = o(
  "id:s1 workspaceId:s1 slug:s1 name:s1 description:s? language:s1 storagePath:s1? gitBranch:s1? pageCount:nni? protectStablePages:b? createdAt:s1 updatedAt:s1",
  { mode: KnowledgeBaseModeSchema, qaConfig: KbQaConfigSchema.optional() },
);
export type KnowledgeBase = I<typeof KnowledgeBaseSchema>;
export interface KbActivity {
  hasSources: boolean;
  activeJobId: string | null;
  openProposalCount: number;
  openFeedbackCount: number;
  openRequestCount: number;
  qualityCount: number;
}

export interface KbStats {
  pageCount: number;
  sourceCount: number;
  claimIssueCount: number;
  scenarioReviewCount?: number;
  expiredPageCount?: number;
  draftPageCount?: number;
  pendingSourceCount: number;
  errorSourceCount: number;
  failedConnectionCount?: number;
  partialConnectionCount?: number;
  openProposalCount?: number;
  openRequestCount?: number;
  myRequestCount?: number;
  myAnsweredCount?: number;
  openFeedbackCount?: number;
  lastJobStatus: string | null;
  lastCompiledAt: string | null;
}

export type KbWithStats = KnowledgeBase & { stats: KbStats };

export interface WorkspaceOverviewSummary {
  kbCount: number;
  totalSources: number;
  totalPages: number;
  totalClaimIssues: number;
  memberCount: number;
  apiKeyCount: number;
}

export interface WorkspaceOverview {
  workspace: Workspace;
  summary: WorkspaceOverviewSummary;
  kbs: KbWithStats[];
}

export const CreateKnowledgeBaseInputSchema = o(
  "name:n120 slug:slug? description:d1000? language:n32?",
  {
    mode: KnowledgeBaseModeSchema.optional(),
    qaConfig: KbQaConfigSchema.optional(),
  },
);
export type CreateKnowledgeBaseInput = I<typeof CreateKnowledgeBaseInputSchema>;
export const UpdateKnowledgeBaseInputSchema =
  CreateKnowledgeBaseInputSchema.omit({ slug: true })
    .partial()
    .extend(o("protectStablePages:b?").shape);
export type UpdateKnowledgeBaseInput = I<typeof UpdateKnowledgeBaseInputSchema>;
export const ApiKeySchema = o(
  "id:s1 workspaceId:s1 name:s1 prefix:s1 createdByUserId:s1? allowedKbIds:s1A? lastUsedAt:s1? expiresAt:s1? revokedAt:s1? createdAt:s1",
  { role: RbacRoleSchema, scopes: scopesO },
);
export type ApiKey = I<typeof ApiKeySchema>;
export const ApiKeyRecordSchema = ApiKeySchema;
export type ApiKeyRecord = ApiKey;
export const CreateApiKeyInputSchema = o(
  "name:n120 allowedKbIds:s1A? expiresAt:s1?",
  { role: RbacRoleSchema.optional(), scopes: scopesO },
);
export type CreateApiKeyInput = I<typeof CreateApiKeyInputSchema>;
export const CreateApiKeyResponseSchema = o("secretKey:s1", {
  apiKey: ApiKeySchema,
});
export type CreateApiKeyResponse = I<typeof CreateApiKeyResponseSchema>;

export const [SYSTEM_ROLES, SystemRoleSchema] = E("platform_admin user");
export type SystemRole = I<typeof SystemRoleSchema>;
export const [USER_STATUSES, UserStatusSchema] = E("active disabled");
export type UserStatus = I<typeof UserStatusSchema>;
export const [SESSION_CLIENT_TYPES, SessionClientTypeSchema] = E("web cli");
export type SessionClientType = I<typeof SessionClientTypeSchema>;
export const [AUTH_REGISTRATION_MODES, AuthRegistrationModeSchema] = E(
  "invite_only open disabled",
);
export type AuthRegistrationMode = I<typeof AuthRegistrationModeSchema>;
export const [INVITATION_ROLES, InvitationRoleSchema] = E(
  "admin editor viewer",
);
export type InvitationRole = I<typeof InvitationRoleSchema>;
export const PasswordSchema = s.min(10).max(128);
export const UserSchema = o(
  "id:s1 email:email name:s1 avatarUrl:s1~? lastLoginAt:s1~? createdAt:s1 updatedAt:s1",
  { systemRole: SystemRoleSchema, status: UserStatusSchema },
);
export type User = I<typeof UserSchema>;
export const SessionInfoSchema = o(
  "id:s1 userAgent:s~? ipAddress:s~? lastSeenAt:s1 expiresAt:s1 createdAt:s1 current:b?",
  { clientType: SessionClientTypeSchema },
);
export type SessionInfo = I<typeof SessionInfoSchema>;
export const WorkspaceInvitationSchema = o(
  "id:s1 workspaceId:s1 email:email invitedByUserId:s1~? expiresAt:s1 acceptedAt:s1~? revokedAt:s1~? createdAt:s1",
  { role: InvitationRoleSchema },
);
export type WorkspaceInvitation = I<typeof WorkspaceInvitationSchema>;
const crInv = o("email:email", { role: InvitationRoleSchema });
export const CreateWorkspaceInvitationInputSchema = crInv;
export type CreateWorkspaceInvitationInput = I<typeof crInv>;
export const AuthStatusSchema = o(
  "authRequired:b setupRequired:b allowWorkspaceCreate:b providers:sA",
  { registrationMode: AuthRegistrationModeSchema },
);
export type AuthStatus = I<typeof AuthStatusSchema>;
export const AuthPrincipalInfoSchema = o("apiKeyId:s1? allowedKbIds:s1A~?", {
  kind: AuthTypeSchema,
  systemRole: SystemRoleSchema,
  scopes: a(ApiKeyScopeSchema).nullable().optional(),
});
export type AuthPrincipalInfo = I<typeof AuthPrincipalInfoSchema>;
export const AuthMeWorkspaceSchema = WorkspaceSchema.extend({
  role: RbacRoleSchema,
  permissions: a(PermissionSchema),
});
export type AuthMeWorkspace = I<typeof AuthMeWorkspaceSchema>;
export const AuthMeResponseSchema = obj({
  principal: AuthPrincipalInfoSchema,
  user: UserSchema.nullable(),
  workspaces: a(AuthMeWorkspaceSchema),
});
export type AuthMeResponse = I<typeof AuthMeResponseSchema>;
export const SetupInputSchema = o("email:email name:t120 workspaceName:n120?", {
  password: PasswordSchema,
});
export type SetupInput = I<typeof SetupInputSchema>;
export const LoginInputSchema = o("email:email password:n128", {
  clientType: SessionClientTypeSchema.optional(),
});
export type LoginInput = I<typeof LoginInputSchema>;
export const RegisterInputSchema = SetupInputSchema.omit({
  workspaceName: true,
});
export type RegisterInput = I<typeof RegisterInputSchema>;
export const AcceptInvitationInputSchema = o("name:t120?", {
  password: PasswordSchema.optional(),
});
export type AcceptInvitationInput = I<typeof AcceptInvitationInputSchema>;
export const UpdateProfileInputSchema = o("name:t120? avatarUrl:url~?");
export type UpdateProfileInput = I<typeof UpdateProfileInputSchema>;
export const ChangePasswordInputSchema = o("currentPassword:n128", {
  newPassword: PasswordSchema,
});
export type ChangePasswordInput = I<typeof ChangePasswordInputSchema>;
export const AdminUpdateUserInputSchema = obj({
  status: UserStatusSchema.optional(),
  systemRole: SystemRoleSchema.optional(),
});
export type AdminUpdateUserInput = I<typeof AdminUpdateUserInputSchema>;
