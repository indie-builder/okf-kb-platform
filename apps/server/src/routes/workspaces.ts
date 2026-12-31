import * as S from "@okf-kb/shared";
import { badRequest } from "../services/errors.js";
import type { KbService } from "../services/kb-service.js";
import { bind, createRouter, pag, pq } from "./helpers.js";

export function createWorkspaceRoutes(s: KbService) {
  const r = createRouter();
  const root = bind(r);
  const { g, d: del, pj, pa } = bind(r, "/workspaces/:wsId");
  root.g("/workspaces", async (a, _, _2, c) => {
    const all = await s.listWorkspaces(a);
    const sp = "workspaces|name slug description|createdAt updatedAt name slug";
    return pag(c, all, sp, { sortOrder: "asc" });
  });
  const mkWs = (
    a: Parameters<KbService["createWorkspace"]>[0],
    _: string,
    d: S.CreateWorkspaceInput,
  ) => s.createWorkspace(a, d);
  root.pj("/workspaces", S.CreateWorkspaceInputSchema, mkWs, [
    201,
    "workspace",
  ]);
  g("", s.getWorkspaceWithMembers.bind(s));
  pa("", S.UpdateWorkspaceInputSchema, s.updateWorkspace.bind(s), "workspace");
  del("", s.deleteWorkspace.bind(s));
  const xfer = s.transferWorkspaceOwnership.bind(s);
  pj("/transfer-ownership", S.TransferOwnershipInputSchema, xfer, "members");
  g("/overview", s.getWorkspaceOverview.bind(s));
  g("/usage", (a, id, _, c) => {
    const raw = c.req.query("days")?.trim();
    const n = raw ? Number(raw) : 30;
    if (!Number.isFinite(n))
      throw badRequest("Query parameter 'days' must be a valid number.");
    const days = Math.min(365, Math.max(1, Math.trunc(n)));
    return s.getWorkspaceUsage(a, id, days);
  });
  g("/invitations", s.listWorkspaceInvitations.bind(s), "invitations");
  const mkInv = s.createWorkspaceInvitation.bind(s);
  pj("/invitations", S.CreateWorkspaceInvitationInputSchema, mkInv, 201);
  del("/invitations/:inviteId", async (a, id, inv) => {
    await s.revokeWorkspaceInvitation(a, id, inv);
    return { revoked: true };
  });
  const addM = s.addWorkspaceMember.bind(s);
  pj("/members", S.AddWorkspaceMemberInputSchema, addM, [201, "member"]);
  const RoleSc = S.UpdateWorkspaceMemberRoleInputSchema;
  pa(
    "/members/:memberId",
    RoleSc,
    (a, id, x, mid) => s.updateWorkspaceMemberRole(a, id, mid, x.role),
    "member",
  );
  del("/members/:memberId", s.removeWorkspaceMember.bind(s));
  g("/api-keys", async (a, id, _, c) => {
    const all = await s.listApiKeys(a, id);
    return pag(c, all, "apiKeys|name prefix role|createdAt name role");
  });
  pj(
    "/api-keys",
    S.CreateApiKeyInputSchema,
    async (a, id, x) => {
      const { apiKey, secretKey } = await s.createApiKey(a, id, x);
      return { apiKey, secretKey, key: secretKey };
    },
    201,
  );
  del("/api-keys/:keyId", s.revokeApiKey.bind(s));
  g("/audit-logs", (a, id, _, c) => {
    const q = pq(c, { pageSize: 50, sortBy: "createdAt" });
    const role = S.RbacRoleSchema.optional().safeParse(c.req.query("role"));
    const authType = S.AuthTypeSchema.optional().safeParse(
      c.req.query("authType"),
    );
    if (!role.success || !authType.success)
      throw badRequest("Invalid audit role or authType.");
    return s.listAuditLogsPaginated(a, id, {
      ...q,
      role: role.data,
      authType: authType.data,
    });
  });
  g("/kbs", async (a, id, _, c) => {
    const all = await s.listKnowledgeBases(a, id);
    const ex = {
      pageCount: (x: S.KnowledgeBase, y: S.KnowledgeBase) =>
        (x.pageCount ?? 0) - (y.pageCount ?? 0),
    };
    return pag(
      c,
      all,
      "kbs|name slug description mode|createdAt updatedAt name",
      undefined,
      ex,
    );
  });
  const mkKb = s.createKnowledgeBase.bind(s);
  pj("/kbs", S.CreateKnowledgeBaseInputSchema, mkKb, [201, "kb"]);
  return r;
}
