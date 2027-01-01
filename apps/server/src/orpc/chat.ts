import {
  ChatFeedbackRatingSchema,
  ChatGovernanceStatusSchema,
} from "@okf-kb/shared";
import { actorOf, chatOs, paginationOf } from "./context.js";

export const chatRouter = chatOs.router({
  listSessions: chatOs.listSessions.handler(({ context, input }) =>
    context.chatService.listSessions(
      actorOf(context),
      input.params.wsId,
      paginationOf(context, { pageSize: 30, sortBy: "lastMessageAt" }),
      input.query?.kbId?.trim() || undefined,
    ),
  ),

  createSession: chatOs.createSession.handler(async ({ context, input }) => ({
    session: await context.chatService.createSession(
      actorOf(context),
      input.params.wsId,
      input.body ?? {},
    ),
  })),

  importSessions: chatOs.importSessions.handler(({ context, input }) =>
    context.chatService.importSessions(
      actorOf(context),
      input.params.wsId,
      input.body,
    ),
  ),

  getSession: chatOs.getSession.handler(({ context, input }) =>
    context.chatService.getSessionDetail(
      actorOf(context),
      input.params.sessionId,
    ),
  ),

  updateSession: chatOs.updateSession.handler(async ({ context, input }) => ({
    session: await context.chatService.updateSession(
      actorOf(context),
      input.params.sessionId,
      input.body,
    ),
  })),

  deleteSession: chatOs.deleteSession.handler(async ({ context, input }) => {
    await context.chatService.deleteSession(
      actorOf(context),
      input.params.sessionId,
    );
    return { deleted: true };
  }),

  shareSession: chatOs.shareSession.handler(({ context, input }) =>
    context.chatService.shareSession(
      actorOf(context),
      input.params.sessionId,
      input.body ?? {},
    ),
  ),

  revokeSessionShare: chatOs.revokeSessionShare.handler(
    async ({ context, input }) => {
      await context.chatService.revokeSessionShare(
        actorOf(context),
        input.params.sessionId,
      );
      return { revoked: true };
    },
  ),

  getSharedSession: chatOs.getSharedSession.handler(({ context, input }) =>
    context.chatService.getSharedSession(
      actorOf(context),
      input.params.shareToken,
    ),
  ),

  submitMessageFeedback: chatOs.submitMessageFeedback.handler(
    async ({ context, input }) => ({
      feedback: await context.chatService.submitMessageFeedback(
        actorOf(context),
        input.params.messageId,
        input.body,
      ),
    }),
  ),

  listKbFeedback: chatOs.listKbFeedback.handler(({ context, input }) => {
    const st = input.query?.status?.trim();
    const rt = input.query?.rating?.trim();
    return context.chatService.listKbFeedback(
      actorOf(context),
      input.params.kbId,
      paginationOf(context, { sortBy: "createdAt" }),
      {
        status:
          st === "pending"
            ? "pending"
            : st
              ? ChatGovernanceStatusSchema.parse(st)
              : undefined,
        feedbackId: input.query?.feedbackId?.trim() || undefined,
        rating: rt ? ChatFeedbackRatingSchema.parse(rt) : undefined,
      },
    );
  }),

  updateKbFeedbackGovernance: chatOs.updateKbFeedbackGovernance.handler(
    async ({ context, input }) => ({
      feedback: await context.chatService.updateKbFeedbackGovernance(
        actorOf(context),
        input.params.kbId,
        input.params.feedbackId,
        input.body,
      ),
    }),
  ),
});
