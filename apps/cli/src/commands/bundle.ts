import crypto from "node:crypto";
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import * as C from "@okf-kb/okf-core";
import * as S from "@okf-kb/shared";
import { z } from "zod";
import * as A from "../args.js";
import { createClient } from "../client.js";
import { resolveKbId } from "../config.js";

const USAGE = `Usage: okfkb bundle <subcommand> [options]
Subcommands:
  pull <dir> [--kb <kbId>] [--dry-run] [--json]
  push <dir> [--kb <kbId>] [--message <msg>] [--dry-run] [--json]
  viz  [dirOrOut] [--kb <kbId>] [--out <file>] [--json]`;

const UTF8_DECODER = new TextDecoder("utf-8", {
  fatal: true,
  ignoreBOM: true,
});
const SHA256_RE = /^[0-9a-f]{64}$/u;
const HEAD_SHA_RE = /^[0-9a-f]{7,64}$/iu;
const SYNC_STATE_REL = ".okf/sync-state.json";
const CONFLICTS_DIR_REL = ".okf/conflicts";

const ConflictKindSchema = z.enum([
  "modify_modify",
  "modify_delete",
  "delete_modify",
  "initial_divergence",
  "structural_conflict",
  "unresolved_conflict",
]);

const SyncConflictRecordSchema = z.strictObject({
  kind: ConflictKindSchema,
  conflictPath: z.string().min(1),
  baseSha256: z.string().regex(SHA256_RE).nullable(),
  localSha256: z.string().regex(SHA256_RE).nullable(),
  remoteSha256: z.string().regex(SHA256_RE).nullable(),
  remoteEncoding: z.enum(["utf8", "base64"]).optional(),
});
type SyncConflictRecord = z.infer<typeof SyncConflictRecordSchema>;

const SyncConflictEntrySchema = SyncConflictRecordSchema.extend({
  path: z.string().min(1),
});
type SyncConflictEntry = z.infer<typeof SyncConflictEntrySchema>;

const SyncStateSchema = z.strictObject({
  version: z.literal(1),
  kbId: z.string().min(1),
  serverUrl: z.string().min(1).optional(),
  headSha: z.string().regex(HEAD_SHA_RE),
  syncedAt: z.string().min(1),
  files: z.record(z.string().min(1), z.string().regex(SHA256_RE)),
  conflicts: z
    .union([
      z.record(z.string().min(1), SyncConflictRecordSchema),
      z.array(SyncConflictEntrySchema),
    ])
    .optional(),
});
type SyncState = z.infer<typeof SyncStateSchema>;

type LocalFileEntry = {
  bytes: Uint8Array;
  sha256: string;
};

type RemoteFileEntry = LocalFileEntry & {
  encoding: "utf8" | "base64";
};

function normalizeServerUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new A.CliError(`Invalid server URL: ${raw}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    throw new A.CliError(`Server URL must use http or https: ${raw}`);
  const cleanPath = parsed.pathname.replace(/\/+$/u, "");
  return `${parsed.origin}${cleanPath}${parsed.search}`;
}

function normalizeStateConflicts(
  raw: SyncState["conflicts"],
): SyncConflictEntry[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  return Object.entries(raw).map(([relPath, entry]) => ({
    path: relPath,
    ...entry,
  }));
}

const isPathAncestor = (ancestor: string, descendant: string) =>
  descendant.toLowerCase().startsWith(`${ancestor.toLowerCase()}/`);

const pathsCollide = (a: string, b: string) =>
  isPathAncestor(a, b) || isPathAncestor(b, a);

function assertNoCaseInsensitivePathCollisions(
  paths: Iterable<string>,
  scope: string,
  checkFileDir = false,
): void {
  const byLower = new Map<string, string>();
  const dirsByLower = checkFileDir ? new Map<string, string>() : null;
  for (const p of paths) {
    const lower = p.toLowerCase();
    const prev = byLower.get(lower);
    if (prev !== undefined && prev !== p)
      throw new A.CliError(
        `Case-insensitive path collision in ${scope}: "${prev}" and "${p}".`,
      );
    byLower.set(lower, p);
    if (dirsByLower) {
      const parts = p.split("/");
      for (let i = 1; i < parts.length; i += 1) {
        const dir = parts.slice(0, i).join("/");
        const dirLower = dir.toLowerCase();
        if (!dirsByLower.has(dirLower)) dirsByLower.set(dirLower, dir);
      }
    }
  }
  if (dirsByLower) {
    for (const [lower, p] of byLower) {
      const dir = dirsByLower.get(lower);
      if (dir !== undefined)
        throw new A.CliError(
          `Path collision between file "${p}" and directory "${dir}/" in ${scope}.`,
        );
    }
  }
}

function isHeadMismatchConflict(e: A.CliError): boolean {
  const code = e.code?.toLowerCase() ?? "";
  if (code === "proposal_required") return false;
  if (
    code === "head_sha_mismatch" ||
    code === "head_mismatch" ||
    code === "revision_mismatch"
  )
    return true;
  return /\b(?:expectedHeadSha|currentHeadSha|head_sha_mismatch|stale\s+head|remote\s+(?:kb\s+)?head|head\s+(?:revision|has\s+advanced|advanced|mismatch|sha|changed|conflict|does\s+not\s+match))\b/iu.test(
    e.message,
  );
}

const sha256Hex = (bytes: Uint8Array) =>
  crypto.createHash("sha256").update(bytes).digest("hex");

const isEexist = (e: unknown) =>
  typeof e === "object" &&
  e !== null &&
  "code" in e &&
  String((e as { code?: unknown }).code) === "EEXIST";

const missingToNull = (e: unknown) => {
  if (C.isMissing(e)) return null;
  throw e;
};

const insideRoot = (realRoot: string, candidate: string) => {
  const rel = path.relative(realRoot, candidate);
  return (
    rel === "" ||
    (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
  );
};

function validateInternalOkfPath(relPath: string): string[] {
  if (
    !relPath ||
    relPath.includes("\0") ||
    /[\r\n\\]/u.test(relPath) ||
    relPath.startsWith("/") ||
    /^[A-Za-z]:/u.test(relPath)
  )
    throw new A.CliError(`Invalid internal sync path: ${relPath}`);
  const segments = relPath.split("/");
  if (
    segments[0] !== ".okf" ||
    segments.length < 2 ||
    segments.some((seg) => !seg || seg === "." || seg === "..")
  )
    throw new A.CliError(`Invalid internal sync path: ${relPath}`);
  return segments;
}

function splitSafeRelSegments(
  relPath: string,
  allowInternalOkf: boolean,
): string[] {
  if (allowInternalOkf) return validateInternalOkfPath(relPath);
  try {
    return C.validateRawBundlePath(relPath).split("/");
  } catch (e) {
    throw new A.CliError(C.errMsg(e));
  }
}

async function validateRootDir(
  rootDir: string,
  createIfMissing: boolean,
): Promise<string | null> {
  let st = await lstat(rootDir).catch(missingToNull);
  if (!st) {
    if (!createIfMissing) return null;
    await mkdir(rootDir, { recursive: true });
    st = await lstat(rootDir);
  }
  if (st.isSymbolicLink())
    throw new A.CliError(`Symbolic links are not allowed: ${rootDir}`);
  if (!st.isDirectory())
    throw new A.CliError(`Bundle path is not a directory: ${rootDir}`);
  return realpath(rootDir);
}

async function resolveSafeExisting(
  realRoot: string,
  segments: readonly string[],
  label: string,
) {
  let cur = realRoot;
  let leafStat: Awaited<ReturnType<typeof lstat>> | null = null;
  for (let i = 0; i < segments.length; i += 1) {
    cur = path.join(cur, segments[i]!);
    const st = await lstat(cur).catch(missingToNull);
    if (!st) return { exists: false as const, absPath: cur };
    if (st.isSymbolicLink())
      throw new A.CliError(`Symbolic links are not allowed: ${label}`);
    const realCur = await realpath(cur);
    if (!insideRoot(realRoot, realCur))
      throw new A.CliError(`Path escapes bundle directory: ${label}`);
    if (i < segments.length - 1 && !st.isDirectory())
      throw new A.CliError(`Parent path is not a directory: ${label}`);
    cur = realCur;
    if (i === segments.length - 1) leafStat = st;
  }
  return { exists: true as const, absPath: cur, stat: leafStat! };
}

async function ensureSafeParentDir(
  realRoot: string,
  dirSegments: readonly string[],
  label: string,
): Promise<string> {
  let cur = realRoot;
  for (const seg of dirSegments) {
    cur = path.join(cur, seg);
    let st = await lstat(cur).catch(missingToNull);
    if (!st) {
      await mkdir(cur).catch((e) => {
        if (!isEexist(e)) throw e;
      });
      st = await lstat(cur);
    }
    if (st.isSymbolicLink())
      throw new A.CliError(`Symbolic links are not allowed: ${label}`);
    if (!st.isDirectory())
      throw new A.CliError(`Parent path is not a directory: ${label}`);
    const realCur = await realpath(cur);
    if (!insideRoot(realRoot, realCur))
      throw new A.CliError(`Path escapes bundle directory: ${label}`);
    cur = realCur;
  }
  return cur;
}

async function readSafeBytes(
  realRoot: string,
  relPath: string,
  allowInternalOkf = false,
): Promise<Uint8Array | null> {
  const segments = splitSafeRelSegments(relPath, allowInternalOkf);
  const info = await resolveSafeExisting(realRoot, segments, relPath);
  if (!info.exists) return null;
  if (!info.stat.isFile())
    throw new A.CliError(`Expected regular file at ${relPath}`);
  return new Uint8Array(await readFile(info.absPath));
}

async function writeSafeBytes(
  realRoot: string,
  relPath: string,
  bytes: Uint8Array,
  allowInternalOkf = false,
): Promise<void> {
  const segments = splitSafeRelSegments(relPath, allowInternalOkf);
  const parentAbs = await ensureSafeParentDir(
    realRoot,
    segments.slice(0, -1),
    relPath,
  );
  const leafAbs = path.join(parentAbs, segments[segments.length - 1]!);
  const leafSt = await lstat(leafAbs).catch(missingToNull);
  if (leafSt) {
    if (leafSt.isSymbolicLink())
      throw new A.CliError(`Symbolic links are not allowed: ${relPath}`);
    if (leafSt.isDirectory())
      throw new A.CliError(`Cannot overwrite directory with file: ${relPath}`);
    const realLeaf = await realpath(leafAbs);
    if (!insideRoot(realRoot, realLeaf))
      throw new A.CliError(`Path escapes bundle directory: ${relPath}`);
  }
  await writeFile(leafAbs, bytes);
}

async function writeSafeAtomicJson(
  realRoot: string,
  relPath: string,
  data: unknown,
): Promise<void> {
  const segments = validateInternalOkfPath(relPath);
  const parentAbs = await ensureSafeParentDir(
    realRoot,
    segments.slice(0, -1),
    relPath,
  );
  const fileName = segments[segments.length - 1]!;
  const targetAbs = path.join(parentAbs, fileName);
  const targetSt = await lstat(targetAbs).catch(missingToNull);
  if (targetSt) {
    if (targetSt.isSymbolicLink())
      throw new A.CliError(`Symbolic links are not allowed: ${relPath}`);
    if (targetSt.isDirectory())
      throw new A.CliError(`Cannot overwrite directory with file: ${relPath}`);
    const realTarget = await realpath(targetAbs);
    if (!insideRoot(realRoot, realTarget))
      throw new A.CliError(`Path escapes bundle directory: ${relPath}`);
  }
  const tmpAbs = path.join(
    parentAbs,
    `.tmp-${fileName}-${process.pid}-${crypto.randomUUID().slice(0, 8)}`,
  );
  try {
    await writeFile(tmpAbs, `${JSON.stringify(data, null, 2)}\n`, {
      encoding: "utf8",
      flag: "wx",
    });
    const realTmp = await realpath(tmpAbs);
    if (!insideRoot(realRoot, realTmp))
      throw new A.CliError(`Path escapes bundle directory: ${relPath}`);
    await rename(tmpAbs, targetAbs);
  } catch (e) {
    await unlink(tmpAbs).catch(() => undefined);
    throw e;
  }
}

async function deleteSafeFile(
  realRoot: string,
  relPath: string,
): Promise<void> {
  const segments = splitSafeRelSegments(relPath, false);
  const info = await resolveSafeExisting(realRoot, segments, relPath);
  if (!info.exists) return;
  if (!info.stat.isFile())
    throw new A.CliError(`Cannot delete non-file path: ${relPath}`);
  await unlink(info.absPath);
  let dir = path.dirname(info.absPath);
  while (dir !== realRoot && insideRoot(realRoot, dir)) {
    const st = await lstat(dir).catch(missingToNull);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) break;
    const realDir = await realpath(dir);
    if (realDir === realRoot || !insideRoot(realRoot, realDir)) break;
    const removed = await rmdir(realDir).then(
      () => true,
      () => false,
    );
    if (!removed) break;
    dir = path.dirname(realDir);
  }
}

async function dirHasNonDeletableEntries(
  realRoot: string,
  absDir: string,
  relPrefix: string,
  deleteSet: ReadonlySet<string>,
): Promise<boolean> {
  const entries = await readdir(absDir, { withFileTypes: true });
  for (const d of entries) {
    if (!d.name || d.name.startsWith(".")) return true;
    const childRel = `${relPrefix}/${d.name}`;
    const childAbs = path.join(absDir, d.name);
    const st = await lstat(childAbs);
    if (st.isSymbolicLink())
      throw new A.CliError(`Symbolic links are not allowed: ${childRel}`);
    const realChild = await realpath(childAbs);
    if (!insideRoot(realRoot, realChild))
      throw new A.CliError(`Path escapes bundle directory: ${childRel}`);
    if (st.isDirectory()) {
      if (
        await dirHasNonDeletableEntries(
          realRoot,
          realChild,
          childRel,
          deleteSet,
        )
      )
        return true;
    } else if (st.isFile()) {
      const validPath = splitSafeRelSegments(childRel, false).join("/");
      if (!deleteSet.has(validPath)) return true;
    } else {
      return true;
    }
  }
  return false;
}

async function checkStructuralCollision(
  realRoot: string | null,
  writePath: string,
  localFiles: ReadonlyMap<string, LocalFileEntry>,
  deleteSet: ReadonlySet<string>,
): Promise<{ collision: boolean; needsEmptyDirCleanup: boolean }> {
  for (const localPath of localFiles.keys()) {
    if (pathsCollide(writePath, localPath) && !deleteSet.has(localPath))
      return { collision: true, needsEmptyDirCleanup: false };
  }
  if (!realRoot) return { collision: false, needsEmptyDirCleanup: false };
  const segments = splitSafeRelSegments(writePath, false);
  let cur = realRoot;
  for (let i = 0; i < segments.length; i += 1) {
    cur = path.join(cur, segments[i]!);
    const st = await lstat(cur).catch(missingToNull);
    if (!st) return { collision: false, needsEmptyDirCleanup: false };
    if (st.isSymbolicLink())
      throw new A.CliError(`Symbolic links are not allowed: ${writePath}`);
    const realCur = await realpath(cur);
    if (!insideRoot(realRoot, realCur))
      throw new A.CliError(`Path escapes bundle directory: ${writePath}`);
    if (i < segments.length - 1) {
      if (!st.isDirectory()) {
        const prefix = segments.slice(0, i + 1).join("/");
        return {
          collision: !(st.isFile() && deleteSet.has(prefix)),
          needsEmptyDirCleanup: false,
        };
      }
    } else if (st.isDirectory()) {
      const blocked = await dirHasNonDeletableEntries(
        realRoot,
        realCur,
        writePath,
        deleteSet,
      );
      return { collision: blocked, needsEmptyDirCleanup: !blocked };
    }
    cur = realCur;
  }
  return { collision: false, needsEmptyDirCleanup: false };
}

async function removeEmptyDirTree(
  realRoot: string,
  dirRelPath: string,
): Promise<void> {
  const segments = splitSafeRelSegments(dirRelPath, false);
  const info = await resolveSafeExisting(realRoot, segments, dirRelPath);
  if (!info.exists || !info.stat.isDirectory()) return;
  const prune = async (absDir: string): Promise<void> => {
    const entries = await readdir(absDir, { withFileTypes: true });
    for (const d of entries) {
      const childAbs = path.join(absDir, d.name);
      const st = await lstat(childAbs);
      if (st.isSymbolicLink() || !st.isDirectory()) return;
      const realChild = await realpath(childAbs);
      if (!insideRoot(realRoot, realChild)) return;
      await prune(realChild);
    }
    await rmdir(absDir).catch(() => undefined);
  };
  await prune(info.absPath);
}

async function scanLocalBundleFiles(
  realRoot: string,
): Promise<Map<string, LocalFileEntry>> {
  const files = new Map<string, LocalFileEntry>();
  const walk = async (absDir: string, relPrefix: string): Promise<void> => {
    const entries = (await readdir(absDir, { withFileTypes: true })).sort(
      (a, b) => a.name.localeCompare(b.name),
    );
    for (const d of entries) {
      if (!d.name || d.name.startsWith(".")) continue;
      const childRel = relPrefix ? `${relPrefix}/${d.name}` : d.name;
      const childAbs = path.join(absDir, d.name);
      const st = await lstat(childAbs);
      if (st.isSymbolicLink())
        throw new A.CliError(`Symbolic links are not allowed: ${childRel}`);
      const realChild = await realpath(childAbs);
      if (!insideRoot(realRoot, realChild))
        throw new A.CliError(`Path escapes bundle directory: ${childRel}`);
      if (st.isDirectory()) await walk(realChild, childRel);
      else if (st.isFile()) {
        const validPath = splitSafeRelSegments(childRel, false).join("/");
        const bytes = new Uint8Array(await readFile(realChild));
        files.set(validPath, { bytes, sha256: sha256Hex(bytes) });
      } else
        throw new A.CliError(`Unsupported special file in bundle: ${childRel}`);
    }
  };
  await walk(realRoot, "");
  assertNoCaseInsensitivePathCollisions(files.keys(), "local bundle", true);
  return files;
}

async function inspectConflictsTree(
  realRoot: string,
): Promise<{ files: string[]; dirs: string[] }> {
  const info = await resolveSafeExisting(
    realRoot,
    [".okf", "conflicts"],
    CONFLICTS_DIR_REL,
  );
  if (!info.exists) return { files: [], dirs: [] };
  if (!info.stat.isDirectory())
    throw new A.CliError(`${CONFLICTS_DIR_REL} must be a directory.`);
  const files: string[] = [];
  const dirs: string[] = [];
  const walk = async (absDir: string, relPrefix: string): Promise<void> => {
    const entries = (await readdir(absDir, { withFileTypes: true })).sort(
      (a, b) => a.name.localeCompare(b.name),
    );
    for (const d of entries) {
      const childRel = relPrefix ? `${relPrefix}/${d.name}` : d.name;
      const label = `${CONFLICTS_DIR_REL}/${childRel}`;
      const childAbs = path.join(absDir, d.name);
      const st = await lstat(childAbs);
      if (st.isSymbolicLink())
        throw new A.CliError(`Symbolic links are not allowed: ${label}`);
      const realChild = await realpath(childAbs);
      if (!insideRoot(realRoot, realChild))
        throw new A.CliError(`Path escapes bundle directory: ${label}`);
      if (st.isDirectory()) {
        dirs.push(childRel);
        await walk(realChild, childRel);
      } else if (st.isFile()) files.push(childRel);
      else
        throw new A.CliError(`Unsupported special file in conflicts: ${label}`);
    }
  };
  await walk(info.absPath, "");
  assertNoCaseInsensitivePathCollisions(files, CONFLICTS_DIR_REL, true);
  return { files, dirs };
}

const listConflictFiles = async (realRoot: string): Promise<string[]> =>
  (await inspectConflictsTree(realRoot)).files;

async function readSyncState(realRoot: string): Promise<SyncState | null> {
  const rawBytes = await readSafeBytes(realRoot, SYNC_STATE_REL, true);
  if (!rawBytes) return null;
  if (!C.isLosslessUtf8(rawBytes))
    throw new A.CliError(`Malformed UTF-8 in ${SYNC_STATE_REL}.`);
  const parsedJson = A.parseJson(
    UTF8_DECODER.decode(rawBytes),
    `Malformed JSON in ${SYNC_STATE_REL}.`,
  );
  const parsed = SyncStateSchema.safeParse(parsedJson);
  if (!parsed.success)
    throw new A.CliError(
      `Invalid sync state in ${SYNC_STATE_REL}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "root"}: ${i.message}`).join("; ")}`,
    );
  for (const relPath of Object.keys(parsed.data.files))
    splitSafeRelSegments(relPath, false);
  assertNoCaseInsensitivePathCollisions(
    Object.keys(parsed.data.files),
    SYNC_STATE_REL,
    true,
  );
  for (const c of normalizeStateConflicts(parsed.data.conflicts)) {
    splitSafeRelSegments(c.path, false);
    const segs = validateInternalOkfPath(c.conflictPath);
    if (segs[1] !== "conflicts" || segs.length < 3)
      throw new A.CliError(
        `Invalid conflict path in ${SYNC_STATE_REL}: ${c.conflictPath}`,
      );
  }
  return parsed.data;
}

function encodeBundleFile(
  relPath: string,
  entry: LocalFileEntry,
): S.OkfBundleFile {
  const utf8 = C.isLosslessUtf8(entry.bytes);
  return {
    path: relPath,
    content: utf8
      ? UTF8_DECODER.decode(entry.bytes)
      : Buffer.from(entry.bytes).toString("base64"),
    encoding: utf8 ? "utf8" : "base64",
    sha256: entry.sha256,
    sizeBytes: entry.bytes.byteLength,
  };
}

function decodeRemoteFiles(
  files: ReadonlyArray<S.OkfBundleFile>,
): Map<string, RemoteFileEntry> {
  const remote = new Map<string, RemoteFileEntry>();
  const seenLower = new Map<string, string>();
  for (const f of files) {
    const relPath = splitSafeRelSegments(f.path, false).join("/");
    if (remote.has(relPath))
      throw new A.CliError(`Duplicate file path in remote bundle: ${relPath}`);
    const lower = relPath.toLowerCase();
    const prior = seenLower.get(lower);
    if (prior !== undefined)
      throw new A.CliError(
        `Case-insensitive path collision in remote bundle: "${prior}" and "${relPath}".`,
      );
    seenLower.set(lower, relPath);
    const encoding: "utf8" | "base64" =
      f.encoding === "base64" ? "base64" : "utf8";
    let bytes: Uint8Array;
    if (encoding === "base64") {
      try {
        bytes = C.decodeStrictBase64(f.content);
      } catch (e) {
        throw new A.CliError(
          `Invalid base64 content for remote file "${relPath}": ${C.errMsg(e)}`,
        );
      }
    } else {
      bytes = new Uint8Array(Buffer.from(f.content, "utf8"));
    }
    const sha256 = sha256Hex(bytes);
    if (f.sha256 && f.sha256.toLowerCase() !== sha256)
      throw new A.CliError(
        `Integrity check failed for remote file "${relPath}": expected sha256 ${f.sha256}, got ${sha256}.`,
      );
    remote.set(relPath, { bytes, sha256, encoding });
  }
  assertNoCaseInsensitivePathCollisions(remote.keys(), "remote bundle", true);
  return remote;
}

function formatConflictResolution(
  rawDir: string,
  kbId: string,
  conflicts: ReadonlyArray<SyncConflictEntry>,
): string {
  const lines = conflicts.map(
    (c) => `  - [${c.kind}] ${c.path} -> ${c.conflictPath}`,
  );
  return [
    `Pull completed with ${conflicts.length} unresolved conflict(s) in ${rawDir}:`,
    ...lines,
    "Local files were preserved untouched. Resolve conflicts before pushing:",
    "  1. Inspect each file in .okf/conflicts/ alongside your local file.",
    "  2. Merge desired changes into the local file (or delete both files for modify_delete if accepting remote deletion), then delete the resolved file(s) from .okf/conflicts/.",
    `  3. Run \`okfkb bundle push ${rawDir} --kb ${kbId}\` (or re-run \`okfkb bundle pull ${rawDir} --kb ${kbId}\`).`,
  ].join("\n");
}

function assertBoundServerUrl(
  activeServerUrl: string,
  state: SyncState | null,
  outDir: string,
): void {
  if (!state) return;
  const statePath = path.join(outDir, SYNC_STATE_REL);
  if (!state.serverUrl?.trim())
    throw new A.CliError(
      `Sync state server mismatch in ${statePath}: workspace sync state is missing serverUrl and cannot be verified against active server "${activeServerUrl}".`,
    );
  const boundServerUrl = normalizeServerUrl(state.serverUrl);
  if (boundServerUrl !== activeServerUrl)
    throw new A.CliError(
      `Sync state server mismatch in ${statePath}: workspace is bound to server "${boundServerUrl}", but active server is "${activeServerUrl}".`,
    );
}

function resolveBoundKbId(
  explicitKb: string | undefined,
  defaultKbId: string | undefined,
  state: SyncState | null,
  outDir: string,
  config: Parameters<typeof resolveKbId>[1],
): string {
  const requested = explicitKb?.trim() || defaultKbId?.trim();
  if (state) {
    if (requested && requested !== state.kbId)
      throw new A.CliError(
        `Sync state KB mismatch in ${path.join(outDir, SYNC_STATE_REL)}: directory is synced with KB "${state.kbId}", but target KB is "${requested}".`,
      );
    return requested ?? state.kbId;
  }
  return resolveKbId(explicitKb, config);
}

async function handleBundlePull(
  rawDir: string,
  explicitKb: string | undefined,
  dryRun: boolean,
  asJson: boolean,
): Promise<void> {
  const outDir = path.resolve(rawDir);
  const { config, client } = await createClient();
  const activeServerUrl = normalizeServerUrl(config.serverUrl);
  const existingRoot = await validateRootDir(outDir, false);
  const state = existingRoot ? await readSyncState(existingRoot) : null;
  assertBoundServerUrl(activeServerUrl, state, outDir);
  const kbId = resolveBoundKbId(
    explicitKb,
    config.defaultKbId,
    state,
    outDir,
    config,
  );
  const existingConflictTree = existingRoot
    ? await inspectConflictsTree(existingRoot)
    : { files: [], dirs: [] };
  const existingConflictRels = existingConflictTree.files;
  const localFiles = existingRoot
    ? await scanLocalBundleFiles(existingRoot)
    : new Map<string, LocalFileEntry>();
  const bundle = await client.exportOkfBundle(kbId);
  if (bundle.kbId !== kbId)
    throw new A.CliError(
      `Remote bundle KB mismatch: expected "${kbId}", got "${bundle.kbId}".`,
    );
  const remoteFiles = decodeRemoteFiles(bundle.files);

  const priorConflictEntries = normalizeStateConflicts(state?.conflicts);
  const priorConflictsByConflictPath = new Map(
    priorConflictEntries.map((c) => [c.conflictPath, c]),
  );
  const priorConflictsByBundlePath = new Map(
    priorConflictEntries.map((c) => [c.path, c]),
  );
  const existingConflictsByBundlePath = new Map<string, SyncConflictEntry[]>();
  const addExistingConflict = (entry: SyncConflictEntry) => {
    const list = existingConflictsByBundlePath.get(entry.path);
    if (list) list.push(entry);
    else existingConflictsByBundlePath.set(entry.path, [entry]);
  };
  for (const rel of existingConflictRels) {
    const conflictPath = `${CONFLICTS_DIR_REL}/${rel}`;
    const prior = priorConflictsByConflictPath.get(conflictPath);
    if (prior) {
      addExistingConflict(prior);
      continue;
    }
    const inferred = rel.endsWith(".deleted")
      ? rel.slice(0, -8)
      : rel.endsWith(".remote")
        ? rel.slice(0, -7)
        : rel;
    const bundlePath = inferred || rel;
    const priorByPath = priorConflictsByBundlePath.get(bundlePath);
    addExistingConflict({
      path: bundlePath,
      kind: priorByPath?.kind ?? "unresolved_conflict",
      conflictPath,
      baseSha256: priorByPath?.baseSha256 ?? null,
      localSha256: null,
      remoteSha256: priorByPath?.remoteSha256 ?? null,
      ...(priorByPath?.remoteEncoding
        ? { remoteEncoding: priorByPath.remoteEncoding }
        : {}),
    });
  }

  const allPaths = [
    ...new Set([
      ...Object.keys(state?.files ?? {}),
      ...priorConflictsByBundlePath.keys(),
      ...localFiles.keys(),
      ...remoteFiles.keys(),
    ]),
  ].sort((a, b) => a.localeCompare(b));
  assertNoCaseInsensitivePathCollisions(allPaths, "bundle pull");

  const writes: Array<{
    path: string;
    bytes: Uint8Array;
    sha256: string;
    encoding: "utf8" | "base64";
    baseSha: string | null;
  }> = [];
  const deletes: string[] = [];
  const preserved: string[] = [];
  const converged: string[] = [];
  let unchanged = 0;
  const conflictWrites: Array<{ conflictPath: string; bytes: Uint8Array }> = [];
  const conflicts: SyncConflictEntry[] = [];
  const nextFiles: Record<string, string> = {};

  const occupiedFilesLower = new Set<string>();
  const occupiedDirsLower = new Set<string>();
  const allocatedFilesLower = new Set<string>();
  const markAncestorsAsDirs = (conflictPath: string) => {
    const parts = conflictPath.split("/");
    for (let i = 3; i < parts.length; i += 1)
      occupiedDirsLower.add(parts.slice(0, i).join("/").toLowerCase());
  };
  for (const rel of existingConflictTree.files) {
    const cp = `${CONFLICTS_DIR_REL}/${rel}`;
    occupiedFilesLower.add(cp.toLowerCase());
    markAncestorsAsDirs(cp);
  }
  for (const dirRel of existingConflictTree.dirs) {
    const dp = `${CONFLICTS_DIR_REL}/${dirRel}`;
    occupiedDirsLower.add(dp.toLowerCase());
    markAncestorsAsDirs(dp);
  }
  const hasBlockedAncestor = (cand: string) => {
    const parts = cand.split("/");
    for (let i = 3; i < parts.length; i += 1) {
      if (occupiedFilesLower.has(parts.slice(0, i).join("/").toLowerCase()))
        return true;
    }
    return false;
  };
  const fitsSegmentLimit = (cand: string) =>
    cand.split("/").every((seg) => Buffer.byteLength(seg, "utf8") <= 255);
  const isValidConflictTarget = (cand: string) =>
    fitsSegmentLimit(cand) &&
    !occupiedDirsLower.has(cand.toLowerCase()) &&
    !hasBlockedAncestor(cand);
  const canUseConflictPath = (
    cand: string,
    ownedExistingLower?: ReadonlySet<string>,
  ) => {
    if (!isValidConflictTarget(cand)) return false;
    const lower = cand.toLowerCase();
    if (allocatedFilesLower.has(lower)) return false;
    return (
      !occupiedFilesLower.has(lower) || Boolean(ownedExistingLower?.has(lower))
    );
  };
  const reserveConflictPath = (conflictPath: string) => {
    const lower = conflictPath.toLowerCase();
    allocatedFilesLower.add(lower);
    occupiedFilesLower.add(lower);
    markAncestorsAsDirs(conflictPath);
  };
  const allocateConflictPath = (
    relPath: string,
    isDeletedMarker: boolean,
    existingForPath: readonly SyncConflictEntry[],
  ): string => {
    const ownedExistingLower = new Set(
      existingForPath.map((ex) => ex.conflictPath.toLowerCase()),
    );
    const reusable = existingForPath.find(
      (ex) =>
        priorConflictsByConflictPath.has(ex.conflictPath) &&
        (isDeletedMarker
          ? ex.kind === "modify_delete" || ex.conflictPath.endsWith(".deleted")
          : ex.kind !== "modify_delete" &&
            !ex.conflictPath.endsWith(".deleted")) &&
        canUseConflictPath(ex.conflictPath, ownedExistingLower),
    );
    if (reusable) return reusable.conflictPath;
    const preferred = isDeletedMarker
      ? `${CONFLICTS_DIR_REL}/${relPath}.deleted`
      : `${CONFLICTS_DIR_REL}/${relPath}`;
    if (canUseConflictPath(preferred, ownedExistingLower)) return preferred;
    const ext = isDeletedMarker ? ".deleted" : ".remote";
    if (
      !hasBlockedAncestor(preferred) &&
      fitsSegmentLimit(preferred.slice(0, preferred.lastIndexOf("/")))
    ) {
      const base = isDeletedMarker ? preferred : `${preferred}.remote`;
      const baseLeaf = base.slice(base.lastIndexOf("/") + 1);
      if (
        Buffer.byteLength(baseLeaf, "utf8") <= 200 &&
        canUseConflictPath(base, ownedExistingLower)
      )
        return base;
      for (let n = 2; ; n += 1) {
        const cand = `${base}.${n}`;
        const candLeaf = cand.slice(cand.lastIndexOf("/") + 1);
        if (Buffer.byteLength(candLeaf, "utf8") > 200) break;
        if (canUseConflictPath(cand, ownedExistingLower)) return cand;
      }
    }
    const flatBase = relPath.replaceAll("/", "__");
    const flatLeaf = `${flatBase}${ext}`;
    if (Buffer.byteLength(flatLeaf, "utf8") <= 200) {
      const flatCand = `${CONFLICTS_DIR_REL}/${flatLeaf}`;
      if (canUseConflictPath(flatCand, ownedExistingLower)) return flatCand;
    }
    const hash = crypto
      .createHash("sha256")
      .update(relPath)
      .digest("hex")
      .slice(0, 8);
    const safePrefix =
      flatBase
        .replace(/[^A-Za-z0-9._-]+/gu, "_")
        .replace(/^[._]+|[._]+$/gu, "")
        .slice(0, 80) || "conflict";
    const hashedFirst = `${CONFLICTS_DIR_REL}/${safePrefix}-${hash}${ext}`;
    if (canUseConflictPath(hashedFirst, ownedExistingLower)) return hashedFirst;
    for (let n = 2; ; n += 1) {
      const cand = `${CONFLICTS_DIR_REL}/${safePrefix}-${hash}-${n}${ext}`;
      if (canUseConflictPath(cand, ownedExistingLower)) return cand;
    }
  };

  const writtenRemoteConflictPaths = new Set<string>();
  const recordConflict = (
    entry: SyncConflictEntry,
    writeBytes?: Uint8Array,
  ) => {
    const lower = entry.conflictPath.toLowerCase();
    if (writeBytes) {
      if (
        !isValidConflictTarget(entry.conflictPath) ||
        allocatedFilesLower.has(lower)
      )
        throw new A.CliError(
          `Invalid conflict sidecar write path: ${entry.conflictPath}`,
        );
      validateInternalOkfPath(entry.conflictPath);
    }
    conflicts.push(entry);
    reserveConflictPath(entry.conflictPath);
    if (writeBytes) {
      conflictWrites.push({
        conflictPath: entry.conflictPath,
        bytes: writeBytes,
      });
      if (
        entry.kind !== "modify_delete" &&
        !entry.conflictPath.endsWith(".deleted")
      )
        writtenRemoteConflictPaths.add(entry.path);
    }
  };

  const keepExistingConflict = (ex: SyncConflictEntry) => {
    const exLower = ex.conflictPath.toLowerCase();
    if (allocatedFilesLower.has(exLower)) return;
    const curLocal = localFiles.get(ex.path);
    const curRemote = remoteFiles.get(ex.path);
    const curRemoteSha = curRemote?.sha256 ?? null;
    const refreshed: SyncConflictEntry = {
      path: ex.path,
      kind: ex.kind,
      conflictPath: ex.conflictPath,
      baseSha256: ex.baseSha256,
      localSha256: curLocal?.sha256 ?? null,
      remoteSha256: curRemoteSha,
      ...(curRemote ? { remoteEncoding: curRemote.encoding } : {}),
    };
    const isRefreshableSidecar =
      ex.kind !== "modify_delete" &&
      !ex.conflictPath.endsWith(".deleted") &&
      (priorConflictsByConflictPath.has(ex.conflictPath) ||
        ex.conflictPath === `${CONFLICTS_DIR_REL}/${ex.path}` ||
        ex.conflictPath === `${CONFLICTS_DIR_REL}/${ex.path}.remote`);
    if (curRemote && isRefreshableSidecar && ex.remoteSha256 !== curRemoteSha) {
      if (canUseConflictPath(ex.conflictPath, new Set([exLower]))) {
        recordConflict(refreshed, curRemote.bytes);
        return;
      }
      if (!writtenRemoteConflictPaths.has(ex.path)) {
        const fallbackPath = allocateConflictPath(
          ex.path,
          false,
          existingConflictsByBundlePath.get(ex.path) ?? [ex],
        );
        recordConflict(
          { ...refreshed, conflictPath: fallbackPath },
          curRemote.bytes,
        );
      }
      recordConflict({
        path: ex.path,
        kind: ex.kind,
        conflictPath: ex.conflictPath,
        baseSha256: ex.baseSha256,
        localSha256: curLocal?.sha256 ?? null,
        remoteSha256: ex.remoteSha256,
        ...(ex.remoteEncoding ? { remoteEncoding: ex.remoteEncoding } : {}),
      });
      return;
    }
    recordConflict(refreshed);
  };

  for (const relPath of allPaths) {
    const existingForPath = existingConflictsByBundlePath.get(relPath) ?? [];
    const priorForPath = priorConflictsByBundlePath.get(relPath);
    const resolvedPrior =
      existingForPath.length === 0 ? priorForPath : undefined;
    const baseSha = resolvedPrior
      ? (resolvedPrior.remoteSha256 ?? undefined)
      : state?.files[relPath];
    const local = localFiles.get(relPath);
    const remote = remoteFiles.get(relPath);
    const localSha = local?.sha256;
    const remoteSha = remote?.sha256;

    if (!state) {
      if (remote && !local) {
        if (existingForPath.length) {
          preserved.push(relPath);
          for (const ex of existingForPath) keepExistingConflict(ex);
        } else {
          writes.push({
            path: relPath,
            bytes: remote.bytes,
            sha256: remote.sha256,
            encoding: remote.encoding,
            baseSha: null,
          });
          nextFiles[relPath] = remote.sha256;
        }
      } else if (!remote && local) {
        preserved.push(relPath);
        for (const ex of existingForPath) keepExistingConflict(ex);
      } else if (remote && local) {
        if (localSha === remoteSha) {
          if (existingForPath.length) {
            for (const ex of existingForPath) keepExistingConflict(ex);
          } else {
            converged.push(relPath);
            nextFiles[relPath] = remote.sha256;
          }
        } else {
          recordConflict(
            {
              path: relPath,
              kind: "initial_divergence",
              conflictPath: allocateConflictPath(
                relPath,
                false,
                existingForPath,
              ),
              baseSha256: null,
              localSha256: local.sha256,
              remoteSha256: remote.sha256,
              remoteEncoding: remote.encoding,
            },
            remote.bytes,
          );
          for (const ex of existingForPath) {
            if (!allocatedFilesLower.has(ex.conflictPath.toLowerCase()))
              keepExistingConflict(ex);
          }
        }
      }
      continue;
    }

    if (baseSha !== undefined) {
      if (localSha === baseSha && remoteSha === baseSha) {
        if (existingForPath.length) {
          nextFiles[relPath] = baseSha;
          for (const ex of existingForPath) keepExistingConflict(ex);
        } else {
          unchanged += 1;
          nextFiles[relPath] = baseSha;
        }
      } else if (localSha === baseSha && remote && remoteSha !== baseSha) {
        if (existingForPath.length) {
          nextFiles[relPath] = baseSha;
          for (const ex of existingForPath) keepExistingConflict(ex);
        } else {
          writes.push({
            path: relPath,
            bytes: remote.bytes,
            sha256: remote.sha256,
            encoding: remote.encoding,
            baseSha,
          });
          nextFiles[relPath] = remote.sha256;
        }
      } else if (localSha === baseSha && !remote) {
        if (existingForPath.length) {
          nextFiles[relPath] = baseSha;
          for (const ex of existingForPath) keepExistingConflict(ex);
        } else {
          deletes.push(relPath);
        }
      } else if (local && localSha !== baseSha && remoteSha === baseSha) {
        preserved.push(relPath);
        nextFiles[relPath] = baseSha;
        for (const ex of existingForPath) keepExistingConflict(ex);
      } else if (local && remote && localSha === remoteSha) {
        if (existingForPath.length) {
          nextFiles[relPath] = baseSha;
          for (const ex of existingForPath) keepExistingConflict(ex);
        } else {
          converged.push(relPath);
          nextFiles[relPath] = remote.sha256;
        }
      } else if (
        local &&
        remote &&
        localSha !== baseSha &&
        remoteSha !== baseSha
      ) {
        nextFiles[relPath] = baseSha;
        recordConflict(
          {
            path: relPath,
            kind: "modify_modify",
            conflictPath: allocateConflictPath(relPath, false, existingForPath),
            baseSha256: baseSha,
            localSha256: local.sha256,
            remoteSha256: remote.sha256,
            remoteEncoding: remote.encoding,
          },
          remote.bytes,
        );
        for (const ex of existingForPath) {
          if (!allocatedFilesLower.has(ex.conflictPath.toLowerCase()))
            keepExistingConflict(ex);
        }
      } else if (local && localSha !== baseSha && !remote) {
        nextFiles[relPath] = baseSha;
        const marker = Buffer.from(
          `${JSON.stringify(
            {
              kind: "modify_delete",
              path: relPath,
              kbId,
              headSha: bundle.headSha,
              baseSha256: baseSha,
              localSha256: local.sha256,
              message:
                "Remote deleted this file while local copy was modified. Keep your local file and delete this marker to re-push it, or delete both files to accept the remote deletion.",
            },
            null,
            2,
          )}\n`,
          "utf8",
        );
        recordConflict(
          {
            path: relPath,
            kind: "modify_delete",
            conflictPath: allocateConflictPath(relPath, true, existingForPath),
            baseSha256: baseSha,
            localSha256: local.sha256,
            remoteSha256: null,
          },
          new Uint8Array(marker),
        );
        for (const ex of existingForPath) {
          if (!allocatedFilesLower.has(ex.conflictPath.toLowerCase()))
            keepExistingConflict(ex);
        }
      } else if (!local && remoteSha === baseSha) {
        preserved.push(relPath);
        nextFiles[relPath] = baseSha;
        for (const ex of existingForPath) keepExistingConflict(ex);
      } else if (!local && remote && remoteSha !== baseSha) {
        nextFiles[relPath] = baseSha;
        recordConflict(
          {
            path: relPath,
            kind: "delete_modify",
            conflictPath: allocateConflictPath(relPath, false, existingForPath),
            baseSha256: baseSha,
            localSha256: null,
            remoteSha256: remote.sha256,
            remoteEncoding: remote.encoding,
          },
          remote.bytes,
        );
        for (const ex of existingForPath) {
          if (!allocatedFilesLower.has(ex.conflictPath.toLowerCase()))
            keepExistingConflict(ex);
        }
      } else if (!local && !remote) {
        if (existingForPath.length) {
          nextFiles[relPath] = baseSha;
          for (const ex of existingForPath) keepExistingConflict(ex);
        }
      }
      continue;
    }

    if (remote && !local) {
      if (existingForPath.length) {
        for (const ex of existingForPath) keepExistingConflict(ex);
      } else {
        writes.push({
          path: relPath,
          bytes: remote.bytes,
          sha256: remote.sha256,
          encoding: remote.encoding,
          baseSha: null,
        });
        nextFiles[relPath] = remote.sha256;
      }
    } else if (local && !remote) {
      preserved.push(relPath);
      for (const ex of existingForPath) keepExistingConflict(ex);
    } else if (local && remote) {
      if (localSha === remoteSha) {
        if (existingForPath.length) {
          for (const ex of existingForPath) keepExistingConflict(ex);
        } else {
          converged.push(relPath);
          nextFiles[relPath] = remote.sha256;
        }
      } else {
        const priorKind = existingForPath.find(
          (ex) => ex.kind === "initial_divergence",
        )?.kind;
        recordConflict(
          {
            path: relPath,
            kind: priorKind ?? "modify_modify",
            conflictPath: allocateConflictPath(relPath, false, existingForPath),
            baseSha256: null,
            localSha256: local.sha256,
            remoteSha256: remote.sha256,
            remoteEncoding: remote.encoding,
          },
          remote.bytes,
        );
        for (const ex of existingForPath) {
          if (!allocatedFilesLower.has(ex.conflictPath.toLowerCase()))
            keepExistingConflict(ex);
        }
      }
    }
  }

  for (const entries of existingConflictsByBundlePath.values()) {
    for (const ex of entries) {
      if (!allocatedFilesLower.has(ex.conflictPath.toLowerCase()))
        keepExistingConflict(ex);
    }
  }

  const deleteSet = new Set(deletes);
  const safeWrites: typeof writes = [];
  const emptyDirCleanups: string[] = [];
  for (const w of writes) {
    const check = await checkStructuralCollision(
      existingRoot,
      w.path,
      localFiles,
      deleteSet,
    );
    if (check.collision) {
      if (w.baseSha !== null) nextFiles[w.path] = w.baseSha;
      else delete nextFiles[w.path];
      const conflictPath = allocateConflictPath(w.path, false, []);
      recordConflict(
        {
          path: w.path,
          kind: "structural_conflict",
          conflictPath,
          baseSha256: w.baseSha,
          localSha256: null,
          remoteSha256: w.sha256,
          remoteEncoding: w.encoding,
        },
        w.bytes,
      );
    } else {
      safeWrites.push(w);
      if (check.needsEmptyDirCleanup) emptyDirCleanups.push(w.path);
    }
  }

  const conflictsByPath = new Map<string, SyncConflictRecord>();
  for (const c of conflicts) {
    const prev = conflictsByPath.get(c.path);
    if (
      prev &&
      (isValidConflictTarget(prev.conflictPath) ||
        !isValidConflictTarget(c.conflictPath))
    )
      continue;
    conflictsByPath.set(c.path, {
      kind: c.kind,
      conflictPath: c.conflictPath,
      baseSha256: c.baseSha256,
      localSha256: c.localSha256,
      remoteSha256: c.remoteSha256,
      ...(c.remoteEncoding ? { remoteEncoding: c.remoteEncoding } : {}),
    });
  }
  const sortedConflictsRecord = Object.fromEntries(
    [...conflictsByPath.entries()].sort(([a], [b]) => a.localeCompare(b)),
  );
  conflicts.sort((a, b) => a.conflictPath.localeCompare(b.conflictPath));
  const sortedNextFiles = Object.fromEntries(
    Object.entries(nextFiles).sort(([a], [b]) => a.localeCompare(b)),
  );

  if (!dryRun) {
    const realRoot = (await validateRootDir(outDir, true))!;
    for (const d of deletes) await deleteSafeFile(realRoot, d);
    for (const dirRel of emptyDirCleanups)
      await removeEmptyDirTree(realRoot, dirRel);
    for (const w of safeWrites) await writeSafeBytes(realRoot, w.path, w.bytes);
    for (const cw of conflictWrites)
      await writeSafeBytes(realRoot, cw.conflictPath, cw.bytes, true);
    const nextState: SyncState = {
      version: 1,
      kbId,
      serverUrl: activeServerUrl,
      headSha: bundle.headSha,
      syncedAt: new Date().toISOString(),
      files: sortedNextFiles,
      ...(Object.keys(sortedConflictsRecord).length
        ? { conflicts: sortedConflictsRecord }
        : {}),
    };
    await writeSafeAtomicJson(realRoot, SYNC_STATE_REL, nextState);
  }

  const payload = {
    kbId,
    okfVersion: bundle.okfVersion,
    headSha: bundle.headSha,
    previousHeadSha: state?.headSha ?? null,
    dir: outDir,
    dryRun,
    written: safeWrites.map((w) => w.path),
    deleted: deletes,
    preserved,
    converged,
    unchanged,
    conflicts,
    stateUpdated: !dryRun,
  };

  if (asJson) {
    A.printJson(payload);
  } else {
    A.outLines(
      `Bundle pull [${dryRun ? "dry-run" : conflicts.length ? "conflicts" : "synced"}] — KB ${kbId} -> ${outDir}`,
      `  Head SHA:  ${bundle.headSha}${state ? ` (was ${state.headSha.slice(0, 12)})` : ""}`,
      `  Written:   ${safeWrites.length} | Deleted: ${deletes.length} | Preserved: ${preserved.length} | Converged: ${converged.length} | Unchanged: ${unchanged} | Conflicts: ${conflicts.length}`,
      safeWrites.length
        ? `\nWritten:\n${safeWrites.map((w) => `  + ${w.path}`).join("\n")}`
        : false,
      deletes.length
        ? `\nDeleted:\n${deletes.map((d) => `  - ${d}`).join("\n")}`
        : false,
      preserved.length
        ? `\nPreserved local changes:\n${preserved.map((p) => `  ~ ${p}`).join("\n")}`
        : false,
      conflicts.length && dryRun
        ? `\nPredicted conflicts (dry-run, no files written):\n${conflicts.map((c) => `  ! [${c.kind}] ${c.path} -> ${c.conflictPath}`).join("\n")}`
        : false,
    );
  }

  if (!dryRun && conflicts.length)
    throw new A.CliError(formatConflictResolution(rawDir, kbId, conflicts), 1);
}

async function handleBundlePush(
  rawDir: string,
  explicitKb: string | undefined,
  commitMessage: string | undefined,
  dryRun: boolean,
  asJson: boolean,
): Promise<void> {
  const outDir = path.resolve(rawDir);
  const { config, client } = await createClient();
  const activeServerUrl = normalizeServerUrl(config.serverUrl);
  const realRoot = await validateRootDir(outDir, false);
  if (!realRoot) throw new A.CliError(`Bundle directory not found: ${outDir}`);
  const state = await readSyncState(realRoot);
  if (!state)
    throw new A.CliError(
      `Missing sync state at ${path.join(outDir, SYNC_STATE_REL)}. Run \`okfkb bundle pull ${rawDir} --kb <kbId>\` first.`,
    );
  assertBoundServerUrl(activeServerUrl, state, outDir);
  const kbId = resolveBoundKbId(
    explicitKb,
    config.defaultKbId,
    state,
    outDir,
    config,
  );
  const unresolvedConflicts = await listConflictFiles(realRoot);
  if (unresolvedConflicts.length) {
    const conflictPaths = unresolvedConflicts.map(
      (rel) => `${CONFLICTS_DIR_REL}/${rel}`,
    );
    if (asJson)
      A.printJson({
        blocked: true,
        reason: "unresolved_conflicts",
        kbId,
        dir: outDir,
        unresolvedConflicts: conflictPaths,
      });
    const listed = conflictPaths.map((p) => `  - ${p}`).join("\n");
    throw new A.CliError(
      `Cannot push bundle while unresolved conflicts exist in ${path.join(outDir, CONFLICTS_DIR_REL)}:\n${listed}\nResolve each conflict in your local files, remove the resolved files under ${CONFLICTS_DIR_REL}/, then re-run \`okfkb bundle push ${rawDir} --kb ${kbId}\`.`,
      1,
    );
  }

  const localFiles = await scanLocalBundleFiles(realRoot);
  const resolvedConflictsByPath = new Map(
    normalizeStateConflicts(state.conflicts).map((c) => [c.path, c]),
  );
  const allPushPaths = [
    ...new Set([
      ...Object.keys(state.files),
      ...resolvedConflictsByPath.keys(),
      ...localFiles.keys(),
    ]),
  ].sort((a, b) => a.localeCompare(b));
  assertNoCaseInsensitivePathCollisions(allPushPaths, "bundle push");

  const upserts: S.OkfBundleFile[] = [];
  const deletes: string[] = [];
  for (const relPath of allPushPaths) {
    const prior = resolvedConflictsByPath.get(relPath);
    const remoteSha = prior
      ? prior.remoteSha256
      : (state.files[relPath] ?? null);
    const local = localFiles.get(relPath);
    if (local) {
      if (remoteSha !== local.sha256)
        upserts.push(encodeBundleFile(relPath, local));
    } else if (remoteSha !== null) {
      deletes.push(relPath);
    }
  }

  let res: S.PushOkfBundleResponse;
  try {
    res = await client.pushOkfBundle(kbId, {
      expectedHeadSha: state.headSha,
      upserts,
      deletes,
      ...(commitMessage?.trim() ? { commitMessage: commitMessage.trim() } : {}),
      dryRun,
    });
  } catch (e) {
    if (e instanceof A.CliError && e.status === 409) {
      if (isHeadMismatchConflict(e)) {
        const recoveryCmd = `okfkb bundle pull ${rawDir} --kb ${kbId}`;
        if (asJson)
          A.printJson({
            conflict: true,
            status: 409,
            code: e.code ?? "conflict",
            kbId,
            dir: outDir,
            expectedHeadSha: state.headSha,
            error: e.message,
            recoveryCommand: recoveryCmd,
          });
        throw new A.CliError(
          `Push rejected (HTTP 409 Conflict): remote KB ${kbId} has advanced beyond local base ${state.headSha.slice(0, 12)}.\nYour local edits were preserved untouched.\nRun \`${recoveryCmd}\` to merge remote changes, resolve any files in ${CONFLICTS_DIR_REL}/, then re-run \`okfkb bundle push ${rawDir} --kb ${kbId}\`.`,
          1,
          {
            code: e.code ?? "CONFLICT",
            status: 409,
            requestId: e.requestId,
            traceId: e.traceId,
          },
        );
      }
      if (asJson)
        A.printJson({
          conflict: true,
          status: 409,
          code: e.code ?? "conflict",
          kbId,
          dir: outDir,
          error: e.message,
        });
      throw e;
    }
    throw e;
  }

  if (!dryRun) {
    const nextFiles = Object.fromEntries(
      [...localFiles.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([relPath, entry]) => [relPath, entry.sha256]),
    );
    const nextState: SyncState = {
      version: 1,
      kbId,
      serverUrl: activeServerUrl,
      headSha: res.headSha,
      syncedAt: new Date().toISOString(),
      files: nextFiles,
    };
    await writeSafeAtomicJson(realRoot, SYNC_STATE_REL, nextState);
  }

  const payload = {
    ...res,
    dir: outDir,
    upsertedPaths: upserts.map((u) => u.path),
    deletedPaths: deletes,
    stateUpdated: !dryRun,
  };
  if (asJson) return A.printJson(payload);
  A.outLines(
    `Bundle push [${dryRun ? "dry-run" : "pushed"}] — ${outDir} -> KB ${res.kbId}`,
    `  Head SHA: ${res.headSha} (previous: ${res.previousHeadSha.slice(0, 12)})`,
    `  Upserted: ${res.upsertedCount} | Deleted: ${res.deletedCount} | Indexed: ${res.pageCount} page(s), ${res.sectionCount} section(s)`,
    upserts.length
      ? `\nUpserts:\n${upserts.map((u) => `  + ${u.path} (${u.encoding ?? "utf8"})`).join("\n")}`
      : false,
    deletes.length
      ? `\nDeletes:\n${deletes.map((d) => `  - ${d}`).join("\n")}`
      : false,
  );
}

async function writeHtmlOutput(outPath: string, html: string): Promise<void> {
  const existing = await lstat(outPath).catch(missingToNull);
  if (existing) {
    if (existing.isSymbolicLink())
      throw new A.CliError(`Symbolic links are not allowed: ${outPath}`);
    if (existing.isDirectory())
      throw new A.CliError(`Output path is a directory: ${outPath}`);
  }
  await mkdir(path.dirname(outPath), { recursive: true });
  await writeFile(outPath, html, "utf8");
}

async function handleBundleViz(
  rawArg: string | undefined,
  explicitKb: string | undefined,
  explicitOut: string | undefined,
  asJson: boolean,
): Promise<void> {
  const trimmedArg = rawArg?.trim();
  const trimmedKb = explicitKb?.trim();
  const trimmedOut = explicitOut?.trim();

  let argStat: Awaited<ReturnType<typeof lstat>> | null = null;
  const resolvedArg = trimmedArg ? path.resolve(trimmedArg) : undefined;
  if (resolvedArg) {
    argStat = await lstat(resolvedArg).catch(missingToNull);
    if (argStat?.isSymbolicLink())
      throw new A.CliError(`Symbolic links are not allowed: ${resolvedArg}`);
  }

  const isOffline = Boolean(
    !trimmedKb && resolvedArg && argStat?.isDirectory(),
  );
  if (isOffline && resolvedArg) {
    const realRoot = await realpath(resolvedArg);
    const state = await readSyncState(realRoot);
    const localFiles = await scanLocalBundleFiles(realRoot);
    const vizFiles: C.OkfVizFileInput[] = [...localFiles.entries()].map(
      ([relPath, entry]) => encodeBundleFile(relPath, entry),
    );
    const dirName = path.basename(realRoot) || "okf-bundle";
    const metaKbId = state?.kbId ?? dirName;
    const { html } = C.renderOkfVizHtml({
      kbId: metaKbId,
      kbName: dirName,
      ...(state?.headSha ? { headSha: state.headSha } : {}),
      okfVersion: C.OKF_VERSION,
      files: vizFiles,
    });
    const outPath = trimmedOut
      ? path.resolve(trimmedOut)
      : path.join(path.dirname(realRoot), `${dirName}-viz.html`);
    await writeHtmlOutput(outPath, html);
    const bytes = Buffer.byteLength(html, "utf8");
    const payload = {
      mode: "offline" as const,
      kbId: metaKbId,
      ...(state?.headSha ? { headSha: state.headSha } : {}),
      dir: realRoot,
      fileCount: vizFiles.length,
      outFile: outPath,
      bytes,
    };
    if (asJson) return A.printJson(payload);
    return A.out(
      `Generated offline OKF visualizer HTML for ${realRoot} (${vizFiles.length} file(s)) -> ${outPath} (${bytes} bytes)`,
    );
  }

  const { config, client } = await createClient();
  const kbId = resolveKbId(trimmedKb, config);
  const html = await client.exportOkfViz(kbId);
  const safeId = kbId.replace(/[^a-zA-Z0-9._-]/gu, "_");
  let outPath: string;
  if (trimmedOut) {
    outPath = path.resolve(trimmedOut);
  } else if (resolvedArg && !argStat?.isDirectory()) {
    outPath = resolvedArg;
  } else {
    const defaultName = `okf-viz-${safeId}.html`;
    const cwdDefault = path.resolve(defaultName);
    if (resolvedArg && argStat?.isDirectory()) {
      const realArg = await realpath(resolvedArg);
      const realCwd = await realpath(process.cwd());
      outPath = insideRoot(realArg, realCwd)
        ? path.join(path.dirname(realArg), defaultName)
        : cwdDefault;
    } else {
      outPath = cwdDefault;
    }
  }
  await writeHtmlOutput(outPath, html);
  const bytes = Buffer.byteLength(html, "utf8");
  const payload = {
    mode: "remote" as const,
    kbId,
    outFile: outPath,
    bytes,
  };
  if (asJson) return A.printJson(payload);
  A.out(
    `Exported OKF visualizer HTML for KB ${kbId} -> ${outPath} (${bytes} bytes)`,
  );
}

export async function bundleCommand(argv: readonly string[]): Promise<void> {
  const m = A.matchSub(argv, USAGE, "bundle", {
    pull: `dry-run:b ${A.KB_OPT_SPEC}`,
    push: `message:s:m dry-run:b ${A.KB_OPT_SPEC}`,
    viz: `out:s:o ${A.KB_OPT_SPEC}`,
  });
  if (!m) return;
  const { sub, s, b, pos } = m;
  if (sub === "pull") {
    const dir = A.reqPos(pos, `Missing <dir> argument.\n\n${USAGE}`);
    return handleBundlePull(dir, s.kb, Boolean(b["dry-run"]), Boolean(b.json));
  }
  if (sub === "push") {
    const dir = A.reqPos(pos, `Missing <dir> argument.\n\n${USAGE}`);
    return handleBundlePush(
      dir,
      s.kb,
      s.message,
      Boolean(b["dry-run"]),
      Boolean(b.json),
    );
  }
  return handleBundleViz(pos[0], s.kb, s.out, Boolean(b.json));
}
