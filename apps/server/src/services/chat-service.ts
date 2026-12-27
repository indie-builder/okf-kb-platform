import { randomBytes, randomUUID } from "node:crypto";
import type {
  ChatFeedback,
  ChatFeedbackRating,
  ChatGovernanceStatus,
  ChatMessage,
  ChatSession,
  CreateChatSessionInput,
  EffectiveQaProfile,
  ImportChatSessionsInput,
  ImportChatSessionsResponse,
  KbCitation,
  KnowledgeBase,
  ShareChatSessionInput,
  ShareChatSessionResponse,
  SharedChatSession,
  SubmitChatFeedbackInput,
  UpdateChatFeedbackGovernanceInput,
  UpdateChatSessionInput,
} from "@okf-kb/shared";
import type { DatabaseStore } from "../db/types.js";
import {
  buildPaginationMeta,
  type PaginationMeta,
  type ParsedPaginationQuery,
} from "../lib/pagination.js";
import {
  type AuthPrincipal,
  type AuthService,
  authContextToPrincipal,
} from "./auth.js";
import { badRequest, forbidden, notFound } from "./errors.js";
import type { AuthActor, KbService } from "./kb-service.js";

function toPrincipal(actor: AuthActor): AuthPrincipal {
  if ("kind" in actor && typeof actor.kind === "string" && !("role" in actor)) {
    return actor;
  }
  return authContextToPrincipal(actor);
}

function deriveSessionTitle(text: string): string {
  const singleLine = text.replace(/\s+/gu, " ").trim();
  if (!singleLine) return "New conversation";
  return singleLine.length > 80 ? `${singleLine.slice(0, 77)}...` : singleLine;
}

function extractPlainTextFromParts(
  parts: readonly Record<string, unknown>[],
): string {
  return parts
    .flatMap((part) => {
      if (part.type === "text" && typeof part.text === "string") {
        return [part.text];
      }
      return [];
    })
    .join("")
    .trim();
}

export class ChatService {
  private readonly db: DatabaseStore;
  private readonly kbService: KbService;
  private readonly authService: AuthService;

  constructor(deps: {
    db: DatabaseStore;
    kbService: KbService;
    authService: AuthService;
  }) {
    this.db = deps.db;
    this.kbService = deps.kbService;
    this.authService = deps.authService;
  }

  private async assertSessionAccess(
    actor: AuthActor,
    session: ChatSession,
    permission: "kb:read" | "page:write" = "kb:read",
  ): Promise<AuthPrincipal> {
    await this.authService.assertWorkspacePermission(
      actor,
      session.workspaceId,
      permission,
    );
    const principal = toPrincipal(actor);
    if (principal.allowedKbIds != null && session.kbIds.length > 0) {
      const allowedSet = new Set(principal.allowedKbIds);
      const unauthorizedKb = session.kbIds.find((id) => !allowedSet.has(id));
      if (unauthorizedKb) {
        throw forbidden(
          `API key is not authorized for knowledge base "${unauthorizedKb}" referenced by this chat session.`,
        );
      }
    }
    return principal;
  }

  async listSessions(
    actor: AuthActor,
    wsId: string,
    query: ParsedPaginationQuery,
    kbId?: string,
  ): Promise<{ sessions: ChatSession[]; pagination: PaginationMeta }> {
    await this.authService.assertWorkspacePermission(actor, wsId, "kb:read");
    const workspace = await this.db.getWorkspace(wsId);
    if (!workspace) throw notFound(`Workspace "${wsId}" not found.`);

    if (kbId) {
      const { kb } = await this.kbService.requireKbPermission(
        actor,
        kbId,
        "kb:read",
      );
      if (kb.workspaceId !== wsId) {
        throw forbidden(
          `Knowledge base "${kbId}" does not belong to workspace "${wsId}".`,
        );
      }
    }

    const principal = toPrincipal(actor);
    const { items, total } = await this.db.listChatSessions(wsId, {
      limit: query.pageSize,
      offset: query.offset,
      sortBy: query.sortBy,
      sortOrder: query.sortOrder,
      q: query.q,
      kbId,
    });

    if (principal.allowedKbIds != null) {
      const allowedSet = new Set(principal.allowedKbIds);
      const filtered = items.filter(
        (session) =>
          session.kbIds.length === 0 ||
          session.kbIds.every((id) => allowedSet.has(id)),
      );
      return {
        sessions: filtered,
        pagination: buildPaginationMeta(
          filtered.length < items.length
            ? Math.max(0, total - (items.length - filtered.length))
            : total,
          query.offset,
          query.pageSize,
        ),
      };
    }

    return {
      sessions: items,
      pagination: buildPaginationMeta(total, query.offset, query.pageSize),
    };
  }

  async createSession(
    actor: AuthActor,
    wsId: string,
    input: CreateChatSessionInput,
  ): Promise<ChatSession> {
    await this.authService.assertWorkspacePermission(actor, wsId, "kb:read");
    const workspace = await this.db.getWorkspace(wsId);
    if (!workspace) throw notFound(`Workspace "${wsId}" not found.`);

    const kbIds = Array.from(new Set(input.kbIds ?? []));
    let activeProfile: EffectiveQaProfile = input.activeProfile ?? "cross-kb";

    if (kbIds.length > 0) {
      const { accessibleKbs } = await this.kbService.validateRetrievalScope(
        actor,
        { workspaceId: wsId, kbIds },
      );
      if (!input.activeProfile) {
        const scopeProfile = await this.kbService.resolveChatScopeProfile(
          actor,
          accessibleKbs,
        );
        activeProfile = scopeProfile.profile;
      }
    }

    const principal = toPrincipal(actor);
    const now = new Date().toISOString();
    const session: ChatSession = {
      id: `cs_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
      workspaceId: wsId,
      actorKeyId: principal.apiKeyId ?? null,
      actorUserId: principal.userId ?? null,
      title: input.title?.trim() || "New conversation",
      kbIds,
      activeProfile,
      pinned: false,
      shareToken: null,
      shareExpiresAt: null,
      messageCount: 0,
      lastMessageAt: null,
      createdAt: now,
      updatedAt: now,
    };

    return this.db.createChatSession(session);
  }

  async importSessions(
    actor: AuthActor,
    wsId: string,
    input: ImportChatSessionsInput,
  ): Promise<ImportChatSessionsResponse> {
    await this.authService.assertWorkspacePermission(actor, wsId, "kb:read");
    const workspace = await this.db.getWorkspace(wsId);
    if (!workspace) throw notFound(`Workspace "${wsId}" not found.`);

    const accessibleKbs = await this.kbService.listKnowledgeBases(actor, wsId);
    const accessibleKbMap = new Map(accessibleKbs.map((kb) => [kb.id, kb]));
    const principal = toPrincipal(actor);
    const now = new Date().toISOString();

    const entries = await Promise.all(
      input.sessions.map(async (rawSession) => {
        const sessionId =
          rawSession.id?.trim() ||
          `cs_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
        const validKbIds = Array.from(
          new Set(
            (rawSession.kbIds ?? []).filter((id) => accessibleKbMap.has(id)),
          ),
        );
        let activeProfile: EffectiveQaProfile =
          rawSession.activeProfile ?? "cross-kb";
        if (!rawSession.activeProfile && validKbIds.length === 1) {
          const singleKb = accessibleKbMap.get(validKbIds[0]!);
          if (singleKb) {
            const profile = await this.kbService.getKbQaProfile(
              actor,
              singleKb.id,
            );
            activeProfile = profile.effectiveProfile;
          }
        }

        const createdAt = rawSession.createdAt ?? now;
        const updatedAt = rawSession.updatedAt ?? createdAt;
        let previousMsgId: string | null = null;

        const messages: ChatMessage[] = rawSession.messages.map((rawMsg) => {
          const msgId =
            rawMsg.id?.trim() ||
            `cm_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
          const plainText =
            rawMsg.plainText ??
            rawMsg.content ??
            (rawMsg.parts ? extractPlainTextFromParts(rawMsg.parts) : "");
          const parts =
            rawMsg.parts && rawMsg.parts.length > 0
              ? rawMsg.parts
              : plainText
                ? [{ type: "text", text: plainText }]
                : [];
          const parentMessageId =
            rawMsg.parentMessageId !== undefined
              ? rawMsg.parentMessageId
              : previousMsgId;
          previousMsgId = msgId;
          return {
            id: msgId,
            sessionId,
            parentMessageId,
            role: rawMsg.role,
            parts,
            plainText,
            mode: rawMsg.mode ?? null,
            profileUsed: rawMsg.profileUsed ?? activeProfile,
            citations: rawMsg.citations ?? [],
            inputTokens: null,
            outputTokens: null,
            latencyMs: null,
            ttftMs: null,
            aborted: rawMsg.aborted ?? false,
            traceId: null,
            createdAt: rawMsg.createdAt ?? createdAt,
          };
        });

        const firstUserText =
          messages.find((msg) => msg.role === "user")?.plainText ?? "";
        const title =
          rawSession.title?.trim() || deriveSessionTitle(firstUserText);
        const lastMessageAt =
          messages.length > 0
            ? (messages[messages.length - 1]?.createdAt ?? updatedAt)
            : null;

        const session: ChatSession = {
          id: sessionId,
          workspaceId: wsId,
          actorKeyId: principal.apiKeyId ?? null,
          actorUserId: principal.userId ?? null,
          title,
          kbIds: validKbIds,
          activeProfile,
          pinned: rawSession.pinned ?? false,
          shareToken: null,
          shareExpiresAt: null,
          messageCount: messages.length,
          lastMessageAt,
          createdAt,
          updatedAt,
        };

        return { session, messages };
      }),
    );

    const { imported, skippedCount } =
      await this.db.importChatSessions(entries);
    return {
      importedCount: imported.length,
      skippedCount,
      sessions: imported,
    };
  }

  async getSessionDetail(
    actor: AuthActor,
    sessionId: string,
  ): Promise<{ session: ChatSession; messages: ChatMessage[] }> {
    const session = await this.db.getChatSession(sessionId);
    if (!session) throw notFound(`Chat session "${sessionId}" not found.`);
    const principal = await this.assertSessionAccess(actor, session, "kb:read");

    const [messages, feedbacks] = await Promise.all([
      this.db.listChatMessages(sessionId),
      this.db.listChatFeedbackBySession(sessionId),
    ]);

    const feedbackByMessageId = new Map<string, ChatFeedback>();
    for (const fb of feedbacks) {
      const existing = feedbackByMessageId.get(fb.messageId);
      const isActorMatch =
        (principal.userId && fb.actorUserId === principal.userId) ||
        (principal.apiKeyId && fb.actorKeyId === principal.apiKeyId);
      if (!existing || isActorMatch) {
        feedbackByMessageId.set(fb.messageId, fb);
      }
    }

    return {
      session,
      messages: messages.map((msg) => ({
        ...msg,
        feedback: feedbackByMessageId.get(msg.id) ?? null,
      })),
    };
  }

  async updateSession(
    actor: AuthActor,
    sessionId: string,
    input: UpdateChatSessionInput,
  ): Promise<ChatSession> {
    const session = await this.db.getChatSession(sessionId);
    if (!session) throw notFound(`Chat session "${sessionId}" not found.`);
    await this.assertSessionAccess(actor, session, "kb:read");

    let nextKbIds: string[] | undefined;
    let nextProfile: EffectiveQaProfile | undefined = input.activeProfile;
    if (input.kbIds !== undefined) {
      nextKbIds = Array.from(new Set(input.kbIds));
      if (nextKbIds.length > 0) {
        const { accessibleKbs } = await this.kbService.validateRetrievalScope(
          actor,
          { workspaceId: session.workspaceId, kbIds: nextKbIds },
        );
        if (nextProfile === undefined) {
          const scopeProfile = await this.kbService.resolveChatScopeProfile(
            actor,
            accessibleKbs,
          );
          nextProfile = scopeProfile.profile;
        }
      } else if (nextProfile === undefined) {
        nextProfile = "cross-kb";
      }
    }

    const updated = await this.db.updateChatSession(sessionId, {
      ...(input.title !== undefined ? { title: input.title.trim() } : {}),
      ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
      ...(nextKbIds !== undefined ? { kbIds: nextKbIds } : {}),
      ...(nextProfile !== undefined ? { activeProfile: nextProfile } : {}),
      updatedAt: new Date().toISOString(),
    });
    if (!updated) throw notFound(`Chat session "${sessionId}" not found.`);
    return updated;
  }

  async deleteSession(actor: AuthActor, sessionId: string): Promise<void> {
    const session = await this.db.getChatSession(sessionId);
    if (!session) throw notFound(`Chat session "${sessionId}" not found.`);
    await this.assertSessionAccess(actor, session, "kb:read");
    const deleted = await this.db.deleteChatSession(sessionId);
    if (!deleted) throw notFound(`Chat session "${sessionId}" not found.`);
  }

  async shareSession(
    actor: AuthActor,
    sessionId: string,
    input: ShareChatSessionInput,
  ): Promise<ShareChatSessionResponse> {
    const session = await this.db.getChatSession(sessionId);
    if (!session) throw notFound(`Chat session "${sessionId}" not found.`);
    await this.assertSessionAccess(actor, session, "page:write");

    let shareExpiresAt: string | null = null;
    if (input.expiresAt) {
      const parsedTs = Date.parse(input.expiresAt);
      if (Number.isNaN(parsedTs) || parsedTs <= Date.now()) {
        throw badRequest("expiresAt must be a valid future ISO-8601 date.");
      }
      shareExpiresAt = new Date(parsedTs).toISOString();
    } else if (input.expiresInHours !== undefined) {
      shareExpiresAt = new Date(
        Date.now() + input.expiresInHours * 60 * 60 * 1000,
      ).toISOString();
    }

    const shareToken = `okf_shr_${randomBytes(18).toString("hex")}`;
    await this.db.updateChatSession(sessionId, {
      shareToken,
      shareExpiresAt,
      updatedAt: new Date().toISOString(),
    });

    return {
      sessionId,
      shareToken,
      shareExpiresAt,
    };
  }

  async revokeSessionShare(actor: AuthActor, sessionId: string): Promise<void> {
    const session = await this.db.getChatSession(sessionId);
    if (!session) throw notFound(`Chat session "${sessionId}" not found.`);
    await this.assertSessionAccess(actor, session, "page:write");
    await this.db.updateChatSession(sessionId, {
      shareToken: null,
      shareExpiresAt: null,
      updatedAt: new Date().toISOString(),
    });
  }

  async getSharedSession(
    actor: AuthActor,
    shareToken: string,
  ): Promise<{ session: SharedChatSession; messages: ChatMessage[] }> {
    const session = await this.db.getChatSessionByShareToken(shareToken);
    if (!session) {
      throw notFound("Shared chat session not found.");
    }
    if (
      session.shareExpiresAt &&
      Date.parse(session.shareExpiresAt) <= Date.now()
    ) {
      throw notFound("Shared chat session link has expired.");
    }
    await this.assertSessionAccess(actor, session, "kb:read");

    const messages = await this.db.listChatMessages(session.id);
    const {
      actorKeyId: _omitKey,
      actorUserId: _omitUser,
      ...sanitizedSession
    } = session;

    return {
      session: sanitizedSession,
      messages,
    };
  }

  async submitMessageFeedback(
    actor: AuthActor,
    messageId: string,
    input: SubmitChatFeedbackInput,
  ): Promise<ChatFeedback> {
    const message = await this.db.getChatMessage(messageId);
    if (!message) throw notFound(`Chat message "${messageId}" not found.`);
    const session = await this.db.getChatSession(message.sessionId);
    if (!session) {
      throw notFound(`Chat session "${message.sessionId}" not found.`);
    }
    const principal = await this.assertSessionAccess(actor, session, "kb:read");

    let targetKbId: string | null = input.targetKbId ?? null;
    if (targetKbId) {
      const { kb } = await this.kbService.requireKbPermission(
        actor,
        targetKbId,
        "kb:read",
      );
      if (kb.workspaceId !== session.workspaceId) {
        throw forbidden(
          `Knowledge base "${targetKbId}" does not belong to workspace "${session.workspaceId}".`,
        );
      }
    } else {
      targetKbId =
        message.citations.find((citation) => Boolean(citation.kbId))?.kbId ??
        (session.kbIds.length === 1 ? (session.kbIds[0] ?? null) : null);
    }

    const targetPage =
      input.targetPage ??
      (targetKbId
        ? message.citations.find((citation) => citation.kbId === targetKbId)
            ?.page
        : message.citations[0]?.page) ??
      null;

    const now = new Date().toISOString();
    const feedback: ChatFeedback = {
      id: `cfb_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
      workspaceId: session.workspaceId,
      sessionId: session.id,
      messageId: message.id,
      actorKeyId: principal.apiKeyId ?? null,
      actorUserId: principal.userId ?? null,
      rating: input.rating,
      tags: Array.from(new Set(input.tags ?? [])),
      comment: input.comment?.trim() || null,
      targetKbId,
      targetPage,
      governanceStatus: "open",
      createdAt: now,
      updatedAt: now,
    };

    return this.db.upsertChatFeedback(feedback);
  }

  async listKbFeedback(
    actor: AuthActor,
    kbId: string,
    query: ParsedPaginationQuery,
    filters: { status?: ChatGovernanceStatus; rating?: ChatFeedbackRating },
  ): Promise<{ feedback: ChatFeedback[]; pagination: PaginationMeta }> {
    await this.kbService.requireKbPermission(actor, kbId, "page:write");
    const { items, total } = await this.db.listKbChatFeedback(kbId, {
      limit: query.pageSize,
      offset: query.offset,
      sortBy: query.sortBy,
      sortOrder: query.sortOrder,
      q: query.q,
      status: filters.status,
      rating: filters.rating,
    });
    return {
      feedback: items,
      pagination: buildPaginationMeta(total, query.offset, query.pageSize),
    };
  }

  async updateKbFeedbackGovernance(
    actor: AuthActor,
    kbId: string,
    feedbackId: string,
    input: UpdateChatFeedbackGovernanceInput,
  ): Promise<ChatFeedback> {
    await this.kbService.requireKbPermission(actor, kbId, "page:write");
    const updated = await this.db.updateChatFeedbackGovernance(
      kbId,
      feedbackId,
      {
        governanceStatus: input.governanceStatus,
        ...(input.comment !== undefined ? { comment: input.comment } : {}),
        updatedAt: new Date().toISOString(),
      },
    );
    if (!updated) {
      throw notFound(
        `Chat feedback "${feedbackId}" not found for knowledge base "${kbId}".`,
      );
    }
    return updated;
  }

  async prepareChatTurn(
    actor: AuthActor,
    params: {
      sessionId?: string;
      parentMessageId?: string | null;
      workspaceId?: string;
      requestedKbIds: string[];
      accessibleKbs: readonly KnowledgeBase[];
      activeProfile: EffectiveQaProfile;
      question: string;
      traceId?: string;
    },
  ): Promise<{
    session: ChatSession;
    userMessage: ChatMessage;
    assistantMessageId: string;
  }> {
    const principal = toPrincipal(actor);
    const now = new Date().toISOString();
    let session: ChatSession;

    if (params.sessionId) {
      const existing = await this.db.getChatSession(params.sessionId);
      if (!existing) {
        throw notFound(`Chat session "${params.sessionId}" not found.`);
      }
      await this.assertSessionAccess(actor, existing, "kb:read");
      if (params.workspaceId && existing.workspaceId !== params.workspaceId) {
        throw forbidden(
          `Chat session "${params.sessionId}" does not belong to workspace "${params.workspaceId}".`,
        );
      }

      const needsScopeUpdate =
        params.requestedKbIds.length > 0 &&
        (existing.kbIds.length !== params.requestedKbIds.length ||
          existing.kbIds.some((id, idx) => id !== params.requestedKbIds[idx]));
      const needsTitleUpdate =
        existing.messageCount === 0 &&
        (existing.title === "New conversation" || !existing.title.trim());

      if (
        needsScopeUpdate ||
        needsTitleUpdate ||
        existing.activeProfile !== params.activeProfile
      ) {
        session =
          (await this.db.updateChatSession(existing.id, {
            ...(needsTitleUpdate
              ? { title: deriveSessionTitle(params.question) }
              : {}),
            ...(needsScopeUpdate ? { kbIds: params.requestedKbIds } : {}),
            activeProfile: params.activeProfile,
            updatedAt: now,
          })) ?? existing;
      } else {
        session = existing;
      }
    } else {
      const workspaceId =
        params.workspaceId ??
        params.accessibleKbs[0]?.workspaceId ??
        principal.scopedWorkspaceId ??
        "ws-default";
      await this.authService.assertWorkspacePermission(
        actor,
        workspaceId,
        "kb:read",
      );
      session = await this.db.createChatSession({
        id: `cs_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
        workspaceId,
        actorKeyId: principal.apiKeyId ?? null,
        actorUserId: principal.userId ?? null,
        title: deriveSessionTitle(params.question),
        kbIds: params.requestedKbIds,
        activeProfile: params.activeProfile,
        pinned: false,
        shareToken: null,
        shareExpiresAt: null,
        messageCount: 0,
        lastMessageAt: null,
        createdAt: now,
        updatedAt: now,
      });
    }

    let resolvedParentMessageId: string | null = null;
    if (params.parentMessageId !== undefined) {
      if (params.parentMessageId !== null) {
        const parent = await this.db.getChatMessage(params.parentMessageId);
        if (!parent || parent.sessionId !== session.id) {
          throw badRequest(
            `Parent message "${params.parentMessageId}" does not belong to session "${session.id}".`,
          );
        }
        resolvedParentMessageId = parent.id;
      }
    } else if (session.messageCount > 0) {
      const existingMessages = await this.db.listChatMessages(session.id);
      resolvedParentMessageId =
        existingMessages[existingMessages.length - 1]?.id ?? null;
    }

    const userMessage: ChatMessage = {
      id: `cm_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
      sessionId: session.id,
      parentMessageId: resolvedParentMessageId,
      role: "user",
      parts: [{ type: "text", text: params.question }],
      plainText: params.question,
      mode: null,
      profileUsed: params.activeProfile,
      citations: [],
      inputTokens: null,
      outputTokens: null,
      latencyMs: null,
      ttftMs: null,
      aborted: false,
      traceId: params.traceId ?? null,
      createdAt: now,
    };

    await this.db.createChatMessage(userMessage);
    const assistantMessageId = `cm_${randomUUID().replaceAll("-", "").slice(0, 16)}`;

    return {
      session: {
        ...session,
        messageCount: session.messageCount + 1,
        lastMessageAt: now,
        updatedAt: now,
      },
      userMessage,
      assistantMessageId,
    };
  }

  async persistAssistantMessage(params: {
    id: string;
    sessionId: string;
    parentMessageId: string;
    parts: Array<Record<string, unknown>>;
    plainText: string;
    mode: "claude-agent-sdk" | "extractive-fallback" | null;
    profileUsed: EffectiveQaProfile;
    citations: KbCitation[];
    inputTokens?: number | null;
    outputTokens?: number | null;
    latencyMs?: number | null;
    ttftMs?: number | null;
    aborted: boolean;
    traceId?: string | null;
  }): Promise<ChatMessage> {
    const message: ChatMessage = {
      id: params.id,
      sessionId: params.sessionId,
      parentMessageId: params.parentMessageId,
      role: "assistant",
      parts: params.parts,
      plainText: params.plainText,
      mode: params.mode,
      profileUsed: params.profileUsed,
      citations: params.citations,
      inputTokens: params.inputTokens ?? null,
      outputTokens: params.outputTokens ?? null,
      latencyMs: params.latencyMs ?? null,
      ttftMs: params.ttftMs ?? null,
      aborted: params.aborted,
      traceId: params.traceId ?? null,
      createdAt: new Date().toISOString(),
    };
    return this.db.createChatMessage(message);
  }
}
