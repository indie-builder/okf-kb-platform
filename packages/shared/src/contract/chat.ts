import { oc } from "@orpc/contract";
import { openapi } from "@orpc/openapi";
import { z } from "zod";
import { PaginationMetaSchema } from "../common.js";
import {
  CHAT_FEEDBACK_RATINGS,
  CHAT_GOVERNANCE_STATUSES,
  ChatFeedbackSchema,
  ChatMessageSchema,
  ChatSessionSchema,
  CreateChatSessionInputSchema,
  ImportChatSessionsInputSchema,
  ImportChatSessionsResponseSchema,
  ShareChatSessionInputSchema,
  ShareChatSessionResponseSchema,
  SharedChatSessionResponseSchema,
  SubmitChatFeedbackInputSchema,
  UpdateChatFeedbackGovernanceInputSchema,
  UpdateChatSessionInputSchema,
} from "../retrieval.js";
import {
  DeletedResponseSchema,
  namedSchema,
  optionalJsonBody,
  optionalTrimmedEnumQuery,
  PaginationQuerySchema,
  v1Contract,
  v1MutationContract,
} from "./common.js";

const idParam = z.string().min(1);
const ChatSessionModelSchema = namedSchema("ChatSession", ChatSessionSchema);
const ChatMessageModelSchema = namedSchema("ChatMessage", ChatMessageSchema);
const ChatFeedbackModelSchema = namedSchema("ChatFeedback", ChatFeedbackSchema);
const PaginationMetaModelSchema = namedSchema(
  "PaginationMeta",
  PaginationMetaSchema,
);

export const ChatSessionListResponseSchema = namedSchema(
  "ChatSessionListResponse",
  z.object({
    sessions: z.array(ChatSessionModelSchema),
    pagination: PaginationMetaModelSchema,
  }),
);

export const ChatSessionResponseSchema = namedSchema(
  "ChatSessionResponse",
  z.object({
    session: ChatSessionModelSchema,
  }),
);

export const ChatSessionDetailResponseSchema = namedSchema(
  "ChatSessionDetailResponse",
  z.object({
    session: ChatSessionModelSchema,
    messages: z.array(ChatMessageModelSchema),
  }),
);

export const RevokeChatSessionShareResponseSchema = namedSchema(
  "RevokeChatSessionShareResponse",
  z.object({
    revoked: z.literal(true),
  }),
);

export const ChatFeedbackResponseSchema = namedSchema(
  "ChatFeedbackResponse",
  z.object({
    feedback: ChatFeedbackModelSchema,
  }),
);

export const KbFeedbackListResponseSchema = namedSchema(
  "KbFeedbackListResponse",
  z.object({
    feedback: z.array(ChatFeedbackModelSchema),
    pagination: PaginationMetaModelSchema,
  }),
);

export const KbFeedbackStatusQuerySchema = optionalTrimmedEnumQuery([
  "pending",
  ...CHAT_GOVERNANCE_STATUSES,
] as const);

const TAGS = ["Retrieval & Q&A"];

export const chatContract = oc.router({
  listSessions: v1Contract
    .meta(
      openapi({
        method: "GET",
        path: "/workspaces/{wsId}/chat/sessions",
        operationId: "chat.listSessions",
        tags: TAGS,
        summary:
          "List persisted chat sessions in a workspace (pinned first, searchable by title and message text)",
      }),
    )
    .input(
      z.object({
        params: z.object({ wsId: idParam }),
        query: PaginationQuerySchema.extend({
          kbId: z.string().optional(),
        }).optional(),
      }),
    )
    .output(ChatSessionListResponseSchema),

  createSession: v1MutationContract
    .meta(
      openapi({
        method: "POST",
        path: "/workspaces/{wsId}/chat/sessions",
        operationId: "chat.createSession",
        tags: TAGS,
        summary: "Create a new persisted chat session in a workspace",
        successStatus: 201,
        requestBodyHint: "json",
      }),
    )
    .input(
      z.object({
        params: z.object({ wsId: idParam }),
        body: optionalJsonBody(CreateChatSessionInputSchema),
      }),
    )
    .output(ChatSessionResponseSchema),

  importSessions: v1MutationContract
    .meta(
      openapi({
        method: "POST",
        path: "/workspaces/{wsId}/chat/sessions/import",
        operationId: "chat.importSessions",
        tags: TAGS,
        summary:
          "Bulk import legacy localStorage chat sessions into server storage",
        successStatus: 201,
      }),
    )
    .input(
      z.object({
        params: z.object({ wsId: idParam }),
        body: ImportChatSessionsInputSchema,
      }),
    )
    .output(
      namedSchema(
        "ImportChatSessionsResponse",
        ImportChatSessionsResponseSchema,
      ),
    ),

  getSession: v1Contract
    .meta(
      openapi({
        method: "GET",
        path: "/chat/sessions/{sessionId}",
        operationId: "chat.getSession",
        tags: TAGS,
        summary: "Get a chat session and its full message tree with feedback",
      }),
    )
    .input(
      z.object({
        params: z.object({ sessionId: idParam }),
      }),
    )
    .output(ChatSessionDetailResponseSchema),

  updateSession: v1MutationContract
    .meta(
      openapi({
        method: "PATCH",
        path: "/chat/sessions/{sessionId}",
        operationId: "chat.updateSession",
        tags: TAGS,
        summary: "Update chat session title, pinned state, or KB scope",
      }),
    )
    .input(
      z.object({
        params: z.object({ sessionId: idParam }),
        body: UpdateChatSessionInputSchema,
      }),
    )
    .output(ChatSessionResponseSchema),

  deleteSession: v1MutationContract
    .meta(
      openapi({
        method: "DELETE",
        path: "/chat/sessions/{sessionId}",
        operationId: "chat.deleteSession",
        tags: TAGS,
        summary:
          "Delete a chat session and cascade delete its messages and feedback",
      }),
    )
    .input(
      z.object({
        params: z.object({ sessionId: idParam }),
      }),
    )
    .output(DeletedResponseSchema),

  shareSession: v1MutationContract
    .meta(
      openapi({
        method: "POST",
        path: "/chat/sessions/{sessionId}/share",
        operationId: "chat.shareSession",
        tags: TAGS,
        summary: "Create a read-only share token for a chat session (editor+)",
        successStatus: 201,
        requestBodyHint: "json",
      }),
    )
    .input(
      z.object({
        params: z.object({ sessionId: idParam }),
        body: optionalJsonBody(ShareChatSessionInputSchema),
      }),
    )
    .output(
      namedSchema("ShareChatSessionResponse", ShareChatSessionResponseSchema),
    ),

  revokeSessionShare: v1MutationContract
    .meta(
      openapi({
        method: "DELETE",
        path: "/chat/sessions/{sessionId}/share",
        operationId: "chat.revokeSessionShare",
        tags: TAGS,
        summary: "Revoke a chat session share token (editor+)",
      }),
    )
    .input(
      z.object({
        params: z.object({ sessionId: idParam }),
      }),
    )
    .output(RevokeChatSessionShareResponseSchema),

  getSharedSession: v1Contract
    .meta(
      openapi({
        method: "GET",
        path: "/chat/shared/{shareToken}",
        operationId: "chat.getSharedSession",
        tags: TAGS,
        summary:
          "Read a shared chat session snapshot (redacts actor credentials)",
      }),
    )
    .input(
      z.object({
        params: z.object({ shareToken: idParam }),
      }),
    )
    .output(
      namedSchema("SharedChatSessionResponse", SharedChatSessionResponseSchema),
    ),

  submitMessageFeedback: v1MutationContract
    .meta(
      openapi({
        method: "POST",
        path: "/chat/messages/{messageId}/feedback",
        operationId: "chat.submitMessageFeedback",
        tags: TAGS,
        summary: "Submit or update structured feedback on a chat message",
        successStatus: 201,
      }),
    )
    .input(
      z.object({
        params: z.object({ messageId: idParam }),
        body: SubmitChatFeedbackInputSchema,
      }),
    )
    .output(ChatFeedbackResponseSchema),

  listKbFeedback: v1Contract
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/feedback",
        operationId: "chat.listKbFeedback",
        tags: TAGS,
        summary:
          "List Q&A feedback governance items targeting a knowledge base (editor+)",
      }),
    )
    .input(
      z.object({
        params: z.object({ kbId: idParam }),
        query: PaginationQuerySchema.extend({
          status: KbFeedbackStatusQuerySchema,
          feedbackId: z.string().optional(),
          rating: optionalTrimmedEnumQuery(CHAT_FEEDBACK_RATINGS),
        }).optional(),
      }),
    )
    .output(KbFeedbackListResponseSchema),

  updateKbFeedbackGovernance: v1MutationContract
    .meta(
      openapi({
        method: "PATCH",
        path: "/kbs/{kbId}/feedback/{feedbackId}",
        operationId: "chat.updateKbFeedbackGovernance",
        tags: TAGS,
        summary: "Update governance status on a KB Q&A feedback item (editor+)",
      }),
    )
    .input(
      z.object({
        params: z.object({ kbId: idParam, feedbackId: idParam }),
        body: UpdateChatFeedbackGovernanceInputSchema,
      }),
    )
    .output(ChatFeedbackResponseSchema),
});
