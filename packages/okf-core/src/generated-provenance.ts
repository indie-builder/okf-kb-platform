import { createHash } from "node:crypto";
import {
  parseFrontmatterFields,
  removeFrontmatterField,
  repairOkfFrontmatter,
  setGeneratedEvent,
  splitFrontmatter,
} from "./frontmatter.js";
import { listWikiConceptPaths } from "./index-sync.js";
import type { OkfStorageBackend } from "./storage.js";

export interface GeneratedEvent {
  by: string;
  at?: string;
}

export interface ConceptSnapshot {
  bodyHash: string;
  generated?: GeneratedEvent;
}

export type GeneratedProvenanceSnapshot = ReadonlyMap<string, ConceptSnapshot>;

export interface PersistedGeneratedProvenanceEntry {
  page: string;
  bodyHash: string;
  generated?: {
    by: string;
    at?: string;
  };
}

export type PersistedGeneratedProvenanceSnapshot =
  PersistedGeneratedProvenanceEntry[];

export interface FinalizeGeneratedProvenanceOptions {
  producerActorsByPage?: ReadonlyMap<string, string>;
  rootPath?: string;
}

export function hashConceptBody(content: string): string {
  const body = splitFrontmatter(content).body;
  return createHash("sha256").update(body).digest("hex");
}

export function serializeGeneratedProvenance(
  snapshot: GeneratedProvenanceSnapshot,
): PersistedGeneratedProvenanceSnapshot {
  return [...snapshot.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([page, value]) => ({
      page,
      bodyHash: value.bodyHash,
      ...(value.generated
        ? {
            generated: {
              by: value.generated.by,
              ...(value.generated.at ? { at: value.generated.at } : {}),
            },
          }
        : {}),
    }));
}

export function deserializeGeneratedProvenance(
  persisted: PersistedGeneratedProvenanceSnapshot,
): GeneratedProvenanceSnapshot {
  return new Map(
    persisted.map(({ page, bodyHash, generated }) => [
      page,
      {
        bodyHash,
        ...(generated ? { generated: { ...generated } } : {}),
      },
    ]),
  );
}

export async function snapshotGeneratedProvenance(
  backend: OkfStorageBackend,
  rootPath = "/",
): Promise<GeneratedProvenanceSnapshot> {
  const snapshots = new Map<string, ConceptSnapshot>();
  for (const page of await listWikiConceptPaths(backend, rootPath)) {
    const content = await backend.read(page);
    snapshots.set(page, {
      bodyHash: hashConceptBody(content),
      generated: readGeneratedEvent(content),
    });
  }
  return snapshots;
}

export async function finalizeGeneratedProvenance(
  backend: OkfStorageBackend,
  initialConcepts: GeneratedProvenanceSnapshot,
  now: string,
  producerActor: string,
  options: FinalizeGeneratedProvenanceOptions = {},
): Promise<void> {
  if (producerActor.trim().length === 0) {
    throw new Error(
      "Generated provenance requires a non-empty producer actor.",
    );
  }
  for (const [page, actor] of options.producerActorsByPage ?? []) {
    if (actor.trim().length === 0) {
      throw new Error(
        `Generated provenance requires a non-empty producer actor for ${page}.`,
      );
    }
  }

  const rootPath = options.rootPath ?? "/";
  for (const page of await listWikiConceptPaths(backend, rootPath)) {
    let content: string;
    try {
      content = await backend.read(page);
    } catch {
      continue;
    }
    const initial = initialConcepts.get(page);
    const bodyChanged =
      initial === undefined || initial.bodyHash !== hashConceptBody(content);
    const pageProducerActor =
      options.producerActorsByPage?.get(page) ?? producerActor;
    const candidate = bodyChanged
      ? canonicalizeChangedConcept(
          removeFrontmatterField(
            setGeneratedEvent(content, pageProducerActor, now),
            "timestamp",
          ),
        )
      : restoreGeneratedEvent(content, initial.generated);
    const reconciled = repairOkfFrontmatter(candidate, page).content;

    if (reconciled !== content) {
      await backend.write(page, reconciled).catch(() => undefined);
    }
  }
}

function canonicalizeChangedConcept(content: string): string {
  return `${content.replace(/[\r\n]*$/u, "")}\n`;
}

function readGeneratedEvent(content: string): GeneratedEvent | undefined {
  const value = parseFrontmatterFields(content)?.generated;
  if (
    !isRecord(value) ||
    typeof value.by !== "string" ||
    value.by.trim().length === 0 ||
    (value.at !== undefined &&
      (typeof value.at !== "string" || value.at.trim().length === 0))
  ) {
    return undefined;
  }
  return {
    by: value.by,
    ...(typeof value.at === "string" ? { at: value.at } : {}),
  };
}

function restoreGeneratedEvent(
  content: string,
  generated?: GeneratedEvent,
): string {
  if (generated && sameGeneratedEvent(readGeneratedEvent(content), generated)) {
    return content;
  }
  return generated
    ? setGeneratedEvent(content, generated.by, generated.at)
    : removeFrontmatterField(content, "generated");
}

function sameGeneratedEvent(
  left: GeneratedEvent | undefined,
  right: GeneratedEvent,
): boolean {
  return left?.by === right.by && left.at === right.at;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
