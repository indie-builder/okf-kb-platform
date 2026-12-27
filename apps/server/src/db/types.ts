import type * as S from "@okf-kb/shared";
import type { PersistedGeneratedProvenanceSnapshot } from "@okf-kb/okf-core";
import type { MigrationResult } from "./migrator.js";

export interface AuditLogRecord {
  id: string;
  workspaceId: string;
  actorKeyId: string | null;
  actorUserId?: string | null;
  actorEmail?: string | null;
  authType?: S.AuthType;
  actorRole: S.RbacRole;
  action: string;
  resourceType: string;
  resourceId: string | null;
  requestId: string | null;
  traceId?: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface StoredUserRecord {
  user: S.User;
  passwordHash: string | null;
}

export interface StoredSessionRecord {
  id: string;
  userId: string;
  tokenHash: string;
  clientType: S.SessionClientType;
  userAgent: string | null;
  ipAddress: string | null;
  expiresAt: string;
  lastSeenAt: string;
  revokedAt: string | null;
  createdAt: string;
}

export interface StoredWorkspaceInvitationRecord {
  invitation: S.WorkspaceInvitation;
  tokenHash: string;
}

export interface WorkspaceMembershipWithWorkspace {
  workspace: S.Workspace;
  member: S.WorkspaceMember;
}

export interface SetupBootstrapInput {
  user: S.User;
  passwordHash: string;
  workspace: S.Workspace;
  member: S.WorkspaceMember;
  replacePlaceholderUserId?: string;
}

export interface AcceptInvitationTransactionInput {
  invitationId: string;
  user: S.User;
  passwordHash?: string | null;
  isNewUser: boolean;
  activateExistingUser?: boolean;
  member: S.WorkspaceMember;
  acceptedAt: string;
}

export interface DbPingResult {
  ok: boolean;
  latencyMs: number;
  detail?: string;
}

export interface StoredApiKeyRecord {
  apiKey: S.ApiKey;
  keyHash: string;
  isGlobalDevKey: boolean;
}

export interface SourceChunkRecord {
  id: string;
  sourceId: string;
  kbId: string;
  chunkIndex: number;
  content: string;
  metadata: Record<string, unknown>;
}

export interface SectionIndexEntry {
  kbId: string;
  workspaceId: string;
  page: string;
  section: string;
  ref: string;
  title: string;
  heading: string;
  description: string;
  identifiers: string;
  prose: string;
  sourcePaths: string[];
  excerpt: string;
  contentHash?: string;
}

export interface SectionSearchQuery {
  workspaceId?: string;
  kbIds?: string[];
  query: string;
  terms: string[];
  paths?: string[];
  limit: number;
  mode: S.KbSearchMode;
}

export interface IndexedSectionHit {
  kbId: string;
  workspaceId: string;
  page: string;
  section: string;
  ref: string;
  title: string;
  heading: string;
  description: string;
  excerpt: string;
  prose: string;
  sourcePaths: string[];
  score: number;
}

export interface SourceChunkSearchQuery {
  workspaceId?: string;
  kbIds?: string[];
  query: string;
  terms: string[];
  limit: number;
  mode: S.KbSearchMode;
}

export interface IndexedSourceChunkHit {
  chunkId: string;
  kbId: string;
  workspaceId: string;
  sourceId: string;
  sourceName: string;
  sourceUri?: string;
  chunkIndex: number;
  content: string;
  score: number;
}

export interface SqlPaginationOptions {
  limit: number;
  offset: number;
  sortBy?: string;
  sortOrder?: "asc" | "desc";
  q?: string;
}

export interface WorkspaceKbAggregate {
  kbId: string;
  sourceCount: number;
  sourcesDigest: string;
  claimsPageCount: number;
  claimsDigest: string;
  lastJobStatus: string | null;
  lastCompiledAt: string | null;
}

export interface KbRunPlan {
  pages: S.KbPlanPageEntry[];
  removePages?: string[];
}

export interface KbRunRecord {
  id: string;
  kbId: string;
  workspaceId: string;
  mode: "full" | "incremental";
  language: string;
  status: "active" | "finished" | "aborted";
  initialProvenance: PersistedGeneratedProvenanceSnapshot;
  plan: KbRunPlan | null;
  completedPages: string[];
  summary?: string;
  createdAt: string;
  updatedAt: string;
  finishedAt?: string;
}

export interface StoredSyncConnection {
  id: string;
  workspaceId: string;
  kbId: string;
  name: string;
  type: string;
  status: S.SyncConnectionStatus;
  syncMode: S.SyncMode;
  syncSchedule: string | null;
  autoCompile: boolean;
  syncDeletions: boolean;
  encryptedConfig: string;
  lastSyncAt: string | null;
  lastSyncStatus: S.SyncRunStatus | null;
  lastSyncCursor: Record<string, unknown> | null;
  lastSyncSummary: Record<string, unknown> | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StoredKbProposalRecord {
  proposal: S.KbProposal;
  claimOps: S.ClaimOperation[] | null;
}

export type KbEmbeddingTargetKind = "section" | "source_chunk";

export interface KbEmbeddingRecord {
  id: string;
  kbId: string;
  targetKind: KbEmbeddingTargetKind;
  targetId: string;
  pagePath: string;
  sectionAnchor: string;
  model: string;
  dimensions: number;
  contentHash: string;
  vectorBlob: Uint8Array;
  updatedAt: string;
}

export interface UsageEventRecord {
  id: string;
  workspaceId: string;
  kbId?: string | null;
  kind: S.UsageEventKind;
  model?: string | null;
  inputTokens: number;
  outputTokens: number;
  totalTokens?: number;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface DatabaseStore {
  init(): Promise<MigrationResult>;
  close(): Promise<void>;
  ping(): Promise<DbPingResult>;

  listWorkspaces(): Promise<S.Workspace[]>;
  getWorkspace(id: string): Promise<S.Workspace | null>;
  getWorkspaceBySlug(slug: string): Promise<S.Workspace | null>;
  createWorkspace(workspace: S.Workspace): Promise<S.Workspace>;
  updateWorkspace(
    id: string,
    patch: Partial<Pick<S.Workspace, "name" | "description" | "updatedAt">>,
  ): Promise<S.Workspace | null>;
  deleteWorkspace(id: string): Promise<boolean>;
  createWorkspaceWithOwner(
    workspace: S.Workspace,
    ownerMember: S.WorkspaceMember,
  ): Promise<{ workspace: S.Workspace; member: S.WorkspaceMember }>;

  getUserById(id: string): Promise<StoredUserRecord | null>;
  getUserByEmail(email: string): Promise<StoredUserRecord | null>;
  listUsers(
    options?: SqlPaginationOptions,
  ): Promise<{ items: S.User[]; total: number }>;
  countPasswordUsers(): Promise<number>;
  countActivePlatformAdmins(withPasswordOnly?: boolean): Promise<number>;
  createUser(
    user: S.User,
    passwordHash: string | null,
  ): Promise<StoredUserRecord>;
  updateUser(
    id: string,
    patch: {
      name?: string;
      avatarUrl?: string | null;
      passwordHash?: string | null;
      systemRole?: S.SystemRole;
      status?: S.UserStatus;
      lastLoginAt?: string | null;
      updatedAt: string;
    },
  ): Promise<StoredUserRecord | null>;
  updateUserAdminSafe(
    id: string,
    patch: {
      status?: S.UserStatus;
      systemRole?: S.SystemRole;
      updatedAt: string;
    },
  ): Promise<S.User | null>;
  completeFirstRunSetup(input: SetupBootstrapInput): Promise<{
    user: S.User;
    workspace: S.Workspace;
    member: S.WorkspaceMember;
  }>;
  registerUserWithWorkspace(input: {
    user: S.User;
    passwordHash: string;
    workspace: S.Workspace;
    member: S.WorkspaceMember;
  }): Promise<{
    user: S.User;
    workspace: S.Workspace;
    member: S.WorkspaceMember;
  }>;

  createSession(session: StoredSessionRecord): Promise<StoredSessionRecord>;
  getSessionById(id: string): Promise<StoredSessionRecord | null>;
  getSessionByTokenHash(
    tokenHash: string,
  ): Promise<{ session: StoredSessionRecord; user: S.User } | null>;
  listUserSessions(userId: string): Promise<StoredSessionRecord[]>;
  touchSession(
    id: string,
    patch: { lastSeenAt: string; expiresAt?: string },
  ): Promise<void>;
  revokeSession(
    id: string,
    revokedAt: string,
    userId?: string,
  ): Promise<boolean>;
  revokeAllUserSessions(
    userId: string,
    revokedAt: string,
    exceptSessionId?: string,
  ): Promise<number>;
  pruneExpiredSessions(nowIso: string): Promise<number>;

  createWorkspaceInvitation(
    record: StoredWorkspaceInvitationRecord,
  ): Promise<S.WorkspaceInvitation>;
  listWorkspaceInvitations(
    workspaceId: string,
    includeClosed?: boolean,
  ): Promise<S.WorkspaceInvitation[]>;
  getWorkspaceInvitationById(
    workspaceId: string,
    inviteId: string,
  ): Promise<S.WorkspaceInvitation | null>;
  getWorkspaceInvitationByTokenHash(
    tokenHash: string,
  ): Promise<StoredWorkspaceInvitationRecord | null>;
  revokeWorkspaceInvitation(
    workspaceId: string,
    inviteId: string,
    revokedAt: string,
  ): Promise<boolean>;
  acceptWorkspaceInvitation(
    input: AcceptInvitationTransactionInput,
  ): Promise<{ user: S.User; member: S.WorkspaceMember }>;

  listWorkspaceMembers(workspaceId: string): Promise<S.WorkspaceMember[]>;
  getWorkspaceMember(
    workspaceId: string,
    memberId: string,
  ): Promise<S.WorkspaceMember | null>;
  getWorkspaceMemberByUserId(
    workspaceId: string,
    userId: string,
  ): Promise<S.WorkspaceMember | null>;
  listUserWorkspaces(
    userId: string,
  ): Promise<WorkspaceMembershipWithWorkspace[]>;
  countWorkspaceOwners(workspaceId: string): Promise<number>;
  createWorkspaceMember(member: S.WorkspaceMember): Promise<S.WorkspaceMember>;
  updateWorkspaceMemberRole(
    workspaceId: string,
    memberId: string,
    role: S.RbacRole,
    updatedAt: string,
  ): Promise<S.WorkspaceMember | null>;
  updateWorkspaceMemberRoleSafe(
    workspaceId: string,
    memberId: string,
    role: S.RbacRole,
    updatedAt: string,
  ): Promise<S.WorkspaceMember | null>;
  deleteWorkspaceMember(
    workspaceId: string,
    memberId: string,
  ): Promise<boolean>;
  deleteWorkspaceMemberSafe(
    workspaceId: string,
    memberId: string,
  ): Promise<boolean>;
  transferWorkspaceOwnership(
    workspaceId: string,
    fromMemberId: string,
    targetMemberId: string,
    demoteSelfTo: "admin" | "editor",
    updatedAt: string,
  ): Promise<S.WorkspaceMember[]>;

  listApiKeys(workspaceId: string): Promise<S.ApiKey[]>;
  getApiKeyByHash(keyHash: string): Promise<StoredApiKeyRecord | null>;
  createApiKey(record: StoredApiKeyRecord): Promise<S.ApiKey>;
  touchApiKeyLastUsed(id: string, timestamp: string): Promise<void>;
  revokeApiKey(
    workspaceId: string,
    keyId: string,
    revokedAt: string,
  ): Promise<boolean>;

  listKnowledgeBases(workspaceId?: string): Promise<S.KnowledgeBase[]>;
  getKnowledgeBase(kbId: string): Promise<S.KnowledgeBase | null>;
  createKnowledgeBase(kb: S.KnowledgeBase): Promise<S.KnowledgeBase>;
  updateKnowledgeBase(
    kbId: string,
    patch: Partial<
      Pick<
        S.KnowledgeBase,
        | "name"
        | "description"
        | "mode"
        | "language"
        | "pageCount"
        | "qaConfig"
        | "protectStablePages"
        | "updatedAt"
      >
    >,
  ): Promise<S.KnowledgeBase | null>;
  deleteKnowledgeBase(kbId: string): Promise<boolean>;

  listDataSources(kbId: string): Promise<S.DataSource[]>;
  listDataSourcesPaginated(
    kbId: string,
    options: SqlPaginationOptions,
  ): Promise<{ items: S.DataSource[]; total: number }>;
  getKbSourcesDigest(kbId: string): Promise<string>;
  getDataSource(kbId: string, sourceId: string): Promise<S.DataSource | null>;
  findDataSourceByContentHash(
    kbId: string,
    contentHash: string,
  ): Promise<S.DataSource | null>;
  findDataSourceByExternalUri(
    kbId: string,
    externalUri: string,
  ): Promise<S.DataSource | null>;
  listDataSourcesByExternalConnection(
    kbId: string,
    connectionId: string,
  ): Promise<S.DataSource[]>;
  upsertDataSource(source: S.DataSource): Promise<S.DataSource>;
  deleteDataSource(kbId: string, sourceId: string): Promise<boolean>;
  replaceSourceChunks(
    kbId: string,
    sourceId: string,
    chunks: readonly SourceChunkRecord[],
  ): Promise<void>;
  listSourceChunks(
    kbId: string,
    sourceId: string,
  ): Promise<SourceChunkRecord[]>;
  listKbSourceChunks(kbId: string): Promise<IndexedSourceChunkHit[]>;
  getSourceChunksByIds(
    ids: readonly string[],
  ): Promise<IndexedSourceChunkHit[]>;
  listSourceChunksPaginated(
    kbId: string,
    sourceId: string,
    options: SqlPaginationOptions,
  ): Promise<{ items: SourceChunkRecord[]; total: number }>;

  listCompileJobs(kbId: string): Promise<S.CompileJob[]>;
  listCompileJobsPaginated(
    kbId: string,
    options: SqlPaginationOptions,
  ): Promise<{ items: S.CompileJob[]; total: number }>;
  getWorkspaceKbAggregates(
    workspaceId: string,
  ): Promise<Map<string, WorkspaceKbAggregate>>;
  getCompileJob(jobId: string): Promise<S.CompileJob | null>;
  upsertCompileJob(job: S.CompileJob): Promise<S.CompileJob>;
  saveCompileJobOptions(
    jobId: string,
    options: Record<string, unknown>,
  ): Promise<void>;
  getCompileJobOptions(jobId: string): Promise<Record<string, unknown>>;
  claimNextPendingCompileJob(): Promise<S.CompileJob | null>;
  recoverStaleRunningJobs(
    staleBeforeIso: string,
    errorMessage: string,
  ): Promise<number>;

  createAuditLog(entry: AuditLogRecord): Promise<void>;
  listAuditLogs(
    workspaceId: string,
    limit: number,
    offset?: number,
    sortOrder?: "asc" | "desc",
  ): Promise<AuditLogRecord[]>;
  countAuditLogs(workspaceId: string): Promise<number>;

  createKbRun(run: KbRunRecord): Promise<KbRunRecord>;
  getKbRun(sessionId: string): Promise<KbRunRecord | null>;
  updateKbRun(run: KbRunRecord): Promise<KbRunRecord>;

  getPageClaims(kbId: string, page: string): Promise<S.PageClaims | null>;
  getPageClaimsUpdatedAt(kbId: string, page: string): Promise<string | null>;
  listKbPageClaims(kbId: string): Promise<Map<string, S.PageClaims>>;
  upsertPageClaims(
    kbId: string,
    page: string,
    claims: S.PageClaims,
  ): Promise<void>;
  deletePageClaims(kbId: string, page: string): Promise<void>;

  replacePageSections(
    kbId: string,
    page: string,
    entries: readonly SectionIndexEntry[],
  ): Promise<void>;
  replaceKbSections(
    kbId: string,
    entries: readonly SectionIndexEntry[],
  ): Promise<void>;
  replaceKbSectionsBatch(
    kbId: string,
    entries: readonly SectionIndexEntry[],
  ): Promise<void>;
  deletePageSections(kbId: string, page: string): Promise<void>;
  deleteKbSections(kbId: string): Promise<void>;
  getSectionsByRefs(
    refs: ReadonlyArray<{ kbId: string; page: string; section: string }>,
  ): Promise<IndexedSectionHit[]>;
  searchSections(query: SectionSearchQuery): Promise<IndexedSectionHit[]>;
  searchSourceChunks(
    query: SourceChunkSearchQuery,
  ): Promise<IndexedSourceChunkHit[]>;

  listExternalSyncConnections(kbId?: string): Promise<StoredSyncConnection[]>;
  listScheduledSyncConnections(): Promise<StoredSyncConnection[]>;
  getExternalSyncConnection(
    kbId: string,
    connectionId: string,
  ): Promise<StoredSyncConnection | null>;
  getExternalSyncConnectionById(
    connectionId: string,
  ): Promise<StoredSyncConnection | null>;
  upsertExternalSyncConnection(
    record: StoredSyncConnection,
  ): Promise<StoredSyncConnection>;
  deleteExternalSyncConnection(
    kbId: string,
    connectionId: string,
  ): Promise<boolean>;

  createSyncRunLog(log: S.SyncRunLog): Promise<S.SyncRunLog>;
  updateSyncRunLog(log: S.SyncRunLog): Promise<S.SyncRunLog>;
  listSyncRunLogs(
    connectionId: string,
    limit: number,
    offset?: number,
  ): Promise<S.SyncRunLog[]>;
  countSyncRunLogs(connectionId: string): Promise<number>;

  listChatSessions(
    workspaceId: string,
    options: SqlPaginationOptions & { kbId?: string },
  ): Promise<{ items: S.ChatSession[]; total: number }>;
  getChatSession(sessionId: string): Promise<S.ChatSession | null>;
  getChatSessionByShareToken(shareToken: string): Promise<S.ChatSession | null>;
  createChatSession(session: S.ChatSession): Promise<S.ChatSession>;
  updateChatSession(
    sessionId: string,
    patch: {
      title?: string;
      pinned?: boolean;
      kbIds?: string[];
      activeProfile?: S.EffectiveQaProfile;
      shareToken?: string | null;
      shareExpiresAt?: string | null;
      messageCount?: number;
      lastMessageAt?: string | null;
      updatedAt: string;
    },
  ): Promise<S.ChatSession | null>;
  deleteChatSession(sessionId: string): Promise<boolean>;

  listChatMessages(sessionId: string): Promise<S.ChatMessage[]>;
  getChatMessage(messageId: string): Promise<S.ChatMessage | null>;
  createChatMessage(message: S.ChatMessage): Promise<S.ChatMessage>;
  updateChatMessage(
    messageId: string,
    patch: Partial<
      Pick<
        S.ChatMessage,
        | "parts"
        | "plainText"
        | "mode"
        | "profileUsed"
        | "citations"
        | "inputTokens"
        | "outputTokens"
        | "latencyMs"
        | "ttftMs"
        | "aborted"
        | "traceId"
      >
    >,
  ): Promise<S.ChatMessage | null>;
  importChatSessions(
    entries: Array<{ session: S.ChatSession; messages: S.ChatMessage[] }>,
  ): Promise<{ imported: S.ChatSession[]; skippedCount: number }>;

  upsertChatFeedback(feedback: S.ChatFeedback): Promise<S.ChatFeedback>;
  getChatFeedbackById(feedbackId: string): Promise<S.ChatFeedback | null>;
  listChatFeedbackBySession(sessionId: string): Promise<S.ChatFeedback[]>;
  listKbChatFeedback(
    kbId: string,
    options: SqlPaginationOptions & {
      status?: S.ChatGovernanceStatus;
      rating?: S.ChatFeedbackRating;
    },
  ): Promise<{ items: S.ChatFeedback[]; total: number }>;
  updateChatFeedbackGovernance(
    kbId: string,
    feedbackId: string,
    patch: {
      governanceStatus: S.ChatGovernanceStatus;
      comment?: string | null;
      updatedAt: string;
    },
  ): Promise<S.ChatFeedback | null>;

  createKbProposal(
    proposal: S.KbProposal,
    claimOps?: S.ClaimOperation[] | null,
  ): Promise<S.KbProposal>;
  getKbProposal(
    kbId: string,
    proposalId: string,
  ): Promise<StoredKbProposalRecord | null>;
  listKbProposals(
    kbId: string,
    options: SqlPaginationOptions & { status?: S.KbProposalStatus },
  ): Promise<{ items: S.KbProposal[]; total: number }>;
  updateKbProposalStatus(
    kbId: string,
    proposalId: string,
    patch: {
      status: S.KbProposalStatus;
      reviewerUserId?: string | null;
      reviewerEmail?: string | null;
      reviewNote?: string | null;
      appliedCommitSha?: string | null;
      reviewedAt: string;
      updatedAt: string;
    },
  ): Promise<S.KbProposal | null>;
  countOpenKbProposals(kbId: string): Promise<number>;

  upsertKbEmbeddingsBatch(records: readonly KbEmbeddingRecord[]): Promise<void>;
  deleteKbEmbeddingsByPage(kbId: string, pagePath: string): Promise<void>;
  deleteKbEmbeddingsBySource(kbId: string, sourceId: string): Promise<void>;
  listKbEmbeddings(params: {
    kbIds: readonly string[];
    model: string;
    targetKind?: KbEmbeddingTargetKind;
  }): Promise<KbEmbeddingRecord[]>;
  countKbEmbeddings(kbId: string, model?: string): Promise<number>;

  createKbFaq(faq: S.KbFaq): Promise<S.KbFaq>;
  getKbFaq(kbId: string, faqId: string): Promise<S.KbFaq | null>;
  listKbFaqs(params: {
    kbId: string;
    enabledOnly?: boolean;
    q?: string;
    page?: number;
    pageSize?: number;
  }): Promise<{ items: S.KbFaq[]; total: number }>;
  updateKbFaq(
    kbId: string,
    faqId: string,
    patch: Partial<S.KbFaq>,
  ): Promise<S.KbFaq | null>;
  deleteKbFaq(kbId: string, faqId: string): Promise<boolean>;
  incrementKbFaqHit(kbId: string, faqId: string): Promise<void>;
  listEnabledKbFaqsForSearch(kbIds: readonly string[]): Promise<S.KbFaq[]>;

  recordUsageEvent(event: UsageEventRecord): Promise<void>;
  getWorkspaceUsageSummary(params: {
    workspaceId: string;
    sinceIso: string;
    periodDays: number;
    monthlyQuotaTokens: number;
  }): Promise<S.WorkspaceUsageSummary>;
}
