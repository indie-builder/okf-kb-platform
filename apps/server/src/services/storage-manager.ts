import { rm } from "node:fs/promises";
import path from "node:path";
import { GitOkfStorage, OKF_VERSION } from "@okf-kb/okf-core";
import type * as S from "@okf-kb/shared";
import type { DatabaseStore } from "../db/types.js";
import { LocalObjectStore, type ObjectStore } from "./object-store.js";

export interface StoredSourceDocument {
  sourceId: string;
  markdown: string;
  pages: S.DocreaderPage[];
  contentHash: string;
  uri?: string;
  repoRoot?: string;
  rawObjectKey?: string;
}
export interface HeadShaRedisSyncHooks {
  get: (kbId: string) => Promise<string | null>;
  set: (kbId: string, sha: string) => Promise<void>;
  del: (kbId: string) => Promise<void>;
}

const rmrf = (p: string) => rm(p, { recursive: true, force: true });
const noop = () => undefined;
const INIT_INDEX = `---\nokf_version: ${JSON.stringify(OKF_VERSION)}\n---\n\n# Files\n`;
const sanitizeVersionKey = (versionKey?: string) => {
  const safe = (versionKey ?? "")
    .trim()
    .replace(/[^A-Za-z0-9_-]+/gu, "_")
    .replace(/^_+|_+$/gu, "");
  return safe || undefined;
};
export const sourceDocKeyFromMetadata = (
  metadata?: Record<string, unknown> | null,
): string | undefined => {
  const key = metadata?.sourceDocObjectKey;
  return typeof key === "string" && key.trim() ? key.trim() : undefined;
};

export interface ResolvedSourceDocument {
  source: S.DataSource;
  document: StoredSourceDocument;
}

const hasContentHashMismatch = (
  src: S.DataSource,
  doc: StoredSourceDocument,
) => {
  const expected = src.contentHash?.trim();
  if (!expected) return false;
  const actual = doc.contentHash?.trim();
  return !actual || actual !== expected;
};

export async function readSourceDocumentWithRetry(
  db: Pick<DatabaseStore, "getDataSource">,
  sm: StorageManager,
  kbId: string,
  src: S.DataSource,
  maxRetries = 2,
): Promise<ResolvedSourceDocument | null> {
  let prevKey = sourceDocKeyFromMetadata(src.metadata);
  const first = await sm.readSourceDocument(kbId, src.id, prevKey);
  if (first && !hasContentHashMismatch(src, first)) {
    return { source: src, document: first };
  }
  let lastRead: ResolvedSourceDocument | null = first
    ? { source: src, document: first }
    : null;
  for (let attempt = 0; attempt < maxRetries; attempt += 1) {
    const latest = await db.getDataSource(kbId, src.id);
    if (!latest) return null;
    const nextKey = sourceDocKeyFromMetadata(latest.metadata);
    if (!lastRead && nextKey === prevKey) return null;
    prevKey = nextKey;
    const nextDoc = await sm.readSourceDocument(kbId, latest.id, nextKey);
    if (nextDoc) {
      if (!hasContentHashMismatch(latest, nextDoc)) {
        return { source: latest, document: nextDoc };
      }
      lastRead = { source: latest, document: nextDoc };
    }
  }
  if (!lastRead) return null;
  return {
    source: {
      ...lastRead.source,
      contentHash: lastRead.document.contentHash?.trim() || undefined,
    },
    document: lastRead.document,
  };
}

export class StorageManager {
  readonly dataDir: string;
  readonly objectStore: ObjectStore;
  private readonly storages = new Map<string, GitOkfStorage>();
  private readonly headShaCache = new Map<string, string>();
  private readonly headShaInFlight = new Map<string, Promise<string>>();
  private redisSync: HeadShaRedisSyncHooks | null = null;
  constructor(dataDir: string, objectStore?: ObjectStore) {
    this.dataDir = path.resolve(dataDir);
    this.objectStore =
      objectStore ?? new LocalObjectStore(path.join(this.dataDir, "objects"));
  }
  kbRootDir = (kbId: string) => path.join(this.dataDir, "kbs", kbId);
  sourceObjectKey = (kbId: string, id: string, versionKey?: string) => {
    const safeVer = sanitizeVersionKey(versionKey);
    return safeVer
      ? `sources/${kbId}/${id}.${safeVer}.json`
      : `sources/${kbId}/${id}.json`;
  };
  rawArtifactObjectKey = (
    kbId: string,
    id: string,
    name: string,
    versionKey?: string,
  ) => {
    const safeFilename =
      path.basename(name).replace(/[^A-Za-z0-9._-]+/gu, "_") || "raw.bin";
    const safeVer = sanitizeVersionKey(versionKey);
    return safeVer
      ? `raw/${kbId}/${id}/${safeVer}/${safeFilename}`
      : `raw/${kbId}/${id}/${safeFilename}`;
  };
  attachRedisSync = (h: HeadShaRedisSyncHooks | null) => {
    this.redisSync = h;
  };
  getKbStorage(kbId: string) {
    const s =
      this.storages.get(kbId) ??
      new GitOkfStorage({
        rootDir: this.kbRootDir(kbId),
        defaultAuthorName: "OKF KB Platform",
        defaultAuthorEmail: "bot@okf-kb.local",
        defaultBranch: "main",
      });
    this.storages.set(kbId, s);
    return s;
  }
  async initializeKbStorage(kbId: string) {
    const s = this.getKbStorage(kbId);
    await s.ensureInitialized();
    if (!(await s.exists("index.md"))) {
      const rev = await s.writeAndCommit("index.md", INIT_INDEX, {
        message: "Initialize OKF v0.3 knowledge base",
      });
      if (rev?.sha) this.setHeadSha(kbId, rev.sha);
    }
    return s;
  }
  async getCachedHeadSha(kbId: string): Promise<string> {
    const rs = this.redisSync;
    if (!rs && this.headShaCache.has(kbId)) return this.headShaCache.get(kbId)!;
    const pending = this.headShaInFlight.get(kbId);
    if (pending) return pending;
    const p = Promise.resolve().then(async () => {
      try {
        const remote = rs ? await rs.get(kbId).catch(() => null) : null;
        const sha =
          remote || ((await this.getKbStorage(kbId).getHeadSha()) ?? "empty");
        if (this.headShaInFlight.get(kbId) === p) {
          this.headShaCache.set(kbId, sha);
          if (!remote && rs) void rs.set(kbId, sha).catch(noop);
        }
        return sha;
      } finally {
        if (this.headShaInFlight.get(kbId) === p)
          this.headShaInFlight.delete(kbId);
      }
    });
    this.headShaInFlight.set(kbId, p);
    return p;
  }
  setHeadSha(kbId: string, sha: string | null | undefined) {
    this.applyRemoteHeadSha(kbId, sha ?? null);
    const rs = this.redisSync;
    if (rs) void (sha ? rs.set(kbId, sha) : rs.del(kbId)).catch(noop);
  }
  invalidateHeadSha = (kbId: string) => this.setHeadSha(kbId, null);
  applyRemoteHeadSha(kbId: string, sha: string | null) {
    this.headShaInFlight.delete(kbId);
    if (sha) this.headShaCache.set(kbId, sha);
    else this.headShaCache.delete(kbId);
  }
  async removeKbStorage(kbId: string) {
    this.storages.delete(kbId);
    this.invalidateHeadSha(kbId);
    const os = this.objectStore;
    await Promise.all([
      rmrf(this.kbRootDir(kbId)),
      rmrf(path.join(this.dataDir, "repos", kbId)),
      os.deletePrefix(`sources/${kbId}`),
      os.deletePrefix(`raw/${kbId}`),
    ]);
  }
  async saveRawSourceArtifact(
    kbId: string,
    sourceId: string,
    filename: string,
    content: string | Buffer | Uint8Array,
    mimeType?: string,
    versionKey?: string,
  ): Promise<string> {
    const key = this.rawArtifactObjectKey(kbId, sourceId, filename, versionKey);
    await this.objectStore.put(key, content, mimeType);
    return key;
  }
  async deleteObjectKey(key: string): Promise<void> {
    const trimmed = key.trim();
    if (!trimmed) return;
    await Promise.resolve()
      .then(() => this.objectStore.delete(trimmed))
      .catch(noop);
  }
  async saveSourceDocument(
    kbId: string,
    doc: StoredSourceDocument,
    versionKey?: string,
  ): Promise<string> {
    const key = this.sourceObjectKey(kbId, doc.sourceId, versionKey);
    await this.objectStore.put(
      key,
      JSON.stringify(doc, null, 2),
      "application/json",
    );
    return key;
  }
  async readSourceDocument(
    kbId: string,
    sourceId: string,
    docObjectKey?: string,
  ): Promise<StoredSourceDocument | null> {
    const key = docObjectKey?.trim() || this.sourceObjectKey(kbId, sourceId);
    const raw = await this.objectStore.getText(key);
    try {
      return raw ? (JSON.parse(raw) as StoredSourceDocument) : null;
    } catch {
      return null;
    }
  }
  async deleteSourceDocument(
    kbId: string,
    sourceId: string,
    docObjectKey?: string,
    rawObjectKey?: string,
  ): Promise<void> {
    const cur = await this.readSourceDocument(kbId, sourceId, docObjectKey);
    const keys = new Set<string>([this.sourceObjectKey(kbId, sourceId)]);
    const docKey = docObjectKey?.trim();
    if (docKey) keys.add(docKey);
    const rawKey = rawObjectKey?.trim();
    if (rawKey) keys.add(rawKey);
    const curRawKey = cur?.rawObjectKey?.trim();
    if (curRawKey) keys.add(curRawKey);
    await Promise.all([
      ...[...keys].map((k) => this.objectStore.delete(k)),
      rmrf(path.join(this.dataDir, "repos", kbId, sourceId)),
    ]);
  }
}
