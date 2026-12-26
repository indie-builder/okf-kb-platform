import { execFile } from "node:child_process";
import type { Dirent } from "node:fs";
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

const SAFE_GIT_REF = /^(?:[0-9a-fA-F]{4,64}|HEAD(?:~\d+)?)$/u;

export interface OkfFileEntry {
  path: string;
  isDir: boolean;
  size?: number;
  modifiedAt?: string;
}

export interface OkfStorageBackend {
  read(filePath: string): Promise<string>;
  write(filePath: string, content: string): Promise<void>;
  delete(filePath: string): Promise<void>;
  list(dirPath?: string): Promise<OkfFileEntry[]>;
  exists(filePath: string): Promise<boolean>;
}

export function normalizeVirtualPath(virtualPath: string): string {
  const replaced = virtualPath.replaceAll("\\", "/").trim();
  const withLeadingSlash = replaced.startsWith("/") ? replaced : `/${replaced}`;
  const normalized = path.posix.normalize(withLeadingSlash);
  if (
    !normalized.startsWith("/") ||
    normalized === "/.." ||
    normalized.startsWith("/../")
  ) {
    throw new Error(`Invalid virtual path: ${virtualPath}`);
  }
  return normalized.length > 1 && normalized.endsWith("/")
    ? normalized.slice(0, -1)
    : normalized;
}

function toRelativePosixPath(virtualPath: string): string {
  const normalized = normalizeVirtualPath(virtualPath);
  return normalized === "/" ? "" : normalized.slice(1);
}

function isErrnoCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === code
  );
}

function isInsideRoot(rootDir: string, candidate: string): boolean {
  const relative = path.relative(rootDir, candidate);
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  );
}

export class FsOkfStorage implements OkfStorageBackend {
  readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
  }

  protected resolveContainedPath(virtualPath: string): {
    normalized: string;
    relative: string;
    absolute: string;
  } {
    const normalized = normalizeVirtualPath(virtualPath);
    const relative = toRelativePosixPath(normalized);
    const absolute = relative
      ? path.resolve(this.rootDir, relative)
      : this.rootDir;
    if (!isInsideRoot(this.rootDir, absolute)) {
      throw new Error(`Path escapes storage root: ${virtualPath}`);
    }
    return { normalized, relative, absolute };
  }

  private async verifyPhysicalContainment(
    absolutePath: string,
    virtualPath: string,
  ): Promise<string> {
    const meta = await lstat(absolutePath);
    if (meta.isSymbolicLink()) {
      throw new Error(`Symbolic links are not allowed: ${virtualPath}`);
    }
    const [realRoot, realTarget] = await Promise.all([
      realpath(this.rootDir),
      realpath(absolutePath),
    ]);
    if (!isInsideRoot(realRoot, realTarget)) {
      throw new Error(`Path escapes storage root via alias: ${virtualPath}`);
    }
    return realTarget;
  }

  async read(filePath: string): Promise<string> {
    const { absolute } = this.resolveContainedPath(filePath);
    const safePath = await this.verifyPhysicalContainment(absolute, filePath);
    return readFile(safePath, "utf8");
  }

  async write(filePath: string, content: string): Promise<void> {
    const { absolute, relative } = this.resolveContainedPath(filePath);
    if (!relative) {
      throw new Error("Cannot write file content to storage root directory.");
    }
    await mkdir(path.dirname(absolute), { recursive: true });
    await writeFile(absolute, content, "utf8");
  }

  async delete(filePath: string): Promise<void> {
    const { absolute, relative } = this.resolveContainedPath(filePath);
    if (!relative) {
      throw new Error("Cannot delete storage root directory.");
    }
    await rm(absolute, { force: true });
  }

  async list(dirPath = "/"): Promise<OkfFileEntry[]> {
    const { normalized, absolute } = this.resolveContainedPath(dirPath);
    let dirents: Dirent[];
    try {
      dirents = await readdir(absolute, { withFileTypes: true });
    } catch (error) {
      if (isErrnoCode(error, "ENOENT") || isErrnoCode(error, "ENOTDIR")) {
        return [];
      }
      throw error;
    }

    const entries = await Promise.all(
      dirents
        .filter((dirent) => dirent.isDirectory() || dirent.isFile())
        .map(async (dirent): Promise<OkfFileEntry> => {
          const entryVirtualPath =
            normalized === "/"
              ? `/${dirent.name}`
              : `${normalized}/${dirent.name}`;
          const entryAbsolute = path.join(absolute, dirent.name);
          const info = await stat(entryAbsolute);
          return {
            path: entryVirtualPath,
            isDir: dirent.isDirectory(),
            ...(dirent.isFile() ? { size: info.size } : {}),
            modifiedAt: info.mtime.toISOString(),
          };
        }),
    );

    return entries.sort((left, right) => left.path.localeCompare(right.path));
  }

  async exists(filePath: string): Promise<boolean> {
    const { absolute } = this.resolveContainedPath(filePath);
    try {
      await access(absolute);
      return true;
    } catch {
      return false;
    }
  }
}

export interface GitCommitOptions {
  message?: string;
  authorName?: string;
  authorEmail?: string;
}

export interface GitOkfStorageOptions {
  rootDir: string;
  defaultAuthorName?: string;
  defaultAuthorEmail?: string;
  defaultBranch?: string;
}

export class GitOkfStorage implements OkfStorageBackend {
  readonly rootDir: string;
  private readonly fs: FsOkfStorage;
  private readonly defaultAuthorName: string;
  private readonly defaultAuthorEmail: string;
  private readonly defaultBranch: string;
  private initPromise?: Promise<void>;
  private writeQueue: Promise<unknown> = Promise.resolve();

  constructor(options: GitOkfStorageOptions) {
    this.rootDir = path.resolve(options.rootDir);
    this.fs = new FsOkfStorage(this.rootDir);
    this.defaultAuthorName = options.defaultAuthorName ?? "OKF KB Platform";
    this.defaultAuthorEmail = options.defaultAuthorEmail ?? "bot@okf-kb.local";
    this.defaultBranch = options.defaultBranch ?? "main";
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.writeQueue.then(task, task);
    this.writeQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async ensureInitialized(): Promise<void> {
    this.initPromise ??= this.initializeRepository();
    return this.initPromise;
  }

  private async initializeRepository(): Promise<void> {
    await mkdir(this.rootDir, { recursive: true });
    const gitDir = path.join(this.rootDir, ".git");
    try {
      await access(gitDir);
      return;
    } catch {
      await this.runGit(["init", "-b", this.defaultBranch]);
    }
  }

  private async runGit(
    args: readonly string[],
  ): Promise<{ stdout: string; stderr: string }> {
    const result = await execFileAsync("git", [...args], {
      cwd: this.rootDir,
      maxBuffer: 32 * 1024 * 1024,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
      },
    });
    return { stdout: result.stdout, stderr: result.stderr };
  }

  private async commitStaged(
    message: string,
    options?: GitCommitOptions,
  ): Promise<PageRevision | null> {
    const status = await this.runGit(["status", "--porcelain"]);
    if (!status.stdout.trim()) return null;

    const authorName = options?.authorName ?? this.defaultAuthorName;
    const authorEmail = options?.authorEmail ?? this.defaultAuthorEmail;
    await this.runGit([
      "-c",
      `user.name=${authorName}`,
      "-c",
      `user.email=${authorEmail}`,
      "commit",
      "-m",
      message,
    ]);
    const latest = await this.log(undefined, 1);
    return latest[0] ?? null;
  }

  private validateGitRef(ref: string): string {
    const trimmed = ref.trim();
    if (!SAFE_GIT_REF.test(trimmed)) {
      throw new Error(`Invalid Git revision reference: ${ref}`);
    }
    return trimmed;
  }

  async read(filePath: string): Promise<string> {
    return this.fs.read(filePath);
  }

  async write(
    filePath: string,
    content: string,
    options?: GitCommitOptions,
  ): Promise<void> {
    await this.writeAndCommit(filePath, content, options);
  }

  async writeAndCommit(
    filePath: string,
    content: string,
    options?: GitCommitOptions,
  ): Promise<PageRevision | null> {
    return this.enqueue(async () => {
      await this.ensureInitialized();
      const relative = toRelativePosixPath(filePath);
      if (!relative) {
        throw new Error("Cannot write file content to storage root directory.");
      }
      await this.fs.write(filePath, content);
      await this.runGit(["add", "--", relative]);
      return this.commitStaged(
        options?.message ?? `Update ${relative}`,
        options,
      );
    });
  }

  async writeBatch(
    files: readonly { path: string; content: string }[],
    options?: GitCommitOptions,
  ): Promise<PageRevision | null> {
    return this.enqueue(async () => {
      await this.ensureInitialized();
      if (files.length === 0) return null;
      const relatives: string[] = [];
      for (const file of files) {
        const relative = toRelativePosixPath(file.path);
        if (!relative) {
          throw new Error(
            "Cannot write file content to storage root directory.",
          );
        }
        await this.fs.write(file.path, file.content);
        relatives.push(relative);
      }
      await this.runGit(["add", "--", ...relatives]);
      return this.commitStaged(
        options?.message ?? `Update ${files.length} pages`,
        options,
      );
    });
  }

  async runBatch<T>(
    message: string,
    work: (fsBackend: OkfStorageBackend) => Promise<T>,
    options?: Omit<GitCommitOptions, "message">,
  ): Promise<{ result: T; revision: PageRevision | null }> {
    return this.enqueue(async () => {
      await this.ensureInitialized();
      const result = await work(this.fs);
      await this.runGit(["add", "-A"]);
      const revision = await this.commitStaged(message, {
        ...options,
        message,
      });
      return { result, revision };
    });
  }

  async delete(filePath: string, options?: GitCommitOptions): Promise<void> {
    await this.enqueue(async () => {
      await this.ensureInitialized();
      const relative = toRelativePosixPath(filePath);
      if (!relative) {
        throw new Error("Cannot delete storage root directory.");
      }
      await this.fs.delete(filePath);
      await this.runGit(["add", "-A", "--", relative]);
      await this.commitStaged(
        options?.message ?? `Delete ${relative}`,
        options,
      );
    });
  }

  async list(dirPath = "/"): Promise<OkfFileEntry[]> {
    const entries = await this.fs.list(dirPath);
    return entries.filter((entry) => entry.path !== "/.git");
  }

  async exists(filePath: string): Promise<boolean> {
    return this.fs.exists(filePath);
  }

  async getHeadSha(): Promise<string | null> {
    await this.ensureInitialized();
    try {
      const { stdout } = await this.runGit(["rev-parse", "HEAD"]);
      const sha = stdout.trim();
      return sha || null;
    } catch {
      return null;
    }
  }

  async log(filePath?: string, limit = 50): Promise<PageRevision[]> {
    await this.ensureInitialized();
    const head = await this.getHeadSha();
    if (!head) return [];

    const boundedLimit = Math.max(1, Math.min(500, Math.trunc(limit)));
    const relative = filePath ? toRelativePosixPath(filePath) : undefined;
    const args = [
      "log",
      `--max-count=${boundedLimit}`,
      "--format=%H%x1f%P%x1f%an%x1f%ae%x1f%aI%x1f%s%x1e",
    ];
    if (relative) {
      args.push("--follow", "--", relative);
    }

    const { stdout } = await this.runGit(args);
    return stdout
      .split("\x1e")
      .map((record) => record.trim())
      .filter(Boolean)
      .map((record): PageRevision => {
        const [sha, parents, authorName, authorEmail, committedAt, message] =
          record.split("\x1f");
        const firstParent = parents?.split(" ").filter(Boolean)[0];
        return {
          sha,
          ...(relative ? { pagePath: relative } : {}),
          message: message ?? "",
          authorName: authorName || this.defaultAuthorName,
          ...(authorEmail ? { authorEmail } : {}),
          committedAt,
          ...(firstParent ? { parentSha: firstParent } : {}),
        };
      });
  }

  async readAtRevision(filePath: string, sha: string): Promise<string> {
    await this.ensureInitialized();
    const validSha = this.validateGitRef(sha);
    const relative = toRelativePosixPath(filePath);
    if (!relative) {
      throw new Error("Cannot read directory as a file revision.");
    }
    const { stdout } = await this.runGit(["show", `${validSha}:${relative}`]);
    return stdout;
  }

  private async tryReadAtRevision(
    filePath: string,
    sha: string,
  ): Promise<string | undefined> {
    try {
      return await this.readAtRevision(filePath, sha);
    } catch {
      return undefined;
    }
  }

  async diff(
    filePath: string,
    fromSha: string,
    toSha = "HEAD",
  ): Promise<PageDiff> {
    await this.ensureInitialized();
    const validFrom = this.validateGitRef(fromSha);
    const validTo = this.validateGitRef(toSha);
    const relative = toRelativePosixPath(filePath);
    if (!relative) {
      throw new Error("Cannot diff storage root directory.");
    }

    const [{ stdout: unifiedDiff }, beforeContent, afterContent] =
      await Promise.all([
        this.runGit(["diff", validFrom, validTo, "--", relative]),
        this.tryReadAtRevision(filePath, validFrom),
        this.tryReadAtRevision(filePath, validTo),
      ]);

    const diffLines = unifiedDiff.split(/\r?\n/u);
    const additions = diffLines.filter(
      (line) => line.startsWith("+") && !line.startsWith("+++"),
    ).length;
    const deletions = diffLines.filter(
      (line) => line.startsWith("-") && !line.startsWith("---"),
    ).length;

    return {
      pagePath: relative,
      fromSha: validFrom,
      toSha: validTo,
      unifiedDiff,
      additions,
      deletions,
      ...(beforeContent !== undefined ? { beforeContent } : {}),
      ...(afterContent !== undefined ? { afterContent } : {}),
    };
  }

  async rollback(
    filePath: string,
    targetSha: string,
    options?: GitCommitOptions,
  ): Promise<PageRevision> {
    return this.enqueue(async () => {
      await this.ensureInitialized();
      const validTarget = this.validateGitRef(targetSha);
      const relative = toRelativePosixPath(filePath);
      if (!relative) {
        throw new Error("Cannot rollback storage root directory.");
      }

      const content = await this.readAtRevision(filePath, validTarget);
      await this.fs.write(filePath, content);
      await this.runGit(["add", "--", relative]);

      const shortSha = validTarget.slice(0, 8);
      const committed = await this.commitStaged(
        options?.message ?? `Rollback ${relative} to ${shortSha}`,
        options,
      );
      if (committed) {
        return { ...committed, pagePath: relative };
      }

      const latest = await this.log(filePath, 1);
      if (!latest[0]) {
        throw new Error(`No revision found after rollback of ${relative}.`);
      }
      return latest[0];
    });
  }
}
