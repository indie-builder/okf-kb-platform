import { execFile } from "node:child_process";
import {
  access,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { PageDiff, PageRevision } from "@okf-kb/shared";
const execFileAsync = promisify(execFile);
const px = path.posix;
const SAFE_REF = /^(?:[0-9a-fA-F]{4,64}|HEAD(?:~\d+)?)$/u;
const SHA_RE = /^[0-9a-f]{40,64}$/iu;
type BunFileReader = (p: string) => { text(): Promise<string> };
const bunFile = (() => {
  const b = (globalThis as { Bun?: { file?: unknown } }).Bun;
  return typeof b?.file === "function" ? (b.file as BunFileReader) : undefined;
})();
const readText = (p: string) =>
  bunFile ? bunFile(p).text() : readFile(p, "utf8");
const existsFs = (p: string) =>
  access(p).then(
    () => true,
    () => false,
  );
export const isMissing = (e: unknown) =>
  typeof e === "object" &&
  e !== null &&
  "code" in e &&
  ["ENOENT", "ENOTDIR"].includes(String((e as { code?: unknown }).code));
export type OkfFileEntry = {
  path: string;
  isDir: boolean;
  size?: number;
  modifiedAt?: string;
};
export interface OkfStorageBackend {
  read(filePath: string): Promise<string>;
  write(filePath: string, content: string): Promise<void>;
  delete(filePath: string): Promise<void>;
  list(dirPath?: string): Promise<OkfFileEntry[]>;
  exists(filePath: string): Promise<boolean>;
}
export type GitCommitOptions = {
  message?: string;
  authorName?: string;
  authorEmail?: string;
};
export type GitOkfStorageOptions = {
  rootDir: string;
  defaultAuthorName?: string;
  defaultAuthorEmail?: string;
  defaultBranch?: string;
};
export function normalizeVirtualPath(vp: string): string {
  const raw = vp.replaceAll("\\", "/").trim();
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
const insideRoot = (root: string, cand: string) => {
  const r = path.relative(root, cand);
  return (
    r === "" ||
    (r !== ".." && !r.startsWith(`..${path.sep}`) && !path.isAbsolute(r))
  );
};
export class FsOkfStorage implements OkfStorageBackend {
  readonly rootDir: string;
  private realRootPromise?: Promise<string>;
  private readonly verifiedDirs = new Map<string, Promise<string>>();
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
  private getRealRoot(): Promise<string> {
    if (!this.realRootPromise) {
      const p = realpath(this.rootDir).catch((e) => {
        if (this.realRootPromise === p) this.realRootPromise = undefined;
        throw e;
      });
      this.realRootPromise = p;
    }
    return this.realRootPromise;
  }
  private async verifyParentDir(dir: string, vp: string) {
    let p = this.verifiedDirs.get(dir);
    if (!p) {
      p = (
        dir === this.rootDir
          ? this.getRealRoot()
          : Promise.all([this.getRealRoot(), realpath(dir)]).then(([r, d]) =>
              insideRoot(r, d) ? d : "",
            )
      ).catch((e) => {
        if (this.verifiedDirs.get(dir) === p) this.verifiedDirs.delete(dir);
        throw e;
      });
      this.verifiedDirs.set(dir, p);
    }
    const rp = await p;
    if (!rp) {
      if (this.verifiedDirs.get(dir) === p) this.verifiedDirs.delete(dir);
      throw new Error(`Path escapes storage root via alias: ${vp}`);
    }
    return rp;
  }
  private reqFile(fp: string, msg: string) {
    const r = this.resolveContainedPath(fp);
    if (!r.relative) throw new Error(msg);
    return r.absolute;
  }
  async read(fp: string): Promise<string> {
    const abs = this.resolveContainedPath(fp).absolute;
    if ((await lstat(abs)).isSymbolicLink())
      throw new Error(`Symbolic links are not allowed: ${fp}`);
    return readText(
      abs === this.rootDir
        ? await this.getRealRoot()
        : path.join(
            await this.verifyParentDir(path.dirname(abs), fp),
            path.basename(abs),
          ),
    );
  }
  async write(fp: string, content: string): Promise<void> {
    const abs = this.reqFile(
      fp,
      "Cannot write file content to storage root directory.",
    );
    const dir = path.dirname(abs);
    await mkdir(dir, { recursive: true });
    await writeFile(abs, content, "utf8");
    this.verifiedDirs.delete(dir);
  }
  async delete(fp: string): Promise<void> {
    await rm(this.reqFile(fp, "Cannot delete storage root directory."), {
      force: true,
    });
    this.verifiedDirs.clear();
  }
  async list(dirPath = "/"): Promise<OkfFileEntry[]> {
    const { normalized: norm, absolute: abs } =
      this.resolveContainedPath(dirPath);
    const ds = await readdir(abs, { withFileTypes: true }).catch((e) => {
      if (isMissing(e)) return null;
      throw e;
    });
    if (!ds) return [];
    const pre = norm === "/" ? "/" : `${norm}/`;
    const entries = await Promise.all(
      ds
        .filter((d) => d.isDirectory() || d.isFile())
        .map(async (d): Promise<OkfFileEntry> => {
          const s = await stat(path.join(abs, d.name));
          return {
            path: `${pre}${d.name}`,
            isDir: d.isDirectory(),
            ...(d.isFile() ? { size: s.size } : {}),
            modifiedAt: s.mtime.toISOString(),
          };
        }),
    );
    return entries.sort((a, b) => a.path.localeCompare(b.path));
  }
  exists = (p: string) => existsFs(this.resolveContainedPath(p).absolute);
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
      if (!(await existsFs(path.join(this.rootDir, ".git"))))
        await this.git(["init", "-b", this.branch]);
    })());
  }
  private git(args: readonly string[]) {
    return execFileAsync("git", [...args], {
      cwd: this.rootDir,
      maxBuffer: 32 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
  }
  private async stageCommit(
    add: readonly string[],
    msg: string,
    o?: GitCommitOptions,
  ): Promise<PageRevision | null> {
    await this.git(["add", ...add]);
    if (!(await this.git(["status", "--porcelain"])).stdout.trim()) return null;
    await this.git([
      "-c",
      `user.name=${o?.authorName ?? this.authorName}`,
      "-c",
      `user.email=${o?.authorEmail ?? this.authorEmail}`,
      "commit",
      "-m",
      msg,
    ]);
    return (await this.log(undefined, 1))[0] ?? null;
  }
  private validRef(ref: string): string {
    const t = ref.trim();
    if (!SAFE_REF.test(t))
      throw new Error(`Invalid Git revision reference: ${ref}`);
    return t;
  }
  read = (p: string) => this.fs.read(p);
  exists = (p: string) => this.fs.exists(p);
  list = async (dir = "/") =>
    (await this.fs.list(dir)).filter((e) => e.path !== "/.git");
  write = async (p: string, c: string, o?: GitCommitOptions) => {
    await this.writeAndCommit(p, c, o);
  };
  writeAndCommit = (p: string, c: string, o?: GitCommitOptions) =>
    this.writeBatch([{ path: p, content: c }], {
      ...o,
      message:
        o?.message ??
        `Update ${reqRel(p, "Cannot write file content to storage root directory.")}`,
    });
  writeBatch = (
    files: readonly { path: string; content: string }[],
    o?: GitCommitOptions,
  ) =>
    this.runGit(async () => {
      if (!files.length) return null;
      const rels: string[] = [];
      for (const f of files) {
        rels.push(
          reqRel(
            f.path,
            "Cannot write file content to storage root directory.",
          ),
        );
        await this.fs.write(f.path, f.content);
      }
      return this.stageCommit(
        ["--", ...rels],
        o?.message ?? `Update ${files.length} pages`,
        o,
      );
    });
  runBatch = <T>(
    msg: string,
    work: (fs: OkfStorageBackend) => Promise<T>,
    o?: Omit<GitCommitOptions, "message">,
  ) =>
    this.runGit(async () => ({
      result: await work(this.fs),
      revision: await this.stageCommit(["-A"], msg, { ...o, message: msg }),
    }));
  delete = async (p: string, o?: GitCommitOptions) => {
    await this.runGit(async () => {
      const rel = reqRel(p, "Cannot delete storage root directory.");
      await this.fs.delete(p);
      await this.stageCommit(
        ["-A", "--", rel],
        o?.message ?? `Delete ${rel}`,
        o,
      );
    });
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
      this.git(["diff", from, to, "--", rel]),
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
      await this.fs.write(fp, await this.readAtRevision(fp, target));
      const c = await this.stageCommit(
        ["--", rel],
        o?.message ?? `Rollback ${rel} to ${target.slice(0, 8)}`,
        o,
      );
      if (c) return { ...c, pagePath: rel };
      const latest = (await this.log(fp, 1))[0];
      if (!latest)
        throw new Error(`No revision found after rollback of ${rel}.`);
      return latest;
    });
}
