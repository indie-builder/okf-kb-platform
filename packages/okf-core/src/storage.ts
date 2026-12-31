import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import {
  access,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { PageDiff, PageRevision } from "@okf-kb/shared";
const execFileAsync = promisify(execFile);
const px = path.posix;
const SAFE_REF = /^(?:[0-9a-fA-F]{4,64}|HEAD(?:~\d+)?)$/u;
const SHA_RE = /^[0-9a-f]{40,64}$/iu;
const BAD_BRANCH_CHARS_RE = /[~^:?*[\]\\]/u;
const STRICT_BASE64_RE =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;
const UTF8_STRICT_DECODER = new TextDecoder("utf-8", {
  fatal: true,
  ignoreBOM: true,
});
const hasControlOrSpace = (s: string) =>
  /\s/u.test(s) ||
  [...s].some((ch) => {
    const c = ch.codePointAt(0) ?? 0;
    return c <= 0x1f || c === 0x7f;
  });
type BunFileHandle = {
  text(): Promise<string>;
  bytes?(): Promise<Uint8Array>;
};
type BunFileReader = (p: string) => BunFileHandle;
const bunFile = (() => {
  const b = (globalThis as { Bun?: { file?: unknown } }).Bun;
  return typeof b?.file === "function" ? (b.file as BunFileReader) : undefined;
})();
const readText = (p: string) =>
  bunFile ? bunFile(p).text() : readFile(p, "utf8");
const readRawBytes = async (p: string): Promise<Uint8Array> => {
  if (bunFile) {
    const h = bunFile(p);
    if (typeof h.bytes === "function") return h.bytes();
  }
  return new Uint8Array(await readFile(p));
};
const existsFs = (p: string) =>
  access(p).then(
    () => true,
    () => false,
  );
const isAlreadyExists = (e: unknown) =>
  typeof e === "object" &&
  e !== null &&
  "code" in e &&
  String((e as { code?: unknown }).code) === "EEXIST";
const GIT_CE_VALID = 0x8000;
const GIT_CE_INTENT_TO_ADD = 0x20000000;
const GIT_CE_SKIP_WORKTREE = 0x40000000;
const isEnoent = (e: unknown) =>
  typeof e === "object" &&
  e !== null &&
  "code" in e &&
  String((e as { code?: unknown }).code) === "ENOENT";
const toError = (e: unknown): Error =>
  e instanceof Error ? e : new Error(String(e));
export const isMissing = (e: unknown) =>
  typeof e === "object" &&
  e !== null &&
  "code" in e &&
  ["ENOENT", "ENOTDIR"].includes(String((e as { code?: unknown }).code));
export function isLosslessUtf8(bytes: Uint8Array): boolean {
  if (bytes.includes(0)) return false;
  try {
    const decoded = UTF8_STRICT_DECODER.decode(bytes);
    const reencoded = Buffer.from(decoded, "utf8");
    return (
      reencoded.length === bytes.length &&
      Buffer.compare(reencoded, bytes) === 0
    );
  } catch {
    return false;
  }
}
export function decodeStrictBase64(raw: string): Uint8Array {
  if (typeof raw !== "string" || !STRICT_BASE64_RE.test(raw)) {
    throw new Error("Invalid base64 payload.");
  }
  const buf = Buffer.from(raw, "base64");
  if (buf.toString("base64") !== raw) {
    throw new Error("Non-canonical base64 payload.");
  }
  return new Uint8Array(buf);
}
export function validateRawBundlePath(raw: string): string {
  if (typeof raw !== "string" || !raw || raw.trim() !== raw) {
    throw new Error(`Invalid bundle path: ${String(raw)}`);
  }
  if (raw.includes("\0") || /[\r\n]/u.test(raw)) {
    throw new Error(`Invalid bundle path: ${raw}`);
  }
  if (
    raw.startsWith("/") ||
    raw.startsWith("\\") ||
    /^[A-Za-z]:[\\/]/u.test(raw)
  ) {
    throw new Error(`Invalid bundle path: ${raw}`);
  }
  const segs = raw.split(/[\\/]/u);
  if (
    segs.some(
      (seg) => !seg || seg === "." || seg === ".." || seg.startsWith("."),
    )
  ) {
    throw new Error(`Invalid bundle path: ${raw}`);
  }
  const normalized = segs.join("/");
  if (px.normalize(normalized) !== normalized) {
    throw new Error(`Invalid bundle path: ${raw}`);
  }
  return normalized;
}
export type CommittedTreeFile = {
  path: string;
  bytes: Uint8Array;
  sha256: string;
  encoding: "utf8" | "base64";
  text?: string;
};
export type CommittedTreeSnapshot = {
  headSha: string;
  files: CommittedTreeFile[];
};
export type OkfFileEntry = {
  path: string;
  isDir: boolean;
  size?: number;
  modifiedAt?: string;
};
export interface OkfStorageBackend {
  read(filePath: string): Promise<string>;
  readBytes?(filePath: string): Promise<Uint8Array>;
  write(filePath: string, content: string): Promise<void>;
  writeBytes?(filePath: string, data: Uint8Array): Promise<void>;
  delete(filePath: string): Promise<void>;
  list(dirPath?: string): Promise<OkfFileEntry[]>;
  listAllFiles?(dirPath?: string): Promise<string[]>;
  exists(filePath: string): Promise<boolean>;
}
export type GitCommitOptions = {
  message?: string;
  authorName?: string;
  authorEmail?: string;
};
export type GitBatchOptions = Omit<GitCommitOptions, "message"> & {
  extraPaths?: readonly string[];
};
type GitIndexEntry = {
  mode: string;
  oid: string;
  stage: string;
  path: string;
  intentToAdd: boolean;
  assumeUnchanged: boolean;
  skipWorktree: boolean;
};
type FileSnapshot =
  { kind: "file"; bytes: Uint8Array } | { kind: "missing" } | { kind: "dir" };
export type GitOkfStorageOptions = {
  rootDir: string;
  defaultAuthorName?: string;
  defaultAuthorEmail?: string;
  defaultBranch?: string;
};
export function normalizeVirtualPath(vp: string): string {
  if (vp.includes("\0")) throw new Error(`Invalid virtual path: ${vp}`);
  const raw = vp.replaceAll("\\", "/").trim();
  const stripped = raw.replace(/^\/+/u, "");
  const probe = px.normalize(stripped || ".");
  if (probe === ".." || probe.startsWith("../"))
    throw new Error(`Invalid virtual path: ${vp}`);
  const n = px.normalize(raw.startsWith("/") ? raw : `/${raw}`);
  if (!n.startsWith("/") || n === "/.." || n.startsWith("/../"))
    throw new Error(`Invalid virtual path: ${vp}`);
  return n.length > 1 && n.endsWith("/") ? n.slice(0, -1) : n;
}
export const normRel = (p: string) =>
  normalizeVirtualPath(p).replace(/^\/+/u, "");
const toRel = (p: string) => {
  const n = normalizeVirtualPath(p);
  return n === "/" ? "" : n.slice(1);
};
const reqRel = (p: string, msg: string) => {
  const r = toRel(p);
  if (!r) throw new Error(msg);
  return r;
};
const validBranch = (branch: string): string => {
  if (
    !branch ||
    branch === "@" ||
    branch.startsWith("-") ||
    branch.startsWith("/") ||
    branch.endsWith("/") ||
    branch.endsWith(".") ||
    branch.includes("..") ||
    branch.includes("//") ||
    branch.includes("@{") ||
    hasControlOrSpace(branch) ||
    BAD_BRANCH_CHARS_RE.test(branch) ||
    branch
      .split("/")
      .some((seg) => !seg || seg.startsWith(".") || seg.endsWith(".lock"))
  ) {
    throw new Error(`Invalid Git branch name: ${branch}`);
  }
  return branch;
};
const validBaseRef = (ref: string): string =>
  SAFE_REF.test(ref) ? ref : validBranch(ref);
const sanitizeCandidatePath = (fp: string, emptyMsg: string): string => {
  if (fp.includes("\0")) throw new Error(`Invalid file path: ${fp}`);
  const raw = fp.replaceAll("\\", "/").trim();
  const stripped = raw.replace(/^\/+/u, "");
  const probe = px.normalize(stripped || ".");
  if (probe === ".." || probe.startsWith("../"))
    throw new Error(`Path escapes storage root: ${fp}`);
  const rel = reqRel(fp, emptyMsg);
  if (rel === ".git" || rel.startsWith(".git/"))
    throw new Error(`Invalid storage file path: ${fp}`);
  return rel;
};
const insideRoot = (root: string, cand: string) => {
  const r = path.relative(root, cand);
  return (
    r === "" ||
    (r !== ".." && !r.startsWith(`..${path.sep}`) && !path.isAbsolute(r))
  );
};
export class FsOkfStorage implements OkfStorageBackend {
  readonly rootDir: string;
  constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
  }
  protected resolveContainedPath(vp: string) {
    const normalized = normalizeVirtualPath(vp);
    const relative = toRel(normalized);
    const absolute = relative
      ? path.resolve(this.rootDir, relative)
      : this.rootDir;
    if (!insideRoot(this.rootDir, absolute))
      throw new Error(`Path escapes storage root: ${vp}`);
    return { normalized, relative, absolute };
  }
  private async checkPathHierarchy(
    vp: string,
    opts: { allowMissing: boolean; requireLeaf?: boolean; emptyMsg?: string },
  ): Promise<{
    normalized: string;
    relative: string;
    absolute: string;
    realRoot: string;
    exists: boolean;
    isDir: boolean;
  }> {
    const { normalized, relative, absolute } = this.resolveContainedPath(vp);
    if (opts.requireLeaf && !relative) {
      throw new Error(opts.emptyMsg ?? `Invalid file path: ${vp}`);
    }
    const rootStat = await lstat(this.rootDir).catch((e) => {
      if (opts.allowMissing && isMissing(e)) return null;
      throw e;
    });
    if (!rootStat) {
      return {
        normalized,
        relative,
        absolute,
        realRoot: this.rootDir,
        exists: false,
        isDir: false,
      };
    }
    if (rootStat.isSymbolicLink()) {
      throw new Error(`Symbolic links are not allowed: ${vp}`);
    }
    const realRoot = await realpath(this.rootDir);
    if (!relative) {
      return {
        normalized,
        relative,
        absolute: realRoot,
        realRoot,
        exists: true,
        isDir: rootStat.isDirectory(),
      };
    }
    const segments = relative.split("/");
    let cur = realRoot;
    let leafStat: Awaited<ReturnType<typeof lstat>> | null = null;
    for (let i = 0; i < segments.length; i += 1) {
      cur = path.join(cur, segments[i]!);
      const st = await lstat(cur).catch((e) => {
        if (opts.allowMissing && isMissing(e)) return null;
        throw e;
      });
      if (!st) {
        return {
          normalized,
          relative,
          absolute: cur,
          realRoot,
          exists: false,
          isDir: false,
        };
      }
      if (st.isSymbolicLink()) {
        throw new Error(`Symbolic links are not allowed: ${vp}`);
      }
      if (i < segments.length - 1 && !st.isDirectory()) {
        if (opts.allowMissing) {
          return {
            normalized,
            relative,
            absolute: cur,
            realRoot,
            exists: false,
            isDir: false,
          };
        }
        throw Object.assign(
          new Error(`ENOTDIR: not a directory, lstat '${cur}'`),
          { code: "ENOTDIR" },
        );
      }
      if (i === segments.length - 1) leafStat = st;
    }
    const realLeaf = await realpath(cur);
    if (!insideRoot(realRoot, realLeaf)) {
      throw new Error(`Path escapes storage root via alias: ${vp}`);
    }
    return {
      normalized,
      relative,
      absolute: realLeaf,
      realRoot,
      exists: true,
      isDir: Boolean(leafStat?.isDirectory()),
    };
  }
  async readBytes(fp: string): Promise<Uint8Array> {
    const info = await this.checkPathHierarchy(fp, {
      allowMissing: false,
      requireLeaf: true,
      emptyMsg: "Cannot read storage root directory as a file.",
    });
    if (info.isDir) {
      throw Object.assign(
        new Error(`EISDIR: illegal operation on a directory, read '${fp}'`),
        { code: "EISDIR" },
      );
    }
    return readRawBytes(info.absolute);
  }
  async read(fp: string): Promise<string> {
    const info = await this.checkPathHierarchy(fp, {
      allowMissing: false,
      requireLeaf: true,
      emptyMsg: "Cannot read storage root directory as a file.",
    });
    if (info.isDir) {
      throw Object.assign(
        new Error(`EISDIR: illegal operation on a directory, read '${fp}'`),
        { code: "EISDIR" },
      );
    }
    return readText(info.absolute);
  }
  async writeBytes(fp: string, data: Uint8Array): Promise<void> {
    const { relative } = this.resolveContainedPath(fp);
    if (!relative) {
      throw new Error("Cannot write file content to storage root directory.");
    }
    const rootExisting = await lstat(this.rootDir).catch((e) => {
      if (isMissing(e)) return null;
      throw e;
    });
    if (rootExisting?.isSymbolicLink()) {
      throw new Error(`Symbolic links are not allowed: ${fp}`);
    }
    if (!rootExisting) {
      await mkdir(this.rootDir, { recursive: true });
    }
    const realRoot = await realpath(this.rootDir);
    const segments = relative.split("/");
    let cur = realRoot;
    for (let i = 0; i < segments.length - 1; i += 1) {
      cur = path.join(cur, segments[i]!);
      let st = await lstat(cur).catch((e) => {
        if (isMissing(e)) return null;
        throw e;
      });
      if (!st) {
        await mkdir(cur).catch((e) => {
          if (!isAlreadyExists(e)) throw e;
        });
        st = await lstat(cur);
      }
      if (st.isSymbolicLink()) {
        throw new Error(`Symbolic links are not allowed: ${fp}`);
      }
      if (!st.isDirectory()) {
        throw new Error(`Parent path is not a directory: ${fp}`);
      }
      const realAncestor = await realpath(cur);
      if (!insideRoot(realRoot, realAncestor)) {
        throw new Error(`Path escapes storage root via alias: ${fp}`);
      }
    }
    const leafAbs = path.join(cur, segments[segments.length - 1]!);
    const leafSt = await lstat(leafAbs).catch((e) => {
      if (isMissing(e)) return null;
      throw e;
    });
    if (leafSt) {
      if (leafSt.isSymbolicLink()) {
        throw new Error(`Symbolic links are not allowed: ${fp}`);
      }
      if (leafSt.isDirectory()) {
        throw new Error(`Cannot overwrite directory with file: ${fp}`);
      }
      const realLeaf = await realpath(leafAbs);
      if (!insideRoot(realRoot, realLeaf)) {
        throw new Error(`Path escapes storage root via alias: ${fp}`);
      }
    }
    await writeFile(leafAbs, data);
  }
  async write(fp: string, content: string): Promise<void> {
    await this.writeBytes(fp, Buffer.from(content, "utf8"));
  }
  async delete(fp: string): Promise<void> {
    const info = await this.checkPathHierarchy(fp, {
      allowMissing: true,
      requireLeaf: true,
      emptyMsg: "Cannot delete storage root directory.",
    });
    if (!info.exists) return;
    await rm(info.absolute, { force: true });
  }
  async list(dirPath = "/"): Promise<OkfFileEntry[]> {
    const info = await this.checkPathHierarchy(dirPath, {
      allowMissing: true,
    });
    if (!info.exists || !info.isDir) return [];
    const ds = await readdir(info.absolute, { withFileTypes: true }).catch(
      (e) => {
        if (isMissing(e)) return null;
        throw e;
      },
    );
    if (!ds) return [];
    const pre = info.normalized === "/" ? "/" : `${info.normalized}/`;
    const entries = (
      await Promise.all(
        ds.map(async (d): Promise<OkfFileEntry | null> => {
          if (d.isSymbolicLink() || (!d.isDirectory() && !d.isFile()))
            return null;
          const childAbs = path.join(info.absolute, d.name);
          const s = await lstat(childAbs);
          if (s.isSymbolicLink()) {
            throw new Error(`Symbolic links are not allowed: ${pre}${d.name}`);
          }
          const realChild = await realpath(childAbs);
          if (!insideRoot(info.realRoot, realChild)) {
            throw new Error(
              `Path escapes storage root via alias: ${pre}${d.name}`,
            );
          }
          return {
            path: `${pre}${d.name}`,
            isDir: s.isDirectory(),
            ...(s.isFile() ? { size: s.size } : {}),
            modifiedAt: s.mtime.toISOString(),
          };
        }),
      )
    ).filter((e): e is OkfFileEntry => e !== null);
    return entries.sort((a, b) => a.path.localeCompare(b.path));
  }
  async listAllFiles(dirPath = "/"): Promise<string[]> {
    const info = await this.checkPathHierarchy(dirPath, {
      allowMissing: true,
    });
    if (!info.exists || !info.isDir) return [];
    const out: string[] = [];
    const walk = async (absDir: string, relPrefix: string): Promise<void> => {
      const ds = await readdir(absDir, { withFileTypes: true }).catch((e) => {
        if (isMissing(e)) return null;
        throw e;
      });
      if (!ds) return;
      for (const d of ds) {
        if (!d.name || d.name.startsWith(".")) continue;
        const childRel = relPrefix ? `${relPrefix}/${d.name}` : d.name;
        const childAbs = path.join(absDir, d.name);
        const st = await lstat(childAbs);
        if (st.isSymbolicLink()) {
          throw new Error(`Symbolic links are not allowed: ${childRel}`);
        }
        const realChild = await realpath(childAbs);
        if (!insideRoot(info.realRoot, realChild)) {
          throw new Error(`Path escapes storage root via alias: ${childRel}`);
        }
        if (st.isDirectory()) {
          await walk(realChild, childRel);
        } else if (st.isFile()) {
          out.push(childRel);
        }
      }
    };
    await walk(info.absolute, info.relative);
    return out.sort((a, b) => a.localeCompare(b));
  }
  async exists(p: string): Promise<boolean> {
    return (await this.checkPathHierarchy(p, { allowMissing: true })).exists;
  }
}
class BatchFsOkfStorage extends FsOkfStorage {
  readonly snapshots = new Map<string, FileSnapshot>();
  readonly indexSnapshots = new Map<string, readonly GitIndexEntry[]>();
  readonly createdDirs = new Set<string>();
  private readonly captures = new Map<string, Promise<void>>();
  constructor(
    rootDir: string,
    private readonly readIndex: (rel: string) => Promise<GitIndexEntry[]>,
  ) {
    super(rootDir);
  }
  private captureBefore(rel: string, allowDirectory = false): Promise<void> {
    const existing = this.captures.get(rel);
    if (existing) return existing;
    const task = (async () => {
      let snap: FileSnapshot;
      try {
        snap = { kind: "file", bytes: await this.readBytes(rel) };
      } catch (err) {
        if (isEnoent(err)) {
          snap = { kind: "missing" };
        } else if (
          allowDirectory &&
          typeof err === "object" &&
          err !== null &&
          "code" in err &&
          String((err as { code?: unknown }).code) === "EISDIR"
        ) {
          snap = { kind: "dir" };
        } else {
          throw err;
        }
      }
      const indexEntries = await this.readIndex(rel);
      if (snap.kind === "missing") {
        const segs = rel.split("/");
        let cur = this.rootDir;
        for (let i = 0; i < segs.length - 1; i += 1) {
          cur = path.join(cur, segs[i]!);
          if (!(await existsFs(cur))) {
            this.createdDirs.add(segs.slice(0, i + 1).join("/"));
          }
        }
      }
      this.snapshots.set(rel, snap);
      this.indexSnapshots.set(rel, indexEntries);
    })().finally(() => {
      if (!this.snapshots.has(rel)) this.captures.delete(rel);
    });
    this.captures.set(rel, task);
    return task;
  }
  async trackPath(fp: string): Promise<string> {
    const rel = sanitizeCandidatePath(fp, "Invalid batch path.");
    await this.captureBefore(rel, true);
    return rel;
  }
  override async writeBytes(fp: string, data: Uint8Array): Promise<void> {
    const { relative } = this.resolveContainedPath(fp);
    if (relative) await this.captureBefore(relative);
    await super.writeBytes(fp, data);
  }
  override async delete(fp: string): Promise<void> {
    const { relative } = this.resolveContainedPath(fp);
    if (relative) await this.captureBefore(relative);
    await super.delete(fp);
  }
}
export class GitOkfStorage implements OkfStorageBackend {
  readonly rootDir: string;
  private readonly fs: FsOkfStorage;
  private readonly authorName: string;
  private readonly authorEmail: string;
  private readonly branch: string;
  private initPromise?: Promise<void>;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(o: GitOkfStorageOptions) {
    this.rootDir = path.resolve(o.rootDir);
    this.fs = new FsOkfStorage(this.rootDir);
    this.authorName = o.defaultAuthorName ?? "OKF KB Platform";
    this.authorEmail = o.defaultAuthorEmail ?? "bot@okf-kb.local";
    this.branch = o.defaultBranch ?? "main";
  }
  private runGit<T>(task: () => Promise<T>): Promise<T> {
    const run = () => this.ensureInitialized().then(task);
    const next = this.queue.then(run, run);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
  ensureInitialized(): Promise<void> {
    return (this.initPromise ??= (async () => {
      await mkdir(this.rootDir, { recursive: true });
      if (!(await existsFs(path.join(this.rootDir, ".git")))) {
        await this.git(["init", "-b", this.branch]);
        await this.git(["config", "core.autocrlf", "false"]);
        await this.git(["config", "core.safecrlf", "false"]);
      }
    })());
  }
  private git(args: readonly string[], cwd = this.rootDir) {
    return execFileAsync(
      "git",
      ["-c", "core.autocrlf=false", "-c", "core.safecrlf=false", ...args],
      {
        cwd,
        maxBuffer: 32 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      },
    );
  }
  private gitWithInput(
    args: readonly string[],
    input: string,
    cwd = this.rootDir,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = spawn(
        "git",
        ["-c", "core.autocrlf=false", "-c", "core.safecrlf=false", ...args],
        {
          cwd,
          env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
          stdio: ["pipe", "pipe", "pipe"],
        },
      );
      const errChunks: Buffer[] = [];
      child.stderr.on("data", (chunk: Buffer) => errChunks.push(chunk));
      child.on("error", reject);
      child.on("close", (code) => {
        if (code !== 0) {
          reject(
            new Error(
              `git ${args[0] ?? ""} failed (${code}): ${Buffer.concat(errChunks).toString("utf8").trim()}`,
            ),
          );
          return;
        }
        resolve();
      });
      child.stdin.end(input, "utf8");
    });
  }
  private async readIndexEntries(rel: string): Promise<GitIndexEntry[]> {
    const { stdout } = await this.git([
      "--literal-pathspecs",
      "ls-files",
      "--stage",
      "--debug",
      "-z",
      "--",
      rel,
    ]);
    const entries: GitIndexEntry[] = [];
    let pos = 0;
    while (pos < stdout.length) {
      const nulIdx = stdout.indexOf("\0", pos);
      if (nulIdx === -1) break;
      const header = stdout.slice(pos, nulIdx);
      pos = nulIdx + 1;
      let flags = 0;
      while (pos < stdout.length && stdout.startsWith("  ", pos)) {
        const nlIdx = stdout.indexOf("\n", pos);
        const line =
          nlIdx === -1 ? stdout.slice(pos) : stdout.slice(pos, nlIdx);
        const flagMatch = /\bflags:\s*(?:0x)?([0-9a-f]+)/iu.exec(line);
        if (flagMatch?.[1]) {
          flags = Number.parseInt(flagMatch[1], 16);
        }
        pos = nlIdx === -1 ? stdout.length : nlIdx + 1;
      }
      const tabIdx = header.indexOf("\t");
      if (tabIdx === -1) continue;
      const entryPath = header.slice(tabIdx + 1);
      if (entryPath !== rel) continue;
      const [mode, oid, stage] = header.slice(0, tabIdx).split(" ");
      if (mode && oid && stage) {
        entries.push({
          mode,
          oid,
          stage,
          path: entryPath,
          intentToAdd: (flags & GIT_CE_INTENT_TO_ADD) !== 0,
          assumeUnchanged: (flags & GIT_CE_VALID) !== 0,
          skipWorktree: (flags & GIT_CE_SKIP_WORKTREE) !== 0,
        });
      }
    }
    return entries;
  }
  private authorArgs(o?: Omit<GitCommitOptions, "message">) {
    return [
      "-c",
      `user.name=${o?.authorName ?? this.authorName}`,
      "-c",
      `user.email=${o?.authorEmail ?? this.authorEmail}`,
      "-c",
      "commit.gpgsign=false",
    ];
  }
  private resolveRefSha(
    ref: string,
    cwd = this.rootDir,
  ): Promise<string | null> {
    return this.git(
      ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`],
      cwd,
    ).then(
      ({ stdout }) => stdout.trim() || null,
      () => null,
    );
  }
  private async currentMainBranch(): Promise<string> {
    const { stdout } = await this.git([
      "symbolic-ref",
      "--quiet",
      "--short",
      "HEAD",
    ]).catch(() => ({ stdout: "" }));
    return stdout.trim() || this.branch;
  }
  private async requireCandidateBranch(branch: string): Promise<{
    branch: string;
    mainBranch: string;
  }> {
    const b = validBranch(branch);
    const mainBranch = await this.currentMainBranch();
    if (b === "HEAD" || b === mainBranch)
      throw new Error(`Candidate branch cannot be active branch: ${branch}`);
    return { branch: b, mainBranch };
  }
  private async withWorktree<T>(
    branch: string,
    startPoint: string,
    task: (wtDir: string) => Promise<T>,
  ): Promise<T> {
    const worktreesRoot = path.join(
      path.dirname(this.rootDir),
      ".okf-worktrees",
    );
    const wtDir = path.join(
      worktreesRoot,
      `${path.basename(this.rootDir)}-${crypto.randomUUID().slice(0, 8)}`,
    );
    await mkdir(worktreesRoot, { recursive: true });
    try {
      await this.git(["worktree", "add", "-B", branch, wtDir, startPoint]);
      return await task(wtDir);
    } finally {
      await this.git(["worktree", "remove", "--force", wtDir]).catch(
        () => undefined,
      );
      await rm(wtDir, { recursive: true, force: true }).catch(() => undefined);
      await this.git(["worktree", "prune"]).catch(() => undefined);
    }
  }
  private async stageAndCommitTouched(
    touched: readonly string[],
    msg: string,
    o?: GitCommitOptions,
  ): Promise<PageRevision | null> {
    if (!touched.length) return null;
    const existingFiles: string[] = [];
    const deletedFiles: string[] = [];
    const dirSet = new Set<string>();
    for (const rel of touched) {
      const st = await lstat(path.join(this.rootDir, rel)).catch((e) => {
        if (isMissing(e)) return null;
        throw e;
      });
      if (st?.isFile()) {
        existingFiles.push(rel);
      } else {
        deletedFiles.push(rel);
        if (st?.isDirectory()) dirSet.add(rel);
      }
    }
    if (deletedFiles.length) {
      await this.git([
        "--literal-pathspecs",
        "rm",
        "-f",
        "--cached",
        "--ignore-unmatch",
        "--",
        ...deletedFiles,
      ]);
    }
    if (existingFiles.length) {
      await this.git([
        "--literal-pathspecs",
        "add",
        "-f",
        "--",
        ...existingFiles,
      ]);
    }
    const { stdout } = await this.git([
      "--literal-pathspecs",
      "diff",
      "--cached",
      "--no-renames",
      "--name-only",
      "-z",
      "--",
      ...touched,
    ]);
    const stagedPaths = stdout.split("\0").filter(Boolean);
    if (!stagedPaths.length) return null;
    const commitPaths = stagedPaths.filter((p) => !dirSet.has(p));
    if (!commitPaths.length) return null;
    await this.git([
      ...this.authorArgs(o),
      "--literal-pathspecs",
      "commit",
      "-m",
      msg,
      "--",
      ...commitPaths,
    ]);
    return (await this.log(undefined, 1))[0] ?? null;
  }
  private combineRollbackError(
    originalError: unknown,
    restoreErrors: readonly Error[],
  ): AggregateError {
    const baseMsg = toError(originalError).message;
    const detail = restoreErrors.map((e) => e.message).join("; ");
    return new AggregateError(
      [originalError, ...restoreErrors],
      `${baseMsg} (rollback failed with ${restoreErrors.length} error(s): ${detail})`,
      { cause: originalError },
    );
  }
  private async restoreTouchedPaths(
    snapshots: ReadonlyMap<string, FileSnapshot>,
    indexSnapshots: ReadonlyMap<string, readonly GitIndexEntry[]>,
    createdDirs: ReadonlySet<string>,
  ): Promise<Error[]> {
    if (!snapshots.size) return [];
    const errors: Error[] = [];
    for (const [rel, snap] of snapshots) {
      if (snap.kind === "missing") {
        await this.fs.delete(rel).catch((err: unknown) => {
          errors.push(
            new Error(
              `Failed to remove "${rel}" during rollback: ${toError(err).message}`,
              { cause: err },
            ),
          );
        });
      }
    }
    const dirs = [...createdDirs].sort(
      (a, b) => b.split("/").length - a.split("/").length,
    );
    for (const relDir of dirs) {
      await rmdir(path.join(this.rootDir, relDir)).catch((err: unknown) => {
        if (!isEnoent(err)) {
          errors.push(
            new Error(
              `Failed to remove directory "${relDir}" during rollback: ${toError(err).message}`,
              { cause: err },
            ),
          );
        }
      });
    }
    for (const [rel, snap] of snapshots) {
      if (snap.kind === "file") {
        await this.fs.writeBytes(rel, snap.bytes).catch((err: unknown) => {
          errors.push(
            new Error(
              `Failed to restore "${rel}" during rollback: ${toError(err).message}`,
              { cause: err },
            ),
          );
        });
      }
    }
    const toRemoveFromIndex: string[] = [];
    const indexInfoLines: string[] = [];
    const existingItaByFlag = new Map<string, string[]>();
    const missingItaEntries: Array<{ path: string; chmodFlag: string }> = [];
    const assumeUnchangedPaths: string[] = [];
    const skipWorktreePaths: string[] = [];
    for (const [rel, entries] of indexSnapshots) {
      if (!entries.length) {
        toRemoveFromIndex.push(rel);
        continue;
      }
      const hasIntentToAdd = entries.some((e) => e.intentToAdd);
      if (hasIntentToAdd || entries.some((e) => e.stage !== "0")) {
        toRemoveFromIndex.push(rel);
      }
      if (entries.some((e) => e.assumeUnchanged)) {
        assumeUnchangedPaths.push(rel);
      }
      if (entries.some((e) => e.skipWorktree)) {
        skipWorktreePaths.push(rel);
      }
      for (const entry of entries) {
        if (entry.intentToAdd) {
          const chmodFlag =
            entry.mode === "100755"
              ? "--chmod=+x"
              : entry.mode === "100644"
                ? "--chmod=-x"
                : "";
          if (snapshots.get(rel)?.kind === "missing") {
            missingItaEntries.push({ path: entry.path, chmodFlag });
          } else {
            const list = existingItaByFlag.get(chmodFlag);
            if (list) list.push(entry.path);
            else existingItaByFlag.set(chmodFlag, [entry.path]);
          }
        } else {
          indexInfoLines.push(
            `${entry.mode} ${entry.oid} ${entry.stage}\t${entry.path}\0`,
          );
        }
      }
    }
    if (toRemoveFromIndex.length) {
      await this.git([
        "--literal-pathspecs",
        "update-index",
        "--force-remove",
        "--",
        ...toRemoveFromIndex,
      ]).catch((err: unknown) => {
        errors.push(
          new Error(
            `Failed to clear Git index entries during rollback: ${toError(err).message}`,
            { cause: err },
          ),
        );
      });
    }
    if (indexInfoLines.length) {
      await this.gitWithInput(
        ["update-index", "-z", "--index-info"],
        indexInfoLines.join(""),
      ).catch((err: unknown) => {
        errors.push(
          new Error(
            `Failed to restore Git index entries during rollback: ${toError(err).message}`,
            { cause: err },
          ),
        );
      });
    }
    for (const [chmodFlag, paths] of existingItaByFlag) {
      await this.git([
        "--literal-pathspecs",
        "add",
        "-N",
        "-f",
        ...(chmodFlag ? [chmodFlag] : []),
        "--",
        ...paths,
      ]).catch((err: unknown) => {
        errors.push(
          new Error(
            `Failed to restore intent-to-add index entries during rollback: ${toError(err).message}`,
            { cause: err },
          ),
        );
      });
    }
    for (const { path: rel, chmodFlag } of missingItaEntries) {
      const tempDirs: string[] = [];
      const segs = rel.split("/");
      let cur = this.rootDir;
      for (let i = 0; i < segs.length - 1; i += 1) {
        cur = path.join(cur, segs[i]!);
        if (!(await existsFs(cur))) {
          tempDirs.push(segs.slice(0, i + 1).join("/"));
        }
      }
      try {
        await this.fs.writeBytes(rel, new Uint8Array());
        await this.git([
          "--literal-pathspecs",
          "add",
          "-N",
          "-f",
          ...(chmodFlag ? [chmodFlag] : []),
          "--",
          rel,
        ]);
      } catch (err) {
        errors.push(
          new Error(
            `Failed to restore missing intent-to-add entry "${rel}" during rollback: ${toError(err).message}`,
            { cause: err },
          ),
        );
      } finally {
        await this.fs.delete(rel).catch((err: unknown) => {
          errors.push(
            new Error(
              `Failed to clean temporary intent-to-add file "${rel}" during rollback: ${toError(err).message}`,
              { cause: err },
            ),
          );
        });
        for (const relDir of tempDirs.reverse()) {
          await rmdir(path.join(this.rootDir, relDir)).catch((err: unknown) => {
            if (!isEnoent(err)) {
              errors.push(
                new Error(
                  `Failed to clean temporary directory "${relDir}" during rollback: ${toError(err).message}`,
                  { cause: err },
                ),
              );
            }
          });
        }
      }
    }
    if (assumeUnchangedPaths.length) {
      await this.git([
        "--literal-pathspecs",
        "update-index",
        "--assume-unchanged",
        "--",
        ...assumeUnchangedPaths,
      ]).catch((err: unknown) => {
        errors.push(
          new Error(
            `Failed to restore assume-unchanged index flags during rollback: ${toError(err).message}`,
            { cause: err },
          ),
        );
      });
    }
    if (skipWorktreePaths.length) {
      await this.git([
        "--literal-pathspecs",
        "update-index",
        "--skip-worktree",
        "--",
        ...skipWorktreePaths,
      ]).catch((err: unknown) => {
        errors.push(
          new Error(
            `Failed to restore skip-worktree index flags during rollback: ${toError(err).message}`,
            { cause: err },
          ),
        );
      });
    }
    return errors;
  }
  private readGitBlobsBatch(
    oids: readonly string[],
  ): Promise<Map<string, Uint8Array>> {
    if (!oids.length) return Promise.resolve(new Map());
    return new Promise((resolve, reject) => {
      const child = spawn("git", ["cat-file", "--batch"], {
        cwd: this.rootDir,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
        stdio: ["pipe", "pipe", "pipe"],
      });
      const outChunks: Buffer[] = [];
      const errChunks: Buffer[] = [];
      child.stdout.on("data", (chunk: Buffer) => outChunks.push(chunk));
      child.stderr.on("data", (chunk: Buffer) => errChunks.push(chunk));
      child.on("error", reject);
      child.on("close", (code) => {
        if (code !== 0) {
          reject(
            new Error(
              `git cat-file --batch failed (${code}): ${Buffer.concat(errChunks).toString("utf8").trim()}`,
            ),
          );
          return;
        }
        const buf = Buffer.concat(outChunks);
        const blobs = new Map<string, Uint8Array>();
        let offset = 0;
        for (const oid of oids) {
          const nl = buf.indexOf(0x0a, offset);
          if (nl === -1) {
            reject(
              new Error(`Unexpected end of git cat-file output for ${oid}.`),
            );
            return;
          }
          const header = buf.subarray(offset, nl).toString("utf8");
          const [gotOid, gotType, sizeStr] = header.split(" ");
          const size = Number(sizeStr);
          if (
            gotOid !== oid ||
            gotType !== "blob" ||
            !Number.isInteger(size) ||
            size < 0
          ) {
            reject(new Error(`Invalid git cat-file header: ${header}`));
            return;
          }
          const start = nl + 1;
          const end = start + size;
          if (end >= buf.length || buf[end] !== 0x0a) {
            reject(new Error(`Truncated git blob payload for ${oid}.`));
            return;
          }
          blobs.set(oid, new Uint8Array(buf.subarray(start, end)));
          offset = end + 1;
        }
        resolve(blobs);
      });
      child.stdin.end(`${oids.join("\n")}\n`);
    });
  }
  private validRef(ref: string): string {
    const t = ref.trim();
    if (!SAFE_REF.test(t))
      throw new Error(`Invalid Git revision reference: ${ref}`);
    return t;
  }
  read = (p: string) => this.fs.read(p);
  readBytes = (p: string) => this.fs.readBytes(p);
  exists = (p: string) => this.fs.exists(p);
  list = async (dir = "/") =>
    (await this.fs.list(dir)).filter((e) => e.path !== "/.git");
  listAllFiles = (dir = "/") => this.fs.listAllFiles(dir);
  async isWorkingTreeClean(): Promise<boolean> {
    await this.ensureInitialized();
    const { stdout } = await this.git(["status", "--porcelain"]);
    return stdout.trim() === "";
  }
  async listCommittedTreeFiles(ref?: string): Promise<CommittedTreeSnapshot> {
    await this.ensureInitialized();
    const targetRef = ref === undefined ? "HEAD" : validBaseRef(ref.trim());
    const { stdout: shaOut } = await this.git([
      "rev-parse",
      "--verify",
      `${targetRef}^{commit}`,
    ]);
    const headSha = shaOut.trim();
    if (!headSha || !SHA_RE.test(headSha)) {
      throw new Error(
        `Committed revision "${targetRef}" could not be resolved.`,
      );
    }
    const { stdout: treeOut } = await this.git([
      "ls-tree",
      "-r",
      "-z",
      headSha,
    ]);
    const parsed: Array<{ path: string; oid: string }> = [];
    for (const rec of treeOut.split("\0")) {
      if (!rec) continue;
      const tabIdx = rec.indexOf("\t");
      if (tabIdx === -1) throw new Error("Malformed git ls-tree output.");
      const [mode, type, oid] = rec.slice(0, tabIdx).split(" ");
      const filePath = rec.slice(tabIdx + 1);
      if (mode === "120000") {
        throw new Error(
          `Symlink entry is not allowed in OKF tree: ${filePath}`,
        );
      }
      if (mode === "160000") {
        throw new Error(
          `Gitlink entry is not allowed in OKF tree: ${filePath}`,
        );
      }
      if (filePath.split("/").some((seg) => !seg || seg.startsWith("."))) {
        continue;
      }
      if (type !== "blob" || !oid) continue;
      parsed.push({ path: validateRawBundlePath(filePath), oid });
    }
    if (!parsed.length) return { headSha, files: [] };
    const uniqueOids = [...new Set(parsed.map((entry) => entry.oid))];
    const blobs = await this.readGitBlobsBatch(uniqueOids);
    const files = parsed
      .map(({ path: filePath, oid }): CommittedTreeFile => {
        const raw = blobs.get(oid);
        if (!raw) throw new Error(`Missing git blob for ${filePath} (${oid}).`);
        const bytes = new Uint8Array(raw);
        const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
        if (isLosslessUtf8(bytes)) {
          return {
            path: filePath,
            bytes,
            sha256,
            encoding: "utf8",
            text: UTF8_STRICT_DECODER.decode(bytes),
          };
        }
        return {
          path: filePath,
          bytes,
          sha256,
          encoding: "base64",
        };
      })
      .sort((a, b) => a.path.localeCompare(b.path));
    return { headSha, files };
  }
  write = async (p: string, c: string, o?: GitCommitOptions) => {
    await this.writeAndCommit(p, c, o);
  };
  writeBytes = async (p: string, data: Uint8Array, o?: GitCommitOptions) => {
    await this.writeBytesAndCommit(p, data, o);
  };
  writeBytesAndCommit = async (
    p: string,
    data: Uint8Array,
    o?: GitCommitOptions,
  ): Promise<PageRevision | null> => {
    const rel = reqRel(
      p,
      "Cannot write file content to storage root directory.",
    );
    const { revision } = await this.runBatch(
      o?.message ?? `Update ${rel}`,
      (fs) => fs.writeBytes(p, data),
      o,
    );
    return revision;
  };
  writeAndCommit = (p: string, c: string, o?: GitCommitOptions) =>
    this.writeBatch([{ path: p, content: c }], {
      ...o,
      message:
        o?.message ??
        `Update ${reqRel(p, "Cannot write file content to storage root directory.")}`,
    });
  writeBatch = async (
    files: readonly { path: string; content: string }[],
    o?: GitCommitOptions,
  ): Promise<PageRevision | null> => {
    if (!files.length) return this.runGit(async () => null);
    const { revision } = await this.runBatch(
      o?.message ?? `Update ${files.length} pages`,
      async (fs) => {
        for (const f of files) {
          reqRel(
            f.path,
            "Cannot write file content to storage root directory.",
          );
          await fs.write(f.path, f.content);
        }
      },
      o,
    );
    return revision;
  };
  runBatch = <T>(
    msg: string,
    work: (fs: FsOkfStorage) => Promise<T>,
    o?: GitBatchOptions,
  ) =>
    this.runGit(async () => {
      const batchFs = new BatchFsOkfStorage(this.rootDir, (rel) =>
        this.readIndexEntries(rel),
      );
      try {
        if (o?.extraPaths?.length) {
          for (const extraPath of o.extraPaths) {
            await batchFs.trackPath(extraPath);
          }
        }
        const result = await work(batchFs);
        const revision = await this.stageAndCommitTouched(
          [...batchFs.snapshots.keys()],
          msg,
          {
            ...o,
            message: msg,
          },
        );
        return { result, revision };
      } catch (err) {
        const restoreErrors = await this.restoreTouchedPaths(
          batchFs.snapshots,
          batchFs.indexSnapshots,
          batchFs.createdDirs,
        );
        if (restoreErrors.length) {
          throw this.combineRollbackError(err, restoreErrors);
        }
        throw err;
      }
    });
  delete = async (p: string, o?: GitCommitOptions): Promise<void> => {
    const rel = reqRel(p, "Cannot delete storage root directory.");
    await this.runBatch(o?.message ?? `Delete ${rel}`, (fs) => fs.delete(p), o);
  };
  async getHeadSha(): Promise<string | null> {
    await this.ensureInitialized();
    const g = path.join(this.rootDir, ".git");
    const h = (await readText(path.join(g, "HEAD")).catch(() => null))?.trim();
    if (h) {
      if (SHA_RE.test(h)) return h;
      if (h.startsWith("ref: ")) {
        const ref = h.slice(5).trim();
        const rf = path.resolve(g, ref);
        if (
          ref.startsWith("refs/") &&
          !ref.includes("..") &&
          !ref.includes("\\") &&
          insideRoot(g, rf)
        ) {
          const sha = (await readText(rf).catch(() => null))?.trim();
          if (sha && SHA_RE.test(sha)) return sha;
        }
      }
    }
    return this.git(["rev-parse", "HEAD"]).then(
      ({ stdout }) => stdout.trim() || null,
      () => null,
    );
  }
  async log(fp?: string, limit = 50): Promise<PageRevision[]> {
    await this.ensureInitialized();
    if (!(await this.getHeadSha())) return [];
    const rel = fp ? toRel(fp) : undefined;
    const { stdout } = await this.git([
      "log",
      `--max-count=${Math.max(1, Math.min(500, Math.trunc(limit)))}`,
      "--format=%H%x1f%P%x1f%an%x1f%ae%x1f%aI%x1f%s%x1e",
      ...(rel ? ["--follow", "--", rel] : []),
    ]);
    return stdout
      .split("\x1e")
      .map((r) => r.trim())
      .filter(Boolean)
      .map((r): PageRevision => {
        const [sha, ps, an, ae, at, msg] = r.split("\x1f");
        const parentSha = ps?.split(" ").find(Boolean);
        return {
          sha: sha!,
          ...(rel && { pagePath: rel }),
          message: msg ?? "",
          authorName: an || this.authorName,
          ...(ae && { authorEmail: ae }),
          committedAt: at!,
          ...(parentSha && { parentSha }),
        };
      });
  }
  async readAtRevision(fp: string, sha: string): Promise<string> {
    await this.ensureInitialized();
    return (
      await this.git([
        "show",
        `${this.validRef(sha)}:${reqRel(fp, "Cannot read directory as a file revision.")}`,
      ])
    ).stdout;
  }
  async diff(fp: string, fromSha: string, toSha = "HEAD"): Promise<PageDiff> {
    await this.ensureInitialized();
    const [from, to, rel] = [
      this.validRef(fromSha),
      this.validRef(toSha),
      reqRel(fp, "Cannot diff storage root directory."),
    ];
    const [{ stdout: u }, b, a] = await Promise.all([
      this.git(["-c", "core.quotePath=false", "diff", from, to, "--", rel]),
      this.readAtRevision(fp, from).catch(() => undefined),
      this.readAtRevision(fp, to).catch(() => undefined),
    ]);
    const ls = u.split(/\r?\n/u);
    return {
      pagePath: rel,
      fromSha: from,
      toSha: to,
      unifiedDiff: u,
      additions: ls.filter((l) => l.startsWith("+") && !l.startsWith("+++"))
        .length,
      deletions: ls.filter((l) => l.startsWith("-") && !l.startsWith("---"))
        .length,
      ...(b !== undefined && { beforeContent: b }),
      ...(a !== undefined && { afterContent: a }),
    };
  }
  rollback = (fp: string, targetSha: string, o?: GitCommitOptions) =>
    this.runGit(async () => {
      const [target, rel] = [
        this.validRef(targetSha),
        reqRel(fp, "Cannot rollback storage root directory."),
      ];
      const batchFs = new BatchFsOkfStorage(this.rootDir, (p) =>
        this.readIndexEntries(p),
      );
      try {
        await batchFs.write(fp, await this.readAtRevision(fp, target));
        const c = await this.stageAndCommitTouched(
          [...batchFs.snapshots.keys()],
          o?.message ?? `Rollback ${rel} to ${target.slice(0, 8)}`,
          o,
        );
        if (c) return { ...c, pagePath: rel };
        const headRev = (await this.log(undefined, 1))[0];
        const headSha = await this.getHeadSha();
        if (headRev) {
          return { ...headRev, sha: headSha ?? headRev.sha, pagePath: rel };
        }
        const latest = (await this.log(fp, 1))[0];
        if (!latest)
          throw new Error(`No revision found after rollback of ${rel}.`);
        return { ...latest, sha: headSha ?? latest.sha, pagePath: rel };
      } catch (err) {
        const restoreErrors = await this.restoreTouchedPaths(
          batchFs.snapshots,
          batchFs.indexSnapshots,
          batchFs.createdDirs,
        );
        if (restoreErrors.length) {
          throw this.combineRollbackError(err, restoreErrors);
        }
        throw err;
      }
    });
  commitToCandidateBranch = (
    branch: string,
    baseRef: string | undefined,
    files: Record<string, string>,
    opts?: GitCommitOptions,
  ): Promise<{ branch: string; baseSha: string; commitSha: string }> =>
    this.runGit(async () => {
      const { branch: b } = await this.requireCandidateBranch(branch);
      const target = baseRef !== undefined ? validBaseRef(baseRef) : "HEAD";
      const baseSha = await this.resolveRefSha(target);
      if (!baseSha)
        throw new Error(`Base revision "${target}" could not be resolved.`);
      const entries = Object.entries(files).map(([fp, content]) => ({
        rel: sanitizeCandidatePath(
          fp,
          "Cannot write file content to storage root directory.",
        ),
        content,
      }));
      const commitSha = await this.withWorktree(b, baseSha, async (wtDir) => {
        if (entries.length) {
          const wtFs = new FsOkfStorage(wtDir);
          for (const e of entries) await wtFs.write(e.rel, e.content);
          const rels = [...new Set(entries.map((e) => e.rel))];
          await this.git(["add", "--", ...rels], wtDir);
          if (
            (await this.git(["status", "--porcelain"], wtDir)).stdout.trim()
          ) {
            const msg =
              opts?.message ??
              (rels.length === 1
                ? `Update ${rels[0]}`
                : `Update ${rels.length} pages on ${b}`);
            await this.git(
              [...this.authorArgs(opts), "commit", "-m", msg],
              wtDir,
            );
          }
        }
        const sha = await this.resolveRefSha("HEAD", wtDir);
        if (!sha)
          throw new Error(`Failed to resolve commit SHA for branch "${b}".`);
        return sha;
      });
      return { branch: b, baseSha, commitSha };
    });
  rebaseCandidateBranch = (
    branch: string,
    opts?: Omit<GitCommitOptions, "message">,
  ): Promise<{
    rebased: boolean;
    baseSha: string;
    commitSha: string;
    conflictFiles: string[];
  }> =>
    this.runGit(async () => {
      const { branch: b, mainBranch } =
        await this.requireCandidateBranch(branch);
      const [previousSha, mainHeadSha] = await Promise.all([
        this.resolveRefSha(`refs/heads/${b}`),
        this.resolveRefSha("HEAD"),
      ]);
      if (!previousSha)
        throw new Error(`Candidate branch "${b}" does not exist.`);
      if (!mainHeadSha)
        throw new Error("Cannot rebase candidate branch without main HEAD.");
      const previousBaseSha =
        (await this.git(["merge-base", mainHeadSha, previousSha]).then(
          ({ stdout }) => stdout.trim(),
          () => "",
        )) || previousSha;
      const onto = (await this.resolveRefSha(`refs/heads/${mainBranch}`))
        ? mainBranch
        : mainHeadSha;
      return this.withWorktree(b, previousSha, async (wtDir) => {
        const rebaseErr = await this.git(
          [...this.authorArgs(opts), "rebase", onto],
          wtDir,
        ).then(
          () => null,
          (err: unknown) => err,
        );
        if (!rebaseErr) {
          const newSha = await this.resolveRefSha("HEAD", wtDir);
          if (!newSha)
            throw new Error(`Failed to resolve rebased SHA for branch "${b}".`);
          return {
            rebased: true,
            baseSha: mainHeadSha,
            commitSha: newSha,
            conflictFiles: [],
          };
        }
        const { stdout: unmerged } = await this.git(
          [
            "-c",
            "core.quotePath=false",
            "diff",
            "--name-only",
            "--diff-filter=U",
          ],
          wtDir,
        ).catch(() => ({ stdout: "" }));
        const conflictFiles = unmerged
          .split(/\r?\n/u)
          .map((line) => line.trim())
          .filter(Boolean);
        await this.git(["rebase", "--abort"], wtDir).catch(() => undefined);
        if (conflictFiles.length) {
          return {
            rebased: false,
            baseSha: previousBaseSha,
            commitSha: previousSha,
            conflictFiles,
          };
        }
        throw rebaseErr;
      });
    });
  mergeCandidateBranch = (
    branch: string,
    expectedBaseSha: string | undefined,
    opts?: GitCommitOptions & { force?: boolean },
  ): Promise<{ commitSha: string }> =>
    this.runGit(async () => {
      const { branch: b, mainBranch } =
        await this.requireCandidateBranch(branch);
      const [candidateSha, currentMainHead] = await Promise.all([
        this.resolveRefSha(`refs/heads/${b}`),
        this.resolveRefSha("HEAD"),
      ]);
      if (!candidateSha)
        throw new Error(`Candidate branch "${b}" does not exist.`);
      if (!currentMainHead)
        throw new Error("Cannot merge candidate branch without main HEAD.");
      if (
        !opts?.force &&
        expectedBaseSha !== undefined &&
        currentMainHead !== expectedBaseSha.trim()
      ) {
        throw new Error(
          `rebase_required: branch "${b}" expected base ${expectedBaseSha}, but "${mainBranch}" is at ${currentMainHead}.`,
        );
      }
      const isFastForward = await this.git([
        "merge-base",
        "--is-ancestor",
        currentMainHead,
        candidateSha,
      ]).then(
        () => true,
        () => false,
      );
      if (isFastForward) {
        await this.git(["merge", "--ff-only", `refs/heads/${b}`]);
      } else {
        const mergeErr = await this.git([
          ...this.authorArgs(opts),
          "merge",
          "--no-edit",
          ...(opts?.force ? ["-X", "theirs"] : []),
          "-m",
          opts?.message ?? `Merge candidate branch ${b}`,
          `refs/heads/${b}`,
        ]).then(
          () => null,
          (err: unknown) => err,
        );
        if (mergeErr) {
          await this.git(["merge", "--abort"]).catch(() => undefined);
          if (!opts?.force) {
            throw new Error(
              `rebase_required: unable to merge branch "${b}" into "${mainBranch}" cleanly.`,
            );
          }
          throw mergeErr;
        }
      }
      const commitSha = await this.resolveRefSha("HEAD");
      if (!commitSha)
        throw new Error(`Failed to resolve merged HEAD SHA for branch "${b}".`);
      await this.git(["branch", "-D", "--", b]);
      return { commitSha };
    });
  deleteCandidateBranch = (branch: string): Promise<void> =>
    this.runGit(async () => {
      const { branch: b } = await this.requireCandidateBranch(branch);
      const exists = await this.git([
        "show-ref",
        "--verify",
        "--quiet",
        `refs/heads/${b}`,
      ]).then(
        () => true,
        () => false,
      );
      if (!exists) return;
      await this.git(["branch", "-D", "--", b]);
    });
  async listBranches(prefix?: string): Promise<string[]> {
    await this.ensureInitialized();
    const { stdout } = await this.git([
      "for-each-ref",
      "--format=%(refname:strip=2)",
      "refs/heads",
    ]);
    const branches = stdout
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter(Boolean);
    return prefix ? branches.filter((b) => b.startsWith(prefix)) : branches;
  }
  async readFileAtBranch(
    branch: string,
    filePath: string,
  ): Promise<string | null> {
    const b = validBranch(branch);
    const rel = sanitizeCandidatePath(
      filePath,
      "Cannot read directory as a branch file.",
    );
    await this.ensureInitialized();
    return this.git(["show", `refs/heads/${b}:${rel}`]).then(
      ({ stdout }) =>
        stdout.startsWith(`tree refs/heads/${b}:${rel}\n`) ? null : stdout,
      () => null,
    );
  }
}
