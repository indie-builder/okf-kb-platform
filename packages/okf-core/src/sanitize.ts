import { stringify } from "yaml";
import * as FM from "./frontmatter.js";
import { maskMarkdownCodeAndComments } from "./markdown.js";
const INVIS_RE =
  /(?:[\u00ad\u061c\u180e\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff\u{e0000}-\u{e007f}]|\u034f|\u200d)/gu;
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/gu;
const ALNUM_WORD_RE = /[\p{L}\p{N}]+/gu;
const LOWER_CH = /\p{Ll}/u;
const UPPER_CH = /\p{Lu}/u;
const DIGIT_CH = /\d/u;
const LOCAL_PATH_RE =
  /(?:\/usr\/local\/[a-zA-Z0-9._-]+\/home\/[a-zA-Z0-9._-]+|\/(?:home|Users|users)\/[a-zA-Z0-9._-]+)(?:\/[^\s"'`)\]>]*)?|[A-Za-z]:\\Users\\[a-zA-Z0-9._-]+(?:\\[^\s"'`)\]>]*)?/gu;
const MD_EXT_LINK_RE = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/gu;
const BARE_URL_RE = /(^|[\s(])(https?:\/\/[^\s)`<>]+)/gmu;
const EMAIL_RE = /\b[a-zA-Z0-9._%+-]+@([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/gu;
const AWS_ACCT_RE = /\b(\d{12})\b/gu;
const PRIVATE_PATH_FRAGS = [
  "raw/",
  "wiki/entities/",
  "entities/",
  "wiki/sources/",
  "sources/",
  "wiki/synthesis/",
  "synthesis/",
  "wiki/skill-impact",
  "/home/",
  "/users/",
  "/usr/local/",
];
const EPISTEMIC_FM_KEYS = [
  "x-kc-corroborates",
  "x-kc-complements",
  "x-kc-extends",
  "x-kc-contradicts",
  "x-kc-supersedes",
  "corroborates",
  "complements",
  "extends",
  "contradicts",
  "supersedes",
] as const;
const MERMAID_DIRS = new Set(["TB", "TD", "BT", "LR", "RL"]);
const SYNTHETIC_AWS_ACCOUNTS = new Set([
  "000000000000",
  "111111111111",
  "111122223333",
  "222233334444",
  "333344445555",
  "444455556666",
  "999988887777",
  "123456789012",
]);
const SAFE_EMAIL_DOMAINS = new Set([
  "example.com",
  "example.org",
  "example.net",
]);
const SAFE_HUMAN_HANDLES = new Set(["cloud-ce", "ce-name", "author"]);
export const DEFAULT_ALLOWED_EXTERNAL_DOMAINS = [
  "cloud.google.com",
  "developers.google.com",
  "github.com",
  "arxiv.org",
  "okf.md",
] as const;
export const DEFAULT_ENTITY_ANONYMIZATIONS: Readonly<Record<string, string>> = {
  AcmeCorp: "Enterprise Commercial Account",
  Northwind: "Global Retail & Supply Chain Enterprise",
  Contoso: "Multinational Financial Services Institution",
  Fabrikam: "Industrial Manufacturing Conglomerate",
};
const PROTECTED_TECH_WORDS = new Set([
  ..."cloud google aws azure gcp spanner alloydb bigquery kubernetes gke gce gcs adk mcp a2a okf kafka spark redis postgres postgresql mysql oracle sap enterprise global national regional general united american northern southern eastern western central federal public private digital modern open core bank banking financial finance insurance retail health healthcare energy utility telecom media group corp corporation inc llc ltd company industries holdings partners solutions technologies system systems service services platform data security network server database storage compute agent agents model armor migration center workstations vertex gemini apigee memorystore react tauri obsidian".split(
    " ",
  ),
  "cloud spanner",
  "alloydb for postgresql",
  "cloud sql",
  "cloud run",
  "cloud storage",
  "cloud kms",
  "cloud workstations",
  "cloud pub/sub",
  "pub/sub",
  "vertex ai",
  "apigee api management",
  "google kubernetes engine",
  "database migration service",
  "migration center",
  "security command center",
  "model armor",
]);
const BLOCKED_SECRET_RULES: readonly [string, RegExp][] = [
  ["Google API Key", /\bAIza[0-9A-Za-z_-]{20,}\b/gu],
  ["Google OAuth Token", /\bya29\.[0-9A-Za-z_-]+/gu],
  [
    "GitHub Token",
    /\b(?:gh[pousr]_[0-9A-Za-z]{20,}|github_pat_[0-9A-Za-z_]{20,})\b/gu,
  ],
  ["GitLab Token", /\bglpat-[A-Za-z0-9_-]{20,}\b/gu],
  ["Anthropic API Key", /\bsk-ant-[A-Za-z0-9_-]{20,}\b/gu],
  ["OpenAI API Key", /\bsk-(?!ant-)(?:proj-)?[A-Za-z0-9_-]{24,}\b/gu],
  ["AWS Access Key ID", /\bAKIA[0-9A-Z]{16}\b/gu],
  ["Private Key Header", /-----BEGIN [A-Z ]*PRIVATE KEY-----/gu],
  [
    "Private Google Docs/Sheets URL",
    /docs\.google\.com\/(?:spreadsheets|document)\/d\/[a-zA-Z0-9_-]{20,}/gu,
  ],
  ["GCS Bucket URI", /gs:\/\/[a-z0-9._-]+/gu],
  ["Internal Bug Reference", /\bb\/\d{6,}\b/gu],
  ["Internal Changelist Reference", /\bcl\/\d{6,}\b/gu],
  ["Internal Go Link", /(?<![/.\w])go\/(?!no-go\b)[a-z0-9_-]+\b/gu],
];
const BLOCKED_HR_RULES: readonly [string, RegExp][] = [
  ["Performance & Business Impact", /\bPerformance & Business Impact\b/giu],
  ["performance rating", /\bperformance rating\b/giu],
  ["promo packet", /\bpromo packet\b/giu],
  ["base salary", /\bbase salary\b/giu],
  [
    "compensation keyword",
    /\b(?:total|base|executive|employee|annual|target)\s+compensation\b/giu,
  ],
  ["peer bonus", /\bpeer bonus\b/giu],
  ["discretionary bonus", /\bdiscretionary bonus\b/giu],
];
export interface SanitizePatternOptions {
  entityReplacements?: Readonly<Record<string, string>>;
  customDenylist?: readonly string[];
  allowedDomains?: readonly string[];
}
export interface SanitizePatternReport {
  sanitizedMarkdown: string;
  blocked: boolean;
  findings: string[];
  replacementsApplied: number;
}
function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}
function splitCamelParts(word: string): string[] {
  const chars = Array.from(word);
  if (chars.length <= 1) return [word];
  const parts: string[] = [];
  let start = 0;
  for (let i = 1; i < chars.length; i += 1) {
    const prev = chars[i - 1]!;
    const curr = chars[i]!;
    const next = chars[i + 1];
    if (
      (LOWER_CH.test(prev) && UPPER_CH.test(curr)) ||
      (DIGIT_CH.test(prev) && UPPER_CH.test(curr)) ||
      (UPPER_CH.test(prev) &&
        UPPER_CH.test(curr) &&
        next !== undefined &&
        LOWER_CH.test(next))
    ) {
      parts.push(chars.slice(start, i).join(""));
      start = i;
    }
  }
  parts.push(chars.slice(start).join(""));
  return parts;
}
export function expandEntityAnonymizationVariants(
  entities: Readonly<Record<string, string>>,
): Record<string, string> {
  const expanded: Record<string, string> = {};
  for (const [name, archetype] of Object.entries(entities)) {
    const trimmed = name.trim();
    if (!trimmed || PROTECTED_TECH_WORDS.has(trimmed.toLowerCase())) continue;
    expanded[trimmed] = archetype;
  }
  for (const [name, archetype] of Object.entries({ ...expanded })) {
    const words = name.match(ALNUM_WORD_RE) ?? [];
    const parts = words.length === 1 ? splitCamelParts(words[0]!) : words;
    if (parts.length >= 2) {
      for (const joined of [
        parts.join("-"),
        parts.join("_"),
        parts.join(""),
        parts.join(" "),
      ]) {
        if (
          joined.length >= 2 &&
          !PROTECTED_TECH_WORDS.has(joined.toLowerCase()) &&
          !(joined in expanded)
        ) {
          expanded[joined] = archetype;
        }
      }
      const first = parts[0]!;
      if (
        first.length >= 4 &&
        !PROTECTED_TECH_WORDS.has(first.toLowerCase()) &&
        !(first in expanded)
      ) {
        expanded[first] = archetype;
      }
    }
  }
  return expanded;
}
function buildEntityRegex(name: string): RegExp {
  const parts = name.trim().split(/\s+/u).filter(Boolean);
  if (!parts.length) return /$^/u;
  const body = parts.map(escapeRegex).join("\\s+");
  return new RegExp(
    `(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])`,
    name.length <= 3 ? "gu" : "giu",
  );
}
function isPrivateRef(value: unknown, entityNames: readonly string[]): boolean {
  const text = FM.decodeSafe(
    typeof value === "string" ? value : JSON.stringify(value ?? ""),
  );
  const low = text.toLowerCase();
  if (PRIVATE_PATH_FRAGS.some((frag) => low.includes(frag))) return true;
  if (new RegExp(LOCAL_PATH_RE.source, "u").test(text)) return true;
  const dehyphen = text.replace(/[-_/]+/gu, " ");
  for (const name of entityNames) {
    if (name.length <= 3 && MERMAID_DIRS.has(name)) continue;
    const re = buildEntityRegex(name);
    if (re.test(text) || re.test(dehyphen)) return true;
  }
  return false;
}
function isAllowedHttpsUrl(
  url: string,
  allowedDomains: readonly string[],
): boolean {
  if (!url.startsWith("https://")) return false;
  const m = /^https:\/\/([^/:\s]+)/iu.exec(url);
  const host = m?.[1]?.toLowerCase() ?? "";
  if (!host) return false;
  return allowedDomains.some((raw) => {
    const d = raw.trim().toLowerCase();
    return Boolean(d) && (host === d || host.endsWith(`.${d}`));
  });
}
const defangUrl = (url: string) =>
  url.replace(/^https:\/\//iu, "hxxps://").replace(/^http:\/\//iu, "hxxp://");
function computeShadowView(text: string): string {
  return text
    .normalize("NFKC")
    .replace(HTML_COMMENT_RE, "")
    .replace(INVIS_RE, "");
}
export function sanitizePatternMarkdown(
  markdown: string,
  options: SanitizePatternOptions = {},
): SanitizePatternReport {
  const allowedDomains =
    options.allowedDomains ?? DEFAULT_ALLOWED_EXTERNAL_DOMAINS;
  const rawEntities: Record<string, string> = {
    ...DEFAULT_ENTITY_ANONYMIZATIONS,
    ...(options.entityReplacements ?? {}),
  };
  for (const item of options.customDenylist ?? []) {
    const clean = item.trim();
    if (clean && !(clean in rawEntities))
      rawEntities[clean] = "Enterprise Account";
  }
  const archetypes = expandEntityAnonymizationVariants(rawEntities);
  const entityNames = Object.keys(archetypes).sort(
    (a, b) => b.length - a.length,
  );
  const lowerArchetypes = new Map(
    entityNames
      .filter((k) => k.length > 3)
      .map((k) => [k.toLowerCase(), archetypes[k]!]),
  );
  const findings: string[] = [];
  let replacementsApplied = 0;
  let working = markdown;
  const comments = working.match(HTML_COMMENT_RE);
  if (comments?.length) {
    working = working.replace(HTML_COMMENT_RE, "");
    replacementsApplied += comments.length;
  }
  const invis = working.match(INVIS_RE);
  if (invis?.length) {
    working = working.replace(INVIS_RE, "");
    replacementsApplied += invis.length;
  }
  const { block } = FM.splitFrontmatter(working);
  if (block !== undefined) {
    const fm = FM.parseFrontmatterBlock(block);
    if (fm) {
      if (FM.has(fm, "sources")) {
        const sources = FM.asRecArr(fm.sources);
        const rawList = Array.isArray(fm.sources) ? fm.sources : [fm.sources];
        const kept = sources.filter((s) => !isPrivateRef(s, entityNames));
        const dropped = rawList.length - kept.length;
        if (dropped > 0) {
          working = FM.setOkfSources(working, kept);
          replacementsApplied += dropped;
        }
      }
      for (const epKey of EPISTEMIC_FM_KEYS) {
        if (!FM.has(fm, epKey)) continue;
        const vals = FM.readTags(fm[epKey], true);
        const kept = vals.filter((v) => !isPrivateRef(v, entityNames));
        if (kept.length !== vals.length) {
          replacementsApplied += vals.length - kept.length;
          if (!kept.length) {
            working = FM.removeFrontmatterField(working, epKey);
          } else if (kept.length === 1 && !Array.isArray(fm[epKey])) {
            working = FM.setFrontmatterField(working, epKey, kept[0]!);
          } else {
            const cur = FM.splitFrontmatter(working);
            const curFm = FM.parseFrontmatterBlock(cur.block) ?? {};
            const nextFm = { ...curFm, [epKey]: kept };
            working = `---\n${stringify(nextFm, { lineWidth: 0 }).trimEnd()}\n---\n${cur.body}`;
          }
        }
      }
      const verified = FM.asRecArr(fm.verified);
      if (verified.length) {
        let verChanged = false;
        const nextVer = verified.map((e) => {
          if (typeof e.by === "string" && e.by.trim().startsWith("human:")) {
            const handle = e.by.trim().slice(6);
            if (handle && !SAFE_HUMAN_HANDLES.has(handle)) {
              verChanged = true;
              replacementsApplied += 1;
              return { ...e, by: "human:cloud-ce" };
            }
          }
          return e;
        });
        if (verChanged) working = FM.setOkfVerified(working, nextVer);
      }
      if (
        FM.isRecord(fm.generated) &&
        typeof fm.generated.by === "string" &&
        fm.generated.by.trim().startsWith("human:")
      ) {
        const handle = fm.generated.by.trim().slice(6);
        if (handle && !SAFE_HUMAN_HANDLES.has(handle)) {
          working = FM.setGeneratedEvent(
            working,
            "human:cloud-ce",
            typeof fm.generated.at === "string" ? fm.generated.at : undefined,
          );
          replacementsApplied += 1;
        }
      }
    }
  }
  const afterFm = FM.splitFrontmatter(working);
  const fmPrefix =
    afterFm.block !== undefined
      ? working.slice(0, working.length - afterFm.body.length)
      : "";
  const { masked: bodyMasked, restore: restoreBody } =
    maskMarkdownCodeAndComments(afterFm.body);
  let bodyWork = bodyMasked.replace(
    /\[\[([^\]\n]+?)\\+\|([^\]\n]+?)\]\]/gu,
    "[[$1|$2]]",
  );
  bodyWork = bodyWork.replace(
    /\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/gu,
    (full, tRaw: string, aRaw?: string) => {
      const target = tRaw.trim().replace(/^["']|["']$/gu, "");
      const alias = aRaw?.trim().replace(/^["']|["']$/gu, "");
      const norm = target.replace(/^\/+/u, "");
      const low = norm.toLowerCase();
      const stem = (norm.split("#", 1)[0] ?? "")
        .replace(/\.md$/iu, "")
        .split("/")
        .pop()!
        .trim();
      const lookupArch = (cand?: string) => {
        if (!cand) return undefined;
        return (
          archetypes[cand] ??
          (cand.length > 3
            ? lowerArchetypes.get(cand.toLowerCase())
            : undefined)
        );
      };
      if (low.startsWith("wiki/entities/") || low.startsWith("entities/")) {
        replacementsApplied += 1;
        return (
          lookupArch(stem) ??
          lookupArch(alias) ??
          "Enterprise Commercial Account"
        );
      }
      if (
        low.startsWith("raw/") ||
        low.startsWith("wiki/sources/") ||
        low.startsWith("sources/") ||
        low.startsWith("wiki/synthesis/") ||
        low.startsWith("synthesis/") ||
        low.startsWith("wiki/skill-impact")
      ) {
        replacementsApplied += 1;
        return alias || stem;
      }
      const directArch = lookupArch(stem) ?? lookupArch(alias);
      if (directArch) {
        replacementsApplied += 1;
        return directArch;
      }
      return full;
    },
  );
  for (const name of entityNames) {
    if (name.length <= 3 && MERMAID_DIRS.has(name)) continue;
    const re = buildEntityRegex(name);
    const replacement = archetypes[name]!;
    bodyWork = bodyWork.replace(re, () => {
      replacementsApplied += 1;
      return replacement;
    });
  }
  bodyWork = bodyWork.replace(
    MD_EXT_LINK_RE,
    (full, label: string, url: string) => {
      if (isAllowedHttpsUrl(url, allowedDomains)) return full;
      replacementsApplied += 1;
      return `${label} (\`${defangUrl(url)}\`)`;
    },
  );
  bodyWork = bodyWork.replace(
    BARE_URL_RE,
    (full, prefix: string, rawUrl: string) => {
      const url = rawUrl.replace(/[.,;:]+$/u, "");
      const trailing = rawUrl.slice(url.length);
      if (isAllowedHttpsUrl(url, allowedDomains)) return full;
      replacementsApplied += 1;
      return `${prefix}\`${defangUrl(url)}\`${trailing}`;
    },
  );
  let sanitizedMarkdown = `${fmPrefix}${restoreBody(bodyWork)}`;
  sanitizedMarkdown = sanitizedMarkdown.replace(LOCAL_PATH_RE, (matched) => {
    replacementsApplied += 1;
    if (matched.startsWith("/usr/local/")) {
      const rest = matched.split("/").slice(6).join("/");
      return rest ? `/workspace/${rest}` : "/workspace";
    }
    if (matched.startsWith("/")) {
      const rest = matched.split("/").slice(3).join("/");
      return rest ? `/workspace/${rest}` : "/workspace";
    }
    const rest = matched.split("\\").slice(3).join("/");
    return rest ? `/workspace/${rest}` : "/workspace";
  });
  const shadow = computeShadowView(sanitizedMarkdown);
  const variants =
    shadow === sanitizedMarkdown
      ? [{ text: sanitizedMarkdown, isShadow: false }]
      : [
          { text: sanitizedMarkdown, isShadow: false },
          { text: shadow, isShadow: true },
        ];
  const seenSig = new Set<string>();
  const addFinding = (sig: string, msg: string, isShadow: boolean) => {
    if (seenSig.has(sig)) return;
    seenSig.add(sig);
    findings.push(isShadow ? `${msg} [shadow_view]` : msg);
  };
  for (const { text, isShadow } of variants) {
    for (const [label, re] of BLOCKED_SECRET_RULES) {
      for (const m of text.matchAll(re)) {
        addFinding(
          `secret:${label}:${m[0]}`,
          `Blocked ${label} detected.`,
          isShadow,
        );
      }
    }
    for (const [label, re] of BLOCKED_HR_RULES) {
      for (const m of text.matchAll(re)) {
        addFinding(
          `hr:${label}:${m[0].toLowerCase()}`,
          `Blocked HR/compensation keyword detected: ${label}.`,
          isShadow,
        );
      }
    }
    for (const m of text.matchAll(AWS_ACCT_RE)) {
      const acct = m[1]!;
      if (!SYNTHETIC_AWS_ACCOUNTS.has(acct)) {
        addFinding(
          `aws_acct:${acct}`,
          `Non-allowlisted 12-digit AWS account ID detected: ${acct}.`,
          isShadow,
        );
      }
    }
    for (const m of text.matchAll(LOCAL_PATH_RE)) {
      addFinding(
        `path:${m[0]}`,
        `Unredacted local workstation path detected: ${m[0]}.`,
        isShadow,
      );
    }
    for (const m of text.matchAll(EMAIL_RE)) {
      const domain = m[1]!.toLowerCase();
      if (!SAFE_EMAIL_DOMAINS.has(domain)) {
        addFinding(
          `email:${m[0].toLowerCase()}`,
          `Non-synthetic email address detected: ${m[0]}.`,
          isShadow,
        );
      }
    }
    for (const name of entityNames) {
      if (name.length <= 3 && MERMAID_DIRS.has(name)) continue;
      const re = buildEntityRegex(name);
      for (const m of text.matchAll(re)) {
        addFinding(
          `entity:${name.toLowerCase()}`,
          `Unredacted denylisted entity detected: "${m[0]}".`,
          isShadow,
        );
      }
    }
  }
  return {
    sanitizedMarkdown,
    blocked: findings.length > 0,
    findings,
    replacementsApplied,
  };
}
