import { randomBytes, randomUUID } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import type {
  ApiKey,
  CreateApiKeyInput,
  RbacRole,
  Workspace,
  WorkspaceMember,
} from "@okf-kb/shared";
import type { ServerConfig } from "../config.js";
import type { DatabaseStore } from "../db/types.js";
import { updateRequestContext } from "../lib/context.js";
import { forbidden, unauthorized } from "./errors.js";

export const DEFAULT_WORKSPACE_ID = "ws-default";
export const DEFAULT_WORKSPACE_SLUG = "default";
export const DEFAULT_WORKSPACE_NAME = "Default Workspace";
export const DEFAULT_DEV_KEY_ID = "key-dev-default";

const ROLE_WEIGHT: Record<RbacRole, number> = {
  viewer: 1,
  editor: 2,
  admin: 3,
  owner: 4,
};

export interface AuthContext {
  workspaceId: string;
  role: RbacRole;
  authenticated: boolean;
  isGlobalDev: boolean;
  apiKeyId?: string;
  actorName: string;
  requestId?: string;
  traceId?: string;
}

export interface AppVariables {
  auth: AuthContext;
  requestId: string;
  traceId: string;
}

export class AuthService {
  private readonly db: DatabaseStore;
  private readonly config: ServerConfig;

  constructor(db: DatabaseStore, config: ServerConfig) {
    this.db = db;
    this.config = config;
  }

  hashApiKey(rawKey: string): string {
    return new Bun.CryptoHasher("sha256", this.config.apiKeySecret)
      .update(rawKey)
      .digest("hex");
  }

  async seedDefaults(): Promise<void> {
    const now = new Date().toISOString();
    const existingWs = await this.db.getWorkspace(DEFAULT_WORKSPACE_ID);
    if (!existingWs) {
      const workspace: Workspace = {
        id: DEFAULT_WORKSPACE_ID,
        slug: DEFAULT_WORKSPACE_SLUG,
        name: DEFAULT_WORKSPACE_NAME,
        description: "Default local workspace seeded on startup.",
        createdAt: now,
        updatedAt: now,
      };
      await this.db.createWorkspace(workspace);

      const ownerMember: WorkspaceMember = {
        id: "mem-default-owner",
        workspaceId: DEFAULT_WORKSPACE_ID,
        userId: "user-default-owner",
        email: "owner@okf-kb.local",
        name: "Local Owner",
        role: "owner",
        createdAt: now,
        updatedAt: now,
      };
      await this.db.createWorkspaceMember(ownerMember);
    }

    const devKeyHash = this.hashApiKey(this.config.devApiKey);
    const existingKey = await this.db.getApiKeyByHash(devKeyHash);
    if (!existingKey) {
      const apiKey: ApiKey = {
        id: DEFAULT_DEV_KEY_ID,
        workspaceId: DEFAULT_WORKSPACE_ID,
        name: "Local Dev Owner Key",
        prefix: this.config.devApiKey.slice(0, 12),
        role: "owner",
        createdAt: now,
      };
      await this.db.createApiKey({
        apiKey,
        keyHash: devKeyHash,
        isGlobalDevKey: true,
      });
    }
  }

  async createWorkspaceApiKey(
    workspaceId: string,
    input: CreateApiKeyInput,
  ): Promise<{ apiKey: ApiKey; secretKey: string }> {
    const secretKey = `okf_${randomBytes(24).toString("hex")}`;
    const now = new Date().toISOString();
    const apiKey: ApiKey = {
      id: `key_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
      workspaceId,
      name: input.name,
      prefix: secretKey.slice(0, 12),
      role: input.role ?? "editor",
      ...(input.scopes ? { scopes: input.scopes } : {}),
      ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
      createdAt: now,
    };
    await this.db.createApiKey({
      apiKey,
      keyHash: this.hashApiKey(secretKey),
      isGlobalDevKey: false,
    });
    return { apiKey, secretKey };
  }

  extractRawApiKey(request: Request): string | null {
    const authHeader = request.headers.get("authorization");
    if (authHeader) {
      const match = /^Bearer\s+(.+)$/iu.exec(authHeader.trim());
      if (match?.[1]?.trim()) {
        return match[1].trim();
      }
    }
    const headerKey = request.headers.get("x-api-key")?.trim();
    return headerKey || null;
  }

  async resolveAuthContext(request: Request): Promise<AuthContext> {
    const rawKey = this.extractRawApiKey(request);

    if (!rawKey) {
      if (this.config.authRequired) {
        throw unauthorized(
          "Missing API key. Provide Authorization: Bearer <key> or X-API-Key header.",
        );
      }
      return {
        workspaceId: DEFAULT_WORKSPACE_ID,
        role: "owner",
        authenticated: false,
        isGlobalDev: true,
        actorName: "local-dev",
      };
    }

    const record = await this.db.getApiKeyByHash(this.hashApiKey(rawKey));
    if (!record || record.apiKey.revokedAt) {
      throw unauthorized("Invalid or revoked API key.");
    }
    if (
      record.apiKey.expiresAt &&
      Date.parse(record.apiKey.expiresAt) <= Date.now()
    ) {
      throw unauthorized("API key has expired.");
    }

    await this.db
      .touchApiKeyLastUsed(record.apiKey.id, new Date().toISOString())
      .catch(() => undefined);

    return {
      workspaceId: record.apiKey.workspaceId,
      role: record.apiKey.role,
      authenticated: true,
      isGlobalDev: record.isGlobalDevKey,
      apiKeyId: record.apiKey.id,
      actorName: record.apiKey.name,
    };
  }
}

export function hasMinimumRole(role: RbacRole, minimum: RbacRole): boolean {
  return ROLE_WEIGHT[role] >= ROLE_WEIGHT[minimum];
}

export function assertRole(auth: AuthContext, minimum: RbacRole): void {
  if (!hasMinimumRole(auth.role, minimum)) {
    throw forbidden(
      `Action requires role "${minimum}" or higher (current role: "${auth.role}").`,
    );
  }
}

export function assertWorkspaceAccess(
  auth: AuthContext,
  workspaceId: string,
  minimum: RbacRole,
): void {
  if (!auth.isGlobalDev && auth.workspaceId !== workspaceId) {
    throw forbidden(
      `API key is scoped to workspace "${auth.workspaceId}" and cannot access "${workspaceId}".`,
    );
  }
  assertRole(auth, minimum);
}

export function createAuthMiddleware(
  authService: AuthService,
): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (c, next) => {
    const auth = await authService.resolveAuthContext(c.req.raw);
    const requestId = c.get("requestId");
    const traceId = c.get("traceId");
    const enriched: AuthContext = {
      ...auth,
      ...(requestId ? { requestId } : {}),
      ...(traceId ? { traceId } : {}),
    };
    c.set("auth", enriched);
    updateRequestContext({
      workspaceId: enriched.workspaceId,
      actorKeyId: enriched.apiKeyId,
      actorRole: enriched.role,
    });
    await next();
  };
}
