import { badRequest } from "../services/errors.js";
import {
  actorOf,
  paginateForContext,
  paginationOf,
  workspacesOs,
} from "./context.js";

export const workspacesRouter = workspacesOs.router({
  list: workspacesOs.list.handler(async ({ context }) => {
    const all = await context.kbService.listWorkspaces(actorOf(context));
    return paginateForContext(
      context,
      all,
      "workspaces|name slug description|createdAt updatedAt name slug",
      { sortOrder: "asc" },
    );
  }),

  create: workspacesOs.create.handler(async ({ input, context }) => ({
    workspace: await context.kbService.createWorkspace(
      actorOf(context),
      input.body,
    ),
  })),

  get: workspacesOs.get.handler(({ input, context }) =>
    context.kbService.getWorkspaceWithMembers(
      actorOf(context),
      input.params.wsId,
    ),
  ),

  update: workspacesOs.update.handler(async ({ input, context }) => ({
    workspace: await context.kbService.updateWorkspace(
      actorOf(context),
      input.params.wsId,
      input.body,
    ),
  })),

  delete: workspacesOs.delete.handler(async ({ input, context }) => {
    await context.kbService.deleteWorkspace(
      actorOf(context),
      input.params.wsId,
    );
    return { deleted: true as const };
  }),

  transferOwnership: workspacesOs.transferOwnership.handler(
    async ({ input, context }) => ({
      members: await context.kbService.transferWorkspaceOwnership(
        actorOf(context),
        input.params.wsId,
        input.body,
      ),
    }),
  ),

  overview: workspacesOs.overview.handler(({ input, context }) =>
    context.kbService.getWorkspaceOverview(actorOf(context), input.params.wsId),
  ),

  usage: workspacesOs.usage.handler(({ input, context }) => {
    const raw = input.query?.days?.trim();
    const parsed = raw ? Number(raw) : 30;
    if (!Number.isFinite(parsed)) {
      throw badRequest("Query parameter 'days' must be a valid number.");
    }
    const days = Math.min(365, Math.max(1, Math.trunc(parsed)));
    return context.kbService.getWorkspaceUsage(
      actorOf(context),
      input.params.wsId,
      days,
    );
  }),

  listInvitations: workspacesOs.listInvitations.handler(
    async ({ input, context }) => ({
      invitations: await context.kbService.listWorkspaceInvitations(
        actorOf(context),
        input.params.wsId,
      ),
    }),
  ),

  createInvitation: workspacesOs.createInvitation.handler(
    ({ input, context }) =>
      context.kbService.createWorkspaceInvitation(
        actorOf(context),
        input.params.wsId,
        input.body,
      ),
  ),

  revokeInvitation: workspacesOs.revokeInvitation.handler(
    async ({ input, context }) => {
      await context.kbService.revokeWorkspaceInvitation(
        actorOf(context),
        input.params.wsId,
        input.params.inviteId,
      );
      return { revoked: true as const };
    },
  ),

  addMember: workspacesOs.addMember.handler(async ({ input, context }) => ({
    member: await context.kbService.addWorkspaceMember(
      actorOf(context),
      input.params.wsId,
      input.body,
    ),
  })),

  updateMemberRole: workspacesOs.updateMemberRole.handler(
    async ({ input, context }) => ({
      member: await context.kbService.updateWorkspaceMemberRole(
        actorOf(context),
        input.params.wsId,
        input.params.memberId,
        input.body.role,
      ),
    }),
  ),

  removeMember: workspacesOs.removeMember.handler(
    async ({ input, context }) => {
      await context.kbService.removeWorkspaceMember(
        actorOf(context),
        input.params.wsId,
        input.params.memberId,
      );
      return { deleted: true as const };
    },
  ),

  listApiKeys: workspacesOs.listApiKeys.handler(async ({ input, context }) => {
    const all = await context.kbService.listApiKeys(
      actorOf(context),
      input.params.wsId,
    );
    return paginateForContext(
      context,
      all,
      "apiKeys|name prefix role|createdAt name role",
    );
  }),

  createApiKey: workspacesOs.createApiKey.handler(
    async ({ input, context }) => {
      const { apiKey, secretKey } = await context.kbService.createApiKey(
        actorOf(context),
        input.params.wsId,
        input.body,
      );
      return { apiKey, secretKey, key: secretKey };
    },
  ),

  revokeApiKey: workspacesOs.revokeApiKey.handler(
    async ({ input, context }) => {
      await context.kbService.revokeApiKey(
        actorOf(context),
        input.params.wsId,
        input.params.keyId,
      );
      return { deleted: true as const };
    },
  ),

  listAuditLogs: workspacesOs.listAuditLogs.handler(({ input, context }) =>
    context.kbService.listAuditLogsPaginated(
      actorOf(context),
      input.params.wsId,
      {
        ...paginationOf(context, { pageSize: 50, sortBy: "createdAt" }),
        role: input.query?.role,
        authType: input.query?.authType,
      },
    ),
  ),

  listKbs: workspacesOs.listKbs.handler(async ({ input, context }) => {
    const all = await context.kbService.listKnowledgeBases(
      actorOf(context),
      input.params.wsId,
    );
    return paginateForContext(
      context,
      all,
      "kbs|name slug description mode|createdAt updatedAt name",
      undefined,
      {
        pageCount: (x, y) => (x.pageCount ?? 0) - (y.pageCount ?? 0),
      },
    );
  }),

  createKb: workspacesOs.createKb.handler(async ({ input, context }) => ({
    kb: await context.kbService.createKnowledgeBase(
      actorOf(context),
      input.params.wsId,
      input.body,
    ),
  })),
});
