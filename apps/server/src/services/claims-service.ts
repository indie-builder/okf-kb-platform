import * as Core from "@okf-kb/okf-core";
import type * as S from "@okf-kb/shared";
import type { DatabaseStore } from "../db/types.js";
import {
  readSourceDocumentWithRetry,
  type StorageManager,
} from "./storage-manager.js";

const LINE_RE = /^doc:\/\/([^/#]+)#L([1-9]\d*)(?:-L([1-9]\d*))?$/u;
const stripSlash = (p: string) => p.replace(/^\/+/u, "");
const stripHash = (u: string) => u.replace(/#.*$/u, "");
type DocRes = {
  text: string;
  pages?: Array<{ pageNumber: number; text: string }>;
  contentHash?: string;
} | null;

function makeDocResolver(
  getDoc: (id: string) => Promise<DocRes>,
): Core.EvidenceResolver {
  const base = new Core.DocumentEvidenceResolver({ getDocument: getDoc });
  return {
    async resolve(res, prev) {
      const m = LINE_RE.exec(res);
      if (!m) return base.resolve(res);
      const id = decodeURIComponent(m[1]!);
      const [start, end] = [Number(m[2]), Number(m[3] ?? m[2])];
      if (end < start)
        throw new Core.EvidenceResourceError(
          `Invalid line range in document evidence: ${res}`,
        );
      const lines = (await getDoc(id))?.text.split(/\r?\n/u);
      if (!lines || start > lines.length) return null;
      const clamped = Math.min(end, lines.length);
      const slice = lines.slice(start - 1, clamped).join("\n");
      const hash = new Bun.CryptoHasher("sha256").update(slice).digest("hex");
      const version = `doc-lines-v1:sha256:${hash}`;
      const resource = `doc://${encodeURIComponent(id)}#L${start}-L${clamped}`;
      return {
        evidence: { resource, version: prev === version ? prev : version },
        content: slice,
      };
    },
  };
}

const mapClaim = (
  c: S.PageClaims["claims"][number],
  i?: S.GroundingIssue,
): S.InspectedClaim => ({
  id: c.id,
  statement: c.statement,
  evidence: c.evidence.map((e) => e.resource),
  ...(i ? { issue: { kind: i.kind, resources: i.resources } } : {}),
});

export interface InspectedPageClaimsEntry {
  page: string;
  pageVersion: string;
  schemaVersion: number;
  claims: S.InspectedClaim[];
  verification?: S.OkfActorEvent;
}

export class ClaimsService {
  constructor(
    private readonly db: DatabaseStore,
    private readonly sm: StorageManager,
  ) {}

  async createEvidenceResolver(kbId: string): Promise<Core.EvidenceResolver> {
    const sources = await this.db.listDataSources(kbId);
    const unmanifestedRoots = [
      ...new Set(
        sources
          .flatMap((src, idx) => {
            if (src.type !== "git" || Array.isArray(src.metadata.files))
              return [];
            const rr =
              typeof src.metadata.repoRoot === "string"
                ? src.metadata.repoRoot.trim()
                : "";
            return rr ? [{ src, root: rr, idx }] : [];
          })
          .sort((a, b) =>
            Core.shouldPreferSource(b.src, a.src)
              ? 1
              : Core.shouldPreferSource(a.src, b.src)
                ? -1
                : a.idx - b.idx,
          )
          .map((entry) => entry.root),
      ),
    ];
    const repoFileTargets = new Map<
      string,
      {
        source: S.DataSource;
        repoKey: string;
        root: string;
        ambiguous: boolean;
      }
    >();
    const urls = new Map<string, string>();
    const exts = new Map<string, string>();
    const sourcesById = new Map<string, S.DataSource>();
    const legacyExtAliases: Array<[string, string]> = [];
    const legacyUrlAliases: Array<[string, string]> = [];
    const setPreferred = (
      target: Map<string, string>,
      key: string,
      candidate: S.DataSource,
    ) => {
      const existingId = target.get(key);
      const existing = existingId ? sourcesById.get(existingId) : undefined;
      if (!existing || Core.shouldPreferSource(candidate, existing)) {
        target.set(key, candidate.id);
      }
    };
    for (const s of sources) {
      sourcesById.set(s.id, s);
      if (s.type === "url" && s.uri) setPreferred(urls, stripHash(s.uri), s);
      const ext =
        typeof s.metadata.externalUri === "string"
          ? s.metadata.externalUri
          : "";
      for (const raw of [s.uri ?? "", ext]) {
        const clean = stripHash(raw);
        if (clean && Core.isExternalEvidenceUri(clean))
          setPreferred(exts, clean, s);
      }
      if (Array.isArray(s.metadata.legacyExternalUris)) {
        const perSourceExt = new Set<string>();
        const perSourceUrl = new Set<string>();
        for (const raw of s.metadata.legacyExternalUris) {
          if (typeof raw !== "string") continue;
          const clean = stripHash(raw.trim());
          if (!clean) continue;
          if (Core.isExternalEvidenceUri(clean)) perSourceExt.add(clean);
          else if (s.type === "url" && /^https?:\/\//iu.test(clean))
            perSourceUrl.add(clean);
        }
        for (const alias of perSourceExt) legacyExtAliases.push([alias, s.id]);
        for (const alias of perSourceUrl) legacyUrlAliases.push([alias, s.id]);
      }
      if (s.type === "git" && Array.isArray(s.metadata.files)) {
        const repoKey = (
          s.uri?.trim() ||
          (typeof s.config.repoUrl === "string"
            ? s.config.repoUrl.trim()
            : "") ||
          (typeof s.config.repoPath === "string"
            ? s.config.repoPath.trim()
            : "") ||
          s.name.trim()
        ).replace(/\/+$/u, "");
        const root =
          typeof s.metadata.repoRoot === "string" && s.metadata.repoRoot.trim()
            ? s.metadata.repoRoot.trim()
            : "";
        for (const file of s.metadata.files) {
          if (typeof file !== "string") continue;
          const k = `${Core.REPOSITORY_EVIDENCE_PREFIX}${file}`;
          const prev = repoFileTargets.get(k);
          if (!prev) {
            repoFileTargets.set(k, {
              source: s,
              repoKey,
              root,
              ambiguous: false,
            });
          } else if (prev.source.status !== "ready" && s.status === "ready") {
            repoFileTargets.set(k, {
              source: s,
              repoKey,
              root,
              ambiguous: false,
            });
          } else if (prev.source.status === "ready" && s.status !== "ready") {
            continue;
          } else if (prev.repoKey === repoKey) {
            if (Core.shouldPreferSource(s, prev.source)) {
              prev.source = s;
              prev.root = root;
            }
          } else {
            prev.ambiguous = true;
          }
        }
      }
    }
    const indexUniqueAliases = (
      target: Map<string, string>,
      entries: readonly [string, string][],
    ) => {
      const counts = new Map<string, number>();
      for (const [alias] of entries) {
        counts.set(alias, (counts.get(alias) ?? 0) + 1);
      }
      for (const [alias, id] of entries) {
        if (!target.has(alias) && counts.get(alias) === 1) {
          target.set(alias, id);
        }
      }
    };
    indexUniqueAliases(exts, legacyExtAliases);
    indexUniqueAliases(urls, legacyUrlAliases);
    const read = async (id: string) => {
      const initial =
        sourcesById.get(id) ?? (await this.db.getDataSource(kbId, id));
      if (!initial) return null;
      const resolved = await readSourceDocumentWithRetry(
        this.db,
        this.sm,
        kbId,
        initial,
      );
      if (resolved) sourcesById.set(id, resolved.source);
      return resolved;
    };
    const readMap = async (m: Map<string, string>, raw: string) => {
      const id = m.get(stripHash(raw));
      return id ? read(id) : null;
    };
    const document = makeDocResolver(async (id) => {
      const resolved = await read(id);
      if (!resolved) return null;
      const { document: d } = resolved;
      const pages = d.pages.map((p) => ({
        pageNumber: p.page_number,
        text: p.text,
      }));
      return {
        text: d.markdown,
        pages,
        contentHash: d.contentHash?.trim() || undefined,
      };
    });
    const web = new Core.WebEvidenceResolver({
      getSnapshot: async (u) => {
        const resolved = await readMap(urls, u);
        return resolved
          ? {
              url: stripHash(resolved.source.uri ?? u),
              content: resolved.document.markdown,
              contentHash: resolved.document.contentHash?.trim() || undefined,
            }
          : null;
      },
    });
    const external = new Core.ExternalEvidenceResolver({
      provider: {
        getExternalResource: async (u) => {
          const resolved = await readMap(exts, u);
          return resolved
            ? {
                content: resolved.document.markdown,
                contentHash: resolved.document.contentHash?.trim() || undefined,
              }
            : null;
        },
      },
    });
    const repoResolvers = new Map<string, Core.RepositoryEvidenceResolver>();
    const resolverFor = (rootDir: string) => {
      let resolver = repoResolvers.get(rootDir);
      if (!resolver) {
        resolver = new Core.RepositoryEvidenceResolver({ rootDir });
        repoResolvers.set(rootDir, resolver);
      }
      return resolver;
    };
    const repository: Core.EvidenceResolver | undefined =
      repoFileTargets.size > 0 || unmanifestedRoots.length > 0
        ? {
            async resolve(res, prev) {
              const parsed = Core.parseRepositoryEvidenceResource(res);
              const target =
                repoFileTargets.get(
                  `${Core.REPOSITORY_EVIDENCE_PREFIX}${parsed.path}`,
                ) ?? repoFileTargets.get(stripHash(res));
              if (target) {
                if (target.ambiguous || !target.root) return null;
                return resolverFor(target.root).resolve(res, prev);
              }
              for (const rootDir of unmanifestedRoots) {
                const hit = await resolverFor(rootDir).resolve(res, prev);
                if (hit) return hit;
              }
              return null;
            },
          }
        : undefined;
    return new Core.CompositeEvidenceResolver({
      document,
      web,
      external,
      ...(repository ? { repository } : {}),
    });
  }

  private async preflight(
    kbId: string,
    pages: string[],
    map: Map<string, S.PageClaims>,
  ) {
    return Core.runClaimsPreflight(
      Core.createMapClaimsPreflightStore(pages, map),
      await this.createEvidenceResolver(kbId),
    );
  }

  async inspectKbClaims(kbId: string, knownPages?: readonly string[]) {
    const records = await this.db.listKbPageClaims(kbId);
    if (records.size === 0) return { pages: [], issues: [] };
    const raw =
      knownPages ??
      (await Core.listWikiConceptPaths(this.sm.getKbStorage(kbId), "/"));
    const existing = raw.map(stripSlash);
    const pre = await this.preflight(kbId, existing, records);
    const byKey = new Map(
      pre.issues.map((i) => [`${i.page}::${i.claimId}`, i]),
    );
    const pages = existing.flatMap((page): InspectedPageClaimsEntry[] => {
      const pc = pre.persisted.get(page);
      if (!pc) return [];
      const claims = pc.claims.map((c) =>
        mapClaim(c, byKey.get(`${page}::${c.id}`)),
      );
      const { pageVersion, schemaVersion, verification } = pc;
      return [
        {
          page,
          pageVersion,
          schemaVersion,
          claims,
          ...(verification ? { verification } : {}),
        },
      ];
    });
    return { pages, issues: pre.issues };
  }

  async inspectPageClaims(kbId: string, pagePath: string) {
    const norm = stripSlash(pagePath);
    const pc = await this.db.getPageClaims(kbId, norm);
    if (!pc)
      return {
        claims: [] as S.InspectedClaim[],
        issues: [] as S.GroundingIssue[],
      };
    const pre = await this.preflight(kbId, [norm], new Map([[norm, pc]]));
    const byId = new Map(pre.issues.map((i) => [i.claimId, i]));
    return {
      claims: pc.claims.map((c) => mapClaim(c, byId.get(c.id))),
      issues: pre.issues,
    };
  }

  async reconcilePageClaims(
    kbId: string,
    pagePath: string,
    operations: readonly S.ClaimOperation[],
    pageVersion: string,
    actor = "okf-kb/compiler",
  ): Promise<S.PageClaims> {
    const norm = stripSlash(pagePath);
    const [ex, resolver] = await Promise.all([
      this.db.getPageClaims(kbId, norm),
      this.createEvidenceResolver(kbId),
    ]);
    const claims = operations.length
      ? await Core.applyClaimOperations({
          claims: ex?.claims ?? [],
          operations,
          resolver,
        })
      : (ex?.claims ?? []);
    const record: S.PageClaims = {
      schemaVersion: Core.CODE_CLAIMS_SCHEMA_VERSION,
      pageVersion,
      claims,
      verification: { by: actor, at: new Date().toISOString() },
    };
    await this.db.upsertPageClaims(kbId, norm, record);
    return record;
  }

  async collectSourceResourcesByPage(kbId: string) {
    const byPage = new Map<string, string[]>();
    for (const [page, rec] of await this.db.listKbPageClaims(kbId)) {
      const res = rec.claims.flatMap((c) =>
        c.evidence.map((e) =>
          normalizeResourceForFrontmatterSources(e.resource),
        ),
      );
      byPage.set(`/${stripSlash(page)}`, [...new Set(res)]);
    }
    return byPage;
  }
}

export const normalizeResourceForFrontmatterSources = (res: string) =>
  res.startsWith(Core.DOCUMENT_EVIDENCE_PREFIX)
    ? (res.split("#", 1)[0] ?? res)
    : res;
