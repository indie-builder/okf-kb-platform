import type { PersistedGeneratedProvenanceSnapshot } from "@okf-kb/okf-core";
import type * as S from "@okf-kb/shared";
import { API_KEY_SCOPES, USAGE_EVENT_KINDS } from "@okf-kb/shared";
import type * as T from "./types.js";

export type SqlParam = string | number | boolean | null | Uint8Array | Buffer;
export type DbRow = Record<string, unknown>;

export interface SqlExec {
  all<R extends object = DbRow>(
    sql: string,
    params?: readonly SqlParam[],
  ): Promise<R[]>;
  one<R extends object = DbRow>(
    sql: string,
    params?: readonly SqlParam[],
  ): Promise<R | null>;
  run(sql: string, params?: readonly SqlParam[]): Promise<void>;
}

interface ReadSpec {
  str?: string;
  nulStr?: string;
  optStr?: string;
  truthyStr?: string;
  num?: string;
  nulNum?: string;
  optNum?: string;
  bool?: string;
}

const VALID_SCOPES = new Set<string>(API_KEY_SCOPES);
export const toSnake = (k: string) =>
  k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const s = (r: DbRow, k: string) => String(r[k] ?? "");
const ns = (r: DbRow, k: string) => (r[k] == null ? null : String(r[k]));
const n = (r: DbRow, k: string) => Number(r[k] ?? 0);
const b = (r: DbRow, k: string) => r[k] === true || r[k] === 1;
const toProfile = (v: string | null): S.EffectiveQaProfile | null =>
  v === "code" || v === "docs" || v === "cross-kb" ? v : null;

function readRow<R>(r: DbRow, spec: ReadSpec, extra?: DbRow): R {
  const out: DbRow = {};
  const split = (v?: string) => (v ? v.split(" ") : []);
  for (const k of split(spec.str)) out[k] = s(r, toSnake(k));
  for (const k of split(spec.nulStr)) out[k] = ns(r, toSnake(k));
  for (const k of split(spec.optStr)) {
    const col = toSnake(k);
    if (r[col] != null) out[k] = String(r[col]);
  }
  for (const k of split(spec.truthyStr)) {
    const col = toSnake(k);
    if (r[col]) out[k] = String(r[col]);
  }
  for (const k of split(spec.num)) out[k] = n(r, toSnake(k));
  for (const k of split(spec.nulNum)) {
    const col = toSnake(k);
    out[k] = r[col] == null ? null : Number(r[col]);
  }
  for (const k of split(spec.optNum)) {
    const col = toSnake(k);
    if (r[col] != null) out[k] = Number(r[col]);
  }
  for (const k of split(spec.bool)) out[k] = b(r, toSnake(k));
  if (extra) Object.assign(out, extra);
  return out as R;
}

export const parseJsonValue = <V>(value: unknown): V | undefined => {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as V;
    } catch {
      return undefined;
    }
  }
  return value as V;
};

export const asRecord = (value: unknown): Record<string, unknown> => {
  const p = parseJsonValue<unknown>(value);
  return typeof p === "object" && p !== null && !Array.isArray(p)
    ? (p as Record<string, unknown>)
    : {};
};

export const asStringArray = (value: unknown): string[] => {
  const p = parseJsonValue<unknown>(value);
  return Array.isArray(p)
    ? p.filter((x): x is string => typeof x === "string")
    : [];
};

export const toUint8Array = (value: unknown): Uint8Array => {
  if (value instanceof Uint8Array) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (typeof value === "string") {
    const buf = Buffer.from(
      value.startsWith("\\x") ? value.slice(2) : value,
      "hex",
    );
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  return new Uint8Array(0);
};

export const toBuffer = (bytes: Uint8Array): Buffer =>
  Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

export const escapeLike = (v: string): string =>
  v.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");

export const clampLimit = (limit: number | undefined, fallback = 50): number =>
  Math.max(1, Math.min(200, Math.trunc(limit ?? fallback)));

export const clampOffset = (offset: number | undefined): number =>
  Math.max(0, Math.trunc(offset ?? 0));

export const pickDefined = <O extends object>(obj: O): Partial<O> => {
  const out: DbRow = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) out[k] = v;
  return out as Partial<O>;
};

export const unprefix = (r: DbRow, prefix: string): DbRow => {
  const out: DbRow = {};
  for (const [k, v] of Object.entries(r)) {
    if (k.startsWith(prefix)) out[k.slice(prefix.length)] = v;
  }
  return out;
};

export const buildSearchNeedles = (
  rawQuery: string,
  terms: readonly string[],
  lower = false,
): string[] => {
  const norm = (v: string) => (lower ? v.trim().toLowerCase() : v.trim());
  return Array.from(new Set([norm(rawQuery), ...terms.map(norm)]))
    .filter((v) => v.length > 0)
    .slice(0, 12);
};

export const computeSourcesDigest = (rows: readonly DbRow[]): string =>
  rows.length === 0
    ? "empty"
    : new Bun.CryptoHasher("sha256")
        .update(
          rows
            .map(
              (r) =>
                `${s(r, "id")}:${ns(r, "content_hash") ?? ""}:${s(r, "updated_at")}`,
            )
            .join("|"),
        )
        .digest("hex")
        .slice(0, 16);

export const mapWorkspace = (r: DbRow): S.Workspace =>
  readRow(r, {
    str: "id slug name createdAt updatedAt",
    optStr: "description",
  });

export const mapUser = (r: DbRow): T.StoredUserRecord => ({
  user: readRow(r, {
    str: "id email name systemRole status createdAt updatedAt",
    optStr: "avatarUrl lastLoginAt",
  }),
  passwordHash: ns(r, "password_hash"),
});

export const mapSession = (r: DbRow): T.StoredSessionRecord =>
  readRow(r, {
    str: "id userId tokenHash clientType expiresAt lastSeenAt createdAt",
    nulStr: "userAgent ipAddress revokedAt",
  });

export const mapInvitation = (r: DbRow): T.StoredWorkspaceInvitationRecord => ({
  invitation: readRow(r, {
    str: "id workspaceId email role expiresAt createdAt",
    optStr: "invitedByUserId acceptedAt revokedAt",
  }),
  tokenHash: s(r, "token_hash"),
});

export const mapWorkspaceMember = (r: DbRow): S.WorkspaceMember => {
  const name = ns(r, "user_name") ?? ns(r, "name");
  return readRow(
    r,
    { str: "id workspaceId userId role createdAt updatedAt" },
    {
      email: ns(r, "user_email") ?? s(r, "email"),
      ...(name !== null ? { name } : {}),
    },
  );
};

export const mapApiKey = (r: DbRow): T.StoredApiKeyRecord => {
  const rawScopes = parseJsonValue<unknown>(r.scopes_json);
  const scopes = Array.isArray(rawScopes)
    ? rawScopes.filter(
        (x): x is S.ApiKeyScope => typeof x === "string" && VALID_SCOPES.has(x),
      )
    : undefined;
  const rawKbs = parseJsonValue<unknown>(r.allowed_kb_ids_json);
  const allowedKbIds = Array.isArray(rawKbs)
    ? rawKbs.filter((x): x is string => typeof x === "string")
    : undefined;
  return {
    apiKey: readRow(
      r,
      {
        str: "id workspaceId name prefix role createdAt",
        truthyStr: "createdByUserId lastUsedAt expiresAt revokedAt",
      },
      {
        ...(scopes ? { scopes } : {}),
        ...(allowedKbIds ? { allowedKbIds } : {}),
      },
    ),
    keyHash: s(r, "key_hash"),
    isGlobalDevKey: b(r, "is_global_dev_key"),
  };
};

export const mapKnowledgeBase = (r: DbRow): S.KnowledgeBase => {
  const qaConfig = parseJsonValue<S.KbQaConfig>(r.qa_config_json);
  return readRow(
    r,
    {
      str: "id workspaceId slug name mode language createdAt updatedAt",
      optStr: "description",
      truthyStr: "storagePath gitBranch",
      num: "pageCount",
      bool: "protectStablePages",
    },
    qaConfig ? { qaConfig } : undefined,
  );
};

export const mapDataSource = (r: DbRow): S.DataSource => {
  const metadata = { ...asRecord(r.metadata_json) };
  if (r.external_connection_id && !metadata.externalConnectionId) {
    metadata.externalConnectionId = s(r, "external_connection_id");
  }
  if (r.external_uri && !metadata.externalUri) {
    metadata.externalUri = s(r, "external_uri");
  }
  return readRow(
    r,
    {
      str: "id kbId type name status createdAt updatedAt",
      truthyStr: "uri contentHash lastSyncedAt error",
    },
    { config: asRecord(r.config_json), metadata },
  );
};

export const mapSourceChunk = (r: DbRow): T.SourceChunkRecord =>
  readRow(
    r,
    { str: "id sourceId kbId content", num: "chunkIndex" },
    { metadata: asRecord(r.metadata_json) },
  );

export const mapChunkHit = (r: DbRow, minScore = 0): T.IndexedSourceChunkHit =>
  readRow(
    r,
    {
      str: "chunkId kbId workspaceId sourceId sourceName content",
      truthyStr: "sourceUri",
      num: "chunkIndex",
    },
    { score: minScore > 0 ? Math.max(minScore, n(r, "score")) : n(r, "score") },
  );

export const mapCompileJob = (r: DbRow): S.CompileJob =>
  readRow(r, {
    str: "id kbId workspaceId type status createdAt updatedAt",
    num: "progress",
    optNum: "totalPages completedPages",
    truthyStr: "currentStep message error startedAt finishedAt",
  });

export const mapAuditLog = (r: DbRow): T.AuditLogRecord =>
  readRow(
    r,
    {
      str: "id workspaceId authType actorRole action resourceType createdAt",
      nulStr: "actorKeyId actorUserId actorEmail resourceId requestId traceId",
    },
    { metadata: asRecord(r.metadata_json) },
  );

export const mapKbRun = (r: DbRow): T.KbRunRecord => {
  const prov = parseJsonValue<unknown>(r.initial_provenance_json);
  const st = s(r, "status");
  return readRow(
    r,
    {
      str: "id kbId workspaceId language createdAt updatedAt",
      truthyStr: "summary finishedAt",
    },
    {
      mode: s(r, "mode") === "incremental" ? "incremental" : "full",
      status: st === "finished" || st === "aborted" ? st : "active",
      initialProvenance: Array.isArray(prov)
        ? (prov as PersistedGeneratedProvenanceSnapshot)
        : [],
      plan: parseJsonValue<T.KbRunPlan>(r.plan_json) ?? null,
      completedPages: asStringArray(r.completed_pages_json),
    },
  );
};

export const mapSyncConnection = (r: DbRow): T.StoredSyncConnection =>
  readRow(
    r,
    {
      str: "id workspaceId kbId name type status syncMode encryptedConfig createdAt updatedAt",
      nulStr: "syncSchedule lastSyncAt lastSyncStatus errorMessage",
      bool: "autoCompile syncDeletions",
    },
    {
      lastSyncCursor: r.last_sync_cursor_json
        ? asRecord(r.last_sync_cursor_json)
        : null,
      lastSyncSummary: r.last_sync_summary_json
        ? asRecord(r.last_sync_summary_json)
        : null,
    },
  );

export const mapSyncRunLog = (r: DbRow): S.SyncRunLog =>
  readRow(r, {
    str: "id connectionId kbId workspaceId status trigger syncMode startedAt",
    num: "itemsAdded itemsUpdated itemsDeleted itemsSkipped driftIssueCount",
    nulStr: "compileJobId errorMessage traceId finishedAt",
  });

export const mapChatSession = (r: DbRow): S.ChatSession =>
  readRow(
    r,
    {
      str: "id workspaceId title createdAt updatedAt",
      nulStr: "actorKeyId actorUserId shareToken shareExpiresAt lastMessageAt",
      num: "messageCount",
      bool: "pinned",
    },
    {
      kbIds: asStringArray(r.kb_ids_json),
      activeProfile: toProfile(ns(r, "active_profile")) ?? "cross-kb",
    },
  );

export const mapChatMessage = (r: DbRow): S.ChatMessage => {
  const parts = parseJsonValue<unknown>(r.parts_json);
  const citations = parseJsonValue<unknown>(r.citations_json);
  const mode = ns(r, "mode");
  return readRow(
    r,
    {
      str: "id sessionId role plainText createdAt",
      nulStr: "parentMessageId traceId",
      nulNum: "inputTokens outputTokens latencyMs ttftMs",
      bool: "aborted",
    },
    {
      parts: Array.isArray(parts) ? parts : [],
      mode:
        mode === "claude-agent-sdk" || mode === "extractive-fallback"
          ? mode
          : null,
      profileUsed: toProfile(ns(r, "profile_used")),
      citations: Array.isArray(citations) ? citations : [],
    },
  );
};

export const mapChatFeedback = (r: DbRow): S.ChatFeedback => {
  const tags = parseJsonValue<unknown>(r.tags_json);
  return readRow(
    r,
    {
      str: "id workspaceId sessionId messageId rating governanceStatus createdAt updatedAt",
      nulStr: "actorKeyId actorUserId comment targetKbId targetPage",
    },
    { tags: Array.isArray(tags) ? tags : [] },
  );
};

export const mapKbProposal = (r: DbRow): S.KbProposal => {
  const warnings = parseJsonValue<unknown>(r.lint_warnings_json);
  const st = s(r, "status");
  return readRow(
    r,
    {
      str: "id kbId workspaceId path title summary proposedMarkdown diffText proposerKind createdAt updatedAt",
      nulStr:
        "baseVersionHash proposerUserId proposerEmail proposerKeyId reviewerUserId reviewerEmail reviewNote appliedCommitSha reviewedAt",
    },
    {
      status:
        st === "approved" || st === "rejected" || st === "superseded"
          ? st
          : "open",
      lintWarnings: Array.isArray(warnings) ? warnings : [],
      preflightSummary:
        parseJsonValue<S.KbProposalPreflightSummary>(
          r.preflight_summary_json,
        ) ?? null,
    },
  );
};

export const mapKbEmbedding = (r: DbRow): T.KbEmbeddingRecord =>
  readRow(
    r,
    {
      str: "id kbId targetId pagePath sectionAnchor model contentHash updatedAt",
      num: "dimensions",
    },
    {
      targetKind:
        s(r, "target_kind") === "source_chunk" ? "source_chunk" : "section",
      vectorBlob: toUint8Array(r.vector_blob),
    },
  );

export const mapKbFaq = (r: DbRow): S.KbFaq =>
  readRow(
    r,
    {
      str: "id kbId workspaceId question answer createdAt updatedAt",
      nulStr: "sourcePage createdBy",
      num: "hitCount",
      bool: "enabled",
    },
    {
      similarQuestions: asStringArray(r.similar_questions_json),
      tags: asStringArray(r.tags_json),
    },
  );

export const mapSectionHit = (
  r: DbRow,
  scoreOverride?: number,
): T.IndexedSectionHit =>
  readRow(
    r,
    {
      str: "kbId workspaceId page section ref title heading description excerpt prose",
    },
    {
      sourcePaths: asStringArray(r.source_paths ?? r.source_paths_json),
      score:
        scoreOverride ??
        (r.rank !== undefined ? Math.max(0.001, -n(r, "rank")) : n(r, "score")),
    },
  );

export const buildWorkspaceKbAggregates = (
  sourceRows: readonly DbRow[],
  claimRows: readonly DbRow[],
  latestJobRows: readonly DbRow[],
  lastCompleteRows: readonly DbRow[],
): Map<string, T.WorkspaceKbAggregate> => {
  const result = new Map<string, T.WorkspaceKbAggregate>();
  const ensure = (kbId: string) => {
    let agg = result.get(kbId);
    if (!agg) {
      agg = {
        kbId,
        sourceCount: 0,
        sourcesDigest: "empty",
        claimsPageCount: 0,
        claimsDigest: "empty",
        lastJobStatus: null,
        lastCompiledAt: null,
      };
      result.set(kbId, agg);
    }
    return agg;
  };
  const digest = (parts: string[]) =>
    new Bun.CryptoHasher("sha256")
      .update(parts.join("|"))
      .digest("hex")
      .slice(0, 16);

  const srcParts = new Map<string, string[]>();
  for (const r of sourceRows) {
    const kbId = s(r, "kb_id");
    ensure(kbId).sourceCount += 1;
    const list = srcParts.get(kbId) ?? [];
    list.push(
      `${s(r, "id")}:${ns(r, "content_hash") ?? ""}:${s(r, "updated_at")}`,
    );
    srcParts.set(kbId, list);
  }
  for (const [kbId, parts] of srcParts)
    ensure(kbId).sourcesDigest = digest(parts);

  const clmParts = new Map<string, string[]>();
  for (const r of claimRows) {
    const kbId = s(r, "kb_id");
    ensure(kbId).claimsPageCount += 1;
    const list = clmParts.get(kbId) ?? [];
    list.push(`${s(r, "page")}:${s(r, "updated_at")}`);
    clmParts.set(kbId, list);
  }
  for (const [kbId, parts] of clmParts)
    ensure(kbId).claimsDigest = digest(parts);

  for (const r of latestJobRows)
    ensure(s(r, "kb_id")).lastJobStatus = s(r, "status");
  for (const r of lastCompleteRows) {
    ensure(s(r, "kb_id")).lastCompiledAt = ns(r, "compiled_at");
  }
  return result;
};

export const buildWorkspaceUsageSummary = (
  params: {
    workspaceId: string;
    periodDays: number;
    monthlyQuotaTokens: number;
  },
  kindRows: readonly DbRow[],
  kbRows: readonly DbRow[],
): S.WorkspaceUsageSummary => {
  let totalEvents = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalTokens = 0;
  const byKind: S.UsageKindBreakdown[] = [];
  for (const r of kindRows) {
    const count = n(r, "count");
    const inputTokens = n(r, "input_tokens");
    const outputTokens = n(r, "output_tokens");
    const rowTotal = n(r, "total_tokens");
    totalEvents += count;
    totalInputTokens += inputTokens;
    totalOutputTokens += outputTokens;
    totalTokens += rowTotal;
    const kind = s(r, "kind");
    if ((USAGE_EVENT_KINDS as readonly string[]).includes(kind)) {
      byKind.push({
        kind: kind as S.UsageEventKind,
        count,
        inputTokens,
        outputTokens,
        totalTokens: rowTotal,
      });
    }
  }
  byKind.sort(
    (a, c) => c.totalTokens - a.totalTokens || a.kind.localeCompare(c.kind),
  );
  const byKb = kbRows.flatMap((r) => {
    const kbId = ns(r, "kb_id");
    return kbId
      ? [
          {
            kbId,
            totalEvents: n(r, "total_events"),
            totalTokens: n(r, "total_tokens"),
          },
        ]
      : [];
  });
  const monthlyQuotaTokens = Math.max(0, Math.trunc(params.monthlyQuotaTokens));
  return {
    workspaceId: params.workspaceId,
    periodDays: params.periodDays,
    totalEvents,
    totalInputTokens,
    totalOutputTokens,
    totalTokens,
    monthlyQuotaTokens,
    quotaExceeded: monthlyQuotaTokens > 0 && totalTokens >= monthlyQuotaTokens,
    byKind,
    byKb,
  };
};
