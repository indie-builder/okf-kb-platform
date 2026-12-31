import { type GitHubSyncConfig, GitHubSyncConfigSchema } from "@okf-kb/shared";
import * as P from "./plugin.js";

const API = "https://api.github.com";
const PUBLIC = new Set(["github.com", "www.github.com", "api.github.com"]);
const enc = encodeURIComponent;
const encPath = (p: string) => p.split("/").filter(Boolean).map(enc).join("/");
const ghHdrs = (t?: string, accept = "application/vnd.github+json"): P.Hdrs => {
  const auth = t?.trim() ? `Bearer ${t.trim()}` : "";
  return P.omitEmpty({
    Accept: accept,
    "User-Agent": "okf-kb-platform",
    Authorization: auth,
  }) as P.Hdrs;
};

export interface ParsedGitHubRepoUrl {
  owner: string;
  repo: string;
  baseUrl?: string;
  branch?: string;
  pathPrefixes?: string[];
}
const GH_SHORT_RE = /^[A-Za-z0-9_-]+\/[A-Za-z0-9._-]+(?:\.git)?$/u;
export function parseGitHubRepoUrl(rawUrl: string): ParsedGitHubRepoUrl | null {
  const s = rawUrl.trim();
  if (!s) return null;
  const trimmedShort = s.replace(/^\/+|\/+$/gu, "");
  if (GH_SHORT_RE.test(trimmedShort)) {
    const [owner, rawRepo] = trimmedShort.split("/");
    const repo = rawRepo?.replace(/\.git$/iu, "");
    if (owner && repo) return { owner, repo };
  }
  const u = P.tryParseHttpUrl(s);
  if (!u) return null;
  const segs = u.pathname.split("/").map(P.safeDecodeUri).filter(Boolean);
  const [owner, rawRepo] = segs;
  const repo = rawRepo?.replace(/\.git$/iu, "");
  if (!owner || !repo) return null;
  const baseUrl = PUBLIC.has(u.hostname.toLowerCase())
    ? undefined
    : `${u.origin.toLowerCase()}/api/v3`;
  return {
    owner,
    repo,
    ...(baseUrl ? { baseUrl } : {}),
    ...P.parseTreePath(segs.slice(2)),
  };
}

async function fetchFile(
  base: string,
  ref: string,
  fp: string,
  token?: string,
) {
  const u = `${base}/contents/${encPath(fp)}?ref=${enc(ref)}`;
  const headers = ghHdrs(token, "application/vnd.github.raw+json");
  const res = await P.safeFetch(u, { headers }, 20_000);
  if (!res.ok)
    throw new Error(`GitHub file fetch failed (${res.status}) for ${fp}`);
  const body = await res.text();
  if (!(res.headers.get("content-type") ?? "").toLowerCase().includes("json"))
    return body;
  const p = P.tryOr(() => JSON.parse(body) as P.Dict, null);
  if (p?.encoding === "base64" && typeof p.content === "string")
    return Buffer.from(p.content.replace(/\s+/gu, ""), "base64").toString(
      "utf8",
    );
  return typeof p?.content === "string" ? p.content : body;
}

export const githubConnectorPlugin = P.createGitPlugin<GitHubSyncConfig>({
  id: "github",
  desc: "Sync Markdown, documentation, and source code from GitHub or GitHub Enterprise repositories.",
  authErr:
    "Provide either a GitHub repository URL (owner/repo) or a Personal Access Token.",
  listErr: "A Personal Access Token is required to list repositories.",
  fields: `
repoUrl|仓库链接|url|auth|https://github.com/owner/repo|||
token|Personal Access Token|secret|auth|ghp_...|Required for private repositories and higher rate limits.||
owner|Owner / Organization|text|scope|octocat|||1
repo|Repository|text|scope|platform-docs|||1
branch|Branch|text|scope|main|Defaults to the repository default branch when omitted.||
baseUrl|API Base URL|url|advanced|${API}|Override for GitHub Enterprise Server.|${API}|
pathPrefixes|Path Prefixes|string-list|advanced|docs, rfcs|Optional directory prefixes to include.||
includeExtensions|File Extensions|string-list|advanced|.md, .mdx, .ts|||
webhookSecret|Webhook Secret|secret|advanced|whsec_...|Shared secret used to verify X-Hub-Signature-256 on push webhooks.||`,
  url(out, u) {
    const trimmedShort = u.replace(/^\/+|\/+$/gu, "");
    const normalized = GH_SHORT_RE.test(trimmedShort)
      ? trimmedShort
      : P.assertHttpBaseUrl(u, "");
    out.repoUrl = normalized;
    const p = parseGitHubRepoUrl(normalized);
    if (!p) throw new Error(`Invalid GitHub repository URL: "${normalized}".`);
    out.owner ||= p.owner;
    out.repo ||= p.repo;
    if (!out.baseUrl && p.baseUrl) out.baseUrl = p.baseUrl;
    return p;
  },
  has: (r) => !!P.str(r.owner).trim() && !!P.str(r.repo).trim(),
  parse(raw) {
    const p = GitHubSyncConfigSchema.parse(raw);
    return { ...p, owner: p.owner.trim(), repo: p.repo.trim() };
  },
  mask: (c) => ({ owner: c.owner, repo: c.repo }),
  canonicalIdentity(c) {
    const baseUrl = P.normalizeCanonicalBaseUrl(c.baseUrl, API);
    const rawOwner = c.owner.trim();
    const rawRepo = c.repo.trim();
    const owner = rawOwner.toLowerCase();
    const repo = rawRepo.toLowerCase();
    const branch = c.branch?.trim() ? c.branch.trim() : null;
    const prefixList = [
      ...new Set(P.normalizePathPrefixes(c.pathPrefixes)),
    ].sort();
    const extensions = [...P.normalizeExtensions(c.includeExtensions)].sort();
    const baseName = `${rawOwner}/${rawRepo}`;
    const singlePrefix = prefixList.length === 1 ? prefixList[0]! : "";
    const defaultName =
      singlePrefix &&
      singlePrefix.length <= 40 &&
      baseName.length + singlePrefix.length + 3 <= 120
        ? `${baseName} (${singlePrefix})`
        : baseName;
    return {
      key: P.buildCanonicalIdentityKey("github", `${owner}/${repo}`, [
        baseUrl,
        owner,
        repo,
        branch,
        prefixList,
        extensions,
      ]),
      defaultName,
      defaultDescription: `Auto-synced from GitHub ${baseName}`,
    };
  },
  hdrs: (t) => ghHdrs(t),
  repo: (c, api) => `${api}/repos/${enc(c.owner)}/${enc(c.repo)}`,
  test(c, d) {
    const fn = P.str(d.full_name, `${c.owner}/${c.repo}`);
    return [
      fn,
      {
        fullName: fn,
        owner: c.owner,
        repo: c.repo,
        private: Boolean(d.private),
        description: P.str(d.description),
      },
    ];
  },
  async repos(api, get) {
    const q =
      "sort=updated&per_page=50&affiliation=owner,collaborator,organization_member";
    const { data } = await get<P.Dict[]>(`${api}/user/repos?${q}`);
    return P.mapRes(data, (r) => {
      const f = r.full_name;
      return f
        ? [f, f, r.default_branch ?? "main", "repo", r.html_url, r.updated_at]
        : null;
    });
  },
  async files(_c, base, br, get, pid) {
    const { data } = await get<P.Dict | P.Dict[]>(
      `${base}/contents${pid ? `/${encPath(pid)}` : ""}?ref=${enc(br)}`,
    );
    return P.mapRes(Array.isArray(data) ? data : [data], (e) => {
      const k = e.type === "dir" ? "folder" : "file";
      return e.path && e.name ? [e.path, e.name, e.path, k, e.html_url] : null;
    });
  },
  async sync(c, base, br, get) {
    const headSha =
      (await get<P.Dict>(`${base}/commits/${enc(br)}`)).data.sha ?? br;
    const canonBase = P.normalizeCanonicalBaseUrl(c.baseUrl, API);
    const rawOwner = c.owner.trim();
    const rawRepo = c.repo.trim();
    const ownerLower = rawOwner.toLowerCase();
    const repoLower = rawRepo.toLowerCase();
    const rawPublicBase = `github://${rawOwner}/${rawRepo}`;
    const lowerPublicBase = `github://${ownerLower}/${repoLower}`;
    let uriBase = lowerPublicBase;
    const legacyUriBases: string[] = [];
    if (canonBase !== API) {
      const u = new URL(canonBase);
      const hostPath = `${u.host}${u.pathname}`.replace(/\/+$/u, "");
      uriBase = `github://${hostPath}/${ownerLower}/${repoLower}`;
      const rawScopedBase = `github://${hostPath}/${rawOwner}/${rawRepo}`;
      if (rawScopedBase !== uriBase) legacyUriBases.push(rawScopedBase);
      legacyUriBases.push(rawPublicBase);
      if (lowerPublicBase !== rawPublicBase)
        legacyUriBases.push(lowerPublicBase);
    } else if (rawPublicBase !== uriBase) {
      legacyUriBases.push(rawPublicBase);
    }
    return {
      headSha,
      uriBase,
      ...(legacyUriBases.length ? { legacyUriBases } : {}),
      metaBase: { owner: rawOwner, repo: rawRepo },
      compare: async (prev) => {
        const u = `${base}/compare/${enc(prev)}...${enc(headSha)}`;
        const cmp = (await get<{ files?: P.Dict[] }>(u).catch(() => null))
          ?.data;
        if (!cmp || !Array.isArray(cmp.files) || cmp.files.length >= 300)
          return null;
        return cmp.files.map((f) => [
          f.filename,
          f.previous_filename,
          f.status === "removed",
          f.status === "renamed",
          f.sha,
        ]);
      },
      tree: async () => {
        const { data } = await get<{ truncated?: boolean; tree?: P.Dict[] }>(
          `${base}/git/trees/${enc(headSha)}?recursive=1`,
        );
        if (!Array.isArray(data.tree))
          throw new Error("GitHub 未返回文件清单，请检查仓库权限后重试。");
        return {
          items: data.tree,
          truncated: Boolean(data.truncated),
          shaKey: "sha",
        };
      },
      read: (f) => fetchFile(base, headSha, f, c.token),
    };
  },
});
