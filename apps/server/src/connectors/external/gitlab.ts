import { type GitLabSyncConfig, GitLabSyncConfigSchema } from "@okf-kb/shared";
import * as P from "./plugin.js";

export { normalizeGitLabApiBaseUrl } from "./plugin.js";

const DEFAULT_URL = "https://gitlab.com";
const enc = encodeURIComponent;
const encProj = (id: string | number) => {
  const raw = String(id).trim();
  if (/^\d+$/u.test(raw)) return raw;
  return (raw.includes("%") ? P.safeDecodeUri(raw) : raw)
    .split("/")
    .map(enc)
    .join("%2F");
};
const encFile = (p: string) =>
  enc(p.replace(/^\/+/u, "")).replace(
    /[.!~*'()]/gu,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
const glHdrs = (t?: string): P.Hdrs =>
  P.omitEmpty({
    Accept: "application/json",
    "PRIVATE-TOKEN": t?.trim(),
  }) as P.Hdrs;
type GLProj = P.Dict & { id?: number };
type GLDiff = {
  old_path?: string;
  new_path?: string;
  deleted_file?: boolean;
  renamed_file?: boolean;
};

export interface ParsedGitLabRepoUrl {
  baseUrl: string;
  projectId: string;
  branch?: string;
  pathPrefixes?: string[];
}
export function parseGitLabRepoUrl(rawUrl: string): ParsedGitLabRepoUrl | null {
  const s = rawUrl.trim();
  const u = s ? P.tryParseHttpUrl(s) : null;
  if (!u) return null;
  const dec = u.pathname
    .split("/")
    .map(P.safeDecodeUri)
    .join("/")
    .replace(/^\/+|\/+$/gu, "");
  if (!dec) return null;
  const idx = dec.indexOf("/-/");
  const projectId = (idx >= 0 ? dec.slice(0, idx) : dec)
    .replace(/\.git$/iu, "")
    .replace(/^\/+|\/+$/gu, "");
  if (!projectId || !projectId.includes("/")) return null;
  const rest =
    idx >= 0
      ? dec
          .slice(idx + 3)
          .split("/")
          .filter(Boolean)
      : [];
  return {
    baseUrl: u.origin.toLowerCase(),
    projectId,
    ...P.parseTreePath(rest),
  };
}

async function listTree(
  base: string,
  ref: string,
  rec: boolean,
  get: P.JsonGet,
  dir?: string,
) {
  const all: P.Dict[] = [];
  const seen = new Set<string>();
  for (let page = "1"; page;) {
    seen.add(page);
    const q = P.qs({
      ref,
      per_page: "100",
      page,
      recursive: rec ? "true" : "",
      path: dir,
    });
    const r = await get<P.Dict[]>(`${base}/repository/tree?${q}`);
    all.push(...r.data);
    page = (r.headers.get("x-next-page") ?? "").trim();
    if (page && (seen.has(page) || seen.size >= 100))
      throw new Error("GitLab 未能返回完整文件清单，请缩小仓库范围后重试。");
  }
  return all;
}
async function fetchRawFile(
  base: string,
  ref: string,
  fp: string,
  get: P.JsonGet,
  headers: P.Hdrs,
) {
  const p = `${base}/repository/files/${encFile(fp)}`;
  const q = `ref=${enc(ref)}`;
  const res = await P.safeFetch(`${p}/raw?${q}`, { headers }, 20_000);
  if (res.ok) return res.text();
  if (res.status !== 404)
    throw new Error(`GitLab raw file fetch failed (${res.status}) for ${fp}`);
  const { data } = await get<P.Dict>(`${p}?${q}`);
  if (data.encoding === "base64" && typeof data.content === "string")
    return Buffer.from(data.content, "base64").toString("utf8");
  throw new Error(`GitLab file ${fp} returned unsupported encoding.`);
}

export const gitlabConnectorPlugin = P.createGitPlugin<GitLabSyncConfig>({
  id: "gitlab",
  desc: "Sync documentation and source files from GitLab.com or self-hosted private GitLab repositories.",
  authErr:
    "Provide either a GitLab repository URL / Project ID or a Private Access Token.",
  listErr: "A Private Access Token is required to list GitLab projects.",
  fields: `
repoUrl|仓库链接|url|auth|https://gitlab.com/group/project|||
token|Private Access Token|secret|auth|glpat-...|Sent via PRIVATE-TOKEN header with read_repository scope.||
projectId|Project ID or Path|text|scope|group/subgroup/project or 12345|||1
branch|Branch|text|scope|main|||
baseUrl|GitLab Instance URL|url|advanced|${DEFAULT_URL}|Supports gitlab.com or self-hosted private GitLab hosts.|${DEFAULT_URL}|
pathPrefixes|Path Prefixes|string-list|advanced|docs, architecture|||
includeExtensions|File Extensions|string-list|advanced|.md, .mdx, .go, .ts|||
webhookSecret|Webhook Secret Token|secret|advanced|glwh_...|Secret token verified against X-Gitlab-Token on push webhooks.||`,
  url(out, u) {
    const cleanUrl = P.assertHttpBaseUrl(u, "");
    out.repoUrl = cleanUrl;
    const p = parseGitLabRepoUrl(cleanUrl);
    if (!p) throw new Error(`Invalid GitLab repository URL: "${cleanUrl}".`);
    if (!out.baseUrl) out.baseUrl = p.baseUrl;
    if (out.projectId === undefined) out.projectId = p.projectId;
    return p;
  },
  has: (r) =>
    !!P.str(r.projectId).trim() ||
    (typeof r.projectId === "number" && r.projectId > 0),
  parse(raw) {
    const p = GitLabSyncConfigSchema.parse(raw);
    return {
      ...p,
      projectId:
        typeof p.projectId === "string" ? p.projectId.trim() : p.projectId,
    };
  },
  mask: (c) => ({ projectId: String(c.projectId) }),
  canonicalIdentity(c) {
    const baseUrl = P.normalizeGitLabApiBaseUrl(c.baseUrl);
    const rawProject = String(c.projectId).trim();
    const decoded = rawProject.includes("%")
      ? P.safeDecodeUri(rawProject)
      : rawProject;
    const projectId = decoded
      .trim()
      .replace(/^\/+|\/+$/gu, "")
      .toLowerCase();
    const branch = c.branch?.trim() ? c.branch.trim() : null;
    const prefixList = [
      ...new Set(P.normalizePathPrefixes(c.pathPrefixes)),
    ].sort();
    const extensions = [...P.normalizeExtensions(c.includeExtensions)].sort();
    return {
      key: P.buildCanonicalIdentityKey("gitlab", projectId, [
        baseUrl,
        projectId,
        branch,
        prefixList,
        extensions,
      ]),
      defaultName: rawProject,
      defaultDescription: `Auto-synced from GitLab ${rawProject}`,
    };
  },
  hdrs: glHdrs,
  repo: (c, api) => `${api}/projects/${encProj(c.projectId)}`,
  test(c, d) {
    const pwn = P.str(d.path_with_namespace, String(c.projectId).trim());
    return [
      pwn,
      {
        id: d.id ?? c.projectId,
        name: P.str(d.name, pwn),
        pathWithNamespace: pwn,
      },
    ];
  },
  async repos(api, get) {
    const q =
      "membership=true&simple=true&order_by=last_activity_at&per_page=50";
    const { data } = await get<GLProj[]>(`${api}/projects?${q}`);
    return P.mapRes(data, (p) => {
      const id =
        p.path_with_namespace ?? (p.id !== undefined ? String(p.id) : "");
      if (!id) return null;
      const nm = p.path_with_namespace ?? p.name ?? id;
      const br = p.default_branch ?? "main";
      return [id, nm, br, "project", p.web_url, p.last_activity_at];
    });
  },
  async files(_c, base, br, get, pid) {
    const rows = await listTree(base, br, false, get, pid);
    return P.mapRes(rows, (e) => {
      const k = e.type === "tree" ? "folder" : "file";
      return e.path && e.name ? [e.path, e.name, e.path, k] : null;
    });
  },
  async sync(c, base, br, get, headers) {
    const apiBase = P.normalizeGitLabApiBaseUrl(c.baseUrl);
    const instUrl = new URL(apiBase.replace(/\/api\/v4$/iu, ""));
    const host = instUrl.host;
    const prefixPath = instUrl.pathname.replace(/\/+$/u, "");
    const hostAndPrefix = `${host}${prefixPath}`;
    const headSha =
      (await get<{ commit?: P.Dict }>(`${base}/repository/branches/${enc(br)}`))
        .data.commit?.id ?? br;
    const rawProject = String(c.projectId).trim();
    const projectCanon = P.safeDecodeUri(rawProject)
      .trim()
      .replace(/^\/+|\/+$/gu, "")
      .toLowerCase();
    const uriBase = prefixPath
      ? `gitlab://${host}${prefixPath}/-/${projectCanon}`
      : `gitlab://${host}/${projectCanon}`;
    const encodedProject = encProj(projectCanon);
    const legacyUriBases = [
      ...new Set(
        [
          `gitlab://${hostAndPrefix}/${projectCanon}`,
          `gitlab://${hostAndPrefix}/${rawProject}`,
          `gitlab://${hostAndPrefix}/${encodedProject}`,
          `gitlab://${host}/${rawProject}`,
          `gitlab://${host}/${projectCanon}`,
          `gitlab://${host}/${encodedProject}`,
        ].filter((b) => b !== uriBase),
      ),
    ];
    return {
      headSha,
      uriBase,
      ...(legacyUriBases.length ? { legacyUriBases } : {}),
      metaBase: { host, projectId: String(c.projectId) },
      compare: async (prev) => {
        const u = `${base}/repository/compare?${P.qs({ from: prev, to: headSha, straight: "true" })}`;
        const cmp = (
          await get<{ compare_timeout?: boolean; diffs?: GLDiff[] }>(u).catch(
            () => null,
          )
        )?.data;
        if (!cmp || cmp.compare_timeout || !Array.isArray(cmp.diffs))
          return null;
        return cmp.diffs.map((d) => [
          d.deleted_file && d.old_path ? d.old_path : d.new_path,
          d.old_path,
          !!(d.deleted_file && d.old_path),
          !!d.renamed_file,
        ]);
      },
      tree: async () => ({
        items: await listTree(base, headSha, true, get),
        shaKey: "id",
      }),
      read: (f) => fetchRawFile(base, headSha, f, get, headers),
    };
  },
});
