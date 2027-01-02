import type * as S from "@okf-kb/shared";
import type { PersistedGeneratedProvenanceSnapshot } from "@okf-kb/okf-core";
import type { MigrationResult } from "./migrator.js";

export interface AuditFilters {
  role?: S.RbacRole;
  authType?: S.AuthType;
}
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
  eligiblePages?: ReadonlySet<string>;
  includeRaw: boolean;
  workspaceId?: string;
  kbIds?: string[];
  query: string;
  terms: string[];
  paths?: string[];
  limit: number;
  mode: "bm25" | "exact";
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
  mode: "bm25" | "exact";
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
  pendingSourceCount: number;
  errorSourceCount: number;
  failedConnectionCount: number;
  partialConnectionCount: number;
  openProposalCount: number;
  openRequestCount: number;
  myRequestCount: number;
  myAnsweredCount: number;
  openFeedbackCount: number;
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
  sourceIdentityKey?: string | null;
  status: S.SyncConnectionStatus;
  syncMode: S.SyncMode;
  syncSchedule: string | null;
  autoCompile: boolean;
  autoGenerateScenarios?: boolean;
  autoEvalSuiteId?: string | null;
  syncDeletions: boolean;
  pendingResync?: boolean;
  pendingResyncSeq?: number;
  needsCompile?: boolean;
  needsReconcile?: boolean;
  encryptedConfig: string;
  lastSyncAt: string | null;
  lastSyncStatus: S.SyncRunStatus | null;
  lastSyncCursor: Record<string, unknown> | null;
  lastSyncSummary: Record<string, unknown> | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SyncConnectionOutcomePatch {
  expectedEncryptedConfig: string;
  lastSyncAt: string;
  lastSyncStatus: S.SyncRunStatus;
  lastSyncCursor?: Record<string, unknown> | null;
  updateCursor: boolean;
  lastSyncSummary: Record<string, unknown>;
  errorMessage: string | null;
  markError: boolean;
  clearError: boolean;
  clearPendingResync?: boolean;
  clearPendingResyncSeq?: number;
  clearNeedsReconcile?: boolean;
}

export type ExternalSyncConnectionPatch = Partial<
  Pick<
    StoredSyncConnection,
    | "name"
    | "status"
    | "syncMode"
    | "syncSchedule"
    | "autoCompile"
    | "autoGenerateScenarios"
    | "autoEvalSuiteId"
    | "syncDeletions"
    | "encryptedConfig"
    | "lastSyncCursor"
    | "errorMessage"
    | "updatedAt"
  >
>;

export interface ExternalSyncConnectionAtomicUpdate {
  patch: ExternalSyncConnectionPatch;
  clearNeedsCompile?: boolean;
}

export interface CompileJobOptions {
  autoGenerateScenarios?: boolean;
  provisioningOperationId?: string;
  autoEvalSuiteId?: string | null;
  [key: string]: unknown;
}

export interface StoredKbProposalRecord {
  proposal: S.KbProposal;
  claimOps: S.ClaimOperation[] | null;
}

export interface ClaimedCompileJobRecord {
  job: S.CompileJob;
  claimToken: string;
}

export type IdempotencyClaimResult =
  | { state: "claimed" }
  | { state: "in_progress" }
  | { state: "conflict" }
  | {
      state: "replay";
      status: number;
      contentType: string;
      body: string;
    };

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
  init(seed?: (db: DatabaseStore) => Promise<void>): Promise<MigrationResult>;
  close(): Promise<void>;
  ping(): Promise<DbPingResult>;
  withAdvisoryLock<T>(key: string, fn: () => Promise<T>): Promise<T>;
  tryWithAdvisoryLock<T>(
    key: string,
    fn: () => Promise<T>,
  ): Promise<{ acquired: true; value: T } | { acquired: false }>;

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
  createKbAndSyncConnectionAtomic(
    kb: S.KnowledgeBase,
    conn: StoredSyncConnection,
  ): Promise<void>;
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
  getKbSourcesDigests(kbIds: readonly string[]): Promise<Map<string, string>>;
  listDataSourcesByKbs(
    kbIds: readonly string[],
  ): Promise<Map<string, S.DataSource[]>>;
  getDataSource(kbId: string, sourceId: string): Promise<S.DataSource | null>;
  findDataSourceByContentHash(
    kbId: string,
    contentHash: string,
  ): Promise<S.DataSource | null>;
  findDataSourceByExternalUri(
    kbId: string,
    externalUri: string,
    externalConnectionId?: string,
  ): Promise<S.DataSource | null>;
  findDataSourceByExternalUris(
    kbId: string,
    uris: readonly string[],
    externalConnectionId?: string,
  ): Promise<S.DataSource | null>;
  listDataSourcesByExternalConnection(
    kbId: string,
    connectionId: string,
  ): Promise<S.DataSource[]>;
  upsertDataSource(source: S.DataSource): Promise<S.DataSource>;
  persistSyncedDataSourceAtomic(
    kbId: string,
    source: S.DataSource,
    chunks: readonly SourceChunkRecord[],
    syncState?: { connectionId: string; markNeedsCompile?: boolean },
  ): Promise<void>;
  deleteDataSource(kbId: string, sourceId: string): Promise<boolean>;
  deleteSyncedDataSourceAtomic(
    kbId: string,
    sourceId: string,
    syncState?: { connectionId: string; markNeedsCompile?: boolean },
  ): Promise<boolean>;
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
  getKbActivity(kbId: string): Promise<Omit<S.KbActivity, "qualityCount">>;
  getWorkspaceKbAggregates(
    workspaceId: string,
    includeTasks: boolean,
    requester: string,
  ): Promise<Map<string, WorkspaceKbAggregate>>;
  getCompileJob(jobId: string): Promise<S.CompileJob | null>;
  upsertCompileJob(job: S.CompileJob): Promise<S.CompileJob>;
  updateCompileJobFenced(
    job: S.CompileJob,
    claimToken: string,
    leaseSec?: number,
  ): Promise<boolean>;
  createCompileJobWithOptions(
    job: S.CompileJob,
    options: CompileJobOptions,
    provisioningLink?: {
      opId: string;
      now: string;
      detail?: string;
      clearNeedsCompileConnectionId?: string;
    },
    clearNeedsCompileConnectionId?: string,
  ): Promise<void>;
  completeCompileJobAndProvisioningOp(
    job: S.CompileJob,
    workspaceId?: string,
    opId?: string,
    opMutator?: (op: S.ProvisioningOperation) => S.ProvisioningOperation | null,
    claimToken?: string,
  ): Promise<S.ProvisioningOperation | null>;
  saveCompileJobOptions(
    jobId: string,
    options: CompileJobOptions,
  ): Promise<void>;
  getCompileJobOptions(jobId: string): Promise<CompileJobOptions>;
  claimNextPendingCompileJob(
    leaseSec?: number,
  ): Promise<ClaimedCompileJobRecord | null>;
  recoverStaleRunningJobs(
    staleBeforeIso: string,
    errorMessage: string,
  ): Promise<number>;

  createAuditLog(entry: AuditLogRecord): Promise<void>;
  listAuditLogs(
    workspaceId: string,
    options: SqlPaginationOptions & AuditFilters & { actions?: string[] },
  ): Promise<{ items: AuditLogRecord[]; total: number }>;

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
  findExternalSyncConnectionBySourceIdentity(
    workspaceId: string,
    sourceIdentityKey: string,
  ): Promise<StoredSyncConnection | null>;
  upsertExternalSyncConnection(
    record: StoredSyncConnection,
  ): Promise<StoredSyncConnection>;
  updateExternalSyncConnectionAtomic(
    kbId: string,
    connId: string,
    build: (
      existing: StoredSyncConnection,
    ) =>
      | Promise<ExternalSyncConnectionAtomicUpdate>
      | ExternalSyncConnectionAtomicUpdate,
  ): Promise<StoredSyncConnection | null>;
  updateExternalSyncConnectionOutcome(
    kbId: string,
    connId: string,
    patch: SyncConnectionOutcomePatch,
  ): Promise<boolean>;
  setExternalSyncConnectionPendingResync(
    kbId: string,
    connId: string,
    pending: boolean,
  ): Promise<void>;
  setExternalSyncConnectionNeedsCompile(
    kbId: string,
    connId: string,
    needsCompile: boolean,
  ): Promise<void>;
  deleteExternalSyncConnection(
    kbId: string,
    connectionId: string,
  ): Promise<boolean>;

  createProvisioningOperation(op: S.ProvisioningOperation): Promise<void>;
  updateProvisioningOperation(op: S.ProvisioningOperation): Promise<void>;
  updateProvisioningOperationAtomic(
    workspaceId: string,
    opId: string,
    mutator: (op: S.ProvisioningOperation) => S.ProvisioningOperation | null,
  ): Promise<S.ProvisioningOperation | null>;
  getProvisioningOperation(
    workspaceId: string,
    id: string,
  ): Promise<S.ProvisioningOperation | null>;
  findActiveProvisioningOperation(
    connectionId: string,
  ): Promise<S.ProvisioningOperation | null>;
  findProvisioningOperationByCompileJob(
    compileJobId: string,
  ): Promise<S.ProvisioningOperation | null>;
  listProvisioningOperations(
    workspaceId: string,
    filters: { kbId?: string; connectionId?: string },
    limit: number,
    offset: number,
    sortOrder?: "asc" | "desc",
  ): Promise<S.ProvisioningOperation[]>;
  countProvisioningOperations(
    workspaceId: string,
    filters: { kbId?: string; connectionId?: string },
  ): Promise<number>;
  reconcileAbandonedProvisioningOperations(
    connectionId: string,
    staleBeforeIso: string,
  ): Promise<number>;

  createSyncRunLog(log: S.SyncRunLog): Promise<S.SyncRunLog>;
  createSyncRunLogAndAttachAtomic(
    log: S.SyncRunLog,
    workspaceId?: string,
    opId?: string,
  ): Promise<void>;
  updateSyncRunLog(log: S.SyncRunLog): Promise<S.SyncRunLog>;
  listSyncRunLogs(
    connectionId: string,
    limit: number,
    offset?: number,
  ): Promise<S.SyncRunLog[]>;
  countSyncRunLogs(connectionId: string): Promise<number>;

  listChatSessions(
    workspaceId: string,
    options: SqlPaginationOptions & {
      kbId?: string;
      allowedKbIds?: readonly string[] | null;
    },
  ): Promise<{ items: S.ChatSession[]; total: number }>;
  getChatSession(sessionId: string): Promise<S.ChatSession | null>;
  getChatSessionByShareTokenHash(
    shareTokenHash: string,
  ): Promise<S.ChatSession | null>;
  createChatSession(session: S.ChatSession): Promise<S.ChatSession>;
  updateChatSession(
    sessionId: string,
    patch: {
      title?: string;
      pinned?: boolean;
      kbIds?: string[];
      activeProfile?: S.EffectiveQaProfile;
      shareTokenHash?: string | null;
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
      status?: S.ChatGovernanceStatus | "pending";
      feedbackId?: string;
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
    options: SqlPaginationOptions & {
      status?: S.KbProposalStatus;
      path?: string;
    },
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
  updateKbProposalRebase(
    kbId: string,
    proposalId: string,
    patch: {
      baseVersionHash?: string | null;
      proposedMarkdown?: string;
      diffText?: string;
      lintWarnings?: S.OkfLintWarningDto[];
      candidateCommitSha?: string | null;
      candidateBaseSha?: string | null;
      rebasedFromSha?: string | null;
      reverifiedAt?: string | null;
      updatedAt: string;
    },
  ): Promise<S.KbProposal | null>;
  openProposalPaths(kbId: string): Promise<{ path: string; id: string }[]>;
  countOpenKbProposals(kbId: string): Promise<number>;

  updatePageReferences(
    kbId: string,
    paths: readonly string[],
    destination: string | null,
  ): Promise<void>;

  saveScenarioEvaluation(run: S.EvaluationRun & { id: string }): Promise<void>;
  getScenarioEvaluation(
    kbId: string,
    id: string,
  ): Promise<S.EvaluationRun | null>;
  listScenarioEvaluations(
    kbId: string,
    limit: number,
    offset: number,
  ): Promise<{ items: S.RunSummary[]; total: number }>;

  upsertVerificationLedger(
    ledger: S.VerificationLedger,
  ): Promise<S.VerificationLedger>;
  openVerificationLedgerAtomic(
    kbId: string,
    taskKey: string,
    buildNew: () => S.VerificationLedger,
    updateExisting?: (
      existing: S.VerificationLedger,
    ) => S.VerificationLedger | null,
  ): Promise<S.VerificationLedger>;
  updateVerificationLedgerAtomic<R>(
    kbId: string,
    ledgerId: string,
    mutator: (
      current: S.VerificationLedger,
    ) =>
      | Promise<{ ledger: S.VerificationLedger; result: R }>
      | { ledger: S.VerificationLedger; result: R },
  ): Promise<R | null>;
  getVerificationLedger(
    kbId: string,
    ledgerId: string,
  ): Promise<S.VerificationLedger | null>;
  findVerificationLedgerByTaskKey(
    kbId: string,
    taskKey: string,
    status?: S.VerificationLedgerStatus,
  ): Promise<S.VerificationLedger | null>;
  listVerificationLedgers(
    kbId: string,
    options?: Partial<SqlPaginationOptions> & {
      status?: S.VerificationLedgerStatus;
      taskKey?: string;
      scenarioPath?: string;
    },
  ): Promise<{ items: S.VerificationLedger[]; total: number }>;

  saveScenarioAudit(audit: S.ScenarioAuditRun): Promise<S.ScenarioAuditRun>;
  getScenarioAudit(
    kbId: string,
    id: string,
  ): Promise<S.ScenarioAuditRun | null>;
  listScenarioAudits(
    kbId: string,
    limit?: number,
    offset?: number,
  ): Promise<{ items: S.ScenarioAuditRun[]; total: number }>;

  saveBenchmarkRun(run: S.BenchmarkRun): Promise<S.BenchmarkRun>;
  getBenchmarkRun(kbId: string, id: string): Promise<S.BenchmarkRun | null>;
  listBenchmarkRuns(
    kbId: string,
    limit?: number,
    offset?: number,
  ): Promise<{ items: S.BenchmarkRunSummary[]; total: number }>;
  saveEvalSuiteRunsAtomic(input: {
    routingRun?: S.EvaluationRun;
    benchmarkRun?: S.BenchmarkRun;
  }): Promise<{
    routingRun?: S.EvaluationRun;
    benchmarkRun?: S.BenchmarkRun;
  }>;

  createEvalSuite(suite: S.EvalSuite): Promise<S.EvalSuite>;
  listEvalSuites(
    kbId: string,
    options: SqlPaginationOptions,
  ): Promise<{ items: S.EvalSuiteSummary[]; total: number }>;
  getEvalSuite(kbId: string, suiteId: string): Promise<S.EvalSuite | null>;
  deleteEvalSuiteIfUnreferenced(
    kbId: string,
    suiteId: string,
  ): Promise<{
    status: "deleted" | "not_found" | "referenced";
    connectionIds?: string[];
  }>;
  createKnowledgeRequest(
    request: S.KnowledgeRequest,
    requester: string,
  ): Promise<void>;
  getKnowledgeRequest(
    kbId: string,
    id: string,
    requester?: string,
  ): Promise<S.KnowledgeRequest | null>;
  listKnowledgeRequests(
    kbId: string,
    options: SqlPaginationOptions & {
      requester?: string;
      status?: S.RequestStatus;
    },
  ): Promise<{ items: S.KnowledgeRequest[]; total: number }>;
  replyToRequest(
    kbId: string,
    id: string,
    input: S.ReplyToRequestInput,
  ): Promise<S.KnowledgeRequest | null>;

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
  checkWorkspaceTokenQuotaSerialized(params: {
    workspaceId: string;
    sinceIso: string;
    periodDays: number;
    monthlyQuotaTokens: number;
  }): Promise<S.WorkspaceUsageSummary>;

  claimIdempotencyKey(params: {
    scope: string;
    path: string;
    key: string;
    fingerprint: string;
    lockSec: number;
    ttlSec: number;
  }): Promise<IdempotencyClaimResult>;
  completeIdempotencyKey(params: {
    scope: string;
    path: string;
    key: string;
    fingerprint: string;
    status: number;
    contentType: string;
    body: string;
    ttlSec: number;
  }): Promise<void>;
  releaseIdempotencyKey(params: {
    scope: string;
    path: string;
    key: string;
    fingerprint: string;
  }): Promise<void>;

  recordComputationReceiptImmutable(
    receipt: S.ComputationReceiptRecord,
  ): Promise<{
    status: "inserted" | "deduplicated" | "conflict";
    receipt: S.ComputationReceiptRecord;
  }>;
  getComputationReceipt(
    kbId: string,
    runtime: string,
    jobId: string,
  ): Promise<S.ComputationReceiptRecord | null>;
  upsertComputationApproval(
    approval: S.ComputationApprovalRecord,
  ): Promise<S.ComputationApprovalRecord>;
  getComputationApproval(
    kbId: string,
    pagePath: string,
    contractDigest: string,
    computationDigest: string,
  ): Promise<S.ComputationApprovalRecord | null>;
  listComputationApprovals(
    kbId: string,
  ): Promise<S.ComputationApprovalRecord[]>;
}
