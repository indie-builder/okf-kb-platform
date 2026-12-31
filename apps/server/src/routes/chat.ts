import * as S from "@okf-kb/shared";
import type { ChatService } from "../services/chat-service.js";
import { bind, createRouter, pq } from "./helpers.js";

export function createChatRoutes(s: ChatService) {
  const r = createRouter();
  const {
    g: wg,
    pj: wpj,
    oj: woj,
  } = bind(r, "/workspaces/:wsId/chat/sessions");
  const se = bind(r, "/chat/sessions/:sessionId");
  const { g, pj, pa } = bind(r);
  wg("", (a, id, _, c) => {
    const q = pq(c, { pageSize: 30, sortBy: "lastMessageAt" });
    return s.listSessions(a, id, q, c.req.query("kbId")?.trim() || undefined);
  });
  woj("", S.CreateChatSessionInputSchema, s.createSession.bind(s), [
    201,
    "session",
  ]);
  wpj(
    "/import",
    S.ImportChatSessionsInputSchema,
    s.importSessions.bind(s),
    201,
  );
  se.g("", s.getSessionDetail.bind(s));
  se.pa("", S.UpdateChatSessionInputSchema, s.updateSession.bind(s), "session");
  se.d("", s.deleteSession.bind(s));
  se.oj("/share", S.ShareChatSessionInputSchema, s.shareSession.bind(s), 201);
  se.d("/share", async (a, id) => {
    await s.revokeSessionShare(a, id);
    return { revoked: true };
  });
  g("/chat/shared/:shareToken", s.getSharedSession.bind(s));
  pj(
    "/chat/messages/:messageId/feedback",
    S.SubmitChatFeedbackInputSchema,
    s.submitMessageFeedback.bind(s),
    [201, "feedback"],
  );
  g("/kbs/:kbId/feedback", (a, id, _, c) => {
    const [st, rt] = [
      c.req.query("status")?.trim(),
      c.req.query("rating")?.trim(),
    ];
    return s.listKbFeedback(a, id, pq(c, { sortBy: "createdAt" }), {
      status:
        st === "pending"
          ? "pending"
          : st
            ? S.ChatGovernanceStatusSchema.parse(st)
            : undefined,
      feedbackId: c.req.query("feedbackId")?.trim() || undefined,
      rating: rt ? S.ChatFeedbackRatingSchema.parse(rt) : undefined,
    });
  });
  pa(
    "/kbs/:kbId/feedback/:feedbackId",
    S.UpdateChatFeedbackGovernanceInputSchema,
    (a, id, d, fid) => s.updateKbFeedbackGovernance(a, id, fid, d),
    "feedback",
  );
  return r;
}
