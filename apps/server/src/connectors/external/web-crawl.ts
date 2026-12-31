import {
  type WebCrawlSyncConfig,
  WebCrawlSyncConfigSchema,
} from "@okf-kb/shared";
import {
  type DefaultTreeAdapterTypes,
  defaultTreeAdapter,
  html as parse5Html,
  parse as parseHtml,
} from "parse5";
import { htmlToMarkdown } from "../docreader.js";
import * as P from "./plugin.js";

const STREAM_BATCH_SIZE = 10;
const NUMERIC_BUDGET_KEYS = [
  "maxDepth",
  "maxPages",
  "maxPageBytes",
  "timeoutMs",
] as const;
const OPTIONAL_LIST_KEYS = [
  "allowedHosts",
  "allowedPathPrefixes",
  "deniedPathSubstrings",
] as const;
const CRAWL_HEADERS: P.Hdrs = {
  "User-Agent": "OKF-KB-Platform/0.1.0",
  Accept: "text/html, application/xhtml+xml;q=0.9",
  "Accept-Encoding": "identity",
};

const lexCompare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const sortedUnique = (items: readonly string[]) =>
  [...new Set(items)].sort(lexCompare);

function canonicalizeCrawlUrl(raw: string, base?: string): URL {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("Crawl URL cannot be empty.");
  let parsed: URL;
  try {
    parsed = base ? new URL(trimmed, base) : new URL(trimmed);
  } catch {
    throw new Error(`Invalid crawl URL "${P.redactUrlSecrets(trimmed)}".`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Unsupported URL protocol "${parsed.protocol}": only http: and https: are allowed.`,
    );
  }
  if (!parsed.hostname) {
    throw new Error(
      `Invalid crawl URL "${P.redactUrlSecrets(trimmed)}": missing hostname.`,
    );
  }
  if (parsed.username || parsed.password) {
    throw new Error(
      `Embedded credentials are not allowed in URL "${P.redactUrlSecrets(trimmed)}".`,
    );
  }
  parsed.hash = "";
  if (/%(?:2f|5c)/iu.test(parsed.pathname)) {
    throw new Error(
      `Ambiguous encoded path separator in URL "${P.redactUrlSecrets(parsed.toString())}".`,
    );
  }
  if (/%(?![0-9a-fA-F]{2})/u.test(parsed.pathname)) {
    throw new Error(
      `Malformed percent-encoding in URL path "${P.redactUrlSecrets(parsed.toString())}".`,
    );
  }
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(parsed.pathname);
  } catch {
    throw new Error(
      `Invalid percent-encoding in URL path "${P.redactUrlSecrets(parsed.toString())}".`,
    );
  }
  if (
    decodedPath.includes("\\") ||
    /(?:^|\/)\.\.?(?:\/|$)/u.test(decodedPath)
  ) {
    throw new Error(
      `Ambiguous traversal or separator in URL path "${P.redactUrlSecrets(parsed.toString())}".`,
    );
  }
  return parsed;
}

function parseHostEntry(
  raw: string,
): { hostname: string; port: string } | null {
  if (
    !raw ||
    /[\s/?#@*]/u.test(raw) ||
    raw.includes("://") ||
    raw.includes("\\")
  ) {
    return null;
  }
  let hostPart = raw;
  let portPart = "";
  if (raw.startsWith("[")) {
    const closeIdx = raw.indexOf("]");
    if (closeIdx === -1) return null;
    hostPart = raw.slice(0, closeIdx + 1);
    const rest = raw.slice(closeIdx + 1);
    if (rest) {
      if (!rest.startsWith(":")) return null;
      portPart = rest.slice(1);
      if (!portPart) return null;
    }
  } else {
    if (raw.includes("[") || raw.includes("]")) return null;
    const colonIdx = raw.indexOf(":");
    if (colonIdx !== -1) {
      if (raw.indexOf(":", colonIdx + 1) !== -1) return null;
      hostPart = raw.slice(0, colonIdx);
      portPart = raw.slice(colonIdx + 1);
      if (!hostPart || !portPart) return null;
    }
  }
  if (portPart) {
    if (!/^[1-9]\d{0,4}$/u.test(portPart)) return null;
    const portNum = Number(portPart);
    if (portNum < 1 || portNum > 65535) return null;
  }
  const probe = P.tryOr(() => new URL(`http://${hostPart}`), null);
  if (
    !probe ||
    !probe.hostname ||
    probe.port !== "" ||
    probe.hostname.toLowerCase() !== hostPart
  ) {
    return null;
  }
  return { hostname: hostPart, port: portPart };
}

function normalizeHostEntry(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  const parsed = parseHostEntry(trimmed);
  if (!parsed) throw new Error(`Invalid allowedHost "${raw}".`);
  return parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
}

function normalizePathPrefix(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("Allowed path prefix cannot be empty.");
  if (/[?#]/u.test(trimmed)) {
    throw new Error(
      `Invalid allowedPathPrefix "${trimmed}": query strings and fragments are not allowed.`,
    );
  }
  if (/%(?:2f|5c)/iu.test(trimmed) || /%(?![0-9a-fA-F]{2})/u.test(trimmed)) {
    throw new Error(
      `Invalid percent-encoding in allowedPathPrefix "${trimmed}".`,
    );
  }
  const withLeading = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  const collapsed = withLeading.replace(/\/+/gu, "/");
  return collapsed === "/" ? "/" : collapsed.replace(/\/+$/u, "");
}

function effectivePort(url: URL): string {
  if (url.port) return url.port;
  return url.protocol === "https:" ? "443" : "80";
}

function matchesHostEntry(url: URL, entry: string): boolean {
  const parsed = parseHostEntry(entry.trim().toLowerCase());
  if (!parsed) return false;
  if (url.hostname.toLowerCase() !== parsed.hostname) return false;
  return parsed.port ? effectivePort(url) === parsed.port : true;
}

function matchesPathPrefix(pathname: string, prefix: string): boolean {
  if (prefix === "/") return true;
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

interface CrawlScope {
  effectiveHosts: string[];
  allowedPathPrefixes: string[];
  deniedPathSubstrings: string[];
}

function buildCrawlScope(config: WebCrawlSyncConfig): CrawlScope {
  const effectiveHosts = config.allowedHosts?.length
    ? sortedUnique(config.allowedHosts.map(normalizeHostEntry))
    : sortedUnique(
        config.seedUrls.map((s) => canonicalizeCrawlUrl(s).host.toLowerCase()),
      );
  const allowedPathPrefixes = config.allowedPathPrefixes?.length
    ? sortedUnique(config.allowedPathPrefixes.map(normalizePathPrefix))
    : [];
  const deniedPathSubstrings = config.deniedPathSubstrings?.length
    ? sortedUnique(
        config.deniedPathSubstrings.map((d) => d.trim()).filter(Boolean),
      )
    : [];
  return { effectiveHosts, allowedPathPrefixes, deniedPathSubstrings };
}

function checkUrlScopeViolation(url: URL, scope: CrawlScope): string | null {
  const canonical = canonicalizeCrawlUrl(url.toString());
  if (
    !scope.effectiveHosts.some((entry) => matchesHostEntry(canonical, entry))
  ) {
    return `Host "${canonical.host.toLowerCase()}" is outside allowedHosts.`;
  }
  if (
    scope.allowedPathPrefixes.length > 0 &&
    !scope.allowedPathPrefixes.some((p) =>
      matchesPathPrefix(canonical.pathname, p),
    )
  ) {
    return `Path "${canonical.pathname}" is outside allowedPathPrefixes.`;
  }
  if (scope.deniedPathSubstrings.length > 0) {
    const lowerRaw = canonical.pathname.toLowerCase();
    const lowerDecoded = decodeURIComponent(canonical.pathname).toLowerCase();
    for (const denied of scope.deniedPathSubstrings) {
      const needle = denied.toLowerCase();
      if (lowerRaw.includes(needle) || lowerDecoded.includes(needle)) {
        return `Path "${canonical.pathname}" matches deniedPathSubstrings entry "${denied}".`;
      }
    }
  }
  return null;
}

function isHtmlContentType(headerValue: string | null): {
  isHtml: boolean;
  mime: string;
} {
  const mime = (headerValue ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  return {
    isHtml: mime === "text/html" || mime === "application/xhtml+xml",
    mime,
  };
}

const HTML_SKIP_SUBTREE_TAGS = new Set([
  "script",
  "style",
  "noscript",
  "template",
]);

function extractHtmlSignals(html: string): {
  title: string;
  hrefs: string[];
  visibleText: string;
} {
  const doc = parseHtml(html);
  let title = "";
  let titleFound = false;
  const hrefs: string[] = [];
  const visibleChunks: string[] = [];
  const stack: Array<{
    node: DefaultTreeAdapterTypes.Node;
    inBody: boolean;
    inHidden: boolean;
  }> = [];
  for (let i = doc.childNodes.length - 1; i >= 0; i -= 1) {
    const child = doc.childNodes[i];
    if (child) stack.push({ node: child, inBody: false, inHidden: false });
  }
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    const { node, inBody, inHidden } = current;
    if (defaultTreeAdapter.isTextNode(node)) {
      if (inBody && !inHidden) visibleChunks.push(node.value);
      continue;
    }
    if (!defaultTreeAdapter.isElementNode(node)) continue;
    const tag = node.tagName.toLowerCase();
    if (HTML_SKIP_SUBTREE_TAGS.has(tag)) continue;
    const isHtml = node.namespaceURI === parse5Html.NS.HTML;
    if (tag === "title") {
      if (isHtml && !titleFound) {
        titleFound = true;
        title = node.childNodes
          .filter((child): child is DefaultTreeAdapterTypes.TextNode =>
            defaultTreeAdapter.isTextNode(child),
          )
          .map((child) => child.value)
          .join("")
          .replace(/\s+/gu, " ")
          .trim();
      }
      continue;
    }
    if (isHtml && tag === "a") {
      const href = node.attrs.find((a) => a.name === "href")?.value;
      if (href !== undefined) hrefs.push(href);
    }
    const nextInBody =
      isHtml && tag === "head" ? false : inBody || (isHtml && tag === "body");
    const nextInHidden =
      inHidden || node.attrs.some((a) => a.name === "hidden");
    for (let i = node.childNodes.length - 1; i >= 0; i -= 1) {
      const child = node.childNodes[i];
      if (child) {
        stack.push({
          node: child,
          inBody: nextInBody,
          inHidden: nextInHidden,
        });
      }
    }
  }
  const visibleText = visibleChunks.join("").replace(/\s+/gu, " ").trim();
  return { title, hrefs, visibleText };
}

function buildCrawlFilename(url: URL, digest: string): string {
  const hostSlug = url.hostname
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  const pathPart = url.pathname
    .replace(/^\/+|\/+$/gu, "")
    .replace(/\.html?$/iu, "")
    .replace(/[^a-z0-9._-]+/giu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 80);
  const stem = [hostSlug, pathPart || "index"].filter(Boolean).join("-");
  return `${stem.slice(0, 120)}-${digest.slice(0, 8)}.md`;
}

function fallbackTitleForUrl(url: URL): string {
  const suffix = url.pathname === "/" ? "" : url.pathname;
  return `${url.hostname}${suffix}`.slice(0, 200);
}

function prepareRawConfig(raw: P.Obj): P.Obj {
  const out: P.Obj = { ...raw };
  for (const key of NUMERIC_BUDGET_KEYS) {
    const val = out[key];
    if (typeof val === "string") {
      const trimmed = val.trim();
      if (!trimmed) delete out[key];
      else if (/^[+-]?\d+$/u.test(trimmed)) out[key] = Number(trimmed);
    }
  }
  for (const key of OPTIONAL_LIST_KEYS) {
    const val = out[key];
    if (Array.isArray(val) && val.length === 0) delete out[key];
  }
  return out;
}

export type WebCrawlConfig = WebCrawlSyncConfig;

export const webCrawlConnectorPlugin: P.ConnectorPlugin<WebCrawlConfig> = {
  manifest: {
    id: "web-crawl",
    name: "Web Crawl",
    description:
      "Crawl and sync public http(s) documentation pages using bounded, SSRF-safe BFS.",
    category: "docs",
    uriScheme: "https",
    capabilities: {
      incremental: true,
      browse: false,
      deletions: true,
      webhook: false,
    },
    configFields: P.parseFields(`
seedUrls|Seed URLs|string-list|scope|https://docs.example.com/guide|Starting http(s) documentation URLs to crawl (1-20).||1
allowedHosts|Allowed Hosts|string-list|scope|docs.example.com|Optional hostnames to permit. Defaults to seed URL hosts.||
allowedPathPrefixes|Allowed Path Prefixes|string-list|scope|/docs, /guides|Optional URL path prefixes to restrict crawling.||
deniedPathSubstrings|Denied Path Substrings|string-list|scope|/changelog, /archive|Optional URL path substrings to exclude from crawling.||
maxDepth|Max Depth|text|advanced|2|Maximum BFS link depth (0-5).|2|
maxPages|Max Pages|text|advanced|30|Maximum pages to fetch per sync (1-200).|30|
maxPageBytes|Max Page Bytes|text|advanced|524288|Maximum response size per page in bytes (4096-2097152).|524288|
timeoutMs|Timeout (ms)|text|advanced|10000|Per-page request timeout in milliseconds (1000-30000).|10000|`),
  },

  validateConfig(raw) {
    const parsed = WebCrawlSyncConfigSchema.parse(prepareRawConfig(raw));
    const canonicalSeeds: URL[] = [];
    const seenSeeds = new Set<string>();
    for (const seed of parsed.seedUrls) {
      const canonical = canonicalizeCrawlUrl(seed);
      const key = canonical.toString();
      if (!seenSeeds.has(key)) {
        seenSeeds.add(key);
        canonicalSeeds.push(canonical);
      }
    }
    if (canonicalSeeds.length > parsed.maxPages) {
      throw new Error(
        `seedUrls count (${canonicalSeeds.length}) exceeds maxPages (${parsed.maxPages}).`,
      );
    }
    const explicitAllowedHosts = parsed.allowedHosts?.length
      ? sortedUnique(parsed.allowedHosts.map(normalizeHostEntry))
      : undefined;
    const allowedPathPrefixes = parsed.allowedPathPrefixes?.length
      ? sortedUnique(parsed.allowedPathPrefixes.map(normalizePathPrefix))
      : undefined;
    const deniedPathSubstrings = parsed.deniedPathSubstrings?.length
      ? sortedUnique(
          parsed.deniedPathSubstrings.map((d) => d.trim()).filter(Boolean),
        )
      : undefined;
    const scope: CrawlScope = {
      effectiveHosts:
        explicitAllowedHosts ??
        sortedUnique(canonicalSeeds.map((u) => u.host.toLowerCase())),
      allowedPathPrefixes: allowedPathPrefixes ?? [],
      deniedPathSubstrings: deniedPathSubstrings ?? [],
    };
    for (const seed of canonicalSeeds) {
      const violation = checkUrlScopeViolation(seed, scope);
      if (violation) {
        throw new Error(
          `Seed URL "${P.redactUrlSecrets(seed.toString())}" is outside crawl scope: ${violation}`,
        );
      }
    }
    return {
      seedUrls: canonicalSeeds.map((u) => u.toString()),
      ...(explicitAllowedHosts ? { allowedHosts: explicitAllowedHosts } : {}),
      ...(allowedPathPrefixes ? { allowedPathPrefixes } : {}),
      ...(deniedPathSubstrings ? { deniedPathSubstrings } : {}),
      maxDepth: parsed.maxDepth,
      maxPages: parsed.maxPages,
      maxPageBytes: parsed.maxPageBytes,
      timeoutMs: parsed.timeoutMs,
    };
  },

  canonicalIdentity(config) {
    const scope = buildCrawlScope(config);
    const sortedCanonicalSeeds = sortedUnique(
      config.seedUrls.map((s) => canonicalizeCrawlUrl(s).toString()),
    );
    const primaryHost = scope.effectiveHosts[0] ?? "web-crawl";
    const defaultName =
      scope.effectiveHosts.length > 1
        ? `Web Crawl (${primaryHost} +${scope.effectiveHosts.length - 1})`
        : `Web Crawl (${primaryHost})`;
    return {
      key: P.buildCanonicalIdentityKey("web-crawl", primaryHost, [
        sortedCanonicalSeeds,
        scope.effectiveHosts,
        scope.allowedPathPrefixes,
        scope.deniedPathSubstrings,
        config.maxDepth,
      ]),
      defaultName,
      defaultDescription: `Auto-crawled web documentation from ${scope.effectiveHosts.slice(0, 3).join(", ")}`,
    };
  },

  maskConfig(config) {
    const scope = buildCrawlScope(config);
    return {
      hasToken: false,
      hasAppSecret: false,
      hasWebhookSecret: false,
      seedCount: config.seedUrls.length,
      allowedHosts: scope.effectiveHosts,
      maxDepth: config.maxDepth,
      maxPages: config.maxPages,
      maxPageBytes: config.maxPageBytes,
      timeoutMs: config.timeoutMs,
    };
  },

  async testConnection(config) {
    const scope = buildCrawlScope(config);
    const policy = (hopUrl: URL) => {
      const violation = checkUrlScopeViolation(hopUrl, scope);
      if (violation) throw new Error(violation);
    };
    let reachableCount = 0;
    let firstError = "";
    for (const seed of config.seedUrls) {
      try {
        const res = await P.safeFetchWithPolicy(seed, {
          headers: CRAWL_HEADERS,
          timeoutMs: config.timeoutMs,
          maxBytes: config.maxPageBytes,
          policy,
        });
        if (res.status < 200 || res.status >= 300) {
          firstError ||= `HTTP ${res.status} for ${P.redactUrlSecrets(seed)}`;
          continue;
        }
        const { isHtml, mime } = isHtmlContentType(
          res.headers.get("content-type"),
        );
        if (!isHtml) {
          firstError ||= `Unsupported content-type "${mime || "unknown"}" for ${P.redactUrlSecrets(seed)}`;
          continue;
        }
        reachableCount += 1;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        firstError ||= P.redactUrlSecrets(msg);
      }
    }
    const seedCount = config.seedUrls.length;
    if (reachableCount < seedCount) {
      return {
        ok: false,
        message: P.redactUrlSecrets(
          firstError ||
            `Only ${reachableCount}/${seedCount} seed URL(s) reachable.`,
        ),
        details: {
          seedCount,
          reachableCount,
          failedCount: seedCount - reachableCount,
          allowedHosts: scope.effectiveHosts,
        },
      };
    }
    return {
      ok: true,
      message: `Verified ${reachableCount}/${seedCount} seed URL(s).`,
      details: {
        seedCount,
        reachableCount,
        allowedHosts: scope.effectiveHosts,
      },
    };
  },

  async listResources() {
    return [];
  },

  async fetchChanges(config, cursor, mode, write) {
    const scope = buildCrawlScope(config);
    const policy = (hopUrl: URL) => {
      const violation = checkUrlScopeViolation(hopUrl, scope);
      if (violation) throw new Error(violation);
    };
    const prevItems: Record<string, string> = {};
    if (
      P.isRecord(cursor) &&
      cursor.version === 1 &&
      P.isRecord(cursor.items)
    ) {
      for (const [k, v] of Object.entries(cursor.items)) {
        if (k && typeof v === "string") prevItems[k] = v;
      }
    }
    const sortedSeeds = sortedUnique(
      config.seedUrls.map((s) => canonicalizeCrawlUrl(s).toString()),
    );
    const enqueuedOrVisited = new Set<string>(sortedSeeds);
    const visitedCanonicalDestinations = new Set<string>();
    const nextCursorItems: Record<string, string> = {};
    const allCurrentUris: string[] = [];
    const pendingAdded: P.ExternalSyncItem[] = [];
    const pendingUpdated: P.ExternalSyncItem[] = [];
    const flushBatch = async (force = false) => {
      if (!write) return;
      if (
        !force &&
        pendingAdded.length + pendingUpdated.length < STREAM_BATCH_SIZE
      ) {
        return;
      }
      if (pendingAdded.length === 0 && pendingUpdated.length === 0) return;
      await write({
        added: pendingAdded.splice(0),
        updated: pendingUpdated.splice(0),
      });
    };

    let currentLevel = [...sortedSeeds];
    let attempted = 0;
    let skipped = 0;
    let usableSeeds = 0;
    let transientFailure = false;
    let budgetExhaustedWithFrontier = false;
    let firstSeedError = "";

    for (
      let depth = 0;
      depth <= config.maxDepth && currentLevel.length > 0;
      depth += 1
    ) {
      const nextLevelSet = new Set<string>();
      for (let i = 0; i < currentLevel.length; i += 1) {
        const url = currentLevel[i]!;
        if (visitedCanonicalDestinations.has(url)) continue;
        if (attempted >= config.maxPages) {
          const hasUnvisitedInLevel = currentLevel
            .slice(i)
            .some((u) => !visitedCanonicalDestinations.has(u));
          if (hasUnvisitedInLevel) {
            budgetExhaustedWithFrontier = true;
            if (depth === 0) {
              transientFailure = true;
              firstSeedError ||= `Page budget (${config.maxPages}) exhausted before fetching all seed URLs.`;
            }
          }
          break;
        }
        attempted += 1;
        let res: P.SafeFetchWithPolicyResult;
        try {
          res = await P.safeFetchWithPolicy(url, {
            headers: CRAWL_HEADERS,
            timeoutMs: config.timeoutMs,
            maxBytes: config.maxPageBytes,
            policy,
          });
        } catch (err) {
          transientFailure = true;
          if (depth === 0 && !firstSeedError) {
            firstSeedError = P.redactUrlSecrets(
              err instanceof Error ? err.message : String(err),
            );
          }
          continue;
        }
        if (res.status < 200 || res.status >= 300) {
          if (depth === 0) {
            transientFailure = true;
            firstSeedError ||= `HTTP ${res.status} for ${P.redactUrlSecrets(url)}`;
          } else if (res.status !== 404 && res.status !== 410) {
            transientFailure = true;
          }
          continue;
        }
        const { isHtml, mime } = isHtmlContentType(
          res.headers.get("content-type"),
        );
        if (!isHtml) {
          if (depth === 0) {
            transientFailure = true;
            firstSeedError ||= `Unsupported content-type "${mime || "unknown"}" for ${P.redactUrlSecrets(url)}`;
          }
          continue;
        }
        let parsedFinal: URL;
        try {
          parsedFinal = canonicalizeCrawlUrl(res.finalUrl);
          if (checkUrlScopeViolation(parsedFinal, scope)) {
            transientFailure = true;
            if (depth === 0) {
              firstSeedError ||= `Redirect target outside crawl scope for ${P.redactUrlSecrets(url)}`;
            }
            continue;
          }
        } catch (err) {
          transientFailure = true;
          if (depth === 0 && !firstSeedError) {
            firstSeedError = P.redactUrlSecrets(
              err instanceof Error ? err.message : String(err),
            );
          }
          continue;
        }
        const html = new TextDecoder("utf-8", { fatal: false }).decode(
          res.body,
        );
        const markdown = htmlToMarkdown(html).trim();
        const {
          title: extractedTitle,
          hrefs,
          visibleText,
        } = extractHtmlSignals(html);
        const meaningfulMarkdown = markdown.replace(/[#*\-_>`~\s]/gu, "");
        if (!visibleText || !meaningfulMarkdown) {
          if (depth === 0) {
            transientFailure = true;
            firstSeedError ||= `Empty HTML content for ${P.redactUrlSecrets(url)}`;
          }
          continue;
        }
        const canonicalFinal = parsedFinal.toString();
        enqueuedOrVisited.add(canonicalFinal);
        if (visitedCanonicalDestinations.has(canonicalFinal)) {
          if (depth === 0) usableSeeds += 1;
          continue;
        }
        visitedCanonicalDestinations.add(canonicalFinal);
        if (depth === 0) usableSeeds += 1;
        if (depth < config.maxDepth) {
          for (const rawHref of hrefs) {
            const trimmedHref = rawHref.trim();
            if (!trimmedHref || trimmedHref.startsWith("#")) continue;
            const candidate = P.tryOr(
              () => canonicalizeCrawlUrl(trimmedHref, canonicalFinal),
              null,
            );
            if (!candidate) continue;
            if (checkUrlScopeViolation(candidate, scope) !== null) continue;
            const candidateStr = candidate.toString();
            if (
              !enqueuedOrVisited.has(candidateStr) &&
              !visitedCanonicalDestinations.has(candidateStr)
            ) {
              enqueuedOrVisited.add(candidateStr);
              nextLevelSet.add(candidateStr);
            }
          }
        }

        const publishedUrl = P.sanitizePublishedUrl(canonicalFinal);
        const parsedPublished = new URL(publishedUrl);
        const pageTitle = (
          extractedTitle || fallbackTitleForUrl(parsedPublished)
        ).slice(0, 200);
        const digest = P.hashContent(canonicalFinal);
        const contentHash = P.hashContent(markdown);
        nextCursorItems[digest] = contentHash;
        allCurrentUris.push(publishedUrl);

        const prevHash = prevItems[digest];
        if (
          mode === "incremental" &&
          prevHash !== undefined &&
          prevHash === contentHash
        ) {
          skipped += 1;
          continue;
        }

        const item: P.ExternalSyncItem = {
          externalUri: publishedUrl,
          filename: buildCrawlFilename(parsedFinal, digest),
          title: pageTitle,
          content: markdown,
          contentHash,
          mimeType: "text/markdown",
          metadata: {
            provider: "web-crawl",
            connectorType: "web-crawl",
            url: publishedUrl,
            host: parsedPublished.host.toLowerCase(),
            pathname: parsedPublished.pathname,
            depth,
            title: pageTitle,
            contentType: mime,
          },
        };
        if (prevHash !== undefined) pendingUpdated.push(item);
        else pendingAdded.push(item);
        await flushBatch();
      }

      if (budgetExhaustedWithFrontier) break;
      const nextLevel = [...nextLevelSet]
        .filter((u) => !visitedCanonicalDestinations.has(u))
        .sort(lexCompare);
      if (nextLevel.length > 0 && attempted >= config.maxPages) {
        budgetExhaustedWithFrontier = true;
        break;
      }
      currentLevel = nextLevel;
    }

    if (usableSeeds === 0) {
      throw new Error(
        P.redactUrlSecrets(
          firstSeedError
            ? `Web crawl failed: no usable seed URL could be fetched (${firstSeedError}).`
            : "Web crawl failed: no usable seed URL could be fetched.",
        ),
      );
    }

    await flushBatch(true);

    const truncationReason: "page_budget" | "transient_failure" | undefined =
      transientFailure
        ? "transient_failure"
        : budgetExhaustedWithFrontier
          ? "page_budget"
          : undefined;
    const truncated = truncationReason !== undefined;
    if (truncated) {
      return {
        added: pendingAdded,
        updated: pendingUpdated,
        deleted: [],
        skipped,
        nextCursor: cursor,
        truncated: true,
        truncationReason,
        totalDiscovered: enqueuedOrVisited.size,
      };
    }
    return {
      added: pendingAdded,
      updated: pendingUpdated,
      deleted: [],
      presentExternalUris: [...new Set(allCurrentUris)],
      skipped,
      nextCursor: { version: 1, items: nextCursorItems },
      truncated: false,
      totalDiscovered: enqueuedOrVisited.size,
    };
  },
};
