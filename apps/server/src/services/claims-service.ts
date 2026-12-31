import * as Core from "@okf-kb/okf-core";
import type * as S from "@okf-kb/shared";
import type { DatabaseStore } from "../db/types.js";
import type { StorageManager } from "./storage-manager.js";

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
    const roots = new Set<string>();
    const urls = new Map<string, string>();
    const exts = new Map<string, string>();
    for (const s of await this.db.listDataSources(kbId)) {
      const rr = s.metadata.repoRoot;
      if (typeof rr === "string" && rr.trim()) roots.add(rr);
      if (s.type === "url" && s.uri) urls.set(stripHash(s.uri), s.id);
      const ext =
        typeof s.metadata.externalUri === "string"
          ? s.metadata.externalUri
          : "";
      for (const raw of [s.uri ?? "", ext]) {
        const clean = stripHash(raw);
        if (clean && Core.isExternalEvidenceUri(clean)) exts.set(clean, s.id);
      }
    }
    const read = (id: string) => this.sm.readSourceDocument(kbId, id);
    const readMap = async (m: Map<string, string>, raw: string) => {
      const id = m.get(stripHash(raw));
      return id ? read(id) : null;
    };
    const document = makeDocResolver(async (id) => {
      const d = await read(id);
      if (!d) return null;
      const pages = d.pages.map((p) => ({
        pageNumber: p.page_number,
        text: p.text,
      }));
      return { text: d.markdown, pages, contentHash: d.contentHash };
    });
    const web = new Core.WebEvidenceResolver({
      getSnapshot: async (u) => {
        const d = await readMap(urls, u);
        return d
          ? {
              url: stripHash(u),
              content: d.markdown,
              contentHash: d.contentHash,
            }
          : null;
      },
    });
    const external = new Core.ExternalEvidenceResolver({
      provider: {
        getExternalResource: async (u) => {
          const d = await readMap(exts, u);
          return d ? { content: d.markdown, contentHash: d.contentHash } : null;
        },
      },
    });
    const repos = [...roots].map(
      (rootDir) => new Core.RepositoryEvidenceResolver({ rootDir }),
    );
    const repository: Core.EvidenceResolver | undefined = repos.length
      ? {
          async resolve(res, prev) {
            for (const r of repos) {
              const hit = await r.resolve(res, prev);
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
