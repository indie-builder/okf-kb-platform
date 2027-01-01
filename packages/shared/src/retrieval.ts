import { z } from "zod";
import {
  E,
  arr as a,
  dUni,
  ew,
  lit,
  n,
  nni,
  o,
  obj,
  pi,
  rec,
  s,
  s1,
  s1A,
  sMax,
} from "./_z.js";
import type { I } from "./_z.js";
import {
  ClaimEvidenceSchema,
  ClaimOperationSchema,
  CreateDataSourceInputSchema,
  InspectedClaimSchema,
  OkfSourceSchema,
  OkfTrustTierSchema,
  ScenarioChainKindSchema,
  ScenarioReportSchema,
  ScenarioRuntimeControlSchema,
  ScenarioSharedRefKindSchema,
  ScenarioSummarySchema,
} from "./okf.js";

export const RETRIEVAL_LIMITS = Object.freeze({
  queryCharacters: 2_000,
  questionCharacters: 4_000,
  sourcePathHints: 20,
  sourcePathCharacters: 500,
  searchResults: 20,
  defaultSearchResults: 5,
  pageCharacters: 1_000,
  sectionAnchors: 20,
  sectionAnchorCharacters: 500,
  excerptCharacters: 600,
  queryTerms: 64,
});
const secArr = a(sMax(500)).max(20);
const maxTokO = n.int().min(200).max(32_000).optional();
const epAlertType = ew("supersedes contradicts");
const epAlertO = epAlertType.optional();
const edgeDir = ew("outbound inbound");

export const [KB_SEARCH_TRUST, KbSearchTrustSchema] = E("all current reviewed");
export type KbSearchTrust = I<typeof KbSearchTrustSchema>;
export const [KB_SEARCH_MODES, KbSearchModeSchema] = E("graph bm25 exact");
export type KbSearchMode = I<typeof KbSearchModeSchema>;
export const EpistemicEdgeTypeSchema = ew(
  "supersedes contradicts corroborates extends complements links_to",
);
export type EpistemicEdgeType = I<typeof EpistemicEdgeTypeSchema>;
export const SearchViaEdgeSchema = o("from:s1", {
  type: EpistemicEdgeTypeSchema,
  direction: edgeDir,
});
export type SearchViaEdge = I<typeof SearchViaEdgeSchema>;
export const SearchEpistemicAlertSchema = o(
  "source:s1 related:s1 relatedTitle:s? relatedStatus:s?",
  { type: epAlertType, direction: edgeDir.optional() },
);
export type SearchEpistemicAlert = I<typeof SearchEpistemicAlertSchema>;
export const KbSearchRequestSchema = o(
  "kbId:s1? workspaceId:s1? query:t2000 includeRaw:b?",
  {
    paths: a(sMax(500)).max(20).optional(),
    limit: pi.max(20).optional(),
    mode: KbSearchModeSchema.optional(),
    trust: KbSearchTrustSchema.optional(),
    expandHops: n.int().min(0).max(1).optional(),
  },
);
export type KbSearchRequest = I<typeof KbSearchRequestSchema>;
export const KbSearchResultSchema = o(
  "kbId:s1 kbName:s1? page:s1 section:s1 title:s heading:s? description:s? content:s score:n sources:s1A? sourceId:s1? chunkIndex:nni? status:s1? supersededBy:s1? aliases:s1A? tags:s1A? isStale:b? bm25Score:n? graphBoost:n? graphExpanded:b? untrusted:b?",
  {
    kind: ew("section source_chunk"),
    ref: s1A.min(1),
    trustTier: OkfTrustTierSchema.optional(),
    viaEdges: a(SearchViaEdgeSchema).optional(),
    epistemicAlerts: a(SearchEpistemicAlertSchema).optional(),
  },
);
export type KbSearchResult = I<typeof KbSearchResultSchema>;
export const KbSearchResponseSchema = o("total:nni expandHops:nni?", {
  results: a(KbSearchResultSchema),
  epistemicAlerts: a(SearchEpistemicAlertSchema).optional(),
});
export type KbSearchResponse = I<typeof KbSearchResponseSchema>;
export const KbReadRequestSchema = o(
  "kbId:s1 page:n1000 includeProvenance:b?",
  { sections: secArr.min(1) },
);
export type KbReadRequest = I<typeof KbReadRequestSchema>;
export const KbReadSectionSchema = o("section:s1 heading:s? content:s");
export type KbReadSection = I<typeof KbReadSectionSchema>;
export const KbReadProvenanceClaimSchema = o("id:s1 statement:s1?", {
  evidence: a(ClaimEvidenceSchema),
});
export type KbReadProvenanceClaim = I<typeof KbReadProvenanceClaimSchema>;
export const KbReadProvenanceSchema = obj({
  sources: a(OkfSourceSchema),
  claims: a(KbReadProvenanceClaimSchema),
});
export type KbReadProvenance = I<typeof KbReadProvenanceSchema>;
export const KbReadResponseSchema = o("kbId:s1 page:s1 title:s?", {
  sections: a(KbReadSectionSchema),
  provenance: KbReadProvenanceSchema.optional(),
});
export type KbReadResponse = I<typeof KbReadResponseSchema>;
export const [CITATION_TRUST_STATUSES, CitationTrustStatusSchema] = E(
  "verified generated stale unresolved",
);
export type CitationTrustStatus = I<typeof CitationTrustStatusSchema>;
export const KbCitationSchema = o(
  "index:pi? kbId:s1? kbName:s1? kbMode:kbMode? page:s1 section:s1? heading:s1? ref:s1 title:s? excerpt:s? verifiedAt:s1? generatedAt:s1? sources:s1A?",
  { trustStatus: CitationTrustStatusSchema.optional() },
);
export type KbCitation = I<typeof KbCitationSchema>;
export const KbAskMessageSchema = o("content:s1", {
  role: ew("user assistant"),
});
export type KbAskMessage = I<typeof KbAskMessageSchema>;
export const KbAskRequestSchema = o("kbId:s1 workspaceId:s1? question:t4000", {
  maxTurns: pi.max(20).optional(),
  mode: ew("auto claude-agent-sdk fallback").optional(),
  conversationHistory: a(KbAskMessageSchema).optional(),
});
export type KbAskRequest = I<typeof KbAskRequestSchema>;
export const KbAskStreamEventSchema = dUni("type", [
  o("tool:s1 input:rec", { type: lit("tool_call") }),
  o("tool:s1 summary:s", { type: lit("tool_result") }),
  o("text:s", { type: lit("delta") }),
  obj({ type: lit("citations"), citations: a(KbCitationSchema) }),
  o("answer:s mode:qaMode", {
    type: lit("done"),
    citations: a(KbCitationSchema),
  }),
  o("message:s", { type: lit("error") }),
]);
export type KbAskStreamEvent = I<typeof KbAskStreamEventSchema>;
export const BatchReadItemInputSchema = KbReadRequestSchema.extend({
  sections: secArr.optional(),
});
export type BatchReadItemInput = I<typeof BatchReadItemInputSchema>;
export const BatchReadRequestSchema = obj({
  items: a(BatchReadItemInputSchema).min(1).max(30),
  maxTokens: maxTokO,
});
export type BatchReadRequest = I<typeof BatchReadRequestSchema>;
export const BatchReadItemResultSchema = o(
  "kbId:s1 kbName:s1 page:s1 title:s section:s1? heading:s? content:s tokens:nni truncated:b sources:s1A?",
  {
    trustStatus: CitationTrustStatusSchema.optional(),
    claims: a(InspectedClaimSchema).optional(),
  },
);
export type BatchReadItemResult = I<typeof BatchReadItemResultSchema>;
export const BatchReadResponseSchema = o(
  "totalTokens:nni maxTokens:pi truncated:b omittedCount:nni",
  { items: a(BatchReadItemResultSchema) },
);
export type BatchReadResponse = I<typeof BatchReadResponseSchema>;
export const ContextPackMatchReasonSchema = ew(
  "file_match search_match neighbor scenario",
);
export type ContextPackMatchReason = I<typeof ContextPackMatchReasonSchema>;
export const ContextPackRequestSchema = o(
  "workspaceId:s1? kbId:s1? kbIds:s1A? query:d2000? scenario:page? scenariosOnly:b? repository:t1000? gitDiff:d200000? includeGraphNeighbors:b? includeProvenance:b? chain:t200? includeShared:b? expandDependencies:b? environment:t200?",
  {
    activeFiles: a(sMax(500)).max(100).optional(),
    maxTokens: maxTokO,
    trust: KbSearchTrustSchema.optional(),
  },
);
export type ContextPackRequest = I<typeof ContextPackRequestSchema>;
export const ContextPackBudgetSchema = o(
  "maxTokens:pi usedTokens:nni truncated:b",
);
export type ContextPackBudget = I<typeof ContextPackBudgetSchema>;
export const ContextPackNeighborPageSchema = o(
  "kbId:s1 page:s1 title:s description:s? relation:s1?",
  { epistemicAlert: epAlertO },
);
export type ContextPackNeighborPage = I<typeof ContextPackNeighborPageSchema>;
export const ContextPackMatchedPageSchema = ContextPackNeighborPageSchema.omit({
  description: true,
}).extend(
  o("kbName:s1 score:n sections:s1A", {
    reason: ContextPackMatchReasonSchema,
    trustStatus: CitationTrustStatusSchema.optional(),
  }).shape,
);
export type ContextPackMatchedPage = I<typeof ContextPackMatchedPageSchema>;
export const ContextPackActiveChainSchema = o(
  "id:s1 name:s1 entry:s1 condition:s?",
  { kind: ScenarioChainKindSchema },
);
export type ContextPackActiveChain = I<typeof ContextPackActiveChainSchema>;
export const ContextPackExcludedChainSchema = o(
  "id:s1 name:s1 entry:s1 reason:s1",
  { kind: ScenarioChainKindSchema },
);
export type ContextPackExcludedChain = I<typeof ContextPackExcludedChainSchema>;
export const ContextPackActiveControlSchema =
  ScenarioRuntimeControlSchema.extend({
    appliesToEnvironment: z.boolean().optional(),
  });
export type ContextPackActiveControl = I<typeof ContextPackActiveControlSchema>;
export const ContextPackSharedDependencySchema = o(
  "kbId:s1 page:page title:s role:s1 included:b",
  { kind: ScenarioSharedRefKindSchema },
);
export type ContextPackSharedDependency = I<
  typeof ContextPackSharedDependencySchema
>;
export const VerificationProtocolSchema = o(
  "maxEvidenceReads:pi stopConditions:s1A dedupRule:s1 contradictionRule:s1",
  { gapReportTool: ew("kb_ledger_record kb_request_knowledge") },
);
export type VerificationProtocol = I<typeof VerificationProtocolSchema>;
export const ContextPackResponseSchema = o("packedMarkdown:s warnings:sA", {
  budget: ContextPackBudgetSchema,
  scenarios: a(ScenarioSummarySchema).optional(),
  scenario: ScenarioReportSchema.optional(),
  matchedPages: a(ContextPackMatchedPageSchema),
  neighborPages: a(ContextPackNeighborPageSchema),
  citations: a(KbCitationSchema),
  activeChain: ContextPackActiveChainSchema.optional(),
  excludedChains: a(ContextPackExcludedChainSchema).optional(),
  activeControls: a(ContextPackActiveControlSchema).optional(),
  sharedDependencies: a(ContextPackSharedDependencySchema).optional(),
  verificationProtocol: VerificationProtocolSchema.optional(),
});
export type ContextPackResponse = I<typeof ContextPackResponseSchema>;

export const [VERIFICATION_FACT_STATUSES, VerificationFactStatusSchema] = E(
  "confirmed unconfirmed_lead contradicted",
);
export type VerificationFactStatus = I<typeof VerificationFactStatusSchema>;
export const VerificationFactSchema = o(
  "id:s1 statement:t1000 chainId:t120? resource:s1? revision:s1? lineRange:s1? environment:t120? verifiedAt:s1",
  { status: VerificationFactStatusSchema },
);
export type VerificationFact = I<typeof VerificationFactSchema>;
export const ExcludedPathSchema = o(
  "chainId:t120? path:s1? reason:t1000 evidenceRef:s1?",
);
export type ExcludedPath = I<typeof ExcludedPathSchema>;
export const [LEDGER_CONTRADICTION_STATUSES, LedgerContradictionStatusSchema] =
  E("open escalated");
export type LedgerContradictionStatus = I<
  typeof LedgerContradictionStatusSchema
>;
export const LedgerContradictionSchema = o(
  "id:s1 claimA:t1000 claimB:t1000 resourceA:s1? resourceB:s1?",
  { resolutionStatus: LedgerContradictionStatusSchema },
);
export type LedgerContradiction = I<typeof LedgerContradictionSchema>;
export const [VERIFICATION_LEDGER_STATUSES, VerificationLedgerStatusSchema] = E(
  "open verified blocked gap_reported",
);
export type VerificationLedgerStatus = I<typeof VerificationLedgerStatusSchema>;
export const VerificationLedgerSchema = o(
  "id:s1 kbId:s1 workspaceId:s1 taskKey:t200 scenarioPath:page? environment:t120? actor:s1 visitedScenarios:s1A visitedResources:s1A uncoveredScope:s1A gapRequestIds:s1A stopRecommended:b stopReason:s? createdAt:s1 updatedAt:s1",
  {
    status: VerificationLedgerStatusSchema,
    confirmedFacts: a(VerificationFactSchema),
    unconfirmedLeads: a(VerificationFactSchema),
    excludedPaths: a(ExcludedPathSchema),
    contradictions: a(LedgerContradictionSchema),
  },
);
export type VerificationLedger = I<typeof VerificationLedgerSchema>;
export const OpenLedgerInputSchema = o(
  "taskKey:t200 scenarioPath:page? environment:t120?",
);
export type OpenLedgerInput = I<typeof OpenLedgerInputSchema>;
export const RecordLedgerEventInputSchema = dUni("op", [
  o(
    "id:s1? statement:t1000 chainId:t120? resource:s1? revision:s1? lineRange:s1? environment:t120?",
    { op: lit("confirm_fact") },
  ),
  o(
    "id:s1? statement:t1000 chainId:t120? resource:s1? revision:s1? lineRange:s1? environment:t120?",
    { op: lit("add_lead") },
  ),
  o("chainId:t120? path:s1? reason:t1000 evidenceRef:s1?", {
    op: lit("exclude_path"),
  }),
  obj({
    op: lit("mark_visited"),
    targetKind: ew("scenario resource"),
    target: s.trim().min(1),
  }),
  o("id:s1? claimA:t1000 claimB:t1000 resourceA:s1? resourceB:s1?", {
    op: lit("record_contradiction"),
    resolutionStatus: LedgerContradictionStatusSchema.optional(),
  }),
  o("scope:t1000", { op: lit("add_uncovered") }),
  o("question:t2000 scope:t1000?", { op: lit("report_gap") }),
  o("note:t1000?", {
    op: lit("finalize"),
    status: ew("verified blocked").optional(),
  }),
]);
export type RecordLedgerEventInput = I<typeof RecordLedgerEventInputSchema>;
export const LedgerEventResponseSchema = o(
  "deduplicated:b stopRecommended:b createdRequestId:s1?",
  { ledger: VerificationLedgerSchema },
);
export type LedgerEventResponse = I<typeof LedgerEventResponseSchema>;
export const LedgerListResponseSchema = obj({
  items: a(VerificationLedgerSchema),
  pagination: o(
    "page:pi pageSize:pi total:nni totalPages:nni hasNext:b hasPrev:b nextCursor:s~",
  ),
});
export type LedgerListResponse = I<typeof LedgerListResponseSchema>;

export const [KB_QA_PROFILE_MODES, KbQaProfileModeSchema] = E("auto code docs");
export type KbQaProfileMode = I<typeof KbQaProfileModeSchema>;
export const [EFFECTIVE_QA_PROFILES, EffectiveQaProfileSchema] =
  E("code docs cross-kb");
export type EffectiveQaProfile = I<typeof EffectiveQaProfileSchema>;
const profNO = EffectiveQaProfileSchema.nullable().optional();

export const KbQaConfigSchema = o(
  "welcomeTitle:d200? welcomeSubtitle:d500? autoStarterQuestions:b? answerTemplate:d2000? defaultStrictCitation:b? customInstructions:d4000?",
  {
    profileMode: KbQaProfileModeSchema.optional(),
    pinnedQuestions: a(sMax(300)).max(12).optional(),
  },
);
export type KbQaConfig = I<typeof KbQaConfigSchema>;
export const KbQaProfileSourceStatsSchema = o(
  "totalSources:nni codeSources:nni docSources:nni dominantSource:s?",
  { codeRatio: n.min(0).max(1), byType: z.record(s, nni) },
);
export type KbQaProfileSourceStats = I<typeof KbQaProfileSourceStatsSchema>;
export const KbQaProfileReadinessSchema = o(
  "compiled:b pageCount:nni verifiedPageCount:nni driftIssueCount:nni lastCompiledAt:s~",
);
export type KbQaProfileReadiness = I<typeof KbQaProfileReadinessSchema>;
export const KbQaProfileResponseSchema = o(
  "kbId:s1 kbName:s1 kbMode:kbMode welcomeTitle:s1 welcomeSubtitle:s1 starterQuestions:s1A",
  {
    effectiveProfile: EffectiveQaProfileSchema,
    inferredProfile: ew("code docs"),
    sourceStats: KbQaProfileSourceStatsSchema,
    readiness: KbQaProfileReadinessSchema,
    qaConfig: KbQaConfigSchema,
  },
);
export type KbQaProfileResponse = I<typeof KbQaProfileResponseSchema>;
export const [CHAT_MESSAGE_ROLES, ChatMessageRoleSchema] = E(
  "user assistant system",
);
export type ChatMessageRole = I<typeof ChatMessageRoleSchema>;
export const [CHAT_FEEDBACK_RATINGS, ChatFeedbackRatingSchema] = E("up down");
export type ChatFeedbackRating = I<typeof ChatFeedbackRatingSchema>;
export const [CHAT_FEEDBACK_TAGS, ChatFeedbackTagSchema] = E(
  "citation_inaccurate content_stale incomplete ungrounded unclear other",
);
export type ChatFeedbackTag = I<typeof ChatFeedbackTagSchema>;
export const [CHAT_GOVERNANCE_STATUSES, ChatGovernanceStatusSchema] = E(
  "open triaged resolved",
);
export type ChatGovernanceStatus = I<typeof ChatGovernanceStatusSchema>;
export const ChatSessionSchema = o(
  "id:s1 workspaceId:s1 actorKeyId:s~? actorUserId:s~? title:s1 kbIds:s1A pinned:b shareToken:s~? shareExpiresAt:s~? messageCount:nni lastMessageAt:s~? createdAt:s1 updatedAt:s1",
  { activeProfile: EffectiveQaProfileSchema },
);
export type ChatSession = I<typeof ChatSessionSchema>;
export const ChatFeedbackSchema = o(
  "id:s1 workspaceId:s1 sessionId:s1 messageId:s1 actorKeyId:s~? actorUserId:s~? comment:s~? targetKbId:s~? targetPage:s~? createdAt:s1 updatedAt:s1?",
  {
    rating: ChatFeedbackRatingSchema,
    tags: a(ChatFeedbackTagSchema),
    governanceStatus: ChatGovernanceStatusSchema,
  },
);
export type ChatFeedback = I<typeof ChatFeedbackSchema>;
export const ChatMessageSchema = o(
  "id:s1 sessionId:s1 parentMessageId:s~? plainText:s mode:qaMode~? inputTokens:nni~? outputTokens:nni~? latencyMs:nn~? ttftMs:nn~? aborted:b traceId:s~? createdAt:s1",
  {
    role: ChatMessageRoleSchema,
    parts: a(rec),
    profileUsed: profNO,
    citations: a(KbCitationSchema),
    feedback: ChatFeedbackSchema.nullable().optional(),
  },
);
export type ChatMessage = I<typeof ChatMessageSchema>;
export const CreateChatSessionInputSchema = o("title:t200?", {
  kbIds: s1A.max(50).optional(),
  activeProfile: EffectiveQaProfileSchema.optional(),
});
export type CreateChatSessionInput = I<typeof CreateChatSessionInputSchema>;
export const UpdateChatSessionInputSchema = CreateChatSessionInputSchema.extend(
  o("pinned:b?").shape,
);
export type UpdateChatSessionInput = I<typeof UpdateChatSessionInputSchema>;
export const ImportChatMessageInputSchema = o(
  "id:n120? parentMessageId:n120~? plainText:s? content:s? mode:qaMode~? aborted:b? createdAt:s1?",
  {
    role: ChatMessageRoleSchema,
    parts: a(rec).optional(),
    profileUsed: profNO,
    citations: a(KbCitationSchema).optional(),
  },
);
export type ImportChatMessageInput = I<typeof ImportChatMessageInputSchema>;
export const ImportChatSessionEntrySchema = UpdateChatSessionInputSchema.extend(
  o("id:n120? createdAt:s1? updatedAt:s1?", {
    messages: a(ImportChatMessageInputSchema).max(500),
  }).shape,
);
export type ImportChatSessionEntry = I<typeof ImportChatSessionEntrySchema>;
export const ImportChatSessionsInputSchema = obj({
  sessions: a(ImportChatSessionEntrySchema).min(1).max(200),
});
export type ImportChatSessionsInput = I<typeof ImportChatSessionsInputSchema>;
const impRes = o("importedCount:nni skippedCount:nni", {
  sessions: a(ChatSessionSchema),
});
export const ImportChatSessionsResponseSchema = impRes;
export type ImportChatSessionsResponse = I<typeof impRes>;
export const ShareChatSessionInputSchema = o("expiresAt:s1?", {
  expiresInHours: pi.max(24 * 365).optional(),
});
export type ShareChatSessionInput = I<typeof ShareChatSessionInputSchema>;
export const ShareChatSessionResponseSchema = o(
  "sessionId:s1 shareToken:s1 shareExpiresAt:s~",
);
export type ShareChatSessionResponse = I<typeof ShareChatSessionResponseSchema>;
export const SharedChatSessionSchema = ChatSessionSchema.omit({
  actorKeyId: true,
  actorUserId: true,
});
export type SharedChatSession = I<typeof SharedChatSessionSchema>;
const shRes = obj({
  session: SharedChatSessionSchema,
  messages: a(ChatMessageSchema),
});
export const SharedChatSessionResponseSchema = shRes;
export type SharedChatSessionResponse = I<typeof shRes>;
export const SubmitChatFeedbackInputSchema = o(
  "comment:d2000~? targetKbId:s1~? targetPage:page~?",
  {
    rating: ChatFeedbackRatingSchema,
    tags: a(ChatFeedbackTagSchema).max(6).optional(),
  },
);
export type SubmitChatFeedbackInput = I<typeof SubmitChatFeedbackInputSchema>;
const govIn = o("comment:d2000~?", {
  governanceStatus: ChatGovernanceStatusSchema,
});
export const UpdateChatFeedbackGovernanceInputSchema = govIn;
export type UpdateChatFeedbackGovernanceInput = I<typeof govIn>;
export const ChatRequestOptionsSchema = o(
  "sessionId:s1? parentMessageId:s1~? strictCitation:b? verifiedOnly:b? includeMermaid:b? compareMode:b?",
  { pathHints: a(sMax(500)).max(20).optional() },
);
export type ChatRequestOptions = I<typeof ChatRequestOptionsSchema>;
export const ChatToolHitSummarySchema = o(
  "kbId:s1 kbName:s1? page:s1 section:s1? title:s score:n",
);
export type ChatToolHitSummary = I<typeof ChatToolHitSummarySchema>;
export const ChatToolOutputSchema = o("summary:s count:nni? durationMs:nn?", {
  topHits: a(ChatToolHitSummarySchema).optional(),
});
export type ChatToolOutput = I<typeof ChatToolOutputSchema>;
export const ChatSessionDataPartSchema = o(
  "sessionId:s1 title:s1 userMessageId:s1 assistantMessageId:s1 parentMessageId:s~",
);
export type ChatSessionDataPart = I<typeof ChatSessionDataPartSchema>;
export const ChatProfileBadgeSchema = o(
  "id:s1 name:s1 mode:kbMode dominantSource:s?",
);
export type ChatProfileBadge = I<typeof ChatProfileBadgeSchema>;
export const ChatProfileDataPartSchema = obj({
  profile: EffectiveQaProfileSchema,
  kbBadges: a(ChatProfileBadgeSchema),
});
export type ChatProfileDataPart = I<typeof ChatProfileDataPartSchema>;
export const ChatMetaDataPartSchema = o(
  "mode:qaMode latencyMs:nn? ttftMs:nn? inputTokens:nni? outputTokens:nni? traceId:s1? aborted:b?",
);
export type ChatMetaDataPart = I<typeof ChatMetaDataPartSchema>;

const lwIn = obj({});
export const KbListWorkspacesToolInputSchema = lwIn;
export type KbListWorkspacesToolInput = I<typeof lwIn>;
export const KbListKbsToolInputSchema = o("workspaceId:s1?");
export type KbListKbsToolInput = I<typeof KbListKbsToolInputSchema>;
export const KbSearchToolInputSchema = KbSearchRequestSchema;
export type KbSearchToolInput = KbSearchRequest;
export const KbReadToolInputSchema = KbReadRequestSchema;
export type KbReadToolInput = KbReadRequest;
export const KbAskToolInputSchema = KbAskRequestSchema.pick({
  kbId: true,
  workspaceId: true,
  question: true,
  maxTurns: true,
  mode: true,
});
export type KbAskToolInput = I<typeof KbAskToolInputSchema>;
export const KbIngestSourceToolInputSchema = CreateDataSourceInputSchema.extend(
  { kbId: s1 },
);
export type KbIngestSourceToolInput = I<typeof KbIngestSourceToolInputSchema>;
export const KbCompileStatusToolInputSchema = o("kbId:s1 jobId:s1?");
export type KbCompileStatusToolInput = I<typeof KbCompileStatusToolInputSchema>;
export const KbBeginToolInputSchema = o("kbId:s1 language:n32?", {
  mode: ew("full incremental").optional(),
});
export type KbBeginToolInput = I<typeof KbBeginToolInputSchema>;
export const KbPlanPageEntrySchema = o(
  "path:page title:n255 type:n64? description:d1000? sourceIds:s1A?",
);
export type KbPlanPageEntry = I<typeof KbPlanPageEntrySchema>;
export const KbSubmitPlanToolInputSchema = o("sessionId:s1 removePages:s1A?", {
  pages: a(KbPlanPageEntrySchema).min(1),
});
export type KbSubmitPlanToolInput = I<typeof KbSubmitPlanToolInputSchema>;
export const KbNextPageToolInputSchema = o("sessionId:s1");
export type KbNextPageToolInput = I<typeof KbNextPageToolInputSchema>;
const icIn = o("kbId:s1 page:page sessionId:s1?");
export const KbInspectPageClaimsToolInputSchema = icIn;
export type KbInspectPageClaimsToolInput = I<typeof icIn>;
export const KbSubmitPageToolInputSchema = o(
  "sessionId:s1 page:page markdown:s commitMessage:msg?",
  { claims: a(ClaimOperationSchema).optional() },
);
export type KbSubmitPageToolInput = I<typeof KbSubmitPageToolInputSchema>;
export const KbFinishToolInputSchema = o("sessionId:s1 summary:d2000?");
export type KbFinishToolInput = I<typeof KbFinishToolInputSchema>;
export const MCP_TOOL_SCHEMAS = {
  kb_list_workspaces: KbListWorkspacesToolInputSchema,
  kb_list_kbs: KbListKbsToolInputSchema,
  kb_search: KbSearchToolInputSchema,
  kb_read: KbReadToolInputSchema,
  kb_ask: KbAskToolInputSchema,
  kb_ingest_source: KbIngestSourceToolInputSchema,
  kb_compile_status: KbCompileStatusToolInputSchema,
  kb_begin: KbBeginToolInputSchema,
  kb_submit_plan: KbSubmitPlanToolInputSchema,
  kb_next_page: KbNextPageToolInputSchema,
  kb_inspect_page_claims: KbInspectPageClaimsToolInputSchema,
  kb_submit_page: KbSubmitPageToolInputSchema,
  kb_finish: KbFinishToolInputSchema,
} as const;
export type McpToolName = keyof typeof MCP_TOOL_SCHEMAS;
