import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { validateOkfFrontmatter } from "../../packages/okf-core/dist/index.js";
import type { ServerRuntime } from "../../apps/server/src/app.js";
import {
  type ApiClient,
  asArray,
  asRecord,
  createClient,
  mdDoc,
  recs,
  TestHarness,
} from "./helpers.js";

const PROD_SECRET = "e2e-okf-v03-kc-strong-secret-0123456789abcdef";
const kb = (id: string, sub = "") => `/api/v1/kbs/${id}${sub}`;
const mkKb = (c: ApiClient, name: string, mode = "docs", language = "en") =>
  c.createKb({ name, description: name, mode, language });
const seed = (c: ApiClient, id: string, p: string, md: string) =>
  c.putPage(id, p, md, { commitMessage: `Seed ${p}` });
const pageMd = async (c: ApiClient, id: string, p: string) =>
  String(asRecord((await c.getPage(id, p)).page).markdown);

describe("OKF v0.3 Knowledge Compiler E2E (HTTP + MCP)", () => {
  const harness = new TestHarness();
  let runtime!: ServerRuntime;
  let baseUrl = "";
  let owner!: ApiClient;
  let api!: ApiClient;

  beforeAll(async () => {
    const b = await harness.boot("okfkb-v03-kc-e2e-", {
      API_KEY_SECRET: PROD_SECRET,
    });
    runtime = b.runtime;
    baseUrl = b.baseUrl;
    owner = (
      await b.setupOwner(
        "kc-owner@okf-v03.test",
        "KC Owner",
        "KcOwnerPassword123!",
        "OKF v0.3 KC Workspace",
        "10.0.1.1",
      )
    ).client;
    const key = await owner.createKey({
      name: "KC Full Editor Key",
      role: "admin",
      scopes: ["kb:read", "kb:write", "kb:admin"],
    });
    api = createClient(baseUrl, { token: key.secretKey });
  }, 30_000);

  afterAll(() => harness.cleanup());

  test("Multi-field BM25 bilingual aliases search + 1-hop epistemic graph expansion (SUPERSEDES promotion, CONTRADICTS alerts, viaEdges, graphBoost, trustTier)", async () => {
    const kbId = await mkKb(owner, "Epistemic Graph & Aliases KB");

    await seed(
      owner,
      kbId,
      "architecture/key-rotation-v2.md",
      `---\ntype: Architecture\ntitle: Key Rotation V2\ndescription: Active Ed25519 key rotation service.\nstatus: stable\nx-kc-supersedes:\n  - architecture/key-rotation-v1.md\nverified:\n  - by: human:alice\n    at: "2026-07-01T00:00:00Z"\n---\n\n# Key Rotation V2\n\n## Rotation Schedule\n\nRotates Ed25519 signing keys automatically every 24 hours.\n`,
    );
    await seed(
      owner,
      kbId,
      "architecture/key-rotation-v1.md",
      `---\ntype: Architecture\ntitle: Key Rotation V1 Legacy\ndescription: Deprecated static HMAC key rotation.\nstatus: deprecated\nsuperseded_by: architecture/key-rotation-v2.md\nverified:\n  - by: okf-kb/compiler\n    at: "2026-06-01T00:00:00Z"\n---\n\n# Key Rotation V1 Legacy\n\n## Legacy Rotation\n\nThe legacyEdgeRouterToken991 verifier checked static HMAC secrets before migration.\n`,
    );
    await seed(
      owner,
      kbId,
      "architecture/edge-router-v2.md",
      `---\ntype: Architecture\ntitle: Edge Router V2\ndescription: Zero-trust Ed25519 routing gateway.\nstatus: stable\naliases:\n  - 边缘路由网关\n  - ZeroTrustEdgeGW\ntags:\n  - gateway\n  - ed25519\nverified:\n  - by: human:alice\n    at: "2026-07-01T00:00:00Z"\n---\n\n# Edge Router V2\n\n## Signature Policy\n\nEdge Router V2 enforces Ed25519 signing keys with automatic 24-hour rotation across regional clusters.\n`,
    );
    await seed(
      owner,
      kbId,
      "architecture/edge-router-conflict.md",
      `---\ntype: Architecture\ntitle: Edge Router Conflict Draft\ndescription: Conflicting proposal asserting permanent signing keys.\nstatus: draft\nx-kc-contradicts:\n  - architecture/edge-router-v2.md\n---\n\n# Edge Router Conflict Draft\n\n## Permanent Key Assertion\n\nClaims regional edge gateways disable key expiration permanently.\n`,
    );

    const aliasSearch = await api.search(kbId, "边缘路由网关", {
      mode: "graph",
      expandHops: 1,
    });
    expect(aliasSearch.expandHops).toBe(1);
    const aliasHits = recs(aliasSearch.results);
    const v2AliasHit = aliasHits.find(
      (h) => h.page === "architecture/edge-router-v2.md",
    );
    expect(v2AliasHit).toBeDefined();
    expect(asArray(v2AliasHit?.aliases)).toContain("边缘路由网关");
    expect(v2AliasHit?.trustTier).toBe("human-reviewed");

    const conflictHit = aliasHits.find(
      (h) => h.page === "architecture/edge-router-conflict.md",
    );
    expect(conflictHit).toBeDefined();
    expect(conflictHit?.trustTier).toBe("unverified");
    expect(Number(conflictHit?.graphBoost)).toBeGreaterThan(0);
    expect(
      recs(conflictHit?.viaEdges).some(
        (e) =>
          e.type === "contradicts" &&
          e.from === "architecture/edge-router-v2.md",
      ),
    ).toBe(true);
    expect(
      recs(aliasSearch.epistemicAlerts).some((a) => a.type === "contradicts"),
    ).toBe(true);

    const supSearch = await api.search(kbId, "legacyEdgeRouterToken991", {
      mode: "graph",
      expandHops: 1,
    });
    const supHits = recs(supSearch.results);
    const v1Idx = supHits.findIndex(
      (h) => h.page === "architecture/key-rotation-v1.md",
    );
    const v2Idx = supHits.findIndex(
      (h) => h.page === "architecture/key-rotation-v2.md",
    );
    expect(v1Idx).toBeGreaterThanOrEqual(0);
    expect(v2Idx).toBeGreaterThanOrEqual(0);
    expect(v2Idx).toBeLessThan(v1Idx);
    expect(supHits[v1Idx]?.trustTier).toBe("machine-confirmed");
    expect(supHits[v2Idx]?.trustTier).toBe("human-reviewed");
    expect(Number(supHits[v2Idx]?.graphBoost)).toBeGreaterThan(0);
    expect(supHits[v2Idx]?.graphExpanded).toBe(true);
    expect(
      recs(supHits[v2Idx]?.viaEdges).some(
        (e) =>
          e.type === "supersedes" &&
          e.from === "architecture/key-rotation-v1.md",
      ),
    ).toBe(true);
    expect(
      recs(supSearch.epistemicAlerts).some((a) => a.type === "supersedes"),
    ).toBe(true);

    const bm25Only = await api.search(kbId, "legacyEdgeRouterToken991", {
      mode: "bm25",
    });
    expect(bm25Only.expandHops).toBe(0);
    expect(asArray(bm25Only.epistemicAlerts)).toHaveLength(0);
    expect(
      recs(bm25Only.results).some(
        (h) => h.page === "architecture/key-rotation-v2.md",
      ),
    ).toBe(false);
  });

  test("Raw source_chunk fallback is fenced in <untrusted-snippet> with untrusted: true when includeRaw: true and excluded when includeRaw: false", async () => {
    const kbId = await mkKb(owner, "Untrusted Raw Snippet KB");
    const rawSrcId = await owner.uploadSource(
      kbId,
      "raw-telemetry.md",
      "# Raw Telemetry Notes\n\nUnique marker zephyrRawFallback404 with <script>alert('xss')</script> payload.\n",
    );

    const withRaw = await api.search(kbId, "zephyrRawFallback404", {
      mode: "graph",
      includeRaw: true,
    });
    const chunkHit = recs(withRaw.results).find(
      (h) => h.kind === "source_chunk" && h.sourceId === rawSrcId,
    );
    expect(chunkHit).toBeDefined();
    expect(chunkHit?.untrusted).toBe(true);
    const snippet = String(chunkHit?.content ?? "");
    expect(snippet).toMatch(
      /^<untrusted-snippet source="[^"]+">[\s\S]*<\/untrusted-snippet>$/u,
    );
    expect(snippet).toContain("&lt;script");
    expect(snippet).toContain("&#39;xss&#39;");
    expect(snippet).not.toContain("<script");

    const withoutRaw = await api.search(kbId, "zephyrRawFallback404", {
      mode: "graph",
      includeRaw: false,
    });
    expect(
      recs(withoutRaw.results).some((h) => h.kind === "source_chunk"),
    ).toBe(false);
  });

  test("OKF v0.3 YAML security rejects anchors, aliases, and merge keys; linter detects all 10 lint codes", async () => {
    const anchorMd =
      "---\ntype: Reference\ntitle: &t Anchor Attack\ndescription: Malicious anchor.\n---\n\n# Anchor Attack\n\nBody.\n";
    const aliasMd =
      "---\ntype: Reference\ntitle: Alias Attack\ntags:\n  - *ref\n---\n\n# Alias Attack\n\nBody.\n";
    const mergeMd =
      "---\ntype: Reference\ntitle: Merge Attack\n<<: { status: stable }\n---\n\n# Merge Attack\n\nBody.\n";

    for (const [md, needle] of [
      [anchorMd, "anchor"],
      [aliasMd, "alias"],
      [mergeMd, "merge"],
    ] as const) {
      const res = validateOkfFrontmatter(md);
      expect(res.valid).toBe(false);
      if (!res.valid) {
        expect(res.issues[0]?.code).toBe("invalid_yaml");
        expect(res.issues[0]?.message.toLowerCase()).toContain(needle);
      }
    }

    const kbId = await mkKb(owner, "YAML Security & 10 Lint Codes KB");
    const putAnchor = await owner.putPage(
      kbId,
      "security/yaml-anchor.md",
      anchorMd,
    );
    expect(putAnchor.repaired).toBe(true);
    const storedAnchorMd = String(asRecord(putAnchor.page).markdown);
    expect(storedAnchorMd).not.toContain("&t");
    expect(asRecord(putAnchor.validation).valid).toBe(true);

    const st = runtime.kbService.storageManager.getKbStorage(kbId);
    await st.write("security/raw-merge.md", mergeMd);
    const rawRead = await api.getPage(kbId, "security/raw-merge.md");
    const rawVal = asRecord(rawRead.validation);
    expect(rawVal.valid).toBe(false);
    expect(
      recs(rawVal.issues).some(
        (i) =>
          i.code === "invalid_yaml" &&
          String(i.message).toLowerCase().includes("merge"),
      ),
    ).toBe(true);

    const leakedToken = "ghp_0123456789abcdefghij0123456789abcd";
    await seed(
      owner,
      kbId,
      "guides/all-lint-issues.md",
      `---\ntype: Reference\ntitle: Lint Torture Page\ndescription: Exercises multiple OKF v0.3 lint checks.\nstatus: draft\nstale_after: "2020-01-01"\ngenerated:\n  by: okf-kb/compiler\n  at: "2026-06-15T12:00:00Z"\nverified:\n  - by: human:reviewer\n    at: "2026-06-01T08:00:00Z"\n---\n\n# Lint Torture Page\n\n## Findings\n\nSecret sample: ${leakedToken} and /Users/alice/secrets.env.\nBroken link: [Missing Doc](../specs/missing-target.md).\nDangling citation[^missing-fn].\n\n| Col | Ref |\n| --- | --- |\n| A | [[SomePage\\|Alias]] |\n\n\`\`\`mermaid\nnotValidHeader\n  A --> B\n\`\`\`\n`,
    );
    await seed(
      owner,
      kbId,
      "analysis/bad-computation.md",
      `---\ntype: Attested Computation\ntitle: Missing Computation Evidence\ndescription: Declares Attested Computation without computation field or heading.\nstatus: draft\n---\n\n# Missing Computation Evidence\n\n## Result\n\nOutput was 42 without attested computation metadata.\n`,
    );
    await st.runBatch(
      "Write reserved log",
      async (fs) => {
        await fs.write(
          "log.md",
          "---\ntitle: Reserved Log With Frontmatter\n---\n\n# Activity Log\n\n## 2026-06-01\n\n- Entry\n",
        );
      },
      { authorName: "e2e" },
    );
    const headSha = await st.getHeadSha();
    if (headSha) runtime.kbService.storageManager.setHeadSha(kbId, headSha);

    const lint = await api.get(kb(kbId, "/lint"));
    const codes = new Set(recs(lint.warnings).map((w) => String(w.code)));
    for (const expected of [
      "broken_link",
      "orphan_page",
      "expired_stale_after",
      "invalid_mermaid",
      "stale_verification",
      "dlp_leak",
      "table_escaped_pipe",
      "dangling_footnote",
      "invalid_attested_computation",
      "reserved_file_frontmatter",
    ]) {
      expect(codes.has(expected)).toBe(true);
    }
  });

  test("POST /api/v1/kbs/:kbId/pages/verify stamps human-reviewed and bumps newest-first log.md", async () => {
    const kbId = await mkKb(owner, "Human Verification KB");
    const targetPage = "guides/release-checklist.md";
    await seed(
      owner,
      kbId,
      targetPage,
      mdDoc(
        "Runbook",
        "Release Checklist",
        "Production rollout verification checklist.",
        "## Pre-Flight\n\nRun migrations and readiness checks before rollout.",
        "draft",
      ),
    );
    const st = runtime.kbService.storageManager.getKbStorage(kbId);
    await st.runBatch(
      "Seed older log.md",
      async (fs) => {
        await fs.write(
          "log.md",
          "# Activity Log\n\n## 2025-01-10\n\n- **seed** | Initial historical log entry\n",
        );
      },
      { authorName: "e2e" },
    );
    const preSha = await st.getHeadSha();
    if (preSha) runtime.kbService.storageManager.setHeadSha(kbId, preSha);

    const res = await api.post(kb(kbId, "/pages/verify"), {
      page: targetPage,
      humanId: "sre-lead",
      note: "Verified for Q4 release",
    });
    expect(res.kbId).toBe(kbId);
    expect(res.page).toBe(targetPage);
    expect(res.verifiedBy).toBe("human:sre-lead");
    expect(res.trustTier).toBe("human-reviewed");
    expect(typeof res.verifiedAt).toBe("string");
    expect(String(res.commitSha ?? "").length).toBeGreaterThan(6);

    const fetched = await api.getPage(kbId, targetPage);
    const pg = asRecord(fetched.page);
    expect(pg.trustTier).toBe("human-reviewed");
    expect(String(pg.markdown)).toContain("human:sre-lead");

    const logContent = await st.read("log.md");
    const today = String(res.verifiedAt).slice(0, 10);
    const todayHeader = `## ${today}`;
    expect(logContent).toContain(todayHeader);
    expect(logContent).toContain("Verified `guides/release-checklist.md`");
    expect(logContent.indexOf(todayHeader)).toBeLessThan(
      logContent.indexOf("## 2025-01-10"),
    );
  });

  test("POST /api/v1/kbs/:kbId/migrate-v03 supports dry-run and apply with portableLinks converting [[wikilink]] to relative .md", async () => {
    const kbId = await mkKb(owner, "Migrate v0.3 KB");
    await seed(
      owner,
      kbId,
      "guides/target-spec.md",
      mdDoc(
        "Architecture",
        "Target Spec",
        "Target specification page.",
        "## Contract\n\nCanonical contract details.",
      ),
    );
    const legacyPage = "architecture/legacy-doc.md";
    const legacyMd = `---\ntype: Architecture\ntitle: Legacy Doc\ndescription: Uses bare epistemic keys and wikilinks.\nstatus: stable\nsupersedes:\n  - guides/target-spec.md\n---\n\n# Legacy Doc\n\n## References\n\nSee [[target-spec|Target Spec Link]] and keep \`[[target-spec]]\` literal.\n`;
    const st = runtime.kbService.storageManager.getKbStorage(kbId);
    await st.runBatch(
      "Seed legacy v0.2 artifacts",
      async (fs) => {
        await fs.write(legacyPage, legacyMd);
        await fs.write(
          "log.md",
          "---\ntitle: Old Log\n---\n\n# Activity Log\n\n## [2025-02-01] init | Older entry\n\n## [2026-03-15] update | Newer entry\n",
        );
      },
      { authorName: "e2e" },
    );
    const sha = await st.getHeadSha();
    if (sha) runtime.kbService.storageManager.setHeadSha(kbId, sha);

    const dry = await api.post(kb(kbId, "/migrate-v03"), {
      dryRun: true,
      portableLinks: true,
    });
    expect(dry.kbId).toBe(kbId);
    expect(dry.dryRun).toBe(true);
    expect(dry.commitSha).toBeNull();
    expect(asArray(dry.migratedPages)).toContain(legacyPage);
    expect(asArray(dry.migratedPages)).toContain("log.md");
    expect(Number(dry.portableLinksConverted)).toBeGreaterThanOrEqual(1);
    expect(await st.read(legacyPage)).toContain(
      "[[target-spec|Target Spec Link]]",
    );

    const applied = await api.post(kb(kbId, "/migrate-v03"), {
      dryRun: false,
      portableLinks: true,
      commitMessage: "Upgrade KB bundle to OKF v0.3",
    });
    expect(applied.dryRun).toBe(false);
    expect(String(applied.commitSha ?? "").length).toBeGreaterThan(6);
    expect(Number(applied.portableLinksConverted)).toBeGreaterThanOrEqual(1);

    const migratedDoc = await pageMd(api, kbId, legacyPage);
    expect(migratedDoc).toContain("x-kc-supersedes:");
    expect(migratedDoc).toContain(
      "[Target Spec Link](../guides/target-spec.md)",
    );
    expect(migratedDoc).toContain("`[[target-spec]]`");

    const migratedLog = await st.read("log.md");
    expect(migratedLog.startsWith("---")).toBe(false);
    expect(migratedLog).toContain("## 2026-03-15");
    expect(migratedLog).toContain("## 2025-02-01");
    expect(migratedLog.indexOf("## 2026-03-15")).toBeLessThan(
      migratedLog.indexOf("## 2025-02-01"),
    );
  });

  test("POST /api/v1/kbs/:kbId/facts/sweep preserves inline/fenced code spans and supports replaceRestatementsWithLink: true", async () => {
    const kbId = await mkKb(owner, "Fact Sweep Code Preservation KB");
    const stale = "Default RPC timeout is 15s";
    const nextFact = "Default RPC timeout is 45s";
    const authPath = "architecture/rpc-timeout.md";
    const restatePath = "runbooks/rpc-triage.md";
    const histPath = "archive/2024-timeout-postmortem.md";

    await seed(
      owner,
      kbId,
      authPath,
      mdDoc(
        "Architecture",
        "RPC Timeout Policy",
        "Authoritative RPC timeout policy.",
        `## Timeout Contract\n\n${stale} across internal gRPC gateways. Keep inline literal \`${stale}\` unchanged.\n\n\`\`\`text\n${stale}\n\`\`\``,
      ),
    );
    await seed(
      owner,
      kbId,
      restatePath,
      mdDoc(
        "Runbook",
        "RPC Triage Guide",
        "Operational guide referencing timeout behavior.",
        `## Diagnostics\n\nCheck timeouts because ${stale} in production.\n\n\`\`\`bash\necho "${stale}"\n\`\`\``,
        "draft",
      ),
    );
    await seed(
      owner,
      kbId,
      histPath,
      mdDoc(
        "Archive",
        "2024 Timeout Postmortem",
        "Historical incident postmortem.",
        `## Summary\n\nDuring the outage, ${stale}.`,
        "deprecated",
      ),
    );

    const res = await api.post(
      kb(kbId, "/facts/sweep"),
      {
        targetPath: authPath,
        staleClaim: stale,
        newFact: nextFact,
        replaceRestatementsWithLink: true,
        applyAsProposals: true,
      },
      201,
    );
    expect(res.applied).toBe(true);
    const props = recs(res.createdProposals);
    expect(props).toHaveLength(2);

    const authProp = props.find((p) => p.classification === "authoritative");
    const authAfter = String(authProp?.proposedMarkdown ?? "");
    expect(authAfter).toContain(
      `${nextFact} across internal gRPC gateways. Keep inline literal \`${stale}\` unchanged.`,
    );
    expect(authAfter).toContain(`\`\`\`text\n${stale}\n\`\`\``);

    const restateProp = props.find((p) => p.classification === "restatement");
    const restateAfter = String(restateProp?.proposedMarkdown ?? "");
    expect(restateAfter).toContain(
      "[RPC Timeout Policy](../architecture/rpc-timeout.md)",
    );
    expect(restateAfter).not.toContain(nextFact);
    expect(restateAfter).toContain(`\`\`\`bash\necho "${stale}"\n\`\`\``);

    expect(recs(res.historicalPreserved).map((h) => h.path)).toEqual([
      histPath,
    ]);
    expect(await pageMd(api, kbId, histPath)).toContain(stale);
  });

  test("POST /api/v1/kbs/:kbId/pages/check-duplicate with aliases returns createSafety exists | probable | unknown", async () => {
    const kbId = await mkKb(owner, "Duplicate Safety Aliases KB");
    const canonicalPath = "architecture/token-bucket-limiter.md";
    await seed(
      owner,
      kbId,
      canonicalPath,
      `---\ntype: Architecture\ntitle: Token Bucket Rate Limiter\ndescription: Sliding window burst quota limiter.\nstatus: stable\naliases:\n  - 令牌桶限流器\n  - Burst Quota Guard\ntags:\n  - rate-limit\n  - quota\n---\n\n# Token Bucket Rate Limiter\n\n## Enforcement\n\nEnforces per-tenant burst quotas with atomic Redis counters.\n`,
    );

    const exactAlias = await api.post(kb(kbId, "/pages/check-duplicate"), {
      title: "API Quota Control",
      aliases: ["令牌桶限流器"],
      markdown: mdDoc(
        "Architecture",
        "API Quota Control",
        "Controls API traffic.",
        "## Rules\n\nLimits requests per minute.",
        "draft",
      ),
    });
    expect(exactAlias.createSafety).toBe("exists");
    expect(exactAlias.hasDuplicates).toBe(true);
    expect(recs(exactAlias.candidates)[0]?.path).toBe(canonicalPath);

    const probable = await api.post(kb(kbId, "/pages/check-duplicate"), {
      title: "Token Bucket Rate Limiter Architecture",
      markdown: mdDoc(
        "Architecture",
        "Token Bucket Rate Limiter Architecture",
        "Different prose about throttling.",
        "## Overview\n\nDescribes cluster ingress shaping across edge nodes.",
        "draft",
      ),
    });
    expect(probable.createSafety).toBe("probable");
    expect(probable.hasDuplicates).toBe(true);
    expect(recs(probable.candidates)[0]?.path).toBe(canonicalPath);

    const unknown = await api.post(kb(kbId, "/pages/check-duplicate"), {
      title: "Cryogenic Telescope Optics",
      aliases: ["低温望远镜校准"],
      markdown: mdDoc(
        "Concept",
        "Cryogenic Telescope Optics",
        "Liquid helium mirror calibration.",
        "## Calibration\n\nStabilize infrared mirror alignment at 4.2K.",
        "draft",
      ),
    });
    expect(unknown.createSafety).toBe("unknown");
    expect(unknown.hasDuplicates).toBe(false);
    expect(asArray(unknown.candidates)).toHaveLength(0);
  });

  test("POST /api/v1/kbs/:kbId/patterns/share and /patterns/pull enforce DLP blocking, entity anonymization, link defanging, and duplicate safety", async () => {
    const sourceKbId = await mkKb(owner, "Pattern Source KB");
    const hubKbId = await mkKb(owner, "Shared Patterns Hub KB");
    const consumerKbId = await mkKb(owner, "Pattern Consumer KB");

    const dirtyPage = "patterns/leaked-credentials.md";
    await seed(
      owner,
      sourceKbId,
      dirtyPage,
      mdDoc(
        "Pattern",
        "Leaked Credentials Pattern",
        "Contains secret token and private email.",
        "## Details\n\nToken ghp_0123456789abcdefghij0123456789abcd owned by alice@internal-corp.io.",
      ),
    );
    const blockedShare = await api.post(kb(sourceKbId, "/patterns/share"), {
      page: dirtyPage,
      targetKbId: hubKbId,
    });
    expect(blockedShare.blocked).toBe(true);
    expect(asArray(blockedShare.findings).length).toBeGreaterThanOrEqual(2);
    expect(blockedShare.commitSha).toBeUndefined();

    const cleanPage = "patterns/zero-downtime-migration.md";
    await seed(
      owner,
      sourceKbId,
      cleanPage,
      `---\ntype: Pattern\ntitle: Zero-Downtime Migration Pattern\ndescription: Reusable database migration blueprint.\nstatus: stable\nverified:\n  - by: human:bob-internal\n    at: "2026-07-01T00:00:00Z"\n---\n\n# Zero-Downtime Migration Pattern\n\n## Playbook\n\nDeployed for AcmeCorp and MegaBankCore.\nSee [Internal Runbook](https://internal.corp.example/runbook), bare http://staging.corp.local/api, and [OKF Spec](https://github.com/okf/spec).\nScript location: /Users/bob/project/scripts/migrate.sh\n`,
    );

    const shared = await api.post(kb(sourceKbId, "/patterns/share"), {
      page: cleanPage,
      targetKbId: hubKbId,
      entityReplacements: { MegaBankCore: "Tier-1 Banking Platform" },
    });
    expect(shared.blocked).toBe(false);
    expect(asArray(shared.findings)).toHaveLength(0);
    expect(Number(shared.replacementsApplied)).toBeGreaterThanOrEqual(5);
    expect(String(shared.commitSha ?? "").length).toBeGreaterThan(6);

    const sanitized = String(shared.sanitizedMarkdown);
    expect(sanitized).toContain("Enterprise Commercial Account");
    expect(sanitized).toContain("Tier-1 Banking Platform");
    expect(sanitized).not.toContain("AcmeCorp");
    expect(sanitized).not.toContain("MegaBankCore");
    expect(sanitized).toContain("hxxps://internal.corp.example/runbook");
    expect(sanitized).toContain("hxxp://staging.corp.local/api");
    expect(sanitized).toContain("https://github.com/okf/spec");
    expect(sanitized).toContain("/workspace/project/scripts/migrate.sh");
    expect(sanitized).not.toContain("/Users/bob/");
    expect(sanitized).toContain("human:cloud-ce");
    expect(sanitized).not.toContain("human:bob-internal");

    expect(await pageMd(api, hubKbId, cleanPage)).toContain(
      "Tier-1 Banking Platform",
    );

    await api.go("POST", kb(sourceKbId, "/patterns/share"), 409, {
      page: cleanPage,
      targetKbId: hubKbId,
      targetPath: "patterns/duplicate-migration-copy.md",
    });

    await seed(
      owner,
      hubKbId,
      "patterns/circuit-breaker.md",
      mdDoc(
        "Pattern",
        "Circuit Breaker Pattern",
        "Resilient upstream fault isolation pattern.",
        "## Thresholds\n\nOpen the breaker after 5 consecutive upstream 5xx responses.",
      ),
    );
    await seed(
      owner,
      hubKbId,
      "patterns/hub-blocked.md",
      mdDoc(
        "Pattern",
        "Hub Blocked Pattern",
        "Accidentally includes an AWS key.",
        "## Leak\n\nKey AKIAIOSFODNN7EXAMPLE must be blocked on pull.",
      ),
    );

    const pull1 = await api.post(kb(consumerKbId, "/patterns/pull"), {
      sourceKbId: hubKbId,
      prefix: "patterns/",
    });
    expect(pull1.dryRun).toBe(false);
    expect(asArray(pull1.pulled).map(String).sort()).toEqual([
      "patterns/circuit-breaker.md",
      "patterns/zero-downtime-migration.md",
    ]);
    expect(asArray(pull1.skippedDuplicates)).toHaveLength(0);
    expect(recs(pull1.blocked).map((b) => b.page)).toEqual([
      "patterns/hub-blocked.md",
    ]);
    expect(String(pull1.commitSha ?? "").length).toBeGreaterThan(6);

    const pull2 = await api.post(kb(consumerKbId, "/patterns/pull"), {
      sourceKbId: hubKbId,
      prefix: "patterns/",
    });
    expect(asArray(pull2.pulled)).toHaveLength(0);
    expect(
      recs(pull2.skippedDuplicates)
        .map((s) => s.page)
        .sort(),
    ).toEqual([
      "patterns/circuit-breaker.md",
      "patterns/zero-downtime-migration.md",
    ]);
    expect(recs(pull2.blocked).map((b) => b.page)).toEqual([
      "patterns/hub-blocked.md",
    ]);
  });

  test("MCP tools kb_verify_page, kb_migrate_v03, kb_share_pattern, kb_pull_patterns, and kb_search in graph mode", async () => {
    const srcKbId = await mkKb(owner, "MCP v0.3 Source KB");
    const dstKbId = await mkKb(owner, "MCP v0.3 Target KB");
    const pullKbId = await mkKb(owner, "MCP v0.3 Consumer KB");

    await seed(
      owner,
      srcKbId,
      "patterns/retry-backoff.md",
      `---\ntype: Pattern\ntitle: Exponential Retry Backoff\ndescription: Jittered exponential backoff pattern.\nstatus: stable\naliases:\n  - 指数退避重试\n---\n\n# Exponential Retry Backoff\n\n## Strategy\n\nUsed at AcmeCorp with [[target-guide|Target Guide]] and jittered backoff.\n`,
    );
    await seed(
      owner,
      srcKbId,
      "patterns/target-guide.md",
      mdDoc(
        "Pattern",
        "Target Guide",
        "Companion resilience guide.",
        "## Details\n\nCompanion resilience checklist.",
      ),
    );
    await seed(
      owner,
      srcKbId,
      "patterns/legacy-retry.md",
      `---\ntype: Pattern\ntitle: Legacy Linear Retry\ndescription: Deprecated linear retry pattern.\nstatus: deprecated\nsuperseded_by: patterns/retry-backoff.md\n---\n\n# Legacy Linear Retry\n\n## Old Loop\n\nUses uniqueMcpLegacyRetry882 fixed intervals.\n`,
    );

    const verified = await api.mcpTool("kb_verify_page", {
      kbId: srcKbId,
      page: "patterns/retry-backoff.md",
      humanId: "mcp-reviewer",
      note: "Verified via MCP tool",
    });
    expect(verified.verifiedBy).toBe("human:mcp-reviewer");
    expect(verified.trustTier).toBe("human-reviewed");

    const migrated = await api.mcpTool("kb_migrate_v03", {
      kbId: srcKbId,
      dryRun: false,
      portableLinks: true,
    });
    expect(migrated.dryRun).toBe(false);
    expect(Number(migrated.portableLinksConverted)).toBeGreaterThanOrEqual(1);
    expect(await pageMd(api, srcKbId, "patterns/retry-backoff.md")).toContain(
      "[Target Guide](target-guide.md)",
    );

    const searchRes = await api.mcpTool("kb_search", {
      kbId: srcKbId,
      query: "uniqueMcpLegacyRetry882",
      mode: "graph",
      expandHops: 1,
    });
    expect(searchRes.expandHops).toBe(1);
    const searchHits = recs(searchRes.results);
    const promoted = searchHits.find(
      (h) => h.page === "patterns/retry-backoff.md",
    );
    expect(promoted).toBeDefined();
    expect(promoted?.trustTier).toBe("human-reviewed");
    expect(Number(promoted?.graphBoost)).toBeGreaterThan(0);
    expect(
      recs(searchRes.epistemicAlerts).some((a) => a.type === "supersedes"),
    ).toBe(true);

    const shared = await api.mcpTool("kb_share_pattern", {
      kbId: srcKbId,
      page: "patterns/retry-backoff.md",
      targetKbId: dstKbId,
    });
    expect(shared.blocked).toBe(false);
    expect(String(shared.sanitizedMarkdown)).toContain(
      "Enterprise Commercial Account",
    );
    expect(String(shared.sanitizedMarkdown)).not.toContain("AcmeCorp");

    const pulled = await api.mcpTool("kb_pull_patterns", {
      kbId: pullKbId,
      sourceKbId: dstKbId,
      prefix: "patterns/",
    });
    expect(asArray(pulled.pulled)).toEqual(["patterns/retry-backoff.md"]);
    expect(asArray(pulled.skippedDuplicates)).toHaveLength(0);
    expect(asArray(pulled.blocked)).toHaveLength(0);
  });
});
