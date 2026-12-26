import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { stringify } from "yaml";
import {
  normalizeConceptContent,
  OPENWIKI_GENERATED_FIELD,
  parseFrontmatterFields,
  setFrontmatterField,
  splitFrontmatter,
} from "./frontmatter.js";
import {
  ENGLISH_CONCEPT_TYPE,
  ENGLISH_INDEX_LABELS,
  type IndexLabels,
} from "./index-labels.js";
import {
  normalizeVirtualPath,
  type OkfFileEntry,
  type OkfStorageBackend,
} from "./storage.js";
import { OKF_VERSION } from "./version.js";

const INDEX_FILE = "index.md";
const LOG_FILE = "log.md";
const EXCLUDED_FILES = new Set([INDEX_FILE, LOG_FILE, "INSTRUCTIONS.md"]);

interface Directory {
  entries: OkfFileEntry[];
  path: string;
}

interface Link {
  description?: string;
  href: string;
  label: string;
}

export interface WikiFrontmatterReport {
  generatedPages: string[];
  missingDescriptionPages: string[];
}

export interface SynchronizeWikiIndexesOptions {
  rootPath?: string;
  labels?: IndexLabels;
  conceptType?: string;
}

export async function synchronizeWikiIndexes(
  backend: OkfStorageBackend,
  options: SynchronizeWikiIndexesOptions = {},
): Promise<WikiFrontmatterReport> {
  const root = normalizeVirtualPath(options.rootPath ?? "/");
  const labels = options.labels ?? ENGLISH_INDEX_LABELS;
  const conceptType = options.conceptType ?? ENGLISH_CONCEPT_TYPE;
  const report: WikiFrontmatterReport = {
    generatedPages: [],
    missingDescriptionPages: [],
  };

  for (const directory of await collectDirectories(backend, root)) {
    await synchronizeDirectory(
      backend,
      directory,
      root,
      labels,
      conceptType,
      report,
    );
  }
  return report;
}

export async function migrateWikiToOkf(
  backend: OkfStorageBackend,
  options: { rootPath?: string; conceptType?: string } = {},
): Promise<void> {
  const root = normalizeVirtualPath(options.rootPath ?? "/");
  const conceptType = options.conceptType ?? ENGLISH_CONCEPT_TYPE;
  for (const filePath of await listWikiConceptPaths(backend, root)) {
    await normalizeConceptFile(backend, filePath, conceptType);
  }
}

export async function listWikiConceptPaths(
  backend: OkfStorageBackend,
  rootPath = "/",
): Promise<string[]> {
  const root = normalizeVirtualPath(rootPath);
  const directories = await collectDirectories(backend, root);
  return directories
    .flatMap((directory) =>
      directory.entries.flatMap((entry) => {
        const name = entryName(entry);
        return !entry.isDir &&
          name &&
          !name.startsWith(".") &&
          path.posix.extname(name).toLowerCase() === ".md" &&
          !EXCLUDED_FILES.has(name)
          ? [path.posix.join(directory.path, name)]
          : [];
      }),
    )
    .sort((left, right) => left.localeCompare(right));
}

async function normalizeConceptFile(
  backend: OkfStorageBackend,
  filePath: string,
  conceptType = ENGLISH_CONCEPT_TYPE,
): Promise<string> {
  const original = await backend.read(filePath);
  const normalized = normalizeConceptContent(original, filePath, conceptType);
  if (normalized.changed) {
    await backend.write(filePath, normalized.content);
  }
  return normalized.content;
}

async function collectDirectories(
  backend: OkfStorageBackend,
  directoryPath: string,
): Promise<Directory[]> {
  const entries = await backend.list(directoryPath);
  const children = entries.filter(
    (entry) => entry.isDir && !entryName(entry).startsWith("."),
  );
  const descendants = await Promise.all(
    children.map((entry) =>
      collectDirectories(
        backend,
        path.posix.join(directoryPath, entryName(entry)),
      ),
    ),
  );
  return [...descendants.flat(), { entries, path: directoryPath }];
}

async function synchronizeDirectory(
  backend: OkfStorageBackend,
  directory: Directory,
  root: string,
  labels: IndexLabels,
  conceptType: string,
  report: WikiFrontmatterReport,
): Promise<void> {
  const files: Link[] = [];
  const directories: Link[] = [];

  for (const entry of directory.entries) {
    const name = entryName(entry);
    if (!name || name.startsWith(".")) continue;

    if (entry.isDir) {
      directories.push({ href: `${encodeURIComponent(name)}/`, label: name });
      continue;
    }
    if (
      path.posix.extname(name).toLowerCase() !== ".md" ||
      EXCLUDED_FILES.has(name)
    ) {
      continue;
    }

    const filePath = path.posix.join(directory.path, name);
    const content = await normalizeConceptFile(backend, filePath, conceptType);
    const metadata = readIndexMetadata(content);
    files.push({
      description: metadata.description,
      href: encodeURIComponent(name),
      label: metadata.title ?? path.posix.basename(name, ".md"),
    });

    const relativePath = path.posix.relative(root, filePath);
    if (parseFrontmatterFields(content)?.[OPENWIKI_GENERATED_FIELD] === true) {
      report.generatedPages.push(relativePath);
    }
    if (metadata.description === undefined) {
      report.missingDescriptionPages.push(relativePath);
    }
  }

  const indexPath = path.posix.join(directory.path, INDEX_FILE);
  const existing = directory.entries.some(
    (entry) => !entry.isDir && entryName(entry) === INDEX_FILE,
  )
    ? await backend.read(indexPath)
    : null;
  const content = renderIndex(
    files,
    directories,
    directory.path === root ? renderRootFrontmatter(existing) : "",
    labels,
  );
  if (existing === content) return;

  await backend.write(indexPath, content);
}

function renderIndex(
  files: Link[],
  directories: Link[],
  frontmatter: string,
  labels: IndexLabels,
): string {
  const sections = [
    renderLinks(labels.files, files, true),
    renderLinks(labels.directories, directories, false),
  ]
    .filter(Boolean)
    .join("\n\n");
  return `${frontmatter}${sections || `# ${labels.files}`}\n`;
}

function renderRootFrontmatter(existing: string | null): string {
  const fresh = `---\nokf_version: ${JSON.stringify(OKF_VERSION)}\n---\n\n`;
  if (existing === null) return fresh;
  const { block } = splitFrontmatter(existing);
  const fields = parseFrontmatterFields(existing);
  if (block === undefined || fields === undefined) return fresh;

  const expected = { ...fields, okf_version: OKF_VERSION };
  const declares = (candidate: string): boolean =>
    isDeepStrictEqual(parseFrontmatterFields(candidate), expected);

  const kept = `---\n${block}\n---\n`;
  const edited = setFrontmatterField(kept, "okf_version", OKF_VERSION);
  if (declares(edited)) return `${edited}\n`;

  const reserialized = `---\n${stringify(expected, { lineWidth: 0 }).trimEnd()}\n---\n`;
  return `${declares(reserialized) ? reserialized : kept}\n`;
}

function renderLinks(
  heading: string,
  links: Link[],
  includeDescription: boolean,
): string {
  if (links.length === 0) return "";
  links.sort((left, right) => left.href.localeCompare(right.href));
  const items = links.map(({ description, href, label }) => {
    const link = `- [${escapeLabel(label)}](${href})`;
    return includeDescription && description
      ? `${link} - ${description}`
      : link;
  });
  return `# ${heading}\n\n${items.join("\n")}`;
}

function readIndexMetadata(content: string): {
  description?: string;
  title?: string;
} {
  const fields = parseFrontmatterFields(content);
  if (!fields) return {};
  const usableDescription = usableString(fields.description);
  const usableTitle = usableString(fields.title);
  return {
    ...(usableDescription ? { description: usableDescription } : {}),
    ...(usableTitle ? { title: usableTitle } : {}),
  };
}

function usableString(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  return value;
}

function entryName(entry: OkfFileEntry): string {
  return path.posix.basename(entry.path.replace(/\/$/u, ""));
}

function escapeLabel(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("[", "\\[")
    .replaceAll("]", "\\]");
}
