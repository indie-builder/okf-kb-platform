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
  detail?: string;
}

export interface ObjectStore {
  readonly backend: "local" | "s3";
  readonly bucket?: string;
  put(
    key: string,
    data: string | Uint8Array,
    contentType?: string,
  ): Promise<void>;
  getText(key: string): Promise<string | null>;
  getBytes(key: string): Promise<Uint8Array | null>;
  exists(key: string): Promise<boolean>;
  delete(key: string): Promise<void>;
  healthCheck(): ObjectStoreHealth;
}

function normalizeObjectKey(key: string): string {
  const cleaned = path.posix
    .normalize(key.replaceAll("\\", "/").replace(/^\/+/u, ""))
    .replace(/^\/+/u, "");
  if (!cleaned || cleaned === "." || cleaned.startsWith("../")) {
    throw new Error(`Invalid object store key: ${key}`);
  }
  return cleaned;
}

export class LocalObjectStore implements ObjectStore {
  readonly backend = "local" as const;
  private readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
  }

  private resolvePath(key: string): string {
    const clean = normalizeObjectKey(key);
    const full = path.resolve(this.rootDir, clean);
    const relative = path.relative(this.rootDir, full);
    if (
      relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      throw new Error(`Object store key escapes root: ${key}`);
    }
    return full;
  }

  async put(key: string, data: string | Uint8Array): Promise<void> {
    const target = this.resolvePath(key);
    await mkdir(path.dirname(target), { recursive: true });
    await Bun.write(target, data);
  }

  async getText(key: string): Promise<string | null> {
    const file = Bun.file(this.resolvePath(key));
    if (!(await file.exists())) return null;
    return file.text();
  }

  async getBytes(key: string): Promise<Uint8Array | null> {
    const file = Bun.file(this.resolvePath(key));
    if (!(await file.exists())) return null;
    return file.bytes();
  }

  async exists(key: string): Promise<boolean> {
    return Bun.file(this.resolvePath(key)).exists();
  }

  async delete(key: string): Promise<void> {
    await rm(this.resolvePath(key), { force: true });
  }

  async deletePrefix(prefix: string): Promise<void> {
    await rm(this.resolvePath(prefix), { recursive: true, force: true });
  }

  healthCheck(): ObjectStoreHealth {
    return {
      ok: true,
      backend: "local",
      configured: false,
      detail: "local_filesystem",
    };
  }
}

export interface BunS3ObjectStoreOptions {
  bucket: string;
  endpoint?: string;
  region?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
}

export class BunS3ObjectStore implements ObjectStore {
  readonly backend = "s3" as const;
  readonly bucket: string;
  private readonly endpoint?: string;
  private readonly client: S3Client;

  constructor(options: BunS3ObjectStoreOptions) {
    this.bucket = options.bucket;
    this.endpoint = options.endpoint;
    this.client = new S3Client({
      bucket: options.bucket,
      ...(options.endpoint ? { endpoint: options.endpoint } : {}),
      ...(options.region ? { region: options.region } : {}),
      ...(options.accessKeyId ? { accessKeyId: options.accessKeyId } : {}),
      ...(options.secretAccessKey
        ? { secretAccessKey: options.secretAccessKey }
        : {}),
    });
  }

  async put(
    key: string,
    data: string | Uint8Array,
    contentType?: string,
  ): Promise<void> {
    const clean = normalizeObjectKey(key);
    await this.client.write(
      clean,
      data,
      contentType ? { type: contentType } : undefined,
    );
  }

  async getText(key: string): Promise<string | null> {
    const clean = normalizeObjectKey(key);
    const file = this.client.file(clean);
    if (!(await file.exists())) return null;
    return file.text();
  }

  async getBytes(key: string): Promise<Uint8Array | null> {
    const clean = normalizeObjectKey(key);
    const file = this.client.file(clean);
    if (!(await file.exists())) return null;
    return file.bytes();
  }

  async exists(key: string): Promise<boolean> {
    return this.client.file(normalizeObjectKey(key)).exists();
  }

  async delete(key: string): Promise<void> {
    await this.client.delete(normalizeObjectKey(key));
  }

  healthCheck(): ObjectStoreHealth {
    return {
      ok: true,
      backend: "s3",
      configured: true,
      bucket: this.bucket,
      ...(this.endpoint ? { endpoint: this.endpoint } : {}),
    };
  }
}

export function createObjectStore(config: ServerConfig): ObjectStore {
  if (config.s3Bucket) {
    return new BunS3ObjectStore({
      bucket: config.s3Bucket,
      endpoint: config.s3Endpoint,
      region: config.s3Region,
      accessKeyId: config.s3AccessKeyId,
      secretAccessKey: config.s3SecretAccessKey,
    });
  }
  return new LocalObjectStore(path.join(config.dataDir, "objects"));
}
