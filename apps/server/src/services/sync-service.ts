import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import {
  type BrowseSyncResourcesInput,
  type CompileJob,
  type ConnectorPluginManifest,
  type CreateSyncConnectionInput,
  type DataSource,
  type DataSourceType,
  type ExternalResourceItem,
  type ExternalSyncConnection,
  type SyncMode,
  type SyncRunLog,
  type SyncRunStatus,
  type SyncTrigger,
  type TestSyncConnectionInput,
  type TestSyncConnectionResponse,
  type UpdateSyncConnectionInput,
} from "@okf-kb/shared";
import {
  type ConnectorPlugin,
  type ConnectorPluginRegistry,
  type ExternalSyncItem,
} from "../connectors/external/index.js";
import type { ServerConfig } from "../config.js";
import type { DatabaseStore, StoredSyncConnection } from "../db/types.js";
import type { JobQueue } from "../jobs/queue.js";
import { getRequestContext } from "../lib/context.js";
import { decryptJsonPayload, encryptJsonPayload } from "../lib/crypto.js";
import { type Logger, withSpan } from "../lib/logger.js";
import {
  buildPaginationMeta,
  type PaginationMeta,
  type ParsedPaginationQuery,
} from "../lib/pagination.js";
import { splitSourceText } from "../rag/splitter.js";
import {
  type AuthPrincipal,
  authContextToPrincipal,
  type ResolvedWorkspacePermissions,
} from "./auth.js";
import type { ClaimsService } from "./claims-service.js";
import { badRequest, errorMessage, notFound, unauthorized } from "./errors.js";
import type { AuthActor, KbService } from "./kb-service.js";
import type { StorageManager } from "./storage-manager.js";

function toPrincipal(actor: AuthActor): AuthPrincipal {
  if ("kind" in actor && typeof actor.kind === "string" && !("role" in actor)) {
    return actor;
  }
  return authContextToPrincipal(actor);
}

const INTERVAL_SCHEDULE_REGEX = /^every:(\d+)(m|h|d)$/iu;

function constantTimeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function mapConnectorToDataSourceType(connectorType: string): DataSourceType {
  if (connectorType === "github" || connectorType === "gitlab") return "git";
  if (connectorType === "feishu" || connectorType === "lark") return "feishu";
  if (connectorType === "notion") return "notion";
  return "url";
}

function matchCronField(expr: string, value: number, min: number, max: number) {
  const parts = expr.split(",");
  for (const rawPart of parts) {
    const part = rawPart.trim();
    if (!part) continue;
    if (part === "*") return true;
    const [rangePart, stepPart] = part.split("/");
    const step = stepPart ? Number(stepPart) : 1;
    if (!Number.isInteger(step) || step <= 0) continue;

    if (rangePart === "*") {
      if ((value - min) % step === 0) return true;
      continue;
    }
    if (rangePart?.includes("-")) {
      const [startRaw, endRaw] = rangePart.split("-");
      const start = Number(startRaw);
      const end = Number(endRaw);
      if (
        Number.isInteger(start) &&
        Number.isInteger(end) &&
        value >= Math.max(min, start) &&
        value <= Math.min(max, end) &&
        (value - start) % step === 0
      ) {
        return true;
      }
      continue;
    }
    const exact = Number(rangePart);
    if (Number.isInteger(exact) && exact === value) return true;
  }
  return false;
}

export function validateSyncSchedule(schedule: string | null | undefined) {
  if (!schedule) return;
  const trimmed = schedule.trim();
  if (INTERVAL_SCHEDULE_REGEX.test(trimmed)) return;
  const fields = trimmed.split(/\s+/u);
  if (fields.length === 5) return;
  throw badRequest(
    `Invalid syncSchedule "${schedule}". Use every:<N>(m|h|d) (e.g. every:15m, every:1h, every:6h, every:24h) or a 5-field cron expression.`,
  );
}

export function isScheduleDue(
  schedule: string,
  lastSyncAt: string | null,
  now: Date = new Date(),
): boolean {
  const trimmed = schedule.trim();
  const intervalMatch = INTERVAL_SCHEDULE_REGEX.exec(trimmed);
  if (intervalMatch) {
    const amount = Number(intervalMatch[1]);
    const unit = intervalMatch[2]?.toLowerCase();
    if (!Number.isFinite(amount) || amount <= 0) return false;
    const unitMs =
      unit === "m" ? 60_000 : unit === "h" ? 3_600_000 : 86_400_000;
    const intervalMs = amount * unitMs;
    if (!lastSyncAt) return true;
    const lastMs = Date.parse(lastSyncAt);
    if (Number.isNaN(lastMs)) return true;
    return now.getTime() - lastMs >= intervalMs;
  }

  const fields = trimmed.split(/\s+/u);
  if (fields.length !== 5) return false;
  const [minExpr, hourExpr, domExpr, monthExpr, dowExpr] = fields;
  if (!minExpr || !hourExpr || !domExpr || !monthExpr || !dowExpr) return false;

  const minuteMatch = matchCronField(minExpr, now.getUTCMinutes(), 0, 59);
  const hourMatch = matchCronField(hourExpr, now.getUTCHours(), 0, 23);
  const domMatch = matchCronField(domExpr, now.getUTCDate(), 1, 31);
  const monthMatch = matchCronField(monthExpr, now.getUTCMonth() + 1, 1, 12);
  const dowMatch = matchCronField(dowExpr, now.getUTCDay(), 0, 6);
  if (!minuteMatch || !hourMatch || !domMatch || !monthMatch || !dowMatch) {
    return false;
  }
  if (!lastSyncAt) return true;
  const lastMs = Date.parse(lastSyncAt);
  if (Number.isNaN(lastMs)) return true;
  return now.getTime() - lastMs >= 55_000;
}

export class SyncService {
  private readonly db: DatabaseStore;
  private readonly config: ServerConfig;
  private readonly registry: ConnectorPluginRegistry;
  private readonly storageManager: StorageManager;
  private readonly claimsService: ClaimsService;
  private readonly kbService: KbService;
  private readonly jobQueue: JobQueue;
  private readonly logger: Logger;
  private readonly activeConnections = new Set<string>();

  constructor(deps: {
    db: DatabaseStore;
    config: ServerConfig;
    registry: ConnectorPluginRegistry;
    storageManager: StorageManager;
    claimsService: ClaimsService;
    kbService: KbService;
    jobQueue: JobQueue;
    logger: Logger;
  }) {
    this.db = deps.db;
    this.config = deps.config;
    this.registry = deps.registry;
    this.storageManager = deps.storageManager;
    this.claimsService = deps.claimsService;
    this.kbService = deps.kbService;
    this.jobQueue = deps.jobQueue;
    this.logger = deps.logger;
  }

  listPlugins(): ConnectorPluginManifest[] {
    return this.registry.listManifests();
  }

  private requirePlugin(type: string): ConnectorPlugin {
    const plugin = this.registry.get(type);
    if (!plugin) {
      const available = this.registry
        .listManifests()
        .map((m) => m.id)
        .join(", ");
      throw badRequest(
        `Unknown connector plugin "${type}". Registered plugins: ${available}.`,
      );
    }
    return plugin;
  }

  private encryptConfig(config: Record<string, unknown>): string {
    return encryptJsonPayload(config, this.config.credentialEncryptionKey);
  }

  private decryptConfig(ciphertext: string): Record<string, unknown> {
    return decryptJsonPayload(ciphertext, this.config.credentialEncryptionKey);
  }

  private toPublicConnection(
    record: StoredSyncConnection,
  ): ExternalSyncConnection {
    const plugin = this.registry.get(record.type);
    let configSummary: ExternalSyncConnection["configSummary"] = {
      hasToken: false,
      hasAppSecret: false,
    };
    try {
      const decrypted = this.decryptConfig(record.encryptedConfig);
      if (plugin) {
        configSummary = plugin.maskConfig(decrypted);
      } else {
        configSummary = {
          hasToken:
            typeof decrypted.token === "string" ||
            typeof decrypted.accessToken === "string",
          hasAppSecret: typeof decrypted.appSecret === "string",
          hasWebhookSecret:
            typeof decrypted.webhookSecret === "string" &&
            decrypted.webhookSecret.trim().length > 0,
        };
      }
    } catch {
      // Keep default masked summary if key rotated
    }

    return {
      id: record.id,
      workspaceId: record.workspaceId,
      kbId: record.kbId,
      name: record.name,
      type: record.type,
      status: record.status,
      syncMode: record.syncMode,
      syncSchedule: record.syncSchedule,
      autoCompile: record.autoCompile,
      syncDeletions: record.syncDeletions,
      configSummary,
      lastSyncAt: record.lastSyncAt,
      lastSyncStatus: record.lastSyncStatus,
      lastSyncCursor: record.lastSyncCursor,
      lastSyncSummary: record.lastSyncSummary,
      errorMessage: record.errorMessage,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }

  private async recordAudit(
    auth: AuthActor,
    workspaceId: string,
    action: string,
    resourceType: string,
    resourceId: string | null,
    metadata: Record<string, unknown> = {},
    resolved?: ResolvedWorkspacePermissions,
  ): Promise<void> {
    const principal = toPrincipal(auth);
    const reqCtx = getRequestContext();
    const actorRole =
      resolved?.role ??
      principal.scopedRole ??
      (principal.systemRole === "platform_admin" ? "owner" : "viewer");
    const finalMetadata = resolved?.platformAdminOverride
      ? { ...metadata, platformAdminOverride: true }
      : metadata;
    await this.db.createAuditLog({
      id: `aud_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
      workspaceId,
      actorKeyId: principal.apiKeyId ?? null,
      actorUserId: principal.userId ?? null,
      actorEmail: principal.email ?? null,
      authType: principal.kind,
      actorRole,
      action,
      resourceType,
      resourceId,
      requestId: principal.requestId ?? reqCtx?.requestId ?? null,
      traceId: principal.traceId ?? reqCtx?.traceId ?? null,
      metadata: finalMetadata,
      createdAt: new Date().toISOString(),
    });
  }

  async listConnections(
    auth: AuthActor,
    kbId: string,
  ): Promise<ExternalSyncConnection[]> {
    await this.kbService.requireKbPermission(auth, kbId, "sync:read");
    const records = await this.db.listExternalSyncConnections(kbId);
    return records.map((record) => this.toPublicConnection(record));
  }

  async createConnection(
    auth: AuthActor,
    kbId: string,
    input: CreateSyncConnectionInput,
  ): Promise<ExternalSyncConnection> {
    const resolved = await this.kbService.requireKbPermission(
      auth,
      kbId,
      "sync:manage",
    );
    const { kb } = resolved;
    const plugin = this.requirePlugin(input.type);
    validateSyncSchedule(input.syncSchedule);

    let validatedConfig: Record<string, unknown>;
    try {
      validatedConfig = plugin.validateConfig(input.config);
    } catch (error) {
      throw badRequest(errorMessage(error));
    }

    const now = new Date().toISOString();
    const record: StoredSyncConnection = {
      id: `sync_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
      workspaceId: kb.workspaceId,
      kbId: kb.id,
      name: input.name,
      type: plugin.manifest.id,
      status: "active",
      syncMode: input.syncMode ?? "incremental",
      syncSchedule: input.syncSchedule ?? null,
      autoCompile: input.autoCompile ?? true,
      syncDeletions: input.syncDeletions ?? false,
      encryptedConfig: this.encryptConfig(validatedConfig),
      lastSyncAt: null,
      lastSyncStatus: null,
      lastSyncCursor: null,
      lastSyncSummary: null,
      errorMessage: null,
      createdAt: now,
      updatedAt: now,
    };

    await this.db.upsertExternalSyncConnection(record);
    await this.recordAudit(
      auth,
      kb.workspaceId,
      "sync_connection.create",
      "external_sync_connection",
      record.id,
      { kbId: kb.id, type: record.type, name: record.name },
      resolved,
    );

    return this.toPublicConnection(record);
  }

  async updateConnection(
    auth: AuthActor,
    kbId: string,
    connId: string,
    input: UpdateSyncConnectionInput,
  ): Promise<ExternalSyncConnection> {
    const resolved = await this.kbService.requireKbPermission(
      auth,
      kbId,
      "sync:manage",
    );
    const { kb } = resolved;
    const existing = await this.db.getExternalSyncConnection(kbId, connId);
    if (!existing) {
      throw notFound(`Sync connection "${connId}" not found.`);
    }

    const plugin = this.requirePlugin(existing.type);
    if (input.syncSchedule !== undefined) {
      validateSyncSchedule(input.syncSchedule);
    }

    let nextEncryptedConfig = existing.encryptedConfig;
    if (input.config !== undefined) {
      const currentConfig = this.decryptConfig(existing.encryptedConfig);
      const merged: Record<string, unknown> = { ...currentConfig };
      for (const [key, value] of Object.entries(input.config)) {
        const isSecretField = plugin.manifest.configFields.some(
          (field) => field.key === key && field.type === "secret",
        );
        if (isSecretField && (value === undefined || value === "")) {
          continue;
        }
        if (value === undefined) {
          delete merged[key];
        } else {
          merged[key] = value;
        }
      }
      try {
        const validated = plugin.validateConfig(merged);
        nextEncryptedConfig = this.encryptConfig(validated);
      } catch (error) {
        throw badRequest(errorMessage(error));
      }
    }

    const updated: StoredSyncConnection = {
      ...existing,
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.syncMode !== undefined ? { syncMode: input.syncMode } : {}),
      ...(input.syncSchedule !== undefined
        ? { syncSchedule: input.syncSchedule }
        : {}),
      ...(input.autoCompile !== undefined
        ? { autoCompile: input.autoCompile }
        : {}),
      ...(input.syncDeletions !== undefined
        ? { syncDeletions: input.syncDeletions }
        : {}),
      encryptedConfig: nextEncryptedConfig,
      updatedAt: new Date().toISOString(),
    };

    await this.db.upsertExternalSyncConnection(updated);
    await this.recordAudit(
      auth,
      kb.workspaceId,
      "sync_connection.update",
      "external_sync_connection",
      updated.id,
      { kbId: kb.id, fields: Object.keys(input) },
      resolved,
    );

    return this.toPublicConnection(updated);
  }

  async deleteConnection(
    auth: AuthActor,
    kbId: string,
    connId: string,
  ): Promise<void> {
    const resolved = await this.kbService.requireKbPermission(
      auth,
      kbId,
      "sync:manage",
    );
    const { kb } = resolved;
    const deleted = await this.db.deleteExternalSyncConnection(kbId, connId);
    if (!deleted) {
      throw notFound(`Sync connection "${connId}" not found.`);
    }
    await this.recordAudit(
      auth,
      kb.workspaceId,
      "sync_connection.delete",
      "external_sync_connection",
      connId,
      { kbId: kb.id },
      resolved,
    );
  }

  async testConnectionAdHoc(
    auth: AuthActor,
    kbId: string,
    input: TestSyncConnectionInput,
  ): Promise<TestSyncConnectionResponse> {
    await this.kbService.requireKbPermission(auth, kbId, "sync:manage");
    const plugin = this.requirePlugin(input.type);
    let validated: Record<string, unknown>;
    try {
      validated = plugin.validateDiscoveryConfig
        ? plugin.validateDiscoveryConfig(input.config)
        : plugin.validateConfig(input.config);
    } catch (error) {
      return { ok: false, message: errorMessage(error) };
    }
    try {
      return await plugin.testConnection(validated);
    } catch (error) {
      return { ok: false, message: errorMessage(error) };
    }
  }

  async testConnectionById(
    auth: AuthActor,
    kbId: string,
    connId: string,
  ): Promise<TestSyncConnectionResponse> {
    await this.kbService.requireKbPermission(auth, kbId, "sync:manage");
    const record = await this.db.getExternalSyncConnection(kbId, connId);
    if (!record) throw notFound(`Sync connection "${connId}" not found.`);
    const plugin = this.requirePlugin(record.type);
    const decrypted = this.decryptConfig(record.encryptedConfig);
    try {
      return await plugin.testConnection(decrypted);
    } catch (error) {
      return { ok: false, message: errorMessage(error) };
    }
  }

  async browseResourcesAdHoc(
    auth: AuthActor,
    kbId: string,
    input: BrowseSyncResourcesInput,
  ): Promise<ExternalResourceItem[]> {
    await this.kbService.requireKbPermission(auth, kbId, "sync:manage");
    if (!input.type || !input.config) {
      throw badRequest("type and config are required to browse resources.");
    }
    const plugin = this.requirePlugin(input.type);
    let validated: Record<string, unknown>;
    try {
      validated = plugin.validateDiscoveryConfig
        ? plugin.validateDiscoveryConfig(input.config)
        : plugin.validateConfig(input.config);
    } catch (error) {
      throw badRequest(errorMessage(error));
    }
    return plugin.listResources(validated, input.parentId);
  }

  async browseResourcesById(
    auth: AuthActor,
    kbId: string,
    connId: string,
    parentId?: string,
  ): Promise<ExternalResourceItem[]> {
    await this.kbService.requireKbPermission(auth, kbId, "sync:manage");
    const record = await this.db.getExternalSyncConnection(kbId, connId);
    if (!record) throw notFound(`Sync connection "${connId}" not found.`);
    const plugin = this.requirePlugin(record.type);
    const decrypted = this.decryptConfig(record.encryptedConfig);
    return plugin.listResources(decrypted, parentId);
  }

  async listRunLogsPaginated(
    auth: AuthActor,
    kbId: string,
    connId: string,
    query: ParsedPaginationQuery,
  ): Promise<{ logs: SyncRunLog[]; pagination: PaginationMeta }> {
    await this.kbService.requireKbPermission(auth, kbId, "sync:read");
    const record = await this.db.getExternalSyncConnection(kbId, connId);
    if (!record) throw notFound(`Sync connection "${connId}" not found.`);

    const [total, logs] = await Promise.all([
      this.db.countSyncRunLogs(connId),
      this.db.listSyncRunLogs(connId, query.pageSize, query.offset),
    ]);
    return {
      logs,
      pagination: buildPaginationMeta(total, query.offset, query.pageSize),
    };
  }

  async runSync(
    auth: AuthActor,
    kbId: string,
    connId: string,
    options: { syncMode?: SyncMode; trigger?: SyncTrigger } = {},
  ): Promise<{ syncRun: SyncRunLog; compileJob: CompileJob | null }> {
    const resolved = await this.kbService.requireKbPermission(
      auth,
      kbId,
      "sync:manage",
    );
    const { kb } = resolved;
    const principal = toPrincipal(auth);
    const record = await this.db.getExternalSyncConnection(kbId, connId);
    if (!record) throw notFound(`Sync connection "${connId}" not found.`);
    const plugin = this.requirePlugin(record.type);
    const effectiveMode = options.syncMode ?? record.syncMode;
    const trigger: SyncTrigger = options.trigger ?? "manual";
    const reqCtx = getRequestContext();
    const traceId = principal.traceId ?? reqCtx?.traceId ?? null;

    return withSpan(
      this.logger,
      "sync.external",
      {
        kbId: kb.id,
        connectionId: record.id,
        connectorType: record.type,
        syncMode: effectiveMode,
        trigger,
      },
      async () => {
        const startedAt = new Date().toISOString();
        let runLog: SyncRunLog = {
          id: `srun_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
          connectionId: record.id,
          kbId: kb.id,
          workspaceId: kb.workspaceId,
          status: "running",
          trigger,
          syncMode: effectiveMode,
          itemsAdded: 0,
          itemsUpdated: 0,
          itemsDeleted: 0,
          itemsSkipped: 0,
          compileJobId: null,
          driftIssueCount: 0,
          errorMessage: null,
          traceId,
          startedAt,
          finishedAt: null,
        };
        await this.db.createSyncRunLog(runLog);

        let compileJob: CompileJob | null = null;
        try {
          const decryptedConfig = this.decryptConfig(record.encryptedConfig);
          const fetched = await plugin.fetchChanges(
            decryptedConfig,
            effectiveMode === "full" ? null : record.lastSyncCursor,
            effectiveMode,
          );

          let itemsAdded = 0;
          let itemsUpdated = 0;
          let itemsDeleted = 0;
          let itemsSkipped = fetched.skipped;

          const upsertOne = async (
            item: ExternalSyncItem,
            hint: "added" | "updated",
          ) => {
            const existing = await this.db.findDataSourceByExternalUri(
              kb.id,
              item.externalUri,
            );
            if (
              existing &&
              existing.contentHash &&
              existing.contentHash === item.contentHash
            ) {
              itemsSkipped += 1;
              return;
            }
            const now = new Date().toISOString();
            const sourceId =
              existing?.id ??
              `src_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
            const mimeType = item.mimeType ?? "text/markdown";
            const rawObjectKey =
              await this.storageManager.saveRawSourceArtifact(
                kb.id,
                sourceId,
                item.filename,
                item.content,
                mimeType,
              );
            const splitChunks = await splitSourceText(item.content, {
              sourceId,
              name: item.title,
              mimeType,
            });
            await this.storageManager.saveSourceDocument(kb.id, {
              sourceId,
              markdown: item.content,
              pages: [{ page_number: 1, text: item.content }],
              contentHash: item.contentHash,
              uri: item.externalUri,
              rawObjectKey,
            });

            const source: DataSource = {
              id: sourceId,
              kbId: kb.id,
              type: mapConnectorToDataSourceType(record.type),
              name: item.title,
              uri: item.externalUri,
              status: "ready",
              config: {
                connectorType: record.type,
                externalConnectionId: record.id,
                filename: item.filename,
              },
              contentHash: item.contentHash,
              metadata: {
                ...item.metadata,
                connectorType: record.type,
                externalConnectionId: record.id,
                externalUri: item.externalUri,
                mimeType,
                chunkCount: splitChunks.length,
                rawObjectKey,
                ...(item.sourceVersion
                  ? { sourceVersion: item.sourceVersion }
                  : {}),
              },
              lastSyncedAt: now,
              createdAt: existing?.createdAt ?? now,
              updatedAt: now,
            };

            await this.db.upsertDataSource(source);
            await this.db.replaceSourceChunks(
              kb.id,
              sourceId,
              splitChunks.map((chunk) => ({
                id: `${sourceId}_chunk_${chunk.chunkIndex}`,
                sourceId,
                kbId: kb.id,
                chunkIndex: chunk.chunkIndex,
                content: chunk.content,
                metadata: chunk.metadata,
              })),
            );

            if (existing || hint === "updated") {
              itemsUpdated += 1;
            } else {
              itemsAdded += 1;
            }
          };

          for (const item of fetched.added) {
            await upsertOne(item, "added");
          }
          for (const item of fetched.updated) {
            await upsertOne(item, "updated");
          }

          if (record.syncDeletions && fetched.deleted.length > 0) {
            for (const deletedUri of fetched.deleted) {
              const existing = await this.db.findDataSourceByExternalUri(
                kb.id,
                deletedUri,
              );
              if (!existing) continue;
              await this.db.deleteDataSource(kb.id, existing.id);
              await this.storageManager.deleteSourceDocument(
                kb.id,
                existing.id,
              );
              itemsDeleted += 1;
            }
          }

          const { issues: driftIssues } =
            await this.claimsService.inspectKbClaims(kb.id);
          const driftIssueCount = driftIssues.length;

          const totalChanges = itemsAdded + itemsUpdated + itemsDeleted;
          if (record.autoCompile && (totalChanges > 0 || driftIssueCount > 0)) {
            const autoCompilePrincipal: AuthPrincipal = {
              kind: "system",
              authenticated: true,
              actorName: principal.actorName,
              systemRole: "platform_admin",
              scopedWorkspaceId: kb.workspaceId,
              scopedRole: "owner",
              isGlobalDev: true,
              ...(principal.requestId
                ? { requestId: principal.requestId }
                : {}),
              ...(traceId ? { traceId } : {}),
            };
            const existingPages = await this.kbService.listPages(
              autoCompilePrincipal,
              kb.id,
            );
            const compileMode =
              existingPages.length === 0 ? "full" : "incremental";
            compileJob = await this.kbService.triggerCompile(
              autoCompilePrincipal,
              kb.id,
              {
                mode: compileMode,
                type: "compile",
              },
            );
          }

          const finishedAt = new Date().toISOString();
          const finalStatus: SyncRunStatus = "success";
          runLog = {
            ...runLog,
            status: finalStatus,
            itemsAdded,
            itemsUpdated,
            itemsDeleted,
            itemsSkipped,
            compileJobId: compileJob?.id ?? null,
            driftIssueCount,
            errorMessage: null,
            finishedAt,
          };
          await this.db.updateSyncRunLog(runLog);

          await this.db.upsertExternalSyncConnection({
            ...record,
            status: record.status === "error" ? "active" : record.status,
            lastSyncAt: finishedAt,
            lastSyncStatus: finalStatus,
            lastSyncCursor: fetched.nextCursor,
            lastSyncSummary: {
              itemsAdded,
              itemsUpdated,
              itemsDeleted,
              itemsSkipped,
              driftIssueCount,
              compileJobId: compileJob?.id ?? null,
              ...(fetched.truncated !== undefined
                ? { truncated: fetched.truncated }
                : {}),
              ...(fetched.totalDiscovered !== undefined
                ? { totalDiscovered: fetched.totalDiscovered }
                : {}),
            },
            errorMessage: null,
            updatedAt: finishedAt,
          });

          await this.recordAudit(
            auth,
            kb.workspaceId,
            "sync_connection.run",
            "external_sync_connection",
            record.id,
            {
              kbId: kb.id,
              syncRunId: runLog.id,
              trigger,
              syncMode: effectiveMode,
              itemsAdded,
              itemsUpdated,
              itemsDeleted,
              itemsSkipped,
              driftIssueCount,
              compileJobId: compileJob?.id ?? null,
            },
            resolved,
          );

          return { syncRun: runLog, compileJob };
        } catch (error) {
          const message = errorMessage(error);
          const finishedAt = new Date().toISOString();
          runLog = {
            ...runLog,
            status: "failed",
            errorMessage: message,
            finishedAt,
          };
          await this.db.updateSyncRunLog(runLog);

          await this.db.upsertExternalSyncConnection({
            ...record,
            status: "error",
            lastSyncAt: finishedAt,
            lastSyncStatus: "failed",
            errorMessage: message,
            updatedAt: finishedAt,
          });

          await this.recordAudit(
            auth,
            kb.workspaceId,
            "sync_connection.run",
            "external_sync_connection",
            record.id,
            {
              kbId: kb.id,
              syncRunId: runLog.id,
              status: "failed",
              error: message,
            },
            resolved,
          );

          throw error;
        }
      },
    );
  }

  async handleWebhook(
    connId: string,
    input: { rawBody: Uint8Array; headers: Headers },
  ): Promise<
    | { status: 200; body: { ok: true; event: string; ignored?: boolean } }
    | {
        status: 202;
        body: {
          accepted: true;
          syncRun: SyncRunLog;
          compileJob: CompileJob | null;
        };
      }
  > {
    const record = await this.db.getExternalSyncConnectionById(connId);
    if (!record || record.status === "paused") {
      throw notFound(`Sync connection "${connId}" not found.`);
    }
    if (record.type !== "github" && record.type !== "gitlab") {
      throw badRequest(
        `Webhooks are not supported for connector type "${record.type}".`,
      );
    }

    const decrypted = this.decryptConfig(record.encryptedConfig);
    const webhookSecret =
      typeof decrypted.webhookSecret === "string"
        ? decrypted.webhookSecret.trim()
        : "";
    if (!webhookSecret) {
      throw badRequest(
        `Sync connection "${connId}" does not have a webhookSecret configured.`,
      );
    }

    if (record.type === "github") {
      const signature = input.headers.get("x-hub-signature-256")?.trim() ?? "";
      const expected = `sha256=${createHmac("sha256", webhookSecret).update(input.rawBody).digest("hex")}`;
      if (
        !signature ||
        !constantTimeEqual(signature.toLowerCase(), expected.toLowerCase())
      ) {
        throw unauthorized("Invalid or missing GitHub webhook signature.");
      }
      const event =
        input.headers.get("x-github-event")?.trim().toLowerCase() || "push";
      if (event === "ping") {
        return { status: 200, body: { ok: true, event: "ping" } };
      }
      if (event !== "push") {
        return { status: 200, body: { ok: true, ignored: true, event } };
      }
    } else {
      const token = input.headers.get("x-gitlab-token")?.trim() ?? "";
      if (!token || !constantTimeEqual(token, webhookSecret)) {
        throw unauthorized("Invalid or missing GitLab webhook token.");
      }
      const event =
        input.headers.get("x-gitlab-event")?.trim().toLowerCase() ?? "";
      if (event && !event.includes("push")) {
        return { status: 200, body: { ok: true, ignored: true, event } };
      }
    }

    const webhookPrincipal: AuthPrincipal = {
      kind: "system",
      authenticated: true,
      actorName: `okf-kb/webhook/${record.type}`,
      systemRole: "platform_admin",
      scopedWorkspaceId: record.workspaceId,
      scopedRole: "owner",
      isGlobalDev: true,
    };

    const { syncRun, compileJob } = await this.runSync(
      webhookPrincipal,
      record.kbId,
      record.id,
      { syncMode: "incremental", trigger: "webhook" },
    );

    return {
      status: 202,
      body: {
        accepted: true,
        syncRun,
        compileJob,
      },
    };
  }

  async tickScheduledSyncs(now: Date = new Date()): Promise<number> {
    const connections = await this.db.listScheduledSyncConnections();
    let triggered = 0;

    for (const conn of connections) {
      if (!conn.syncSchedule) continue;
      if (this.activeConnections.has(conn.id)) continue;
      if (!isScheduleDue(conn.syncSchedule, conn.lastSyncAt, now)) continue;

      const releaseLock = await this.jobQueue.acquireNamedLock(
        `okf:lock:sync:${conn.id}`,
        5 * 60 * 1000,
      );
      if (!releaseLock) continue;

      this.activeConnections.add(conn.id);
      triggered += 1;

      const systemPrincipal: AuthPrincipal = {
        kind: "system",
        authenticated: true,
        actorName: "okf-kb/scheduler",
        systemRole: "platform_admin",
        scopedWorkspaceId: conn.workspaceId,
        scopedRole: "owner",
        isGlobalDev: true,
      };

      void this.runSync(systemPrincipal, conn.kbId, conn.id, {
        syncMode: conn.syncMode,
        trigger: "schedule",
      })
        .catch((error) => {
          this.logger.error("scheduled_sync_failed", {
            connectionId: conn.id,
            kbId: conn.kbId,
            error: errorMessage(error),
          });
        })
        .finally(async () => {
          this.activeConnections.delete(conn.id);
          await releaseLock();
        });
    }

    return triggered;
  }
}
