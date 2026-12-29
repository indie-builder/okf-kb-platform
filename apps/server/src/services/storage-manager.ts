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

const rmrf = (p: string) => rm(p, { recursive: true, force: true });
const noop = () => undefined;
const INIT_INDEX = `---\nokf_version: ${JSON.stringify(OKF_VERSION)}\n---\n\n# Files\n`;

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
  sourceObjectKey = (kbId: string, id: string) => `sources/${kbId}/${id}.json`;
  rawArtifactObjectKey = (kbId: string, id: string, name: string) =>
    `raw/${kbId}/${id}/${path.basename(name).replace(/[^A-Za-z0-9._-]+/gu, "_") || "raw.bin"}`;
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
    id: string,
    name: string,
    data: string | Uint8Array,
    ct?: string,
  ) {
    const key = this.rawArtifactObjectKey(kbId, id, name);
    await this.objectStore.put(key, data, ct);
    return key;
  }
  saveSourceDocument = (kbId: string, doc: StoredSourceDocument) =>
    this.objectStore.put(
      this.sourceObjectKey(kbId, doc.sourceId),
      JSON.stringify(doc, null, 2),
      "application/json",
    );
  async readSourceDocument(
    kbId: string,
    id: string,
  ): Promise<StoredSourceDocument | null> {
    const raw = await this.objectStore.getText(this.sourceObjectKey(kbId, id));
    try {
      return raw ? (JSON.parse(raw) as StoredSourceDocument) : null;
    } catch {
      return null;
    }
  }
  async deleteSourceDocument(kbId: string, id: string) {
    const cur = await this.readSourceDocument(kbId, id);
    const os = this.objectStore;
    const ops = [
      os.delete(this.sourceObjectKey(kbId, id)),
      rmrf(path.join(this.dataDir, "repos", kbId, id)),
    ];
    if (cur?.rawObjectKey) ops.push(os.delete(cur.rawObjectKey));
    await Promise.all(ops);
  }
}
