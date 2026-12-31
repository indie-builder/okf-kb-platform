import { execFile } from "node:child_process";
import crypto from "node:crypto";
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
const BAD_BRANCH_CHARS_RE = /[~^:?*[\]\\]/u;
const hasControlOrSpace = (s: string) =>
  /\s/u.test(s) ||
  [...s].some((ch) => {
    const c = ch.codePointAt(0) ?? 0;
    return c <= 0x1f || c === 0x7f;
  });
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
  private git(args: readonly string[], cwd = this.rootDir) {
    return execFileAsync("git", [...args], {
      cwd,
      maxBuffer: 32 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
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
