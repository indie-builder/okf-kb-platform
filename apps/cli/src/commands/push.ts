import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { CompileJob, DataSource } from "@okf-kb/shared";
import {
  CliError,
  parseByteSize,
  parseCliArgs,
  parsePositiveInt,
  printJson,
} from "../args.js";
import { OkfKbClient, type CompilePayload } from "../client.js";
import { loadConfig, resolveKbId } from "../config.js";
import {
  VALID_COMPILE_MODES,
  VALID_COMPILER_MODES,
  waitForCompileJob,
} from "./compile.js";

const PUSH_USAGE = `Usage: okfkb push <fileOrDir> [--kb <kbId>] [--max-size <size>] [--concurrency <n>] [--dry-run] [--no-gitignore] [--compile] [--mode init|update] [--compiler-mode auto|claude-agent-sdk|fallback] [--max-wait <ms>] [--json]

Uploads a single file or walks a directory of text/markdown/code/document files
as data sources into a knowledge base.

Options:
  --kb <kbId>             Target knowledge base ID (defaults to config defaultKbId)
  --max-size <size>       Maximum file size to upload (e.g. 10MB, 25MB; default: 10MB)
  --concurrency <n>       Maximum concurrent uploads (default: 4)
  --dry-run               Show files that would be uploaded/skipped without uploading
  --no-gitignore          Ignore .gitignore rules during directory walk
  --compile               Trigger compilation after uploading and wait until completion
  --mode <mode>           Compile mode when --compile is set (init | update | full | incremental)
  --compiler-mode <mode>  Compiler backend when --compile is set (auto | claude-agent-sdk | fallback)
  --max-wait <ms>         Maximum wait time in ms for --compile
  --json                  Output raw JSON`;

const DEFAULT_MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_JSON_TEXT_BYTES = 1536 * 1024;
const DEFAULT_CONCURRENCY = 4;

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".turbo",
  ".venv",
  "__pycache__",
  "coverage",
]);

const SKIP_FILES = new Set([".DS_Store", "Thumbs.db", ".gitignore"]);

const BINARY_DOC_MIME: Record<string, string> = {
  ".pdf": "application/pdf",
  ".doc": "application/msword",
  ".docx":
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx":
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".odt": "application/vnd.oasis.opendocument.text",
  ".rtf": "application/rtf",
  ".epub": "application/epub+zip",
};

const TEXT_MIME: Record<string, string> = {
  ".md": "text/markdown",
  ".mdx": "text/markdown",
  ".markdown": "text/markdown",
  ".txt": "text/plain",
  ".rst": "text/plain",
  ".adoc": "text/plain",
  ".html": "text/html",
  ".htm": "text/html",
  ".xml": "application/xml",
  ".json": "application/json",
  ".jsonl": "application/x-ndjson",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".toml": "application/toml",
  ".csv": "text/csv",
  ".tsv": "text/tab-separated-values",
  ".ts": "text/typescript",
  ".tsx": "text/typescript",
  ".js": "text/javascript",
  ".jsx": "text/javascript",
  ".mjs": "text/javascript",
  ".cjs": "text/javascript",
  ".py": "text/x-python",
  ".go": "text/x-go",
  ".rs": "text/x-rust",
  ".java": "text/x-java",
  ".kt": "text/x-kotlin",
  ".rb": "text/x-ruby",
  ".php": "text/x-php",
  ".c": "text/x-c",
  ".h": "text/x-c",
  ".cpp": "text/x-c++",
  ".hpp": "text/x-c++",
  ".cs": "text/x-csharp",
  ".swift": "text/x-swift",
  ".sql": "application/sql",
  ".sh": "text/x-shellscript",
  ".bash": "text/x-shellscript",
  ".zsh": "text/x-shellscript",
  ".css": "text/css",
  ".scss": "text/x-scss",
  ".graphql": "application/graphql",
  ".proto": "text/plain",
  ".dockerfile": "text/plain",
  ".env": "text/plain",
  ".ini": "text/plain",
  ".cfg": "text/plain",
};

interface PushCandidate {
  absolutePath: string;
  relativePath: string;
  size: number;
  kind: "text" | "doc";
  mimeType: string;
}

function hasNullByte(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 8192);
  for (let i = 0; i < limit; i += 1) {
    if (bytes[i] === 0) return true;
  }
  return false;
}

interface GitignoreRule {
  baseDir: string;
  negated: boolean;
  dirOnly: boolean;
  anchored: boolean;
  regex: RegExp;
}

function globToRegex(pattern: string): RegExp {
  let out = "^";
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i];
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        if (pattern[i + 2] === "/") {
          out += "(?:.*/)?";
          i += 3;
        } else {
          out += ".*";
          i += 2;
        }
      } else {
        out += "[^/]*";
        i += 1;
      }
    } else if (ch === "?") {
      out += "[^/]";
      i += 1;
    } else if (".+^${}()|[]\\".includes(ch)) {
      out += `\\${ch}`;
      i += 1;
    } else {
      out += ch;
      i += 1;
    }
  }
  out += "$";
  return new RegExp(out, "u");
}

function parseGitignore(content: string, baseDir: string): GitignoreRule[] {
  const rules: GitignoreRule[] = [];
  for (const rawLine of content.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    let pattern = trimmed;
    let negated = false;
    if (pattern.startsWith("!")) {
      negated = true;
      pattern = pattern.slice(1);
    }

    let dirOnly = false;
    if (pattern.endsWith("/")) {
      dirOnly = true;
      pattern = pattern.slice(0, -1);
    }

    let anchored = false;
    if (pattern.startsWith("/")) {
      anchored = true;
      pattern = pattern.slice(1);
    } else if (pattern.includes("/")) {
      anchored = true;
    }

    if (!pattern) continue;
    rules.push({
      baseDir,
      negated,
      dirOnly,
      anchored,
      regex: globToRegex(pattern),
    });
  }
  return rules;
}

function isIgnoredByGitignore(
  relativePath: string,
  isDir: boolean,
  rules: readonly GitignoreRule[],
): boolean {
  let ignored = false;
  for (const rule of rules) {
    if (rule.dirOnly && !isDir) continue;
    let relToBase = relativePath;
    if (rule.baseDir) {
      if (
        relativePath !== rule.baseDir &&
        !relativePath.startsWith(`${rule.baseDir}/`)
      ) {
        continue;
      }
      relToBase = relativePath.slice(rule.baseDir.length + 1);
    }
    const target = rule.anchored ? relToBase : path.posix.basename(relToBase);
    if (rule.regex.test(target)) {
      ignored = !rule.negated;
    }
  }
  return ignored;
}

async function loadDirGitignore(
  dirPath: string,
  baseDir: string,
): Promise<GitignoreRule[]> {
  try {
    const content = await readFile(path.join(dirPath, ".gitignore"), "utf8");
    return parseGitignore(content, baseDir);
  } catch {
    return [];
  }
}

async function classifyFile(
  absolutePath: string,
  relativePath: string,
  size: number,
  maxBytes: number,
  isSingleTarget: boolean,
): Promise<PushCandidate | null> {
  if (!isSingleTarget && size > maxBytes) {
    return null;
  }

  const ext = path.extname(absolutePath).toLowerCase();
  const docMime = BINARY_DOC_MIME[ext];
  if (docMime) {
    if (size > maxBytes) return null;
    return {
      absolutePath,
      relativePath,
      size,
      kind: "doc",
      mimeType: docMime,
    };
  }

  const knownTextMime = TEXT_MIME[ext];
  if (knownTextMime) {
    if (size > maxBytes) return null;
    return {
      absolutePath,
      relativePath,
      size,
      kind: "text",
      mimeType: knownTextMime,
    };
  }

  if (size > maxBytes) {
    return null;
  }

  const probe = await readFile(absolutePath);
  if (hasNullByte(probe)) {
    return null;
  }

  return {
    absolutePath,
    relativePath,
    size,
    kind: "text",
    mimeType: "text/plain",
  };
}

async function collectDirectoryFiles(
  rootDir: string,
  currentDir: string,
  maxBytes: number,
  respectGitignore: boolean,
  inheritedRules: readonly GitignoreRule[],
  skipped: string[],
): Promise<PushCandidate[]> {
  const relDir = path.relative(rootDir, currentDir).split(path.sep).join("/");
  const localRules = respectGitignore
    ? await loadDirGitignore(currentDir, relDir)
    : [];
  const rules =
    localRules.length > 0 ? [...inheritedRules, ...localRules] : inheritedRules;

  const entries = await readdir(currentDir, { withFileTypes: true });
  const results: PushCandidate[] = [];

  for (const entry of entries) {
    const absolutePath = path.join(currentDir, entry.name);
    const relativePath = path
      .relative(rootDir, absolutePath)
      .split(path.sep)
      .join("/");

    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name) || entry.name.startsWith(".")) {
        continue;
      }
      if (respectGitignore && isIgnoredByGitignore(relativePath, true, rules)) {
        continue;
      }
      const nested = await collectDirectoryFiles(
        rootDir,
        absolutePath,
        maxBytes,
        respectGitignore,
        rules,
        skipped,
      );
      results.push(...nested);
      continue;
    }

    if (!entry.isFile() || SKIP_FILES.has(entry.name)) {
      continue;
    }

    if (respectGitignore && isIgnoredByGitignore(relativePath, false, rules)) {
      continue;
    }

    const info = await stat(absolutePath);
    const candidate = await classifyFile(
      absolutePath,
      relativePath,
      info.size,
      maxBytes,
      false,
    );
    if (candidate) {
      results.push(candidate);
    } else {
      skipped.push(relativePath);
    }
  }

  return results.sort((left, right) =>
    left.relativePath.localeCompare(right.relativePath),
  );
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let nextIndex = 0;

  const runners = Array.from(
    { length: Math.min(concurrency, items.length) },
    async () => {
      while (true) {
        const current = nextIndex;
        if (current >= items.length) return;
        nextIndex += 1;
        results[current] = await worker(items[current], current);
      }
    },
  );

  await Promise.all(runners);
  return results;
}

export async function pushCommand(argv: readonly string[]): Promise<void> {
  const parsed = parseCliArgs(argv, {
    kb: { type: "string" },
    "max-size": { type: "string" },
    concurrency: { type: "string" },
    "dry-run": { type: "boolean" },
    "no-gitignore": { type: "boolean" },
    compile: { type: "boolean", short: "c" },
    mode: { type: "string", short: "m" },
    "compiler-mode": { type: "string" },
    "max-wait": { type: "string" },
    json: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  });

  if (parsed.booleans.help) {
    process.stdout.write(`${PUSH_USAGE}\n`);
    return;
  }

  const rawTarget = parsed.positionals[0];
  if (!rawTarget) {
    throw new CliError(`Missing <fileOrDir> argument.\n\n${PUSH_USAGE}`);
  }

  const rawMode = parsed.strings.mode;
  if (rawMode && !VALID_COMPILE_MODES.has(rawMode)) {
    throw new CliError(
      `Invalid --mode "${rawMode}". Expected init, update, full, or incremental.`,
    );
  }

  const rawCompilerMode = parsed.strings["compiler-mode"];
  if (rawCompilerMode && !VALID_COMPILER_MODES.has(rawCompilerMode)) {
    throw new CliError(
      `Invalid --compiler-mode "${rawCompilerMode}". Expected auto, claude-agent-sdk, or fallback.`,
    );
  }

  const maxBytes = parsed.strings["max-size"]
    ? parseByteSize(parsed.strings["max-size"], "max-size")
    : DEFAULT_MAX_FILE_BYTES;
  const concurrency = parsed.strings.concurrency
    ? parsePositiveInt(parsed.strings.concurrency, "concurrency")
    : DEFAULT_CONCURRENCY;
  const maxWaitMs = parsed.strings["max-wait"]
    ? parsePositiveInt(parsed.strings["max-wait"], "max-wait")
    : undefined;
  const dryRun = Boolean(parsed.booleans["dry-run"]);
  const respectGitignore = !parsed.booleans["no-gitignore"];

  const targetPath = path.resolve(rawTarget);
  let targetStat;
  try {
    targetStat = await stat(targetPath);
  } catch {
    throw new CliError(`Path does not exist: ${rawTarget}`);
  }

  const config = await loadConfig();
  const kbId = resolveKbId(parsed.strings.kb, config);

  const skipped: string[] = [];
  let candidates: PushCandidate[];
  if (targetStat.isFile()) {
    const basename = path.basename(targetPath);
    const classified = await classifyFile(
      targetPath,
      basename,
      targetStat.size,
      maxBytes,
      true,
    );
    if (!classified) {
      throw new CliError(
        targetStat.size > maxBytes
          ? `File exceeds --max-size (${maxBytes} bytes): ${rawTarget}`
          : `Unsupported binary file for upload: ${rawTarget}`,
      );
    }
    candidates = [classified];
  } else if (targetStat.isDirectory()) {
    candidates = await collectDirectoryFiles(
      targetPath,
      targetPath,
      maxBytes,
      respectGitignore,
      [],
      skipped,
    );
    if (candidates.length === 0) {
      throw new CliError(
        `No supported text/code/doc files found in directory: ${rawTarget}`,
      );
    }
  } else {
    throw new CliError(`Path must be a file or directory: ${rawTarget}`);
  }

  if (dryRun) {
    const planned = candidates.map((file) => ({
      path: file.relativePath,
      kind: file.kind,
      mimeType: file.mimeType,
      size: file.size,
    }));
    if (parsed.booleans.json) {
      printJson({
        dryRun: true,
        kbId,
        wouldPushCount: planned.length,
        skippedCount: skipped.length,
        files: planned,
        skipped,
        wouldCompile: Boolean(parsed.booleans.compile),
      });
      return;
    }
    for (let i = 0; i < candidates.length; i += 1) {
      const file = candidates[i];
      process.stdout.write(
        `[dry-run ${i + 1}/${candidates.length}] ${file.relativePath} (${file.kind}, ${file.size} bytes)\n`,
      );
    }
    process.stdout.write(
      `[dry-run] Would push ${candidates.length} source(s) to KB ${kbId}${skipped.length > 0 ? ` (skipped ${skipped.length} unsupported/oversized file(s))` : ""}.\n`,
    );
    return;
  }

  const client = new OkfKbClient(config);
  let completedCount = 0;

  const uploaded = await runWithConcurrency(
    candidates,
    concurrency,
    async (file): Promise<DataSource> => {
      let source: DataSource;
      if (file.kind === "doc" || file.size > MAX_JSON_TEXT_BYTES) {
        const bytes = await readFile(file.absolutePath);
        source = await client.pushSourceFile(
          kbId,
          path.basename(file.relativePath),
          bytes,
          file.mimeType,
          file.relativePath,
        );
      } else {
        const content = await readFile(file.absolutePath, "utf8");
        source = await client.pushSourceJson(kbId, {
          type: "upload",
          name: file.relativePath,
          filename: path.basename(file.relativePath),
          uri: `repo://${file.relativePath}`,
          content,
          mimeType: file.mimeType,
        });
      }
      completedCount += 1;
      if (!parsed.booleans.json) {
        process.stdout.write(
          `[${completedCount}/${candidates.length}] pushed ${file.relativePath} (${source.id})\n`,
        );
      }
      return source;
    },
  );

  let compileJob: CompileJob | undefined;
  if (parsed.booleans.compile) {
    const compilePayload: CompilePayload = {
      ...(rawMode ? { mode: rawMode as CompilePayload["mode"] } : {}),
      ...(rawCompilerMode
        ? { compilerMode: rawCompilerMode as CompilePayload["compilerMode"] }
        : {}),
    };
    const queued = await client.compileKb(kbId, compilePayload);
    if (!parsed.booleans.json) {
      process.stdout.write(`\nCompiling KB ${kbId} (job ${queued.id})...\n`);
    }
    compileJob = await waitForCompileJob(client, queued.id, {
      ...(maxWaitMs !== undefined ? { maxWaitMs } : {}),
      quiet: Boolean(parsed.booleans.json),
    });
  }

  if (parsed.booleans.json) {
    printJson({
      kbId,
      pushedCount: uploaded.length,
      skippedCount: skipped.length,
      sources: uploaded,
      ...(compileJob ? { job: compileJob } : {}),
    });
    return;
  }

  process.stdout.write(
    `Pushed ${uploaded.length} source(s) to KB ${kbId}${skipped.length > 0 ? ` (skipped ${skipped.length} unsupported/oversized file(s))` : ""}.\n`,
  );
}
