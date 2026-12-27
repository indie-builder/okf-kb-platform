import { z } from "zod";
import {
  CITATION_TRUST_STATUSES,
  type CitationTrustStatus,
  CitationTrustStatusSchema,
  KbCitationSchema,
  RETRIEVAL_LIMITS,
} from "./retrieval.js";

export {
  CITATION_TRUST_STATUSES,
  CitationTrustStatusSchema,
  type CitationTrustStatus,
};

export const KB_QA_PROFILE_MODES = ["auto", "code", "docs"] as const;
export const KbQaProfileModeSchema = z.enum(KB_QA_PROFILE_MODES);
export type KbQaProfileMode = z.infer<typeof KbQaProfileModeSchema>;

export const EFFECTIVE_QA_PROFILES = ["code", "docs", "cross-kb"] as const;
export const EffectiveQaProfileSchema = z.enum(EFFECTIVE_QA_PROFILES);
export type EffectiveQaProfile = z.infer<typeof EffectiveQaProfileSchema>;

export const KbQaConfigSchema = z.object({
  profileMode: KbQaProfileModeSchema.optional(),
  welcomeTitle: z.string().max(200).optional(),
  welcomeSubtitle: z.string().max(500).optional(),
  pinnedQuestions: z.array(z.string().min(1).max(300)).max(12).optional(),
  autoStarterQuestions: z.boolean().optional(),
  answerTemplate: z.string().max(2000).optional(),
  defaultStrictCitation: z.boolean().optional(),
  customInstructions: z.string().max(4000).optional(),
});
export type KbQaConfig = z.infer<typeof KbQaConfigSchema>;

export const KbQaProfileSourceStatsSchema = z.object({
  totalSources: z.number().int().nonnegative(),
  codeSources: z.number().int().nonnegative(),
  docSources: z.number().int().nonnegative(),
  codeRatio: z.number().min(0).max(1),
  byType: z.record(z.string(), z.number().int().nonnegative()),
  dominantSource: z.string().optional(),
});
export type KbQaProfileSourceStats = z.infer<
  typeof KbQaProfileSourceStatsSchema
>;

export const KbQaProfileReadinessSchema = z.object({
  compiled: z.boolean(),
  pageCount: z.number().int().nonnegative(),
  verifiedPageCount: z.number().int().nonnegative(),
  driftIssueCount: z.number().int().nonnegative(),
  lastCompiledAt: z.string().nullable(),
});
export type KbQaProfileReadiness = z.infer<typeof KbQaProfileReadinessSchema>;

export const KbQaProfileResponseSchema = z.object({
  kbId: z.string().min(1),
  kbName: z.string().min(1),
  kbMode: z.enum(["docs", "code", "hybrid"]),
  effectiveProfile: EffectiveQaProfileSchema,
  inferredProfile: z.enum(["code", "docs"]),
  welcomeTitle: z.string().min(1),
  welcomeSubtitle: z.string().min(1),
  starterQuestions: z.array(z.string().min(1)),
  sourceStats: KbQaProfileSourceStatsSchema,
  readiness: KbQaProfileReadinessSchema,
  qaConfig: KbQaConfigSchema,
});
export type KbQaProfileResponse = z.infer<typeof KbQaProfileResponseSchema>;

export const CHAT_MESSAGE_ROLES = ["user", "assistant", "system"] as const;
export const ChatMessageRoleSchema = z.enum(CHAT_MESSAGE_ROLES);
export type ChatMessageRole = z.infer<typeof ChatMessageRoleSchema>;

export const CHAT_FEEDBACK_RATINGS = ["up", "down"] as const;
export const ChatFeedbackRatingSchema = z.enum(CHAT_FEEDBACK_RATINGS);
export type ChatFeedbackRating = z.infer<typeof ChatFeedbackRatingSchema>;

export const CHAT_FEEDBACK_TAGS = [
  "citation_inaccurate",
  "content_stale",
  "incomplete",
  "ungrounded",
  "unclear",
  "other",
] as const;
export const ChatFeedbackTagSchema = z.enum(CHAT_FEEDBACK_TAGS);
export type ChatFeedbackTag = z.infer<typeof ChatFeedbackTagSchema>;

export const CHAT_GOVERNANCE_STATUSES = [
  "open",
  "triaged",
  "resolved",
] as const;
export const ChatGovernanceStatusSchema = z.enum(CHAT_GOVERNANCE_STATUSES);
export type ChatGovernanceStatus = z.infer<typeof ChatGovernanceStatusSchema>;

export const ChatSessionSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  actorKeyId: z.string().nullable().optional(),
  actorUserId: z.string().nullable().optional(),
  title: z.string().min(1),
  kbIds: z.array(z.string().min(1)),
  activeProfile: EffectiveQaProfileSchema,
  pinned: z.boolean(),
  shareToken: z.string().nullable().optional(),
  shareExpiresAt: z.string().nullable().optional(),
  messageCount: z.number().int().nonnegative(),
  lastMessageAt: z.string().nullable().optional(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type ChatSession = z.infer<typeof ChatSessionSchema>;

export const ChatFeedbackSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  sessionId: z.string().min(1),
  messageId: z.string().min(1),
  actorKeyId: z.string().nullable().optional(),
  actorUserId: z.string().nullable().optional(),
  rating: ChatFeedbackRatingSchema,
  tags: z.array(ChatFeedbackTagSchema),
  comment: z.string().nullable().optional(),
  targetKbId: z.string().nullable().optional(),
  targetPage: z.string().nullable().optional(),
  governanceStatus: ChatGovernanceStatusSchema,
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1).optional(),
});
export type ChatFeedback = z.infer<typeof ChatFeedbackSchema>;

export const ChatMessageSchema = z.object({
  id: z.string().min(1),
  sessionId: z.string().min(1),
  parentMessageId: z.string().nullable().optional(),
  role: ChatMessageRoleSchema,
  parts: z.array(z.record(z.string(), z.unknown())),
  plainText: z.string(),
  mode: z
    .enum(["claude-agent-sdk", "extractive-fallback"])
    .nullable()
    .optional(),
  profileUsed: EffectiveQaProfileSchema.nullable().optional(),
  citations: z.array(KbCitationSchema),
  inputTokens: z.number().int().nonnegative().nullable().optional(),
  outputTokens: z.number().int().nonnegative().nullable().optional(),
  latencyMs: z.number().nonnegative().nullable().optional(),
  ttftMs: z.number().nonnegative().nullable().optional(),
  aborted: z.boolean(),
  traceId: z.string().nullable().optional(),
  createdAt: z.string().min(1),
  feedback: ChatFeedbackSchema.nullable().optional(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const CreateChatSessionInputSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  kbIds: z.array(z.string().min(1)).max(50).optional(),
  activeProfile: EffectiveQaProfileSchema.optional(),
});
export type CreateChatSessionInput = z.infer<
  typeof CreateChatSessionInputSchema
>;

export const UpdateChatSessionInputSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  pinned: z.boolean().optional(),
  kbIds: z.array(z.string().min(1)).max(50).optional(),
  activeProfile: EffectiveQaProfileSchema.optional(),
});
export type UpdateChatSessionInput = z.infer<
  typeof UpdateChatSessionInputSchema
>;

export const ImportChatMessageInputSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  parentMessageId: z.string().min(1).max(120).nullable().optional(),
  role: ChatMessageRoleSchema,
  parts: z.array(z.record(z.string(), z.unknown())).optional(),
  plainText: z.string().optional(),
  content: z.string().optional(),
  mode: z
    .enum(["claude-agent-sdk", "extractive-fallback"])
    .nullable()
    .optional(),
  profileUsed: EffectiveQaProfileSchema.nullable().optional(),
  citations: z.array(KbCitationSchema).optional(),
  aborted: z.boolean().optional(),
  createdAt: z.string().min(1).optional(),
});
export type ImportChatMessageInput = z.infer<
  typeof ImportChatMessageInputSchema
>;

export const ImportChatSessionEntrySchema = z.object({
  id: z.string().min(1).max(120).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  kbIds: z.array(z.string().min(1)).max(50).optional(),
  activeProfile: EffectiveQaProfileSchema.optional(),
  pinned: z.boolean().optional(),
  createdAt: z.string().min(1).optional(),
  updatedAt: z.string().min(1).optional(),
  messages: z.array(ImportChatMessageInputSchema).max(500),
});
export type ImportChatSessionEntry = z.infer<
  typeof ImportChatSessionEntrySchema
>;

export const ImportChatSessionsInputSchema = z.object({
  sessions: z.array(ImportChatSessionEntrySchema).min(1).max(200),
});
export type ImportChatSessionsInput = z.infer<
  typeof ImportChatSessionsInputSchema
>;

export const ImportChatSessionsResponseSchema = z.object({
  importedCount: z.number().int().nonnegative(),
  skippedCount: z.number().int().nonnegative(),
  sessions: z.array(ChatSessionSchema),
});
export type ImportChatSessionsResponse = z.infer<
  typeof ImportChatSessionsResponseSchema
>;

export const ShareChatSessionInputSchema = z.object({
  expiresInHours: z
    .number()
    .int()
    .min(1)
    .max(24 * 365)
    .optional(),
  expiresAt: z.string().min(1).optional(),
});
export type ShareChatSessionInput = z.infer<typeof ShareChatSessionInputSchema>;

export const ShareChatSessionResponseSchema = z.object({
  sessionId: z.string().min(1),
  shareToken: z.string().min(1),
  shareExpiresAt: z.string().nullable(),
});
export type ShareChatSessionResponse = z.infer<
  typeof ShareChatSessionResponseSchema
>;

export const SharedChatSessionSchema = ChatSessionSchema.omit({
  actorKeyId: true,
  actorUserId: true,
});
export type SharedChatSession = z.infer<typeof SharedChatSessionSchema>;

export const SharedChatSessionResponseSchema = z.object({
  session: SharedChatSessionSchema,
  messages: z.array(ChatMessageSchema),
});
export type SharedChatSessionResponse = z.infer<
  typeof SharedChatSessionResponseSchema
>;

export const SubmitChatFeedbackInputSchema = z.object({
  rating: ChatFeedbackRatingSchema,
  tags: z.array(ChatFeedbackTagSchema).max(6).optional(),
  comment: z.string().max(2000).nullable().optional(),
  targetKbId: z.string().min(1).nullable().optional(),
  targetPage: z.string().min(1).max(1000).nullable().optional(),
});
export type SubmitChatFeedbackInput = z.infer<
  typeof SubmitChatFeedbackInputSchema
>;

export const UpdateChatFeedbackGovernanceInputSchema = z.object({
  governanceStatus: ChatGovernanceStatusSchema,
  comment: z.string().max(2000).nullable().optional(),
});
export type UpdateChatFeedbackGovernanceInput = z.infer<
  typeof UpdateChatFeedbackGovernanceInputSchema
>;

export const ChatRequestOptionsSchema = z.object({
  sessionId: z.string().min(1).optional(),
  parentMessageId: z.string().min(1).nullable().optional(),
  strictCitation: z.boolean().optional(),
  verifiedOnly: z.boolean().optional(),
  includeMermaid: z.boolean().optional(),
  pathHints: z
    .array(z.string().min(1).max(RETRIEVAL_LIMITS.sourcePathCharacters))
    .max(RETRIEVAL_LIMITS.sourcePathHints)
    .optional(),
  compareMode: z.boolean().optional(),
});
export type ChatRequestOptions = z.infer<typeof ChatRequestOptionsSchema>;

export const ChatToolHitSummarySchema = z.object({
  kbId: z.string().min(1),
  kbName: z.string().min(1).optional(),
  page: z.string().min(1),
  section: z.string().min(1).optional(),
  title: z.string(),
  score: z.number(),
});
export type ChatToolHitSummary = z.infer<typeof ChatToolHitSummarySchema>;

export const ChatToolOutputSchema = z.object({
  summary: z.string(),
  count: z.number().int().nonnegative().optional(),
  durationMs: z.number().nonnegative().optional(),
  topHits: z.array(ChatToolHitSummarySchema).optional(),
});
export type ChatToolOutput = z.infer<typeof ChatToolOutputSchema>;

export const ChatSessionDataPartSchema = z.object({
  sessionId: z.string().min(1),
  title: z.string().min(1),
  userMessageId: z.string().min(1),
  assistantMessageId: z.string().min(1),
  parentMessageId: z.string().nullable(),
});
export type ChatSessionDataPart = z.infer<typeof ChatSessionDataPartSchema>;

export const ChatProfileBadgeSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  mode: z.enum(["docs", "code", "hybrid"]),
  dominantSource: z.string().optional(),
});
export type ChatProfileBadge = z.infer<typeof ChatProfileBadgeSchema>;

export const ChatProfileDataPartSchema = z.object({
  profile: EffectiveQaProfileSchema,
  kbBadges: z.array(ChatProfileBadgeSchema),
});
export type ChatProfileDataPart = z.infer<typeof ChatProfileDataPartSchema>;

export const ChatMetaDataPartSchema = z.object({
  mode: z.enum(["claude-agent-sdk", "extractive-fallback"]),
  latencyMs: z.number().nonnegative().optional(),
  ttftMs: z.number().nonnegative().optional(),
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  traceId: z.string().min(1).optional(),
  aborted: z.boolean().optional(),
});
export type ChatMetaDataPart = z.infer<typeof ChatMetaDataPartSchema>;
