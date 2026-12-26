import {
  applyClaimOperations,
  CODE_CLAIMS_SCHEMA_VERSION,
  CompositeEvidenceResolver,
  createMapClaimsPreflightStore,
  DOCUMENT_EVIDENCE_PREFIX,
  DocumentEvidenceResolver,
  EvidenceResourceError,
  ExternalEvidenceResolver,
  isExternalEvidenceUri,
  listWikiConceptPaths,
  RepositoryEvidenceResolver,
  runClaimsPreflight,
  WebEvidenceResolver,
  type EvidenceResolver,
  type ResolvedEvidence,
} from "@okf-kb/okf-core";
import type {
  ClaimOperation,
  GroundingIssue,
  InspectedClaim,
  OkfActorEvent,
  PageClaims,
} from "@okf-kb/shared";
import type { DatabaseStore } from "../db/types.js";
import type { StorageManager } from "./storage-manager.js";

const DOC_LINE_RANGE_RESOURCE =
  /^doc:\/\/([^/#]+)#L([1-9]\d*)(?:-L([1-9]\d*))?$/u;

class LineAwareDocumentEvidenceResolver implements EvidenceResolver {
  private readonly base: DocumentEvidenceResolver;
  private readonly getDoc: (sourceId: string) => Promise<{
    text: string;
    pages?: Array<{ pageNumber: number; text: string }>;
    contentHash?: string;
  } | null>;

  constructor(
    getDoc: (sourceId: string) => Promise<{
      text: string;
      pages?: Array<{ pageNumber: number; text: string }>;
      contentHash?: string;
    } | null>,
  ) {
    this.getDoc = getDoc;
    this.base = new DocumentEvidenceResolver({ getDocument: getDoc });
  }

  async resolve(
    resource: string,
    previousVersion?: string,
  ): Promise<ResolvedEvidence | null> {
    const lineMatch = DOC_LINE_RANGE_RESOURCE.exec(resource);
    if (!lineMatch) {
      return this.base.resolve(resource);
    }

    const sourceId = decodeURIComponent(lineMatch[1]);
    const startLine = Number(lineMatch[2]);
    const endLine = Number(lineMatch[3] ?? lineMatch[2]);
    if (endLine < startLine) {
      throw new EvidenceResourceError(
        `Invalid line range in document evidence: ${resource}`,
      );
    }

    const doc = await this.getDoc(sourceId);
    if (!doc) return null;

    const lines = doc.text.split(/\r?\n/u);
    if (startLine > lines.length) return null;
    const clampedEnd = Math.min(endLine, lines.length);
    const slice = lines.slice(startLine - 1, clampedEnd).join("\n");
    const hash = new Bun.CryptoHasher("sha256").update(slice).digest("hex");
    const version = `doc-lines-v1:sha256:${hash}`;

    return {
      evidence: {
        resource: `doc://${encodeURIComponent(sourceId)}#L${startLine}-L${clampedEnd}`,
        version:
          previousVersion && previousVersion === version
            ? previousVersion
            : version,
      },
      content: slice,
    };
  }
}

class MultiRepositoryEvidenceResolver implements EvidenceResolver {
  private readonly resolvers: RepositoryEvidenceResolver[];

  constructor(repoRoots: readonly string[]) {
    this.resolvers = repoRoots.map(
      (rootDir) => new RepositoryEvidenceResolver({ rootDir }),
    );
  }

  async resolve(
    resource: string,
    previousVersion?: string,
  ): Promise<ResolvedEvidence | null> {
    for (const resolver of this.resolvers) {
      const resolved = await resolver.resolve(resource, previousVersion);
      if (resolved) return resolved;
    }
    return null;
  }
}

export interface InspectedPageClaimsEntry {
  page: string;
  pageVersion: string;
  schemaVersion: number;
  claims: InspectedClaim[];
  verification?: OkfActorEvent;
}

export class ClaimsService {
  private readonly db: DatabaseStore;
  private readonly storageManager: StorageManager;

  constructor(db: DatabaseStore, storageManager: StorageManager) {
    this.db = db;
    this.storageManager = storageManager;
  }

  async createEvidenceResolver(kbId: string): Promise<EvidenceResolver> {
    const sources = await this.db.listDataSources(kbId);
    const repoRoots = Array.from(
      new Set(
        sources.flatMap((source) =>
          typeof source.metadata.repoRoot === "string" &&
          source.metadata.repoRoot.trim().length > 0
            ? [source.metadata.repoRoot]
            : [],
        ),
      ),
    );

    const urlSources = new Map<string, string>();
    const externalSources = new Map<string, string>();
    for (const source of sources) {
      if (source.type === "url" && source.uri) {
        urlSources.set(source.uri.replace(/#.*$/u, ""), source.id);
      }
      const candidates = [
        source.uri,
        typeof source.metadata.externalUri === "string"
          ? source.metadata.externalUri
          : undefined,
      ];
      for (const candidate of candidates) {
        if (!candidate) continue;
        const clean = candidate.replace(/#.*$/u, "");
        if (isExternalEvidenceUri(clean)) {
          externalSources.set(clean, source.id);
        }
      }
    }

    const docResolver = new LineAwareDocumentEvidenceResolver(
      async (sourceId) => {
        const stored = await this.storageManager.readSourceDocument(
          kbId,
          sourceId,
        );
        if (!stored) return null;
        return {
          text: stored.markdown,
          pages: stored.pages.map((page) => ({
            pageNumber: page.page_number,
            text: page.text,
          })),
          contentHash: stored.contentHash,
        };
      },
    );

    const webResolver = new WebEvidenceResolver({
      getSnapshot: async (url) => {
        const normalized = url.replace(/#.*$/u, "");
        const sourceId = urlSources.get(normalized);
        if (!sourceId) return null;
        const stored = await this.storageManager.readSourceDocument(
          kbId,
          sourceId,
        );
        if (!stored) return null;
        return {
          url: normalized,
          content: stored.markdown,
          contentHash: stored.contentHash,
        };
      },
    });

    const externalResolver = new ExternalEvidenceResolver({
      provider: {
        getExternalResource: async (uri) => {
          const clean = uri.replace(/#.*$/u, "");
          const sourceId = externalSources.get(clean);
          if (!sourceId) return null;
          const stored = await this.storageManager.readSourceDocument(
            kbId,
            sourceId,
          );
          if (!stored) return null;
          return {
            content: stored.markdown,
            contentHash: stored.contentHash,
          };
        },
      },
    });

    return new CompositeEvidenceResolver({
      document: docResolver,
      web: webResolver,
      external: externalResolver,
      ...(repoRoots.length > 0
        ? { repository: new MultiRepositoryEvidenceResolver(repoRoots) }
        : {}),
    });
  }

  async inspectKbClaims(
    kbId: string,
    knownPages?: readonly string[],
  ): Promise<{
    pages: InspectedPageClaimsEntry[];
    issues: GroundingIssue[];
  }> {
    const existingPages = knownPages
      ? knownPages.map((p) => p.replace(/^\/+/u, ""))
      : (
          await listWikiConceptPaths(
            this.storageManager.getKbStorage(kbId),
            "/",
          )
        ).map((p) => p.replace(/^\/+/u, ""));
    const persistedClaims = await this.db.listKbPageClaims(kbId);
    const resolver = await this.createEvidenceResolver(kbId);

    const preflight = await runClaimsPreflight(
      createMapClaimsPreflightStore(existingPages, persistedClaims),
      resolver,
    );

    const issuesByPageAndClaim = new Map<string, GroundingIssue>();
    for (const issue of preflight.issues) {
      issuesByPageAndClaim.set(`${issue.page}::${issue.claimId}`, issue);
    }

    const pages: InspectedPageClaimsEntry[] = [];
    for (const page of existingPages) {
      const pageClaims = preflight.persisted.get(page);
      if (!pageClaims) continue;
      pages.push({
        page,
        pageVersion: pageClaims.pageVersion,
        schemaVersion: pageClaims.schemaVersion,
        claims: pageClaims.claims.map((claim) => {
          const issue = issuesByPageAndClaim.get(`${page}::${claim.id}`);
          return {
            id: claim.id,
            statement: claim.statement,
            evidence: claim.evidence.map((ev) => ev.resource),
            ...(issue
              ? { issue: { kind: issue.kind, resources: issue.resources } }
              : {}),
          };
        }),
        ...(pageClaims.verification
          ? { verification: pageClaims.verification }
          : {}),
      });
    }

    return { pages, issues: preflight.issues };
  }

  async inspectPageClaims(
    kbId: string,
    pagePath: string,
  ): Promise<{ claims: InspectedClaim[]; issues: GroundingIssue[] }> {
    const normalized = pagePath.replace(/^\/+/u, "");
    const pageClaims = await this.db.getPageClaims(kbId, normalized);
    if (!pageClaims) {
      return { claims: [], issues: [] };
    }

    const resolver = await this.createEvidenceResolver(kbId);
    const preflight = await runClaimsPreflight(
      createMapClaimsPreflightStore(
        [normalized],
        new Map([[normalized, pageClaims]]),
      ),
      resolver,
    );

    const issueById = new Map(
      preflight.issues.map((issue) => [issue.claimId, issue]),
    );

    return {
      claims: pageClaims.claims.map((claim) => {
        const issue = issueById.get(claim.id);
        return {
          id: claim.id,
          statement: claim.statement,
          evidence: claim.evidence.map((ev) => ev.resource),
          ...(issue
            ? { issue: { kind: issue.kind, resources: issue.resources } }
            : {}),
        };
      }),
      issues: preflight.issues,
    };
  }

  async reconcilePageClaims(
    kbId: string,
    pagePath: string,
    operations: readonly ClaimOperation[],
    pageVersion: string,
    actor = "okf-kb/compiler",
  ): Promise<PageClaims> {
    const normalized = pagePath.replace(/^\/+/u, "");
    const existing = await this.db.getPageClaims(kbId, normalized);
    const resolver = await this.createEvidenceResolver(kbId);

    const nextClaims =
      operations.length > 0
        ? await applyClaimOperations({
            claims: existing?.claims ?? [],
            operations,
            resolver,
          })
        : (existing?.claims ?? []);

    const record: PageClaims = {
      schemaVersion: CODE_CLAIMS_SCHEMA_VERSION,
      pageVersion,
      claims: nextClaims,
      verification: {
        by: actor,
        at: new Date().toISOString(),
      },
    };
    await this.db.upsertPageClaims(kbId, normalized, record);
    return record;
  }

  async collectSourceResourcesByPage(
    kbId: string,
  ): Promise<Map<string, string[]>> {
    const allClaims = await this.db.listKbPageClaims(kbId);
    const byPage = new Map<string, string[]>();
    for (const [page, record] of allClaims) {
      const resources = Array.from(
        new Set(
          record.claims.flatMap((claim) =>
            claim.evidence.map((ev) =>
              normalizeResourceForFrontmatterSources(ev.resource),
            ),
          ),
        ),
      );
      byPage.set(`/${page.replace(/^\/+/u, "")}`, resources);
    }
    return byPage;
  }
}

export function normalizeResourceForFrontmatterSources(
  resource: string,
): string {
  if (resource.startsWith(DOCUMENT_EVIDENCE_PREFIX)) {
    return resource.split("#", 1)[0];
  }
  return resource;
}
