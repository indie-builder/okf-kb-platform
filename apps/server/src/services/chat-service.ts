import { randomBytes, randomUUID } from "node:crypto";
import type * as S from "@okf-kb/shared";
import type { DatabaseStore } from "../db/types.js";
import {
  buildPaginationMeta,
  type ParsedPaginationQuery,
} from "../lib/pagination.js";
import type { AuthPrincipal, AuthService } from "./auth.js";
import { extractFaqPageId, extractSourceChunkPageId } from "./kb/text-utils.js";
import { toPrincipal } from "./kb/types.js";
import { badRequest, forbidden, notFound } from "./errors.js";
import type { AuthActor, KbService } from "./kb-service.js";

type Pq = ParsedPaginationQuery;
type TurnParams = {
  existing?: S.ChatSession;
  parentMessageId?: string | null;
  workspaceId?: string;
  requestedKbIds: string[];
  accessibleKbs: readonly S.KnowledgeBase[];
  activeProfile: S.EffectiveQaProfile;
  question: string;
  traceId?: string;
};
type AssistOpt =
  "inputTokens" | "outputTokens" | "latencyMs" | "ttftMs" | "traceId";
type AssistParams = Omit<
  S.ChatMessage,
  "role" | "createdAt" | "parentMessageId" | AssistOpt
> & {
  parentMessageId: string;
} & Partial<Pick<S.ChatMessage, AssistOpt>>;

const uid = (p: string) =>
  `${p}_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const nowIso = () => new Date().toISOString();
const deriveTitle = (t: string) => {
  const s = t.replace(/\s+/gu, " ").trim();
  return !s ? "New conversation" : s.length > 80 ? `${s.slice(0, 77)}...` : s;
};
const partsText = (parts: readonly Record<string, unknown>[]) =>
  parts
    .flatMap((p) =>
      p.type === "text" && typeof p.text === "string" ? [p.text] : [],
    )
    .join("")
    .trim();
const pageOpts = (q: Pq) => ({
  limit: q.pageSize,
  offset: q.offset,
  sortBy: q.sortBy,
  sortOrder: q.sortOrder,
  q: q.q,
});
const noSes = (id: string) => notFound(`Chat session "${id}" not found.`);
const wrongWs = (what: string, id: string, ws: string) =>
  forbidden(`${what} "${id}" does not belong to workspace "${ws}".`);
const pickDef = <T extends Record<string, unknown>>(o: T) =>
  Object.fromEntries(
    Object.entries(o).filter(([, v]) => v !== undefined),
  ) as Partial<T>;

export class ChatService {
  constructor(
    private readonly d: {
      db: DatabaseStore;
      kbService: KbService;
      authService: AuthService;
    },
  ) {}
  private wsPerm = (
    a: AuthActor,
    ws: string,
    p: "kb:read" | "page:write" = "kb:read",
  ) => this.d.authService.assertWorkspacePermission(a, ws, p);
  private kbPerm = (a: AuthActor, kb: string, p: "kb:read" | "page:write") =>
    this.d.kbService.requireKbPermission(a, kb, p);
  private async reqWs(a: AuthActor, wsId: string) {
    await this.wsPerm(a, wsId);
    if (!(await this.d.db.getWorkspace(wsId)))
      throw notFound(`Workspace "${wsId}" not found.`);
  }
  private async assertAccess(
    a: AuthActor,
    s: S.ChatSession,
    perm: "kb:read" | "page:write" = "kb:read",
  ) {
    await this.wsPerm(a, s.workspaceId, perm);
    const p = toPrincipal(a);
    if (p.allowedKbIds != null) {
      if (!s.kbIds.length)
        throw forbidden(
          "A library-scoped API key cannot open a workspace-wide conversation.",
        );
      const ok = new Set(p.allowedKbIds);
      const bad = s.kbIds.find((id) => !ok.has(id));
      if (bad)
        throw forbidden(
          `API key is not authorized for knowledge base "${bad}" referenced by this chat session.`,
        );
    }
    return p;
  }
  async reqSession(
    a: AuthActor,
    id: string,
    perm: "kb:read" | "page:write" = "kb:read",
  ) {
    const session = await this.d.db.getChatSession(id);
    if (!session) throw noSes(id);
    return { session, principal: await this.assertAccess(a, session, perm) };
  }
  private mkSession(
    p: AuthPrincipal,
    f: Pick<
      S.ChatSession,
      "workspaceId" | "title" | "kbIds" | "activeProfile"
    > &
      Partial<S.ChatSession>,
  ): S.ChatSession {
    const now = nowIso();
    return {
      id: f.id ?? uid("cs"),
      actorKeyId: p.apiKeyId ?? null,
      actorUserId: p.userId ?? null,
      pinned: false,
      hasShareLink: false,
      shareToken: null,
      shareExpiresAt: null,
      messageCount: 0,
      lastMessageAt: null,
      createdAt: now,
      updatedAt: now,
      ...f,
    };
  }
  private mkMsg(
    f: Pick<
      S.ChatMessage,
      | "sessionId"
      | "parentMessageId"
      | "role"
      | "parts"
      | "plainText"
      | "profileUsed"
    > &
      Partial<S.ChatMessage>,
  ): S.ChatMessage {
    return {
      id: f.id ?? uid("cm"),
      mode: null,
      citations: [],
      inputTokens: null,
      outputTokens: null,
      latencyMs: null,
      ttftMs: null,
      aborted: false,
      traceId: null,
      createdAt: nowIso(),
      ...pickDef(f),
    } as S.ChatMessage;
  }
  private async resolveProfile(
    a: AuthActor,
    workspaceId: string,
    kbIds: string[],
    explicit?: S.EffectiveQaProfile,
  ): Promise<S.EffectiveQaProfile> {
    if (!kbIds.length) return explicit ?? "cross-kb";
    const { accessibleKbs } = await this.d.kbService.validateRetrievalScope(a, {
      workspaceId,
      kbIds,
    });
    return (
      explicit ??
      (await this.d.kbService.resolveChatScopeProfile(a, accessibleKbs)).profile
    );
  }
  async listSessions(a: AuthActor, wsId: string, q: Pq, kbId?: string) {
    await this.reqWs(a, wsId);
    if (kbId) {
      const { kb } = await this.kbPerm(a, kbId, "kb:read");
      if (kb.workspaceId !== wsId) throw wrongWs("Knowledge base", kbId, wsId);
    }
    const { allowedKbIds } = toPrincipal(a);
    const { items, total } = await this.d.db.listChatSessions(wsId, {
      ...pageOpts(q),
      kbId,
      allowedKbIds,
    });
    return {
      sessions: items,
      pagination: buildPaginationMeta(total, q.offset, q.pageSize),
    };
  }
  async createSession(
    a: AuthActor,
    wsId: string,
    inp: S.CreateChatSessionInput,
  ) {
    await this.reqWs(a, wsId);
    const principal = toPrincipal(a);
    const kbIds = [
      ...new Set(
        inp.kbIds?.length ? inp.kbIds : (principal.allowedKbIds ?? []),
      ),
    ];
    const activeProfile = await this.resolveProfile(
      a,
      wsId,
      kbIds,
      inp.activeProfile,
    );
    const title = inp.title?.trim() || "New conversation";
    return this.d.db.createChatSession(
      this.mkSession(principal, {
        workspaceId: wsId,
        title,
        kbIds,
        activeProfile,
      }),
    );
  }
  async importSessions(
    a: AuthActor,
    wsId: string,
    inp: S.ImportChatSessionsInput,
  ): Promise<S.ImportChatSessionsResponse> {
    await this.reqWs(a, wsId);
    const kbMap = new Map(
      (await this.d.kbService.listKnowledgeBases(a, wsId)).map((k) => [
        k.id,
        k,
      ]),
    );
    const p = toPrincipal(a);
    const now = nowIso();
    const entries = await Promise.all(
      inp.sessions.map(async (raw) => {
        const sessionId = raw.id?.trim() || uid("cs");
        const kbIds = [
          ...new Set(
            (raw.kbIds?.length ? raw.kbIds : (p.allowedKbIds ?? [])).filter(
              (id) => kbMap.has(id),
            ),
          ),
        ];
        let activeProfile: S.EffectiveQaProfile =
          raw.activeProfile ?? "cross-kb";
        if (!raw.activeProfile && kbIds.length === 1 && kbMap.has(kbIds[0]!)) {
          activeProfile = (await this.d.kbService.getKbQaProfile(a, kbIds[0]!))
            .effectiveProfile;
        }
        const createdAt = raw.createdAt ?? now;
        const updatedAt = raw.updatedAt ?? createdAt;
        let prevId: string | null = null;
        const messages = raw.messages.map((m) => {
          const id = m.id?.trim() || uid("cm");
          const plainText =
            m.plainText ?? m.content ?? (m.parts ? partsText(m.parts) : "");
          const parts = m.parts?.length
            ? m.parts
            : plainText
              ? [{ type: "text", text: plainText }]
              : [];
          const parentMessageId =
            m.parentMessageId !== undefined ? m.parentMessageId : prevId;
          prevId = id;
          return this.mkMsg({
            id,
            sessionId,
            parentMessageId,
            role: m.role,
            parts,
            plainText,
            mode: m.mode ?? null,
            profileUsed: m.profileUsed ?? activeProfile,
            citations: m.citations ?? [],
            aborted: m.aborted ?? false,
            createdAt: m.createdAt ?? createdAt,
          });
        });
        const firstUser =
          messages.find((m) => m.role === "user")?.plainText ?? "";
        const lastMessageAt = messages.length
          ? (messages.at(-1)?.createdAt ?? updatedAt)
          : null;
        const session = this.mkSession(p, {
          id: sessionId,
          workspaceId: wsId,
          title: raw.title?.trim() || deriveTitle(firstUser),
          kbIds,
          activeProfile,
          pinned: raw.pinned ?? false,
          messageCount: messages.length,
          lastMessageAt,
          createdAt,
          updatedAt,
        });
        return { session, messages };
      }),
    );
    const { imported, skippedCount } =
      await this.d.db.importChatSessions(entries);
    return { importedCount: imported.length, skippedCount, sessions: imported };
  }
  async getSessionDetail(a: AuthActor, id: string) {
    const { session, principal: p } = await this.reqSession(a, id);
    const [msgs, fbs] = await Promise.all([
      this.d.db.listChatMessages(id),
      this.d.db.listChatFeedbackBySession(id),
    ]);
    const fbMap = new Map<string, S.ChatFeedback>();
    for (const fb of fbs) {
      const own =
        (p.userId && fb.actorUserId === p.userId) ||
        (p.apiKeyId && fb.actorKeyId === p.apiKeyId);
      if (!fbMap.has(fb.messageId) || own) fbMap.set(fb.messageId, fb);
    }
    return {
      session,
      messages: msgs.map((m) => ({ ...m, feedback: fbMap.get(m.id) ?? null })),
    };
  }
  async updateSession(a: AuthActor, id: string, inp: S.UpdateChatSessionInput) {
    const { session } = await this.reqSession(a, id);
    const kbIds =
      inp.kbIds !== undefined
        ? [
            ...new Set(
              inp.kbIds.length
                ? inp.kbIds
                : (toPrincipal(a).allowedKbIds ?? []),
            ),
          ]
        : undefined;
    const activeProfile =
      kbIds !== undefined
        ? await this.resolveProfile(
            a,
            session.workspaceId,
            kbIds,
            inp.activeProfile,
          )
        : inp.activeProfile;
    const patch = {
      ...pickDef({
        title: inp.title?.trim(),
        pinned: inp.pinned,
        kbIds,
        activeProfile,
      }),
      updatedAt: nowIso(),
    };
    const updated = await this.d.db.updateChatSession(id, patch);
    if (!updated) throw noSes(id);
    return updated;
  }
  async deleteSession(a: AuthActor, id: string) {
    await this.reqSession(a, id);
    if (!(await this.d.db.deleteChatSession(id))) throw noSes(id);
  }
  async shareSession(
    a: AuthActor,
    sessionId: string,
    inp: S.ShareChatSessionInput,
  ): Promise<S.ShareChatSessionResponse> {
    await this.reqSession(a, sessionId, "page:write");
    let shareExpiresAt: string | null = null;
    if (inp.expiresAt) {
      const ts = Date.parse(inp.expiresAt);
      if (Number.isNaN(ts) || ts <= Date.now())
        throw badRequest("expiresAt must be a valid future ISO-8601 date.");
      shareExpiresAt = new Date(ts).toISOString();
    } else if (inp.expiresInHours !== undefined) {
      shareExpiresAt = new Date(
        Date.now() + inp.expiresInHours * 3_600_000,
      ).toISOString();
    }
    const shareToken = `okf_shr_${randomBytes(18).toString("hex")}`;
    await this.d.db.updateChatSession(sessionId, {
      shareTokenHash: this.d.authService.hashToken(shareToken),
      shareExpiresAt,
      updatedAt: nowIso(),
    });
    return { sessionId, shareToken, shareExpiresAt };
  }
  async revokeSessionShare(a: AuthActor, id: string) {
    await this.reqSession(a, id, "page:write");
    const patch = {
      shareTokenHash: null,
      shareExpiresAt: null,
      updatedAt: nowIso(),
    };
    await this.d.db.updateChatSession(id, patch);
  }
  async getSharedSession(
    a: AuthActor,
    token: string,
  ): Promise<{ session: S.SharedChatSession; messages: S.ChatMessage[] }> {
    const s = await this.d.db.getChatSessionByShareTokenHash(
      this.d.authService.hashToken(token),
    );
    if (!s) throw notFound("Shared chat session not found.");
    if (s.shareExpiresAt && Date.parse(s.shareExpiresAt) <= Date.now())
      throw notFound("Shared chat session link has expired.");
    await this.assertAccess(a, s);
    const messages = await this.d.db.listChatMessages(s.id);
    const { actorKeyId: _k, actorUserId: _u, ...session } = s;
    return { session, messages };
  }
  async submitMessageFeedback(
    a: AuthActor,
    msgId: string,
    inp: S.SubmitChatFeedbackInput,
  ) {
    const msg = await this.d.db.getChatMessage(msgId);
    if (!msg) throw notFound(`Chat message "${msgId}" not found.`);
    const { session, principal: p } = await this.reqSession(a, msg.sessionId);
    let targetKbId: string | null = inp.targetKbId ?? null;
    if (targetKbId) {
      const { kb } = await this.kbPerm(a, targetKbId, "kb:read");
      if (kb.workspaceId !== session.workspaceId)
        throw wrongWs("Knowledge base", targetKbId, session.workspaceId);
    } else {
      targetKbId =
        msg.citations.find((c) => Boolean(c.kbId))?.kbId ??
        (session.kbIds.length === 1 ? (session.kbIds[0] ?? null) : null);
    }
    const cited = targetKbId
      ? msg.citations.find((c) => c.kbId === targetKbId)
      : msg.citations[0];
    let targetPage = inp.targetPage ?? cited?.page ?? null;
    if (targetPage) {
      const faqId = extractFaqPageId(targetPage);
      if (faqId && targetKbId)
        targetPage =
          (await this.d.db.getKbFaq(targetKbId, faqId))?.sourcePage ?? null;
      else if (extractSourceChunkPageId(targetPage)) targetPage = null;
    }
    const now = nowIso();
    return this.d.db.upsertChatFeedback({
      id: uid("cfb"),
      workspaceId: session.workspaceId,
      sessionId: session.id,
      messageId: msg.id,
      actorKeyId: p.apiKeyId ?? null,
      actorUserId: p.userId ?? null,
      rating: inp.rating,
      tags: [...new Set(inp.tags ?? [])],
      comment: inp.comment?.trim() || null,
      targetKbId,
      targetPage,
      governanceStatus: "open",
      createdAt: now,
      updatedAt: now,
    });
  }
  async listKbFeedback(
    a: AuthActor,
    kbId: string,
    q: Pq,
    filters: {
      status?: S.ChatGovernanceStatus | "pending";
      feedbackId?: string;
      rating?: S.ChatFeedbackRating;
    },
  ) {
    await this.kbPerm(a, kbId, "page:write");
    const { items, total } = await this.d.db.listKbChatFeedback(kbId, {
      ...pageOpts(q),
      ...filters,
    });
    return {
      feedback: items,
      pagination: buildPaginationMeta(total, q.offset, q.pageSize),
    };
  }
  async updateKbFeedbackGovernance(
    a: AuthActor,
    kbId: string,
    id: string,
    inp: S.UpdateChatFeedbackGovernanceInput,
  ) {
    await this.kbPerm(a, kbId, "page:write");
    const patch = {
      governanceStatus: inp.governanceStatus,
      ...pickDef({ comment: inp.comment }),
      updatedAt: nowIso(),
    };
    const updated = await this.d.db.updateChatFeedbackGovernance(
      kbId,
      id,
      patch,
    );
    if (!updated)
      throw notFound(
        `Chat feedback "${id}" not found for knowledge base "${kbId}".`,
      );
    return updated;
  }
  async prepareChatTurn(a: AuthActor, params: TurnParams) {
    const p = toPrincipal(a);
    const now = nowIso();
    const {
      existing: ex,
      parentMessageId: reqParent,
      workspaceId: reqWs,
      requestedKbIds: kbIds,
      activeProfile,
      question,
      traceId,
    } = params;
    let session: S.ChatSession;
    if (ex) {
      if (reqWs && ex.workspaceId !== reqWs)
        throw wrongWs("Chat session", ex.id, reqWs);
      const scopeChg =
        kbIds.length > 0 &&
        (ex.kbIds.length !== kbIds.length ||
          ex.kbIds.some((id, i) => id !== kbIds[i]));
      const titleChg =
        ex.messageCount === 0 &&
        (ex.title === "New conversation" || !ex.title.trim());
      if (scopeChg || titleChg || ex.activeProfile !== activeProfile) {
        const patch = {
          ...(titleChg ? { title: deriveTitle(question) } : {}),
          ...(scopeChg ? { kbIds } : {}),
          activeProfile,
          updatedAt: now,
        };
        session = (await this.d.db.updateChatSession(ex.id, patch)) ?? ex;
      } else session = ex;
    } else {
      const wsId =
        reqWs ??
        params.accessibleKbs[0]?.workspaceId ??
        p.scopedWorkspaceId ??
        "ws-default";
      await this.wsPerm(a, wsId);
      const rec = this.mkSession(p, {
        workspaceId: wsId,
        title: deriveTitle(question),
        kbIds,
        activeProfile,
        createdAt: now,
        updatedAt: now,
      });
      session = await this.d.db.createChatSession(rec);
    }
    let parentMessageId: string | null = null;
    if (reqParent != null) {
      const par = await this.d.db.getChatMessage(reqParent);
      if (!par || par.sessionId !== session.id)
        throw badRequest(
          `Parent message "${reqParent}" does not belong to session "${session.id}".`,
        );
      parentMessageId = par.id;
    } else if (reqParent === undefined && session.messageCount > 0) {
      parentMessageId =
        (await this.d.db.listChatMessages(session.id)).at(-1)?.id ?? null;
    }
    const userMessage = this.mkMsg({
      sessionId: session.id,
      parentMessageId,
      role: "user",
      parts: [{ type: "text", text: question }],
      plainText: question,
      profileUsed: activeProfile,
      traceId: traceId ?? null,
      createdAt: now,
    });
    await this.d.db.createChatMessage(userMessage);
    const next = {
      ...session,
      messageCount: session.messageCount + 1,
      lastMessageAt: now,
      updatedAt: now,
    };
    return { session: next, userMessage, assistantMessageId: uid("cm") };
  }
  persistAssistantMessage = (p: AssistParams) =>
    this.d.db.createChatMessage(this.mkMsg({ ...p, role: "assistant" }));
}
