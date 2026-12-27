import type {
  ApiKey,
  AuthType,
  ChatFeedback,
  ChatFeedbackRating,
  ChatGovernanceStatus,
  ChatMessage,
  ChatSession,
  ClaimOperation,
  CompileJob,
  DataSource,
  EffectiveQaProfile,
  KbFaq,
  KbPlanPageEntry,
  KbProposal,
  KbProposalStatus,
  KbSearchMode,
  KnowledgeBase,
  PageClaims,
  RbacRole,
  SessionClientType,
  SyncConnectionStatus,
  SyncMode,
  SyncRunLog,
  SyncRunStatus,
  SystemRole,
  UsageEventKind,
  User,
  UserStatus,
  Workspace,
  WorkspaceInvitation,
  WorkspaceMember,
  WorkspaceUsageSummary,
} from "@okf-kb/shared";
import type { PersistedGeneratedProvenanceSnapshot } from "@okf-kb/okf-core";
import type { MigrationResult } from "./migrator.js";

export interface AuditLogRecord {
  id: string;
  workspaceId: string;
  actorKeyId: string | null;
  actorUserId?: string | null;
  actorEmail?: string | null;
  authType?: AuthType;
  actorRole: RbacRole;
  action: string;
  resourceType: string;
  resourceId: string | null;
  requestId: string | null;
  traceId?: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface StoredUserRecord {
  user: User;
  passwordHash: string | null;
}

export interface StoredSessionRecord {
  id: string;
  userId: string;
  tokenHash: string;
  clientType: SessionClientType;
  userAgent: string | null;
  ipAddress: string | null;
  expiresAt: string;
  lastSeenAt: string;
  revokedAt: string | null;
  createdAt: string;
}

export interface StoredWorkspaceInvitationRecord {
  invitation: WorkspaceInvitation;
  tokenHash: string;
}

export interface WorkspaceMembershipWithWorkspace {
  workspace: Workspace;
  member: WorkspaceMember;
}

export interface SetupBootstrapInput {
  user: User;
  passwordHash: string;
  workspace: Workspace;
  member: WorkspaceMember;
  replacePlaceholderUserId?: string;
}

export interface AcceptInvitationTransactionInput {
  invitationId: string;
  user: User;
  passwordHash?: string | null;
  isNewUser: boolean;
  activateExistingUser?: boolean;
  member: WorkspaceMember;
  acceptedAt: string;
}

export interface DbPingResult {
  ok: boolean;
  latencyMs: number;
  detail?: string;
}

export interface StoredApiKeyRecord {
  apiKey: ApiKey;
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
  mode: KbSearchMode;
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
  mode: KbSearchMode;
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
  pages: KbPlanPageEntry[];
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
  status: SyncConnectionStatus;
  syncMode: SyncMode;
  syncSchedule: string | null;
  autoCompile: boolean;
  syncDeletions: boolean;
  encryptedConfig: string;
  lastSyncAt: string | null;
  lastSyncStatus: SyncRunStatus | null;
  lastSyncCursor: Record<string, unknown> | null;
  lastSyncSummary: Record<string, unknown> | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StoredKbProposalRecord {
  proposal: KbProposal;
  claimOps: ClaimOperation[] | null;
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
  kind: UsageEventKind;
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

  listWorkspaces(): Promise<Workspace[]>;
  getWorkspace(id: string): Promise<Workspace | null>;
  getWorkspaceBySlug(slug: string): Promise<Workspace | null>;
  createWorkspace(workspace: Workspace): Promise<Workspace>;
  updateWorkspace(
    id: string,
    patch: Partial<Pick<Workspace, "name" | "description" | "updatedAt">>,
  ): Promise<Workspace | null>;
  deleteWorkspace(id: string): Promise<boolean>;
  createWorkspaceWithOwner(
    workspace: Workspace,
    ownerMember: WorkspaceMember,
  ): Promise<{ workspace: Workspace; member: WorkspaceMember }>;

  getUserById(id: string): Promise<StoredUserRecord | null>;
  getUserByEmail(email: string): Promise<StoredUserRecord | null>;
  listUsers(
    options?: SqlPaginationOptions,
  ): Promise<{ items: User[]; total: number }>;
  countPasswordUsers(): Promise<number>;
  countActivePlatformAdmins(withPasswordOnly?: boolean): Promise<number>;
  createUser(
    user: User,
    passwordHash: string | null,
  ): Promise<StoredUserRecord>;
  updateUser(
    id: string,
    patch: {
      name?: string;
      avatarUrl?: string | null;
      passwordHash?: string | null;
      systemRole?: SystemRole;
      status?: UserStatus;
      lastLoginAt?: string | null;
      updatedAt: string;
    },
  ): Promise<StoredUserRecord | null>;
  updateUserAdminSafe(
    id: string,
    patch: {
      status?: UserStatus;
      systemRole?: SystemRole;
      updatedAt: string;
    },
  ): Promise<User | null>;
  completeFirstRunSetup(
    input: SetupBootstrapInput,
  ): Promise<{ user: User; workspace: Workspace; member: WorkspaceMember }>;
  registerUserWithWorkspace(input: {
    user: User;
    passwordHash: string;
    workspace: Workspace;
    member: WorkspaceMember;
  }): Promise<{ user: User; workspace: Workspace; member: WorkspaceMember }>;

  createSession(session: StoredSessionRecord): Promise<StoredSessionRecord>;
  getSessionById(id: string): Promise<StoredSessionRecord | null>;
  getSessionByTokenHash(
    tokenHash: string,
  ): Promise<{ session: StoredSessionRecord; user: User } | null>;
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
  ): Promise<WorkspaceInvitation>;
  listWorkspaceInvitations(
    workspaceId: string,
    includeClosed?: boolean,
  ): Promise<WorkspaceInvitation[]>;
  getWorkspaceInvitationById(
    workspaceId: string,
    inviteId: string,
  ): Promise<WorkspaceInvitation | null>;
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
  ): Promise<{ user: User; member: WorkspaceMember }>;

  listWorkspaceMembers(workspaceId: string): Promise<WorkspaceMember[]>;
  getWorkspaceMember(
    workspaceId: string,
    memberId: string,
  ): Promise<WorkspaceMember | null>;
  getWorkspaceMemberByUserId(
    workspaceId: string,
    userId: string,
  ): Promise<WorkspaceMember | null>;
  listUserWorkspaces(
    userId: string,
  ): Promise<WorkspaceMembershipWithWorkspace[]>;
  countWorkspaceOwners(workspaceId: string): Promise<number>;
  createWorkspaceMember(member: WorkspaceMember): Promise<WorkspaceMember>;
  updateWorkspaceMemberRole(
    workspaceId: string,
    memberId: string,
    role: RbacRole,
    updatedAt: string,
  ): Promise<WorkspaceMember | null>;
  updateWorkspaceMemberRoleSafe(
    workspaceId: string,
    memberId: string,
    role: RbacRole,
    updatedAt: string,
  ): Promise<WorkspaceMember | null>;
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
  ): Promise<WorkspaceMember[]>;

  listApiKeys(workspaceId: string): Promise<ApiKey[]>;
  getApiKeyByHash(keyHash: string): Promise<StoredApiKeyRecord | null>;
  createApiKey(record: StoredApiKeyRecord): Promise<ApiKey>;
  touchApiKeyLastUsed(id: string, timestamp: string): Promise<void>;
  revokeApiKey(
    workspaceId: string,
    keyId: string,
    revokedAt: string,
  ): Promise<boolean>;

  listKnowledgeBases(workspaceId?: string): Promise<KnowledgeBase[]>;
  getKnowledgeBase(kbId: string): Promise<KnowledgeBase | null>;
  createKnowledgeBase(kb: KnowledgeBase): Promise<KnowledgeBase>;
  updateKnowledgeBase(
    kbId: string,
    patch: Partial<
      Pick<
        KnowledgeBase,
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
  ): Promise<KnowledgeBase | null>;
  deleteKnowledgeBase(kbId: string): Promise<boolean>;

  listDataSources(kbId: string): Promise<DataSource[]>;
  listDataSourcesPaginated(
    kbId: string,
    options: SqlPaginationOptions,
  ): Promise<{ items: DataSource[]; total: number }>;
  getKbSourcesDigest(kbId: string): Promise<string>;
  getDataSource(kbId: string, sourceId: string): Promise<DataSource | null>;
  findDataSourceByContentHash(
    kbId: string,
    contentHash: string,
  ): Promise<DataSource | null>;
  findDataSourceByExternalUri(
    kbId: string,
    externalUri: string,
  ): Promise<DataSource | null>;
  listDataSourcesByExternalConnection(
    kbId: string,
    connectionId: string,
  ): Promise<DataSource[]>;
  upsertDataSource(source: DataSource): Promise<DataSource>;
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

  listCompileJobs(kbId: string): Promise<CompileJob[]>;
  listCompileJobsPaginated(
    kbId: string,
    options: SqlPaginationOptions,
  ): Promise<{ items: CompileJob[]; total: number }>;
  getWorkspaceKbAggregates(
    workspaceId: string,
  ): Promise<Map<string, WorkspaceKbAggregate>>;
  getCompileJob(jobId: string): Promise<CompileJob | null>;
  upsertCompileJob(job: CompileJob): Promise<CompileJob>;
  saveCompileJobOptions(
    jobId: string,
    options: Record<string, unknown>,
  ): Promise<void>;
  getCompileJobOptions(jobId: string): Promise<Record<string, unknown>>;
  claimNextPendingCompileJob(): Promise<CompileJob | null>;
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

  getPageClaims(kbId: string, page: string): Promise<PageClaims | null>;
  getPageClaimsUpdatedAt(kbId: string, page: string): Promise<string | null>;
  listKbPageClaims(kbId: string): Promise<Map<string, PageClaims>>;
  upsertPageClaims(
    kbId: string,
    page: string,
    claims: PageClaims,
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

  createSyncRunLog(log: SyncRunLog): Promise<SyncRunLog>;
  updateSyncRunLog(log: SyncRunLog): Promise<SyncRunLog>;
  listSyncRunLogs(
    connectionId: string,
    limit: number,
    offset?: number,
  ): Promise<SyncRunLog[]>;
  countSyncRunLogs(connectionId: string): Promise<number>;

  listChatSessions(
    workspaceId: string,
    options: SqlPaginationOptions & { kbId?: string },
  ): Promise<{ items: ChatSession[]; total: number }>;
  getChatSession(sessionId: string): Promise<ChatSession | null>;
  getChatSessionByShareToken(shareToken: string): Promise<ChatSession | null>;
  createChatSession(session: ChatSession): Promise<ChatSession>;
  updateChatSession(
    sessionId: string,
    patch: {
      title?: string;
      pinned?: boolean;
      kbIds?: string[];
      activeProfile?: EffectiveQaProfile;
      shareToken?: string | null;
      shareExpiresAt?: string | null;
      messageCount?: number;
      lastMessageAt?: string | null;
      updatedAt: string;
    },
  ): Promise<ChatSession | null>;
  deleteChatSession(sessionId: string): Promise<boolean>;

  listChatMessages(sessionId: string): Promise<ChatMessage[]>;
  getChatMessage(messageId: string): Promise<ChatMessage | null>;
  createChatMessage(message: ChatMessage): Promise<ChatMessage>;
  updateChatMessage(
    messageId: string,
    patch: Partial<
      Pick<
        ChatMessage,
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
  ): Promise<ChatMessage | null>;
  importChatSessions(
    entries: Array<{ session: ChatSession; messages: ChatMessage[] }>,
  ): Promise<{ imported: ChatSession[]; skippedCount: number }>;

  upsertChatFeedback(feedback: ChatFeedback): Promise<ChatFeedback>;
  getChatFeedbackById(feedbackId: string): Promise<ChatFeedback | null>;
  listChatFeedbackBySession(sessionId: string): Promise<ChatFeedback[]>;
  listKbChatFeedback(
    kbId: string,
    options: SqlPaginationOptions & {
      status?: ChatGovernanceStatus;
      rating?: ChatFeedbackRating;
    },
  ): Promise<{ items: ChatFeedback[]; total: number }>;
  updateChatFeedbackGovernance(
    kbId: string,
    feedbackId: string,
    patch: {
      governanceStatus: ChatGovernanceStatus;
      comment?: string | null;
      updatedAt: string;
    },
  ): Promise<ChatFeedback | null>;

  createKbProposal(
    proposal: KbProposal,
    claimOps?: ClaimOperation[] | null,
  ): Promise<KbProposal>;
  getKbProposal(
    kbId: string,
    proposalId: string,
  ): Promise<StoredKbProposalRecord | null>;
  listKbProposals(
    kbId: string,
    options: SqlPaginationOptions & {
      status?: KbProposalStatus;
    },
  ): Promise<{ items: KbProposal[]; total: number }>;
  updateKbProposalStatus(
    kbId: string,
    proposalId: string,
    patch: {
      status: KbProposalStatus;
      reviewerUserId?: string | null;
      reviewerEmail?: string | null;
      reviewNote?: string | null;
      appliedCommitSha?: string | null;
      reviewedAt: string;
      updatedAt: string;
    },
  ): Promise<KbProposal | null>;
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

  createKbFaq(faq: KbFaq): Promise<KbFaq>;
  getKbFaq(kbId: string, faqId: string): Promise<KbFaq | null>;
  listKbFaqs(params: {
    kbId: string;
    enabledOnly?: boolean;
    q?: string;
    page?: number;
    pageSize?: number;
  }): Promise<{ items: KbFaq[]; total: number }>;
  updateKbFaq(
    kbId: string,
    faqId: string,
    patch: Partial<KbFaq>,
  ): Promise<KbFaq | null>;
  deleteKbFaq(kbId: string, faqId: string): Promise<boolean>;
  incrementKbFaqHit(kbId: string, faqId: string): Promise<void>;
  listEnabledKbFaqsForSearch(kbIds: readonly string[]): Promise<KbFaq[]>;

  recordUsageEvent(event: UsageEventRecord): Promise<void>;
  getWorkspaceUsageSummary(params: {
    workspaceId: string;
    sinceIso: string;
    periodDays: number;
    monthlyQuotaTokens: number;
  }): Promise<WorkspaceUsageSummary>;
}
