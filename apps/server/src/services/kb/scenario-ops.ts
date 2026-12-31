import { execFile } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import {
  synthesizeScenarioWithAgent,
  type ScenarioInvestigatorPorts,
  type SourceDescriptor,
} from "@okf-kb/agent-runtime";
import * as okf from "@okf-kb/okf-core";
import * as S from "@okf-kb/shared";
import { workspaceSystemPrincipal } from "../auth.js";
import {
  AppError,
  badRequest,
  conflict,
  type ErrorCode,
  forbidden,
} from "../errors.js";
import type { KbService } from "../kb-service.js";
import type { AuthActor } from "./types.js";
import * as u from "./text-utils.js";

const execFileAsync = promisify(execFile);
const EXT_GIT_URI_RE = /^([a-z][a-z0-9+.-]*:\/\/[^@]+)@([^/]+)\/(.+)$/iu;
const CONFIG_EXT_RE = /\.(?:json|ya?ml|toml|env|ini|conf|cfg)$/iu;
const ENV_NAME_RE = /(?:^|\/)\.env(?:\.[A-Za-z0-9_-]+)?$/iu;
const CONFIG_NAME_RE =
  /(?:^|\/)(?:config|flags?|gray|grey|canary|feature|toggle|settings?|env)/iu;
const GIT_SHA_RE = /^[0-9a-f]{7,64}$/iu;

export type LoadedRepoFile = okf.ScenarioRepoFile & {
  repoRoot?: string;
  mtimeMs?: number;
  resourceUri: string;
  contentHash: string;
  isConfig: boolean;
};

export type LoadedRepoMeta = {
  sourceId: string;
  repository: string;
  repoRoot?: string;
  commitSha?: string;
  branch?: string;
  contentHash?: string;
};

export function formatRepoFileResource(
  file: Pick<okf.ScenarioRepoFile, "repository" | "path" | "commitSha">,
) {
  const repo = file.repository.trim().replace(/\/+$/u, "");
  const rel = file.path.replace(/^\/+/u, "");
  if (!repo) return `repo://${rel}`;
  return file.commitSha ? `${repo}@${file.commitSha}/${rel}` : `${repo}/${rel}`;
}

export function isConfigPath(filePath: string, mimeType?: string) {
  const lower = filePath.toLowerCase();
  const mime = (mimeType ?? "").toLowerCase();
  return (
    CONFIG_EXT_RE.test(lower) ||
    ENV_NAME_RE.test(lower) ||
    CONFIG_NAME_RE.test(lower) ||
    mime.includes("json") ||
    mime.includes("yaml") ||
    mime.includes("toml")
  );
}

async function gitQuery(cwd: string, args: readonly string[]) {
  return execFileAsync("git", [...args], {
    cwd,
    maxBuffer: 16 * 1024 * 1024,
    timeout: 15_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  }).then(
    ({ stdout }) => stdout.trim() || undefined,
    () => undefined,
  );
}

async function readNonBinaryText(absPath: string) {
  const file = Bun.file(absPath);
  const head = new Uint8Array(
    await file
      .slice(0, 1024)
      .arrayBuffer()
      .catch(() => new ArrayBuffer(0)),
  );
  if (head.includes(0)) return null;
  return file.text().catch(() => null);
}

export async function loadKbRepoFiles(
  s: KbService,
  kbId: string,
  sources: readonly S.DataSource[],
  opts: { includeConfigSources?: boolean } = {},
): Promise<{ repoFiles: LoadedRepoFile[]; repos: LoadedRepoMeta[] }> {
  const repoFiles: LoadedRepoFile[] = [];
  const repos: LoadedRepoMeta[] = [];
  const maxFiles = s.config.maxGitFiles;

  for (const src of sources) {
    if (src.status !== "ready") continue;
    if (src.type === "git") {
      const storedDoc = await s.storageManager.readSourceDocument(kbId, src.id);
      const rawRoot =
        typeof src.metadata.repoRoot === "string"
          ? src.metadata.repoRoot
          : storedDoc?.repoRoot;
      const root = rawRoot ? await realpath(rawRoot).catch(() => null) : null;
      if (root) {
        const [liveSha, liveBranch] = await Promise.all([
          gitQuery(root, ["rev-parse", "HEAD"]),
          gitQuery(root, ["rev-parse", "--abbrev-ref", "HEAD"]),
        ]);
        const metaSha =
          typeof src.metadata.commitSha === "string"
            ? src.metadata.commitSha
            : typeof src.metadata.sourceVersion === "string"
              ? src.metadata.sourceVersion
              : undefined;
        const commitSha = liveSha || metaSha || src.contentHash || undefined;
        const metaBranch =
          typeof src.metadata.branch === "string"
            ? src.metadata.branch
            : typeof src.config.branch === "string"
              ? src.config.branch
              : undefined;
        const branch =
          liveBranch && liveBranch !== "HEAD" ? liveBranch : metaBranch;
        const rawRepo =
          src.uri ??
          (typeof src.config.repoUrl === "string"
            ? src.config.repoUrl
            : typeof src.config.repoPath === "string"
              ? src.config.repoPath
              : src.name);
        const repository = rawRepo.trim().replace(/\/+$/u, "");
        repos.push(
          u.clean({
            sourceId: src.id,
            repository,
            repoRoot: root,
            commitSha,
            branch,
            contentHash: src.contentHash,
          }),
        );
        const walked = await u.walkRepoFilesSafe(root, maxFiles);
        const relPaths = walked.length
          ? walked.map((e) => e.path)
          : Array.isArray(src.metadata.files)
            ? src.metadata.files.flatMap((f) => {
                const cleanPath =
                  typeof f === "string" ? u.sanitizeRepoRelativePath(f) : null;
                return cleanPath ? [cleanPath] : [];
              })
            : [];
        for (const rel of relPaths) {
          const abs = path.resolve(root, rel);
          if (abs !== root && !abs.startsWith(`${root}${path.sep}`)) continue;
          const real = await realpath(abs).catch(() => null);
          if (!real || !real.startsWith(`${root}${path.sep}`)) continue;
          const info = await stat(real).catch(() => null);
          if (!info?.isFile() || info.size <= 0 || info.size > 512 * 1024)
            continue;
          const text = await readNonBinaryText(real);
          if (text === null) continue;
          const base = u.clean({
            sourceId: src.id,
            repository,
            path: rel,
            text,
            commitSha,
            branch,
          });
          repoFiles.push({
            ...base,
            repoRoot: root,
            mtimeMs: info.mtimeMs,
            resourceUri: formatRepoFileResource(base),
            contentHash: u.sha256Hex(text),
            isConfig: isConfigPath(rel),
          });
        }
        continue;
      }

      const extUri =
        typeof src.metadata.externalUri === "string"
          ? src.metadata.externalUri
          : (src.uri ?? "");
      const parsed = EXT_GIT_URI_RE.exec(extUri);
      const repository = (parsed?.[1] ?? src.uri ?? src.name)
        .trim()
        .replace(/\/+$/u, "");
      const branch =
        parsed?.[2] ??
        (typeof src.metadata.branch === "string"
          ? src.metadata.branch
          : undefined);
      const rel = parsed?.[3] ?? src.name;
      const commitSha =
        (typeof src.metadata.sourceVersion === "string"
          ? src.metadata.sourceVersion
          : typeof src.metadata.commitSha === "string"
            ? src.metadata.commitSha
            : undefined) ?? src.contentHash;
      if (
        !repos.some((r) => r.repository === repository && r.branch === branch)
      ) {
        repos.push(
          u.clean({
            sourceId: src.id,
            repository,
            commitSha,
            branch,
            contentHash: src.contentHash,
          }),
        );
      }
      const text = storedDoc?.markdown ?? "";
      if (text) {
        const base = u.clean({
          sourceId: src.id,
          repository,
          path: rel,
          text,
          commitSha,
          branch,
        });
        repoFiles.push({
          ...base,
          resourceUri: extUri ? okf.sourceKey(extUri) : `doc://${src.id}`,
          contentHash: src.contentHash ?? u.sha256Hex(text),
          isConfig: isConfigPath(
            rel,
            typeof src.metadata.mimeType === "string"
              ? src.metadata.mimeType
              : undefined,
          ),
        });
      }
      continue;
    }

    if (!opts.includeConfigSources) continue;
    const filename =
      (typeof src.config.filename === "string" && src.config.filename) ||
      (typeof src.metadata.filename === "string" && src.metadata.filename) ||
      src.name;
    const mimeType =
      typeof src.metadata.mimeType === "string"
        ? src.metadata.mimeType
        : undefined;
    const storedDoc = await s.storageManager.readSourceDocument(kbId, src.id);
    if (!storedDoc) continue;
    const rawText = storedDoc.rawObjectKey
      ? await s.storageManager.objectStore
          .getText(storedDoc.rawObjectKey)
          .catch(() => null)
      : null;
    const text = rawText && rawText.trim() ? rawText : storedDoc.markdown;
    if (!text) continue;
    const configFlag =
      isConfigPath(filename, mimeType) ||
      isConfigPath(src.name, mimeType) ||
      text.trimStart().startsWith("{");
    if (!configFlag) continue;
    const canonical =
      typeof src.metadata.externalUri === "string"
        ? okf.sourceKey(src.metadata.externalUri)
        : `doc://${src.id}`;
    repoFiles.push({
      sourceId: src.id,
      repository: "",
      path: filename,
      text,
      commitSha: src.contentHash,
      resourceUri: canonical,
      contentHash: src.contentHash ?? u.sha256Hex(text),
      isConfig: true,
    });
  }

  return { repoFiles, repos };
}

function collectReferencedKbIds(
  baseKbId: string,
  pages: Iterable<S.OkfPageSummary>,
) {
  const ids = new Set<string>();
  for (const page of pages) {
    const def = page.scenario;
    if (!def) continue;
    for (const st of def.steps)
      if (st.refKbId && st.refKbId !== baseKbId) ids.add(st.refKbId);
    for (const ch of def.chains ?? [])
      for (const st of ch.steps)
        if (st.refKbId && st.refKbId !== baseKbId) ids.add(st.refKbId);
    for (const dep of def.sharedDependencies ?? [])
      if (dep.kbId && dep.kbId !== baseKbId) ids.add(dep.kbId);
  }
  return ids;
}

export async function loadWorkspaceKbPages(
  s: KbService,
  auth: AuthActor | null,
  kb: S.KnowledgeBase,
  initialKbIds: readonly string[] = [],
  opts: {
    basePages?: readonly S.OkfPageSummary[];
    loadAllWorkspaceKbs?: boolean;
  } = {},
) {
  const basePages = opts.basePages ?? (await s.listPagesForKb(kb));
  const pagesByKb = new Map<string, Map<string, S.OkfPageSummary>>([
    [kb.id, new Map(basePages.map((p) => [p.path, p]))],
  ]);
  const kbsById = new Map<string, S.KnowledgeBase>([[kb.id, kb]]);
  const directIds = new Set(
    initialKbIds.map((id) => id.trim()).filter((id) => id && id !== kb.id),
  );

  for (const targetKbId of directIds) {
    if (auth) {
      const { kb: targetKb } = await s.requireKbPermission(
        auth,
        targetKbId,
        "kb:read",
      );
      if (targetKb.workspaceId !== kb.workspaceId)
        throw forbidden(
          `Knowledge base "${targetKbId}" belongs to another workspace.`,
        );
      kbsById.set(targetKb.id, targetKb);
      const targetPages = await s.listPagesForKb(targetKb);
      pagesByKb.set(targetKb.id, new Map(targetPages.map((p) => [p.path, p])));
    } else {
      const targetKb = await s.db.getKnowledgeBase(targetKbId);
      if (!targetKb || targetKb.workspaceId !== kb.workspaceId) continue;
      kbsById.set(targetKb.id, targetKb);
      const targetPages = await s.listPagesForKb(targetKb);
      pagesByKb.set(targetKb.id, new Map(targetPages.map((p) => [p.path, p])));
    }
  }

  const queue: string[] = [];
  if (opts.loadAllWorkspaceKbs) {
    const wsKbs = auth
      ? await s.listKnowledgeBases(auth, kb.workspaceId)
      : await s.db.listKnowledgeBases(kb.workspaceId);
    for (const wsKb of wsKbs) {
      if (pagesByKb.has(wsKb.id)) continue;
      kbsById.set(wsKb.id, wsKb);
      const wsPages = await s.listPagesForKb(wsKb);
      pagesByKb.set(wsKb.id, new Map(wsPages.map((p) => [p.path, p])));
    }
  } else {
    for (const map of pagesByKb.values()) {
      for (const nextId of collectReferencedKbIds(kb.id, map.values())) {
        if (!pagesByKb.has(nextId)) queue.push(nextId);
      }
    }
    const seen = new Set<string>(pagesByKb.keys());
    while (queue.length) {
      const nextId = queue.shift()!;
      if (seen.has(nextId)) continue;
      seen.add(nextId);
      const nextKb = await s.db.getKnowledgeBase(nextId);
      if (!nextKb || nextKb.workspaceId !== kb.workspaceId) continue;
      kbsById.set(nextKb.id, nextKb);
      const nextPages = await s.listPagesForKb(nextKb);
      const nextMap = new Map(nextPages.map((p) => [p.path, p]));
      pagesByKb.set(nextKb.id, nextMap);
      for (const nestedId of collectReferencedKbIds(kb.id, nextPages)) {
        if (!seen.has(nestedId)) queue.push(nestedId);
      }
    }
  }

  const lookup: okf.CrossKbPageLookup = (targetKbId, targetPath) =>
    pagesByKb.get(targetKbId)?.get(targetPath);

  return { pagesByKb, kbsById, lookup };
}

export async function escalateBlockingGaps(
  s: KbService,
  auth: AuthActor,
  kbId: string,
  candidates: readonly {
    kind: string;
    question: string;
    evidenceRef?: string;
  }[],
) {
  if (!candidates.length)
    return {
      createdIds: [] as string[],
      byQuestion: new Map<string, string>(),
    };
  const existing = (
    await s.db.listKnowledgeRequests(kbId, {
      status: "open",
      limit: 200,
      offset: 0,
    })
  ).items;
  const openMap = new Map<string, string>();
  for (const req of existing)
    openMap.set(req.question.trim().toLowerCase(), req.id);
  const createdIds: string[] = [];
  const byQuestion = new Map<string, string>();

  for (const cand of candidates) {
    const rawQ = cand.question.trim();
    if (!rawQ) continue;
    const formatted =
      `[${cand.kind}] ${rawQ}${cand.evidenceRef ? ` (${cand.evidenceRef})` : ""}`.slice(
        0,
        2000,
      );
    const normFull = formatted.trim().toLowerCase();
    const normRaw = rawQ.toLowerCase();
    const matchedId =
      openMap.get(normFull) ??
      openMap.get(normRaw) ??
      existing.find((r) => r.question.toLowerCase().includes(normRaw))?.id;
    if (matchedId) {
      byQuestion.set(normRaw, matchedId);
      byQuestion.set(normFull, matchedId);
      continue;
    }
    const { request } = await s.submitKnowledgeRequest(auth, kbId, formatted);
    openMap.set(normFull, request.id);
    openMap.set(normRaw, request.id);
    createdIds.push(request.id);
    byQuestion.set(normRaw, request.id);
    byQuestion.set(normFull, request.id);
  }
  return { createdIds, byQuestion };
}

export function scenarioStepVersions(
  kbId: string,
  pagesByKb: ReadonlyMap<string, ReadonlyMap<string, S.OkfPageSummary>>,
  snapshots: ReadonlyMap<string, okf.SourceSnapshot>,
  domain: string,
  steps: readonly S.ScenarioStepInput[],
  opts: {
    chains?: readonly S.ScenarioChain[];
    sharedDependencies?: readonly S.ScenarioSharedRef[];
    expected?: S.SaveScenario["expectedDependencies"];
  } = {},
) {
  const refs = new Map<string, string>();
  const add = (key: string, version?: string) => {
    if (opts.expected?.[key] && opts.expected[key] !== version)
      throw conflict("编纂后关联文档或资料已有变化，请重新检查");
    if (version) refs.set(key, version);
  };
  const sameKbPages =
    pagesByKb.get(kbId) ?? new Map<string, S.OkfPageSummary>();
  const domainPage = sameKbPages.get(domain);
  if (domainPage) add(domain, domainPage.versionHash);

  const allSteps = [
    ...steps,
    ...(opts.chains ?? []).flatMap((chain) => chain.steps),
  ];
  for (const step of allSteps) {
    const targetKbId = step.refKbId ?? kbId;
    const page = pagesByKb.get(targetKbId)?.get(step.page);
    if (!page) continue;
    const key = targetKbId === kbId ? step.page : `${targetKbId}:${step.page}`;
    add(key, page.versionHash);
    if (targetKbId === kbId && step.page !== domain) {
      for (const { resource } of page.sources) {
        const srcKey = okf.sourceKey(
          okf.canonicalEvidence(resource, snapshots),
        );
        add(srcKey, snapshots.get(srcKey)?.version);
      }
    }
  }
  for (const dep of opts.sharedDependencies ?? []) {
    const targetKbId = dep.kbId ?? kbId;
    const page = pagesByKb.get(targetKbId)?.get(dep.page);
    if (!page) continue;
    const key = targetKbId === kbId ? dep.page : `${targetKbId}:${dep.page}`;
    add(key, page.versionHash);
  }
  return Object.fromEntries([...refs].sort(([a], [b]) => a.localeCompare(b)));
}

export async function validateCandidate(
  s: KbService,
  kb: S.KnowledgeBase,
  markdown: string,
) {
  const def = okf.readScenario(okf.parseFrontmatterFields(markdown) ?? {});
  if (!def?.candidate) return;
  const crossKbIds = [
    ...def.steps.flatMap((st) => (st.refKbId ? [st.refKbId] : [])),
    ...(def.chains ?? []).flatMap((ch) =>
      ch.steps.flatMap((st) => (st.refKbId ? [st.refKbId] : [])),
    ),
    ...(def.sharedDependencies ?? []).flatMap((d) => (d.kbId ? [d.kbId] : [])),
  ];
  const [{ pagesByKb }, snapshots] = await Promise.all([
    loadWorkspaceKbPages(s, null, kb, crossKbIds),
    s.sourceSnapshots(kb),
  ]);
  const current = scenarioStepVersions(
    kb.id,
    pagesByKb,
    snapshots,
    def.domain,
    def.steps,
    { chains: def.chains, sharedDependencies: def.sharedDependencies },
  );
  if (def.candidate !== okf.sha256(JSON.stringify(current)))
    throw new AppError(
      409,
      "dependency_drift" as unknown as ErrorCode,
      "场景提案中的关联文档或来源已有变化，请重新编纂后复核",
      { code: "dependency_drift", reason: "dependency_drift" },
    );
}

async function researchInputs(
  s: KbService,
  kb: S.KnowledgeBase,
  pages: readonly S.OkfPageSummary[],
) {
  const [graph, snapshots, sources] = await Promise.all([
    s.getGraphForKb(kb),
    s.sourceSnapshots(kb),
    s.db.listDataSources(kb.id),
  ]);
  const byPath = new Map(pages.map((p) => [p.path, p]));
  const materials = new Map<
    string,
    { resource: string; text: string; snapshot?: okf.SourceSnapshot }
  >();
  const read = new Map<string, string>();
  const raw = new Map(
    graph.nodes
      .filter((n) => okf.isRawPath(n.id + ".md"))
      .map((n) => [n.id + ".md", n.body]),
  );

  for (const p of pages) {
    if (p.scenario !== undefined || okf.isBusinessDomain(p)) continue;
    for (const { resource } of p.sources) {
      const key = okf.sourceKey(resource);
      if (materials.has(key)) continue;
      const snapshot = snapshots.get(key);
      const id = snapshot?.sourceId;
      let text = raw.get(key) ?? "";
      if (id && snapshot?.version) {
        if (!read.has(id)) {
          const doc = await s.storageManager.readSourceDocument(kb.id, id);
          if (doc && doc.contentHash !== snapshot.version)
            throw conflict("来源正在更新，请稍后重新编纂");
          read.set(id, doc?.markdown ?? "");
        }
        text = read.get(id)!;
        if (key.startsWith("repo://")) {
          const part = text.split("Source: `" + key + "`")[1];
          text = part?.split("\n## ")[0] ?? "";
        }
      }
      if (text)
        materials.set(key, {
          resource: snapshot?.canonical ?? key,
          text,
          snapshot,
        });
    }
  }
  const { repoFiles, repos } = await loadKbRepoFiles(s, kb.id, sources, {
    includeConfigSources: true,
  });
  return {
    byPath,
    graph,
    snapshots,
    sources,
    materials,
    pages,
    repoFiles,
    repos,
  };
}

function buildInvestigatorPorts(
  s: KbService,
  kb: S.KnowledgeBase,
  sources: readonly S.DataSource[],
  repoFiles: readonly LoadedRepoFile[],
  kbsById: ReadonlyMap<string, S.KnowledgeBase>,
  pagesByKb: ReadonlyMap<string, ReadonlyMap<string, S.OkfPageSummary>>,
): ScenarioInvestigatorPorts {
  const readySources = sources.filter((src) => src.status === "ready");
  return {
    listSources: async (): Promise<SourceDescriptor[]> =>
      readySources.map((src) =>
        u.clean({
          id: src.id,
          title: src.name,
          kind: src.type,
          uri: src.uri,
          mimeType:
            typeof src.metadata.mimeType === "string"
              ? src.metadata.mimeType
              : undefined,
        }),
      ),
    readSource: async (sourceId, range) => {
      const doc = await s.storageManager.readSourceDocument(kb.id, sourceId);
      if (!doc) throw new Error(`Source not found: ${sourceId}`);
      return u.sliceSourceText(doc.markdown, range);
    },
    listRepoFiles: async (input = {}) => {
      const dir = input.dir?.trim()
        ? u.assertSafeRepoDir(input.dir)
        : undefined;
      const matcher = input.pattern?.trim()
        ? u.buildRepoPatternMatcher(input.pattern.trim())
        : undefined;
      const limit = Math.min(500, Math.max(1, Math.floor(input.limit ?? 200)));
      const matched = repoFiles
        .filter(
          (f) =>
            (!input.sourceId || f.sourceId === input.sourceId) &&
            (!dir || f.path === dir || f.path.startsWith(`${dir}/`)) &&
            (!matcher || matcher(f.path)),
        )
        .map((f) => ({
          sourceId: f.sourceId,
          path: f.path,
          bytes: Buffer.byteLength(f.text, "utf8"),
        }));
      return {
        files: matched.slice(0, limit),
        total: matched.length,
        truncated: matched.length > limit,
      };
    },
    readRepoFile: async (input) => {
      const cleanPath = u.assertSafeRepoRelativePath(input.path);
      const hit = repoFiles.find(
        (f) =>
          (!input.sourceId || f.sourceId === input.sourceId) &&
          f.path === cleanPath,
      );
      if (!hit) throw new Error(`Repository file not found: ${cleanPath}`);
      const lines = hit.text ? hit.text.split(/\r?\n/u) : [];
      const totalLines = lines.length;
      if (!totalLines)
        return {
          sourceId: hit.sourceId,
          path: cleanPath,
          content: "",
          totalLines: 0,
          startLine: 1,
          endLine: 0,
        };
      const startLine = Math.max(1, Math.floor(input.startLine ?? 1));
      const endLine = Math.min(
        totalLines,
        startLine + 399,
        Math.max(
          startLine,
          input.endLine !== undefined
            ? Math.floor(input.endLine)
            : startLine + 199,
        ),
      );
      return {
        sourceId: hit.sourceId,
        path: cleanPath,
        content: lines.slice(startLine - 1, endLine).join("\n"),
        totalLines,
        startLine,
        endLine,
      };
    },
    listPages: async (targetKbId) => {
      const map = pagesByKb.get(targetKbId ?? kb.id);
      return map ? [...map.keys()] : [];
    },
    readPage: async (p, targetKbId) => {
      const targetKb = kbsById.get(targetKbId ?? kb.id);
      if (!targetKb) return null;
      const rel = u.normalizePagePath(p);
      return s._getPageRecord(targetKb, rel).then(
        (rec) => rec.page.markdown,
        () => null,
      );
    },
  };
}

function dedupRepoBaselines(baselines: readonly S.ScenarioRepoBaseline[]) {
  const seen = new Set<string>();
  const out: S.ScenarioRepoBaseline[] = [];
  for (const b of baselines) {
    const k = `${b.repository}|${b.branch ?? ""}|${b.commitSha}|${b.configUnit ?? ""}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(b);
  }
  return out;
}

export async function compileScenario(
  s: KbService,
  auth: AuthActor,
  kbId: string,
  input: S.ScenarioCompile,
  loaded?: Awaited<ReturnType<typeof researchInputs>>,
): Promise<S.ScenarioCompilation> {
  const { kb } = await s.requireKbPermission(auth, kbId, "kb:read");
  const {
    byPath,
    graph,
    snapshots,
    sources,
    materials,
    pages,
    repoFiles,
    repos,
  } = loaded ?? (await researchInputs(s, kb, await s.listPagesForKb(kb)));
  const current = input.scenario ? byPath.get(input.scenario) : undefined;
  if (input.scenario && !current?.scenario)
    throw badRequest("找不到当前知识库中的业务场景");
  const old = current?.scenario;
  const query =
    input.query ?? old?.research?.query ?? current?.title ?? input.title;
  if (!query) throw badRequest("请填写业务任务或选择已有场景");
  const warnings: string[] = [];
  const aliases = input.aliases ?? current?.aliases ?? [];
  const research = S.ScenarioResearchSchema.parse({
    query,
    symbols: input.symbols ?? old?.research?.symbols,
    environment: input.environment ?? old?.research?.environment,
    autoUpdate: input.autoUpdate ?? old?.research?.autoUpdate,
  });

  const requestedCrossKbIds = [
    ...(input.includeCrossKbIds ?? []),
    ...(old?.steps.flatMap((st) => (st.refKbId ? [st.refKbId] : [])) ?? []),
    ...(old?.chains?.flatMap((ch) =>
      ch.steps.flatMap((st) => (st.refKbId ? [st.refKbId] : [])),
    ) ?? []),
    ...(old?.sharedDependencies?.flatMap((d) => (d.kbId ? [d.kbId] : [])) ??
      []),
  ];
  const { pagesByKb, kbsById, lookup } = await loadWorkspaceKbPages(
    s,
    auth,
    kb,
    requestedCrossKbIds,
    { basePages: pages },
  );

  const crossRepoFiles: LoadedRepoFile[] = [...repoFiles];
  const crossSharedHints: S.ScenarioSharedRef[] = [];
  const queryTokens = okf.tokenizeOkfBm25(
    [query, ...aliases, ...research.symbols].join(" "),
  );
  const queryNorm = query.normalize("NFKC").toLowerCase();
  for (const crossKbId of new Set(input.includeCrossKbIds ?? [])) {
    if (crossKbId === kb.id) continue;
    const crossKb = kbsById.get(crossKbId);
    const crossPages = pagesByKb.get(crossKbId);
    if (!crossKb || !crossPages) continue;
    const crossSources = await s.db.listDataSources(crossKbId);
    const { repoFiles: extraFiles } = await loadKbRepoFiles(
      s,
      crossKbId,
      crossSources,
    );
    crossRepoFiles.push(...extraFiles);
    for (const cp of crossPages.values()) {
      if (okf.isBusinessDomain(cp)) continue;
      const isShared = okf.isSharedCapability(cp);
      const isScene = cp.scenario !== undefined;
      if (!isShared && !isScene) continue;
      const haystack = [
        cp.title,
        cp.description ?? "",
        ...cp.tags,
        ...(cp.aliases ?? []),
      ]
        .join(" ")
        .normalize("NFKC")
        .toLowerCase();
      const matched =
        isShared ||
        haystack.includes(queryNorm) ||
        queryTokens.some((tok) => tok.length >= 2 && haystack.includes(tok));
      if (!matched) continue;
      crossSharedHints.push(
        u.clean({
          id: `shared-${okf.sha256(`${crossKbId}:${cp.path}`).slice(0, 10)}`,
          kind: isScene
            ? ("scenario" as const)
            : ("shared_capability" as const),
          kbId: crossKbId,
          page: cp.path,
          version: cp.versionHash,
          role: cp.title.slice(0, 300),
        }),
      );
    }
  }

  const result = okf.investigateScenario(
    query,
    {
      ...input,
      aliases,
      symbols: research.symbols,
      pages: input.pages ?? old?.steps.map((step) => step.page),
    },
    pages,
    graph,
    materials,
    crossRepoFiles,
  );

  const selectedSourceSet = new Set(input.sourceIds ?? []);
  const fallbackRepoBaselines: S.ScenarioRepoBaseline[] = repos
    .filter(
      (r) =>
        Boolean(r.repository && r.commitSha) &&
        (!selectedSourceSet.size || selectedSourceSet.has(r.sourceId)),
    )
    .map((r) =>
      u.clean({
        repository: r.repository.slice(0, 1000),
        sourceId: r.sourceId,
        branch: r.branch?.slice(0, 200),
        commitSha: r.commitSha!,
        environment: research.environment?.slice(0, 120),
      }),
    );

  const mergedRepoBaselines = dedupRepoBaselines([
    ...(input.repoBaselines ?? []),
    ...result.repoBaselines,
    ...(result.repoBaselines.length ? [] : fallbackRepoBaselines),
    ...(old?.repoBaselines ?? []).map((prev) => {
      const live = repos.find(
        (r) =>
          (prev.sourceId && r.sourceId === prev.sourceId) ||
          r.repository === prev.repository,
      );
      return live?.commitSha
        ? {
            ...prev,
            commitSha: live.commitSha,
            branch: live.branch ?? prev.branch,
          }
        : prev;
    }),
  ]).slice(0, 16);

  const domain = byPath.get(input.domain ?? old?.domain ?? "");
  if (!domain || !okf.isBusinessDomain(domain))
    warnings.push("选择业务域后可生成场景草稿");
  const owner = input.owner ?? old?.owner ?? domain?.domainOwner;
  if (!owner) warnings.push("请指定核验负责人");
  if (result.uncompiled.length)
    warnings.push("所选资料还没有关联的 OKF 页，请先完成资料编译");
  if (result.relations.length)
    warnings.push(
      "文档链接与同名标识只提供关联线索，请核对调用方向、配置和实际生效环境",
    );

  const existingBody = current
    ? S.scenarioBody(
        okf.splitFrontmatter(
          (await s._getPageRecord(kb, current.path)).page.markdown,
        ).body,
      )
    : undefined;

  const useSdk = input.mode !== "fallback" && Boolean(s.config.anthropicApiKey);
  const ports = useSdk
    ? buildInvestigatorPorts(s, kb, sources, crossRepoFiles, kbsById, pagesByKb)
    : undefined;

  const synth = await synthesizeScenarioWithAgent(
    u.clean({
      query,
      title: input.title ?? current?.title,
      domainPath: domain?.path,
      domainTitle: domain?.title,
      owner,
      environment: research.environment,
      language: kb.language,
      aliases,
      symbols: research.symbols,
      mode: input.mode ?? "auto",
      anthropicApiKey: s.config.anthropicApiKey,
      ports,
      existingScenario: old
        ? {
            title: current?.title,
            body: existingBody,
            steps: old.steps,
            chains: old.chains,
            controls: old.controls,
            claimBindings: old.claimBindings,
            sharedDependencies: old.sharedDependencies,
            questions: old.questions,
          }
        : undefined,
      discovery: {
        candidates: result.candidates,
        relations: result.relations,
        unresolved: result.unresolved,
        uncompiled: result.uncompiled,
        callChains: result.callChains,
        reverseCallers: result.reverseCallers,
        mqConsumers: result.mqConsumers,
        registrations: result.registrations,
        compensations: result.compensations,
        detectedControls: result.detectedControls,
        sharedDependencies: crossSharedHints,
        repoBaselines: mergedRepoBaselines,
        escalationCandidates: result.escalationCandidates,
      },
    }),
  );

  if (synth.inputTokens || synth.outputTokens) {
    await s.recordUsageBestEffort(
      kb.workspaceId,
      kb.id,
      "compile",
      synth.inputTokens ?? 0,
      synth.outputTokens ?? 0,
      synth.synthesisMode,
      { scenarioQuery: query.slice(0, 120) },
    );
  }

  const escalatedRequestIds = input.escalateGaps
    ? (
        await escalateBlockingGaps(
          s,
          auth,
          kb.id,
          synth.escalationCandidates.filter((e) => e.blocking),
        )
      ).createdIds
    : [];

  const repoBaselines = dedupRepoBaselines([
    ...mergedRepoBaselines,
    ...synth.repoBaselines,
  ]).slice(0, 16);

  const plan: S.ScenarioCompilation = {
    kbId,
    query,
    candidates: result.candidates,
    relations: result.relations,
    unresolved: result.unresolved,
    uncompiled: result.uncompiled,
    warnings,
    synthesisMode: synth.synthesisMode,
    repoBaselines,
    callChains: result.callChains,
    reverseCallers: result.reverseCallers,
    mqConsumers: result.mqConsumers,
    registrations: result.registrations,
    compensations: result.compensations,
    detectedControls: synth.controls,
    escalationCandidates: synth.escalationCandidates,
    escalatedRequestIds,
  };

  if (
    !domain ||
    !okf.isBusinessDomain(domain) ||
    !owner ||
    !result.candidates.length ||
    result.uncompiled.length
  )
    return plan;

  const originPath =
    current?.path ??
    `wiki/synthesis/${path.posix.basename(domain.path, ".md")}/${okf.slugifyHeadingText(input.title ?? synth.title ?? query).replace(/\s+/gu, "-") || "scenario"}.md`;

  const isValidRef = (targetKbId: string, targetPath: string) => {
    const ref = lookup(targetKbId, targetPath);
    if (!ref || okf.isBusinessDomain(ref)) return false;
    return !okf.hasScenarioCycle(
      kb.id,
      originPath,
      [{ kbId: targetKbId, page: ref.path }],
      lookup,
    );
  };

  const validSynthSteps = synth.steps.filter((st) =>
    isValidRef(st.refKbId ?? kb.id, st.page),
  );
  const steps: S.ScenarioStepInput[] = validSynthSteps.length
    ? validSynthSteps
    : [
        ...(old?.steps.map(({ version: _v, ...step }) => step) ?? []),
        ...result.candidates
          .filter((c) => !old?.steps.some((step) => step.page === c.page))
          .map((c) => {
            const via = result.relations.find(
              (r) => r.to === c.page && r.via !== "markdown",
            )?.via;
            return u.clean({
              page: c.page,
              kind: c.kind,
              symbol: via ?? c.symbols[0],
              action: `核对${c.title}`.slice(0, 500),
            });
          }),
      ];

  const existingEmptyChains = (old?.chains ?? []).filter(
    (ch) => ch.steps.length === 0,
  );
  const existingEmptyChainIds = new Set(existingEmptyChains.map((ch) => ch.id));
  const filteredSynthChains = synth.chains
    .map((ch) => ({
      ...ch,
      steps: existingEmptyChainIds.has(ch.id)
        ? []
        : ch.steps.filter((st) => isValidRef(st.refKbId ?? kb.id, st.page)),
    }))
    .filter((ch) => ch.steps.length > 0 || existingEmptyChainIds.has(ch.id));
  const keptSynthChains = filteredSynthChains.slice(0, 12);
  const keptChainIds = new Set(keptSynthChains.map((ch) => ch.id));
  const missingEmptyChains = existingEmptyChains
    .filter((ch) => !keptChainIds.has(ch.id))
    .map((ch) => ({ ...ch, steps: [] }));
  const validChains: S.ScenarioChain[] = missingEmptyChains.length
    ? [
        ...keptSynthChains.slice(
          0,
          Math.max(0, 12 - missingEmptyChains.length),
        ),
        ...missingEmptyChains,
      ]
    : keptSynthChains;
  const includeChains =
    validChains.length > 0 &&
    (Boolean(old?.chains?.length) ||
      validChains.length > 1 ||
      validChains.some(
        (ch) =>
          ch.kind !== "sync" ||
          Boolean(ch.branches?.length) ||
          Boolean(ch.controlIds?.length),
      ) ||
      result.callChains.length > 0 ||
      result.mqConsumers.length > 0 ||
      result.registrations.length > 0 ||
      result.compensations.length > 0 ||
      result.detectedControls.length > 0 ||
      repoBaselines.length > 0);
  const draftChains = includeChains ? validChains : undefined;

  const validSharedDeps = synth.sharedDependencies
    .filter((dep) => isValidRef(dep.kbId ?? kb.id, dep.page))
    .slice(0, 24);

  const anchoredClaims = synth.claimBindings.slice(0, 24).map((cb) => {
    if (cb.version) return cb;
    const key = okf.sourceKey(okf.canonicalEvidence(cb.resource, snapshots));
    const pageRef = byPath.get(key);
    const snap = snapshots.get(key);
    const version = pageRef?.versionHash ?? snap?.version;
    const revision = cb.revision ?? snap?.revision;
    return u.clean({ ...cb, version, revision });
  });

  const blockingQuestions = synth.escalationCandidates
    .filter((e) => e.blocking)
    .map((e) => e.question);
  const draftQuestions = [
    ...new Set([
      ...(old?.questions ?? []),
      ...result.unresolved,
      ...blockingQuestions,
    ]),
  ];

  const draft = S.SaveScenarioSchema.parse(
    u.clean({
      path: current?.path,
      expectedVersionHash: current?.versionHash,
      domain: domain.path,
      title: input.title ?? current?.title ?? synth.title.slice(0, 200),
      owner,
      body: synth.body || existingBody || `## 适用范围\n\n${query}`,
      aliases: synth.aliases.length ? synth.aliases : aliases,
      steps,
      chains: draftChains,
      controls: synth.controls.length ? synth.controls.slice(0, 24) : undefined,
      claimBindings: anchoredClaims.length ? anchoredClaims : undefined,
      sharedDependencies: validSharedDeps.length ? validSharedDeps : undefined,
      repoBaselines: repoBaselines.length ? repoBaselines : undefined,
      research,
      expectedDependencies: scenarioStepVersions(
        kb.id,
        pagesByKb,
        snapshots,
        domain.path,
        steps,
        { chains: draftChains, sharedDependencies: validSharedDeps },
      ),
      questions: draftQuestions,
    }),
  );
  return { ...plan, draft };
}

export async function reviewMonitored(
  s: KbService,
  kb: S.KnowledgeBase,
  pages: readonly S.OkfPageSummary[],
) {
  const monitoredPages = pages.filter((p) => p.scenario?.research?.autoUpdate);
  if (!monitoredPages.length) return { created: 0, skipped: 0 };

  const inputs = await researchInputs(s, kb, pages);
  const { lookup } = await loadWorkspaceKbPages(s, null, kb, [], {
    basePages: pages,
    loadAllWorkspaceKbs: true,
  });
  const refs = pages.flatMap((page) =>
    page.scenario
      ? [
          page.path,
          page.scenario.domain,
          ...page.scenario.steps
            .filter((st) => !st.refKbId || st.refKbId === kb.id)
            .map((st) => st.page),
          ...(page.scenario.chains ?? []).flatMap((ch) =>
            ch.steps
              .filter((st) => !st.refKbId || st.refKbId === kb.id)
              .map((st) => st.page),
          ),
        ]
      : [],
  );
  const outdated = refs.length
    ? await s.claimsService
        .inspectKbClaims(kb.id, [...new Set(refs)])
        .then(({ issues }) => new Set(issues.map((i) => i.page)))
    : new Set<string>();

  const reports = okf
    .inspectScenarios(kb.id, pages, outdated, inputs.snapshots, lookup)
    .filter(
      (r) =>
        r.research?.autoUpdate &&
        r.baseline &&
        ["ready", "review"].includes(r.state),
    );
  if (!reports.length) return { created: 0, skipped: 0 };

  const auth = workspaceSystemPrincipal(
    kb.workspaceId,
    "okf-kb/scenario-review",
  );
  let created = 0;
  let skipped = 0;

  for (const r of reports) {
    const crossKbIds = [
      ...new Set([
        ...r.steps.flatMap((st) => (st.refKbId ? [st.refKbId] : [])),
        ...(r.chains ?? []).flatMap((ch) =>
          ch.steps.flatMap((st) => (st.refKbId ? [st.refKbId] : [])),
        ),
        ...(r.sharedDependencies ?? []).flatMap((d) =>
          d.kbId ? [d.kbId] : [],
        ),
      ]),
    ].filter((id) => id !== kb.id);

    const result = await compileScenario(
      s,
      auth,
      kb.id,
      u.clean({
        scenario: r.path,
        mode: "fallback" as const,
        includeCrossKbIds: crossKbIds.length ? crossKbIds : undefined,
      }),
      inputs,
    );
    const draft = result.draft;
    const allSteps = [...r.steps, ...(r.chains?.flatMap((c) => c.steps) ?? [])];
    if (
      !draft ||
      allSteps.some(
        (step) =>
          step.state === "missing" ||
          step.state === "nested" ||
          step.state === "cycle",
      ) ||
      r.evidence.some((x) => x.state === "missing")
    ) {
      skipped++;
      continue;
    }

    const hasRepoBaselineDelta = (r.repoBaselines ?? []).some((base) => {
      const live = inputs.repos.find(
        (repo) =>
          (base.sourceId && repo.sourceId === base.sourceId) ||
          repo.repository === base.repository,
      );
      return Boolean(live?.commitSha && live.commitSha !== base.commitSha);
    });
    const hasSharedDelta =
      r.reasons.includes("shared") ||
      (r.sharedDependencies ?? []).some((dep) => dep.state === "changed");
    const hasCoreDelta =
      r.reasons.some((reason) =>
        ["dependency", "domain", "source"].includes(reason),
      ) ||
      draft.steps.length !== r.steps.length ||
      draft.questions.length !== r.questions.length;

    if (!hasRepoBaselineDelta && !hasSharedDelta && !hasCoreDelta) continue;

    const aggregatedBaselines = dedupRepoBaselines([
      ...(r.repoBaselines ?? []).map((base) => {
        const live = inputs.repos.find(
          (repo) =>
            (base.sourceId && repo.sourceId === base.sourceId) ||
            repo.repository === base.repository,
        );
        return live?.commitSha
          ? {
              ...base,
              commitSha: live.commitSha,
              branch: live.branch ?? base.branch,
            }
          : base;
      }),
      ...(draft.repoBaselines ?? []),
    ]);
    const consolidatedDraft: S.SaveScenario = {
      ...draft,
      ...(aggregatedBaselines.length
        ? { repoBaselines: aggregatedBaselines }
        : {}),
    };

    const last = (
      await s.db.listKbProposals(kb.id, { path: r.path, limit: 1, offset: 0 })
    ).items[0];
    if (last?.status === "open") continue;
    if (
      last &&
      last.baseVersionHash === r.versionHash &&
      last.proposerKind === "system"
    ) {
      const previous = okf.readScenario(
        okf.parseFrontmatterFields(last.proposedMarkdown) ?? {},
      );
      if (
        previous?.candidate ===
          okf.sha256(JSON.stringify(consolidatedDraft.expectedDependencies)) &&
        JSON.stringify(previous.repoBaselines ?? []) ===
          JSON.stringify(consolidatedDraft.repoBaselines ?? [])
      )
        continue;
    }
    const response = await saveBusinessPage(s, auth, kb.id, consolidatedDraft);
    if ("proposal" in response) created++;
  }
  return { created, skipped };
}

export async function renderReferences(
  s: KbService,
  kb: S.KnowledgeBase,
  rel: string,
  def: S.ScenarioDefinition,
  md: string,
  pages: ReadonlyMap<string, S.OkfPageSummary>,
  snapshots: ReadonlyMap<string, okf.SourceSnapshot>,
) {
  const { steps } = def;
  const domain = pages.get(def.domain)!;
  const link = (label: string, page: string) => {
    const text = label.replace(/[\r\n]+/gu, " ").replace(/[\\[\]]/gu, "\\$&");
    return `[${text}](${okf.encodeRfc3986Path(path.posix.relative(path.posix.dirname(rel), page))})`;
  };
  const renderStepRef = (step: S.ScenarioStepInput) =>
    step.refKbId && step.refKbId !== kb.id
      ? `${step.action} (\`${step.refKbId}:${step.page}\`)`
      : link(step.action, step.page);

  const lines = [
    S.SCENARIO_LINK_HEADING,
    "",
    `业务域 · ${link(domain.title, domain.path)}`,
    ...(def.research?.environment
      ? [`适用环境 · ${def.research.environment}`]
      : []),
    "",
    ...steps.map(
      (step, i) =>
        `${i + 1}. ${renderStepRef(step)}${step.direction ? " [" + step.direction + "]" : ""}${step.symbol ? " · " + step.symbol : ""}${step.when ? " · " + step.when : ""}`,
    ),
  ];

  if (def.chains?.length) {
    lines.push("", "### 场景链路", "");
    for (const chain of def.chains) {
      lines.push(
        `- **${chain.name}** (\`${chain.id}\` · ${chain.kind} · 入口 \`${chain.entry}\`)${chain.condition ? " · " + chain.condition : ""}`,
      );
      for (const st of chain.steps) {
        lines.push(
          `  - ${renderStepRef(st)}${st.direction ? " [" + st.direction + "]" : ""}${st.symbol ? " · " + st.symbol : ""}`,
        );
      }
      for (const br of chain.branches ?? []) {
        lines.push(
          `  - 分支 → \`${br.targetChainId}\`: ${br.condition}${br.rationale ? " (" + br.rationale + ")" : ""}`,
        );
      }
    }
  }

  if (def.controls?.length) {
    lines.push("", "### 运行时开关与配置", "");
    for (const ctrl of def.controls) {
      const envs = ctrl.environments.length
        ? ctrl.environments.join("/")
        : "default";
      lines.push(
        `- \`${ctrl.key}\` (${ctrl.kind} · ${envs}): ${ctrl.condition}${ctrl.defaultValue !== undefined ? ` · 默认 \`${ctrl.defaultValue}\`` : ""}${ctrl.resource ? ` · \`${ctrl.resource}\`` : ""}`,
      );
    }
  }

  if (def.sharedDependencies?.length) {
    lines.push("", "### 共享能力与跨场景依赖", "");
    for (const dep of def.sharedDependencies) {
      const refText =
        dep.kbId && dep.kbId !== kb.id
          ? `\`${dep.kbId}:${dep.page}\``
          : pages.has(dep.page)
            ? link(pages.get(dep.page)!.title, dep.page)
            : `\`${dep.page}\``;
      lines.push(
        `- [${dep.kind}] ${dep.role} → ${refText}${dep.chainId ? ` (链路 \`${dep.chainId}\`)` : ""}`,
      );
    }
  }

  if (def.repoBaselines?.length) {
    lines.push("", "### 仓库基线", "");
    for (const base of def.repoBaselines) {
      lines.push(
        `- \`${base.repository}${base.branch ? "@" + base.branch : ""}\` · \`${base.commitSha.slice(0, 12)}\`${base.environment ? ` · ${base.environment}` : ""}${base.configUnit ? ` · ${base.configUnit}` : ""}`,
      );
    }
  }

  if (def.research) {
    const nodes = new Map(
      (await s.getGraphForKb(kb)).nodes.map((n) => [n.id + ".md", n]),
    );
    const quotes = steps.flatMap((step) => {
      if (step.refKbId && step.refKbId !== kb.id) return [];
      const node = nodes.get(step.page);
      if (!node) return [];
      const rows = node.body
        .split(/\r?\n/u)
        .map((r) => r.trim())
        .filter((row) => row && !/^(#|```|~~~|---|\[.*\]:)/u.test(row));
      const line =
        rows.find((r) => step.symbol && r.includes(step.symbol)) ??
        rows.find((r) => r.includes(def.research!.query)) ??
        rows[0];
      return line
        ? [`**${node.title}**`, "", "> " + okf.markdownExcerpt(line), ""]
        : [];
    });
    if (quotes.length) lines.push("", "### 文档摘录", "", ...quotes);
  }

  const allLocalSteps = [
    ...steps,
    ...(def.chains ?? []).flatMap((ch) => ch.steps),
  ].filter((st) => !st.refKbId || st.refKbId === kb.id);

  const refs = [
    ...new Set(
      allLocalSteps.flatMap((step) =>
        (pages.get(step.page)?.sources ?? []).map((src) =>
          okf.sourceKey(okf.canonicalEvidence(src.resource, snapshots)),
        ),
      ),
    ),
  ];
  const original = u.extractOkfSources(okf.parseFrontmatterFields(md)?.sources);
  const retained = original.filter(
    (ref) => !ref.id?.startsWith(okf.SCENE_SOURCE_PREFIX),
  );
  const known = new Set(retained.map((ref) => okf.sourceKey(ref.resource)));
  const sources = [
    ...retained,
    ...refs
      .filter((key) => !known.has(key))
      .map((key) => ({
        id: okf.SCENE_SOURCE_PREFIX + okf.sha256(key).slice(0, 16),
        resource: okf.isRawPath(key) ? "/" + key : key,
      })),
  ];
  if (sources.length || original.length)
    md = sources.length
      ? okf.setOkfSources(md, sources)
      : okf.removeFrontmatterField(md, "sources");
  if (refs.length)
    lines.push(
      "",
      "### 原始依据",
      "",
      ...refs.map((key) => {
        const ref = snapshots.get(key);
        const version = ref?.revision ?? ref?.version?.slice(0, 12);
        return `- \`${key.replaceAll("`", "%60")}\`${version ? " · " + version : ""}`;
      }),
    );
  if (def.questions.length)
    lines.push("", "### 待确认", "", ...def.questions.map((q) => "- " + q));
  return md.trimEnd() + "\n\n" + lines.join("\n") + "\n\n---\n";
}

export async function saveBusinessPage(
  s: KbService,
  auth: AuthActor,
  kbId: string,
  input: S.SaveScenario | S.SaveDomain,
) {
  const { kb } = await s.requireKbPermission(auth, kbId, "page:write");
  const { title, owner, aliases, body, expectedVersionHash } = input;
  const slug = okf.slugifyHeadingText(title).replace(/\s+/gu, "-");
  if (!input.path && !slug) throw badRequest("名称需包含文字或数字");
  const basePages = await s.listPagesForKb(kb);
  const pages = new Map(basePages.map((p) => [p.path, p]));
  const isScene = "steps" in input;
  const dir = isScene
    ? `wiki/synthesis/${path.posix.basename(input.domain, ".md")}`
    : "wiki/entities";
  const rel = u.normalizeMovablePagePath(input.path ?? `${dir}/${slug}.md`);
  const prev = pages.get(rel);
  if (input.path) {
    if (!prev || !(isScene ? prev.scenario : okf.isBusinessDomain(prev)))
      throw badRequest("找不到要编辑的场景或业务域");
    if (prev.versionHash !== expectedVersionHash)
      throw conflict("已有新版本，请刷新后重新核对");
  } else if (prev) throw conflict("同名文档已存在，请换一个名称");
  const raw = prev ? (await s._getPageRecord(kb, rel)).page.markdown : null;
  const day = new Date().toISOString().slice(0, 10);
  const block = raw
    ? okf.splitFrontmatter(raw).block
    : `type: ${isScene ? "synthesis" : "entity"}\nstatus: draft\ncreated: "${day}"`;
  let md = `---\n${block}\n---\n\n${body}\n`;
  md = okf.setFrontmatterField(md, "title", title);
  md = okf.setFrontmatterField(md, "updated", day);
  md = aliases.length
    ? okf.setFrontmatterValue(md, "aliases", aliases)
    : okf.removeFrontmatterField(md, "aliases");
  md = okf.setFrontmatterValue(md, "tags", [
    ...new Set([
      ...(prev?.tags ?? []),
      isScene ? S.SCENARIO_TAG : S.DOMAIN_TAG,
    ]),
  ]);

  if (isScene) {
    const domain = pages.get(input.domain);
    if (!domain || !okf.isBusinessDomain(domain))
      throw badRequest("请选择当前知识库的业务域");
    const old = prev?.scenario;
    const snapshots = await s.sourceSnapshots(kb);

    const depKey = (pagePath: string, refKbId?: string) =>
      refKbId && refKbId !== kb.id ? `${refKbId}:${pagePath}` : pagePath;

    const keptPageKeys = new Set([
      ...input.steps.map((step) => depKey(step.page, step.refKbId)),
      ...(input.chains ?? []).flatMap((ch) =>
        ch.steps.map((step) => depKey(step.page, step.refKbId)),
      ),
      ...(input.sharedDependencies ?? []).map((dep) =>
        depKey(dep.page, dep.kbId),
      ),
    ]);
    const expectedKeys = input.expectedDependencies
      ? Object.keys(input.expectedDependencies)
      : [];
    const removedLocalPages = new Set(
      expectedKeys.filter(
        (k) => k !== domain.path && pages.has(k) && !keptPageKeys.has(k),
      ),
    );
    const removedPages = new Set([
      ...removedLocalPages,
      ...expectedKeys.filter(
        (k) =>
          k !== domain.path &&
          !pages.has(k) &&
          !keptPageKeys.has(k) &&
          k.includes(":") &&
          !/^[a-z][a-z0-9+.-]*:\/\//iu.test(k),
      ),
    ]);
    const keptLocalSources = new Set(
      [...keptPageKeys].flatMap((key) =>
        (pages.get(key)?.sources ?? []).flatMap((src) => [
          okf.sourceKey(src.resource),
          okf.sourceKey(okf.canonicalEvidence(src.resource, snapshots)),
        ]),
      ),
    );
    const removedSources = new Set(
      [...removedLocalPages].flatMap((p) =>
        (pages.get(p)?.sources ?? [])
          .flatMap((src) => [
            okf.sourceKey(src.resource),
            okf.sourceKey(okf.canonicalEvidence(src.resource, snapshots)),
          ])
          .filter((k) => !keptLocalSources.has(k)),
      ),
    );

    const rawClaimBindings =
      removedPages.size > 0 && input.claimBindings
        ? input.claimBindings.filter((cb) => {
            const k1 = okf.sourceKey(cb.resource);
            const k2 = okf.sourceKey(
              okf.canonicalEvidence(cb.resource, snapshots),
            );
            return (
              !removedPages.has(k1) &&
              !removedPages.has(k2) &&
              !removedSources.has(k1) &&
              !removedSources.has(k2)
            );
          })
        : input.claimBindings;

    const crossKbIds = [
      ...input.steps.flatMap((st) => (st.refKbId ? [st.refKbId] : [])),
      ...(input.chains ?? []).flatMap((ch) =>
        ch.steps.flatMap((st) => (st.refKbId ? [st.refKbId] : [])),
      ),
      ...(input.sharedDependencies ?? []).flatMap((d) =>
        d.kbId ? [d.kbId] : [],
      ),
    ];
    const { pagesByKb, lookup } = await loadWorkspaceKbPages(
      s,
      auth,
      kb,
      crossKbIds,
      { basePages },
    );

    const validateStep = (
      step: S.ScenarioStepInput,
      prevStep?: { version?: string },
    ) => {
      const targetKbId = step.refKbId ?? kb.id;
      const ref = lookup(targetKbId, step.page);
      if (!ref)
        throw badRequest(
          "找不到关联文档：" +
            (targetKbId !== kb.id ? `${targetKbId}:${step.page}` : step.page),
        );
      if (okf.isBusinessDomain(ref))
        throw badRequest("业务域页不能作为场景步骤：" + step.page);
      const version =
        prevStep?.version ??
        old?.steps.find(
          (arg) =>
            arg.page === ref.path && (arg.refKbId ?? kb.id) === targetKbId,
        )?.version ??
        old?.chains
          ?.flatMap((ch) => ch.steps)
          .find(
            (arg) =>
              arg.page === ref.path && (arg.refKbId ?? kb.id) === targetKbId,
          )?.version;
      return u.clean({ ...step, version });
    };

    const steps = input.steps.map((step) => validateStep(step));
    const chains = input.chains?.length
      ? input.chains.map((chain) => {
          const prevChain = old?.chains?.find((c) => c.id === chain.id);
          return u.clean({
            ...chain,
            steps: chain.steps.map((step) => {
              const prevStep = prevChain?.steps.find(
                (st) =>
                  st.page === step.page &&
                  (st.refKbId ?? kb.id) === (step.refKbId ?? kb.id),
              );
              return validateStep(step, prevStep);
            }),
          });
        })
      : undefined;

    const sharedDependencies = input.sharedDependencies?.length
      ? input.sharedDependencies.map((dep) => {
          const targetKbId = dep.kbId ?? kb.id;
          const ref = lookup(targetKbId, dep.page);
          if (!ref)
            throw badRequest(
              "找不到关联共享能力或场景：" +
                (targetKbId !== kb.id ? `${targetKbId}:${dep.page}` : dep.page),
            );
          if (okf.isBusinessDomain(ref))
            throw badRequest("业务域页不能作为公共依赖：" + dep.page);
          const prevDep = old?.sharedDependencies?.find(
            (d) => d.page === ref.path && (d.kbId ?? kb.id) === targetKbId,
          );
          return u.clean({
            ...dep,
            version: dep.version ?? prevDep?.version,
          });
        })
      : undefined;

    const cycleTargets = [
      ...steps.map((st) => ({ kbId: st.refKbId ?? kb.id, page: st.page })),
      ...(chains ?? []).flatMap((ch) =>
        ch.steps.map((st) => ({ kbId: st.refKbId ?? kb.id, page: st.page })),
      ),
      ...(sharedDependencies ?? []).map((dep) => ({
        kbId: dep.kbId ?? kb.id,
        page: dep.page,
      })),
    ];
    if (okf.hasScenarioCycle(kb.id, rel, cycleTargets, lookup))
      throw badRequest("场景依赖存在循环引用，请移除环形依赖");

    const dependencies = scenarioStepVersions(
      kb.id,
      pagesByKb,
      snapshots,
      domain.path,
      steps,
      {
        chains,
        sharedDependencies,
        expected: input.expectedDependencies,
      },
    );
    const candidate =
      prev && prev.status !== "draft"
        ? okf.sha256(JSON.stringify(dependencies))
        : undefined;
    const controls = input.controls?.length ? input.controls : undefined;
    const claimBindings = rawClaimBindings?.length
      ? rawClaimBindings
      : undefined;
    const repoBaselines = input.repoBaselines?.length
      ? input.repoBaselines
      : undefined;

    const scenarioMeta: S.ScenarioDefinition = u.clean({
      research: input.research,
      candidate,
      domain: domain.path,
      owner,
      steps,
      chains,
      controls,
      claimBindings,
      sharedDependencies,
      repoBaselines,
      questions: input.questions,
      inputs: old?.inputs,
      domainVersion: old?.domainVersion,
      baseline: old?.baseline,
    });
    md = okf.setFrontmatterValue(md, S.SCENARIO_KEY, scenarioMeta);
    md = await renderReferences(s, kb, rel, scenarioMeta, md, pages, snapshots);
  } else md = okf.setFrontmatterField(md, S.DOMAIN_OWNER_KEY, owner);

  if (!okf.validateOkfFrontmatter(md).valid)
    throw badRequest("文档不符合 OKF 格式，请检查元数据内容和长度");
  if (prev && prev.status !== "draft") {
    const pending = (
      await s.db.listKbProposals(kbId, {
        path: rel,
        status: "open",
        limit: 1,
        offset: 0,
      })
    ).items[0];
    if (pending) {
      if (
        pending.proposedMarkdown === md &&
        pending.baseVersionHash === expectedVersionHash
      )
        return { proposal: pending };
      throw conflict("已有待审核的修订，请先处理该提案");
    }
    return s.createProposal(auth, kbId, {
      path: rel,
      markdown: md,
      baseVersionHash: expectedVersionHash,
      summary: `修订${isScene ? "场景" : "业务域"}「${title}」`,
      blockOnDlp: true,
    });
  }
  return s.upsertPageContent(auth, kbId, {
    path: rel,
    markdown: md,
    expectedVersionHash,
  });
}

export async function readGitFileAtCommit(
  repoRoot: string,
  commitSha: string,
  relPath: string,
): Promise<string | null> {
  const cleanSha = commitSha.trim();
  const cleanRel = u.sanitizeRepoRelativePath(relPath);
  if (!GIT_SHA_RE.test(cleanSha) || !cleanRel) return null;
  return execFileAsync("git", ["show", `${cleanSha}:${cleanRel}`], {
    cwd: repoRoot,
    maxBuffer: 16 * 1024 * 1024,
    timeout: 15_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  }).then(
    ({ stdout }) => stdout,
    () => null,
  );
}

export async function hasUncommittedGitChange(
  repoRoot: string,
  relPath: string,
) {
  const cleanRel = u.sanitizeRepoRelativePath(relPath);
  if (!cleanRel) return false;
  const status = await gitQuery(repoRoot, [
    "status",
    "--porcelain",
    "--",
    cleanRel,
  ]);
  return Boolean(status && status.length > 0);
}
