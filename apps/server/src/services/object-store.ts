import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { S3Client } from "bun";
import type { ServerConfig } from "../config.js";

export interface ObjectStoreHealth {
  ok: boolean;
  backend: "local" | "s3";
  configured: boolean;
  bucket?: string;
  endpoint?: string;
  latencyMs?: number;
  detail?: string;
}
export interface ObjectStore {
  readonly backend: "local" | "s3";
  readonly bucket?: string;
  put(key: string, data: string | Uint8Array, ct?: string): Promise<void>;
  getText(key: string): Promise<string | null>;
  getBytes(key: string): Promise<Uint8Array | null>;
  exists(key: string): Promise<boolean>;
  delete(key: string): Promise<void>;
  deletePrefix(prefix: string): Promise<void>;
  healthCheck(): ObjectStoreHealth | Promise<ObjectStoreHealth>;
}
export interface BunS3ObjectStoreOptions {
  bucket: string;
  endpoint?: string;
  region?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
}

const normKey = (k: string) => {
  const c = path.posix
    .normalize(k.replaceAll("\\", "/").replace(/^\/+/u, ""))
    .replace(/^\/+/u, "");
  if (!c || c === "." || c.startsWith("../"))
    throw new Error(`Invalid object store key: ${k}`);
  return c;
};
const MISSING_OBJECT_CODES = new Set([
  "ENOENT",
  "NoSuchKey",
  "NotFound",
  "404",
]);

export function isMissingObjectError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const rec = err as Record<string, unknown>;
  if (typeof rec.code === "string" && MISSING_OBJECT_CODES.has(rec.code))
    return true;
  if (typeof rec.name === "string" && MISSING_OBJECT_CODES.has(rec.name))
    return true;
  if (rec.statusCode === 404 || rec.status === 404) return true;
  const meta = rec.$metadata;
  if (
    typeof meta === "object" &&
    meta !== null &&
    (meta as Record<string, unknown>).httpStatusCode === 404
  )
    return true;
  return (
    rec.cause !== undefined &&
    rec.cause !== err &&
    isMissingObjectError(rec.cause)
  );
}

type RFile = {
  exists(): Promise<boolean>;
  text(): Promise<string>;
  bytes(): Promise<Uint8Array>;
};
const rText = async (f: RFile): Promise<string | null> => {
  try {
    return (await f.exists()) ? await f.text() : null;
  } catch (err) {
    if (isMissingObjectError(err)) return null;
    throw err;
  }
};
const rBytes = async (f: RFile): Promise<Uint8Array | null> => {
  try {
    return (await f.exists()) ? await f.bytes() : null;
  } catch (err) {
    if (isMissingObjectError(err)) return null;
    throw err;
  }
};
const opt = <T extends object>(o: T) =>
  Object.fromEntries(
    Object.entries(o).filter(([, v]) => Boolean(v)),
  ) as Partial<T>;

export class LocalObjectStore implements ObjectStore {
  readonly backend = "local" as const;
  private readonly rootDir: string;
  constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
  }
  private res(k: string) {
    const full = path.resolve(this.rootDir, normKey(k));
    const rel = path.relative(this.rootDir, full);
    if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel))
      throw new Error(`Object store key escapes root: ${k}`);
    return full;
  }
  async put(k: string, d: string | Uint8Array) {
    const t = this.res(k);
    await mkdir(path.dirname(t), { recursive: true });
    await Bun.write(t, d);
  }
  getText = (k: string) => rText(Bun.file(this.res(k)));
  getBytes = (k: string) => rBytes(Bun.file(this.res(k)));
  exists = (k: string) => Bun.file(this.res(k)).exists();
  delete = async (k: string) => rm(this.res(k), { force: true });
  deletePrefix = async (p: string) =>
    rm(this.res(p), { recursive: true, force: true });
  healthCheck = (): ObjectStoreHealth => ({
    ok: true,
    backend: "local",
    configured: false,
    detail: "local_filesystem",
  });
}

export class BunS3ObjectStore implements ObjectStore {
  readonly backend = "s3" as const;
  readonly bucket: string;
  private readonly endpoint?: string;
  private readonly client: S3Client;
  constructor(o: BunS3ObjectStoreOptions) {
    this.bucket = o.bucket;
    this.endpoint = o.endpoint;
    this.client = new S3Client(opt(o));
  }
  put = async (k: string, d: string | Uint8Array, ct?: string) => {
    await this.client.write(normKey(k), d, ct ? { type: ct } : undefined);
  };
  getText = (k: string) => rText(this.client.file(normKey(k)));
  getBytes = (k: string) => rBytes(this.client.file(normKey(k)));
  exists = (k: string) => this.client.file(normKey(k)).exists();
  delete = async (k: string) => this.client.delete(normKey(k));
  async deletePrefix(prefix: string) {
    const c = normKey(prefix);
    const p = c.endsWith("/") ? c : `${c}/`;
    const seen = new Set<string>();
    let tok: string | undefined;
    let after: string | undefined;
    for (;;) {
      const q = tok
        ? { continuationToken: tok }
        : after
          ? { startAfter: after }
          : {};
      const page = await this.client.list({ prefix: p, maxKeys: 1000, ...q });
      const keys = (page.contents ?? []).map((x) => x.key).filter(Boolean);
      for (let i = 0; i < keys.length; i += 16)
        await Promise.all(
          keys.slice(i, i + 16).map((k) => this.client.delete(k)),
        );
      if (!page.isTruncated || !keys.length) break;
      const next = page.nextContinuationToken;
      if (next) {
        if (seen.has(next)) break;
        seen.add(next);
        tok = next;
      } else {
        const last = keys.at(-1);
        if (!last || last === after) break;
        after = last;
      }
    }
  }
  async healthCheck(): Promise<ObjectStoreHealth> {
    const t0 = performance.now();
    const res = (ok: boolean, detail?: string): ObjectStoreHealth => ({
      ok,
      backend: "s3",
      configured: true,
      bucket: this.bucket,
      latencyMs: Math.round((performance.now() - t0) * 100) / 100,
      ...opt({ endpoint: this.endpoint, detail }),
    });
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const timeout = new Promise<never>((_, rej) => {
        timer = setTimeout(
          () => rej(new Error("S3 health probe timed out after 3000ms.")),
          3000,
        );
      });
      await Promise.race([this.client.list({ maxKeys: 1 }), timeout]);
      return res(true);
    } catch (e) {
      return res(false, e instanceof Error ? e.message : String(e));
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

export const createObjectStore = (c: ServerConfig): ObjectStore =>
  c.s3Bucket
    ? new BunS3ObjectStore({
        bucket: c.s3Bucket,
        endpoint: c.s3Endpoint,
        region: c.s3Region,
        accessKeyId: c.s3AccessKeyId,
        secretAccessKey: c.s3SecretAccessKey,
      })
    : new LocalObjectStore(path.join(c.dataDir, "objects"));
