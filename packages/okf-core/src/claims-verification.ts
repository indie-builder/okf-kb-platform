import { isDeepStrictEqual } from "node:util";
import {
  parseFrontmatterFields,
  repairOkfFrontmatter,
  setOkfVerified,
} from "./frontmatter.js";
import { listWikiConceptPaths } from "./index-sync.js";
import type { OkfStorageBackend } from "./storage.js";

const DEFAULT_MANAGED_ACTOR_PATTERN = /^(?:okf-kb|openwiki)\//u;

export interface ClaimsVerificationEvent {
  by: string;
  at: string;
}

export interface ClaimsVerificationPageStore {
  discoverPages(): Promise<string[]>;
  readMarkdown(page: string): Promise<string>;
  writeMarkdown(page: string, content: string): Promise<void>;
}

export type ClaimsVerificationChanges = ReadonlyMap<string, string>;

export interface SynchronizeClaimsVerificationOptions {
  excludedPages?: ReadonlySet<string>;
  managedActorPattern?: RegExp;
}

export function createStorageVerificationPageStore(
  backend: OkfStorageBackend,
  rootPath = "/",
): ClaimsVerificationPageStore {
  return {
    discoverPages: () => listWikiConceptPaths(backend, rootPath),
    readMarkdown: (page) => backend.read(page),
    writeMarkdown: (page, content) => backend.write(page, content),
  };
}

export async function synchronizeClaimsVerification(
  store: ClaimsVerificationPageStore,
  verificationByPage: ReadonlyMap<string, ClaimsVerificationEvent | null>,
  options: SynchronizeClaimsVerificationOptions = {},
): Promise<ClaimsVerificationChanges> {
  const excludedPages = options.excludedPages ?? new Set<string>();
  const managedActorPattern =
    options.managedActorPattern ?? DEFAULT_MANAGED_ACTOR_PATTERN;
  const changes = new Map<string, string>();

  for (const page of await store.discoverPages()) {
    if (excludedPages.has(page)) continue;
    const content = await store.readMarkdown(page);
    const repaired = repairOkfFrontmatter(content, page).content;
    const current = readVerificationEvents(repaired);
    const retained = current.filter(
      (event) => !managedActorPattern.test(event.by),
    );
    const active = verificationByPage.get(page);
    const next = active ? [...retained, { ...active }] : retained;

    const projected =
      isDeepStrictEqual(current, next) && isCanonicalList(repaired)
        ? repaired
        : repairOkfFrontmatter(setOkfVerified(repaired, next), page).content;
    if (projected === content) continue;
    await store.writeMarkdown(page, projected);
    changes.set(page, content);
  }

  return changes;
}

export async function rollbackClaimsVerification(
  store: ClaimsVerificationPageStore,
  originals: ClaimsVerificationChanges,
  pages: readonly string[],
): Promise<void> {
  for (const page of pages) {
    const original = originals.get(page);
    if (original !== undefined) {
      await store.writeMarkdown(page, original);
    }
  }
}

function readVerificationEvents(
  content: string,
): Array<Record<string, unknown> & { by: string }> {
  const value = parseFrontmatterFields(content)?.verified;
  const events = Array.isArray(value)
    ? value
    : value === undefined
      ? []
      : [value];
  return events.filter(
    (event): event is Record<string, unknown> & { by: string } =>
      isRecord(event) &&
      typeof event.by === "string" &&
      event.by.trim() !== "" &&
      (event.at === undefined ||
        (typeof event.at === "string" && event.at.trim() !== "")),
  );
}

function isCanonicalList(content: string): boolean {
  const fields = parseFrontmatterFields(content);
  return fields?.verified === undefined || Array.isArray(fields.verified);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
