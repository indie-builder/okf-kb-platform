import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  DOCUMENT_EVIDENCE_PREFIX,
  formatDocumentEvidenceResource,
  formatExternalEvidenceResource,
  formatRepositoryEvidenceResource,
  formatWebEvidenceResource,
  isExternalEvidenceUri,
  parseDocumentEvidenceResource,
  parseExternalEvidenceResource,
  parseRepositoryEvidenceResource,
  parseWebEvidenceResource,
  REPOSITORY_EVIDENCE_PREFIX,
  WEB_EVIDENCE_PREFIX,
} from "./claims.js";
import {
  parseFrontmatterFields,
  repairOkfFrontmatter,
  setOkfSources,
} from "./frontmatter.js";
import { listWikiConceptPaths } from "./index-sync.js";
import type { OkfStorageBackend } from "./storage.js";

const MANAGED_SOURCE_ID_PREFIXES = ["okf-source-", "openwiki-source-"];
const DEFAULT_SOURCE_ID_PREFIX = "okf-source-";

export type ClaimEvidenceResources = ReadonlyMap<string, readonly string[]>;

export async function synchronizeClaimSources(
  backend: OkfStorageBackend,
  resourcesByPage: ClaimEvidenceResources,
  rootPath = "/",
): Promise<void> {
  const concepts = new Set(await listWikiConceptPaths(backend, rootPath));
  const pages = [...resourcesByPage.keys()].sort((left, right) =>
    left.localeCompare(right),
  );

  for (const page of pages) {
    if (!concepts.has(page)) continue;
    const content = await backend.read(page);
    const repaired = repairOkfFrontmatter(content, page).content;
    const currentSources = readSourceEntries(repaired);
    const nextSources = mergeClaimSources(
      currentSources,
      resourcesByPage.get(page) ?? [],
    );
    const projected = isDeepStrictEqual(currentSources, nextSources)
      ? repaired
      : repairOkfFrontmatter(setOkfSources(repaired, nextSources), page)
          .content;
    if (projected === content) continue;

    await backend.write(page, projected);
  }
}

export function toPageLevelEvidenceResource(resource: string): string {
  if (resource.startsWith(REPOSITORY_EVIDENCE_PREFIX)) {
    const parsed = parseRepositoryEvidenceResource(resource);
    return formatRepositoryEvidenceResource({ path: parsed.path });
  }
  if (resource.startsWith(DOCUMENT_EVIDENCE_PREFIX)) {
    const parsed = parseDocumentEvidenceResource(resource);
    return formatDocumentEvidenceResource({ sourceId: parsed.sourceId });
  }
  if (resource.startsWith(WEB_EVIDENCE_PREFIX)) {
    return formatWebEvidenceResource(parseWebEvidenceResource(resource));
  }
  if (isExternalEvidenceUri(resource)) {
    const parsed = parseExternalEvidenceResource(resource);
    return formatExternalEvidenceResource({
      scheme: parsed.scheme,
      locator: parsed.locator,
    });
  }
  return resource.split("#", 1)[0];
}

function mergeClaimSources(
  current: readonly Record<string, unknown>[],
  resources: readonly string[],
): Record<string, unknown>[] {
  const retained = current.filter((entry) => !isManagedSource(entry));
  const retainedResources = new Set(
    retained.flatMap((entry) =>
      typeof entry.resource === "string" ? [entry.resource] : [],
    ),
  );
  const projected = [...new Set(resources.map(toPageLevelEvidenceResource))]
    .sort((left, right) => left.localeCompare(right))
    .filter((resource) => !retainedResources.has(resource))
    .map((resource) => ({
      id: managedSourceId(resource),
      resource,
    }));
  return [...retained, ...projected];
}

function readSourceEntries(content: string): Record<string, unknown>[] {
  const value = parseFrontmatterFields(content)?.sources;
  if (!Array.isArray(value)) return [];
  return value.filter(
    (entry): entry is Record<string, unknown> =>
      isRecord(entry) &&
      typeof entry.resource === "string" &&
      entry.resource.trim() !== "",
  );
}

function isManagedSource(entry: Record<string, unknown>): boolean {
  const id = entry.id;
  return (
    typeof id === "string" &&
    MANAGED_SOURCE_ID_PREFIXES.some((prefix) => id.startsWith(prefix))
  );
}

function managedSourceId(resource: string): string {
  const digest = createHash("sha256")
    .update(resource)
    .digest("hex")
    .slice(0, 24);
  return `${DEFAULT_SOURCE_ID_PREFIX}${digest}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
