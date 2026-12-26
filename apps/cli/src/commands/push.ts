import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { CompileJob, DataSource } from "@okf-kb/shared";
import { CliError, parseCliArgs, printJson } from "../args.js";
import { OkfKbClient, type CompilePayload } from "../client.js";
import { loadConfig, resolveKbId } from "../config.js";
import { waitForCompileJob } from "./compile.js";

const PUSH_USAGE = `Usage: okfkb push <fileOrDir> [--kb <kbId>] [--compile] [--mode init|update] [--json]

Uploads a single file or walks a directory of text/markdown/code/document files
as data sources into a knowledge base.

Options:
  --kb <kbId>          Target knowledge base ID (defaults to config defaultKbId)
  --compile            Trigger compilation after uploading and wait until completion
  --mode <mode>        Compile mode when --compile is set (init | update)
  --json               Output raw JSON`;

const MAX_BINARY_BYTES = 2 * 1024 * 1024;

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

const SKIP_FILES = new Set([".DS_Store", "Thumbs.db"]);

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

async function classifyFile(
  absolutePath: string,
  relativePath: string,
  size: number,
  isSingleTarget: boolean,
): Promise<PushCandidate | null> {
  const ext = path.extname(absolutePath).toLowerCase();
  const docMime = BINARY_DOC_MIME[ext];
  if (docMime) {
    if (!isSingleTarget && size > MAX_BINARY_BYTES) return null;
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
    return {
      absolutePath,
      relativePath,
      size,
      kind: "text",
      mimeType: knownTextMime,
    };
  }

  if (size > MAX_BINARY_BYTES) {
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
  skipped: string[],
): Promise<PushCandidate[]> {
  const entries = await readdir(currentDir, { withFileTypes: true });
  const results: PushCandidate[] = [];

  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name) || entry.name.startsWith(".")) {
        continue;
      }
      const nested = await collectDirectoryFiles(
        rootDir,
        path.join(currentDir, entry.name),
        skipped,
      );
      results.push(...nested);
      continue;
    }

    if (!entry.isFile() || SKIP_FILES.has(entry.name)) {
      continue;
    }

    const absolutePath = path.join(currentDir, entry.name);
    const relativePath = path
      .relative(rootDir, absolutePath)
      .split(path.sep)
      .join("/");
    const info = await stat(absolutePath);
    const candidate = await classifyFile(
      absolutePath,
      relativePath,
      info.size,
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

export async function pushCommand(argv: readonly string[]): Promise<void> {
  const parsed = parseCliArgs(argv, {
    kb: { type: "string" },
    compile: { type: "boolean", short: "c" },
    mode: { type: "string", short: "m" },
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

  const targetPath = path.resolve(rawTarget);
  let targetStat;
  try {
    targetStat = await stat(targetPath);
  } catch {
    throw new CliError(`Path does not exist: ${rawTarget}`);
  }

  const config = await loadConfig();
  const kbId = resolveKbId(parsed.strings.kb, config);
  const client = new OkfKbClient(config);

  const skipped: string[] = [];
  let candidates: PushCandidate[];
  if (targetStat.isFile()) {
    const basename = path.basename(targetPath);
    const classified = await classifyFile(
      targetPath,
      basename,
      targetStat.size,
      true,
    );
    if (!classified) {
      throw new CliError(`Unsupported binary file for upload: ${rawTarget}`);
    }
    candidates = [classified];
  } else if (targetStat.isDirectory()) {
    candidates = await collectDirectoryFiles(targetPath, targetPath, skipped);
    if (candidates.length === 0) {
      throw new CliError(
        `No supported text/code/doc files found in directory: ${rawTarget}`,
      );
    }
  } else {
    throw new CliError(`Path must be a file or directory: ${rawTarget}`);
  }

  const uploaded: DataSource[] = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const file = candidates[i];
    let source: DataSource;
    if (file.kind === "doc") {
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
    uploaded.push(source);

    if (!parsed.booleans.json) {
      process.stdout.write(
        `[${i + 1}/${candidates.length}] pushed ${file.relativePath} (${source.id})\n`,
      );
    }
  }

  let compileJob: CompileJob | undefined;
  if (parsed.booleans.compile) {
    const compileMode = parsed.strings.mode as CompilePayload["mode"];
    const queued = await client.compileKb(
      kbId,
      compileMode ? { mode: compileMode } : {},
    );
    if (!parsed.booleans.json) {
      process.stdout.write(`\nCompiling KB ${kbId} (job ${queued.id})...\n`);
    }
    compileJob = await waitForCompileJob(client, queued.id, {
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
    `Pushed ${uploaded.length} source(s) to KB ${kbId}${skipped.length > 0 ? ` (skipped ${skipped.length} unsupported/large binary file(s))` : ""}.\n`,
  );
}
