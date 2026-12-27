import { rm } from "node:fs/promises";
import path from "node:path";
import { GitOkfStorage, OKF_VERSION } from "@okf-kb/okf-core";
import type { DocreaderPage } from "@okf-kb/shared";
import { LocalObjectStore, type ObjectStore } from "./object-store.js";

export interface StoredSourceDocument {
  sourceId: string;
  markdown: string;
  pages: DocreaderPage[];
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

  kbRootDir(kbId: string): string {
    return path.join(this.dataDir, "kbs", kbId);
  }

  sourceObjectKey(kbId: string, sourceId: string): string {
    return `sources/${kbId}/${sourceId}.json`;
  }

  rawArtifactObjectKey(
    kbId: string,
    sourceId: string,
    filename: string,
  ): string {
    const safeName =
      path.basename(filename).replace(/[^A-Za-z0-9._-]+/gu, "_") || "raw.bin";
    return `raw/${kbId}/${sourceId}/${safeName}`;
  }

  getKbStorage(kbId: string): GitOkfStorage {
    const existing = this.storages.get(kbId);
    if (existing) return existing;
    const created = new GitOkfStorage({
      rootDir: this.kbRootDir(kbId),
      defaultAuthorName: "OKF KB Platform",
      defaultAuthorEmail: "bot@okf-kb.local",
      defaultBranch: "main",
    });
    this.storages.set(kbId, created);
    return created;
  }

  attachRedisSync(hooks: HeadShaRedisSyncHooks | null): void {
    this.redisSync = hooks;
  }

  async initializeKbStorage(kbId: string): Promise<GitOkfStorage> {
    const storage = this.getKbStorage(kbId);
    await storage.ensureInitialized();
    const hasIndex = await storage.exists("index.md");
    if (!hasIndex) {
      const revision = await storage.writeAndCommit(
        "index.md",
        `---\nokf_version: ${JSON.stringify(OKF_VERSION)}\n---\n\n# Files\n`,
        { message: "Initialize OKF v0.3 knowledge base" },
      );
      if (revision?.sha) {
        this.setHeadSha(kbId, revision.sha);
      }
    }
    return storage;
  }

  async getCachedHeadSha(kbId: string): Promise<string> {
    if (!this.redisSync) {
      const cached = this.headShaCache.get(kbId);
      if (cached !== undefined) return cached;
    }

    const pending = this.headShaInFlight.get(kbId);
    if (pending) return pending;

    const promise: Promise<string> = Promise.resolve().then(async () => {
      try {
        if (this.redisSync) {
          const remoteSha = await this.redisSync.get(kbId).catch(() => null);
          if (remoteSha) {
            if (this.headShaInFlight.get(kbId) === promise) {
              this.headShaCache.set(kbId, remoteSha);
            }
            return remoteSha;
          }
          const sha = (await this.getKbStorage(kbId).getHeadSha()) ?? "empty";
          if (this.headShaInFlight.get(kbId) === promise) {
            this.headShaCache.set(kbId, sha);
            void this.redisSync.set(kbId, sha).catch(() => undefined);
          }
          return sha;
        }
        const sha = (await this.getKbStorage(kbId).getHeadSha()) ?? "empty";
        if (this.headShaInFlight.get(kbId) === promise) {
          this.headShaCache.set(kbId, sha);
        }
        return sha;
      } finally {
        if (this.headShaInFlight.get(kbId) === promise) {
          this.headShaInFlight.delete(kbId);
        }
      }
    });

    this.headShaInFlight.set(kbId, promise);
    return promise;
  }

  setHeadSha(kbId: string, sha: string | null | undefined): void {
    this.headShaInFlight.delete(kbId);
    if (sha) {
      this.headShaCache.set(kbId, sha);
      if (this.redisSync) {
        void this.redisSync.set(kbId, sha).catch(() => undefined);
      }
    } else {
      this.headShaCache.delete(kbId);
      if (this.redisSync) {
        void this.redisSync.del(kbId).catch(() => undefined);
      }
    }
  }

  invalidateHeadSha(kbId: string): void {
    this.headShaInFlight.delete(kbId);
    this.headShaCache.delete(kbId);
    if (this.redisSync) {
      void this.redisSync.del(kbId).catch(() => undefined);
    }
  }

  applyRemoteHeadSha(kbId: string, sha: string | null): void {
    this.headShaInFlight.delete(kbId);
    if (sha) {
      this.headShaCache.set(kbId, sha);
    } else {
      this.headShaCache.delete(kbId);
    }
  }

  async removeKbStorage(kbId: string): Promise<void> {
    this.storages.delete(kbId);
    this.invalidateHeadSha(kbId);
    await Promise.all([
      rm(this.kbRootDir(kbId), { recursive: true, force: true }),
      rm(path.join(this.dataDir, "repos", kbId), {
        recursive: true,
        force: true,
      }),
      this.objectStore.deletePrefix(`sources/${kbId}`),
      this.objectStore.deletePrefix(`raw/${kbId}`),
    ]);
  }

  async saveRawSourceArtifact(
    kbId: string,
    sourceId: string,
    filename: string,
    data: string | Uint8Array,
    contentType?: string,
  ): Promise<string> {
    const key = this.rawArtifactObjectKey(kbId, sourceId, filename);
    await this.objectStore.put(key, data, contentType);
    return key;
  }

  async saveSourceDocument(
    kbId: string,
    doc: StoredSourceDocument,
  ): Promise<void> {
    await this.objectStore.put(
      this.sourceObjectKey(kbId, doc.sourceId),
      JSON.stringify(doc, null, 2),
      "application/json",
    );
  }

  async readSourceDocument(
    kbId: string,
    sourceId: string,
  ): Promise<StoredSourceDocument | null> {
    const raw = await this.objectStore.getText(
      this.sourceObjectKey(kbId, sourceId),
    );
    if (!raw) return null;
    try {
      return JSON.parse(raw) as StoredSourceDocument;
    } catch {
      return null;
    }
  }

  async deleteSourceDocument(kbId: string, sourceId: string): Promise<void> {
    const existing = await this.readSourceDocument(kbId, sourceId);
    await Promise.all([
      this.objectStore.delete(this.sourceObjectKey(kbId, sourceId)),
      ...(existing?.rawObjectKey
        ? [this.objectStore.delete(existing.rawObjectKey)]
        : []),
      rm(path.join(this.dataDir, "repos", kbId, sourceId), {
        recursive: true,
        force: true,
      }),
    ]);
  }
}
