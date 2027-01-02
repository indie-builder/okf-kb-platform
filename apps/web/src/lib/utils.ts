import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

const graphemeSegmenter = new Intl.Segmenter(undefined, {
  granularity: "grapheme",
});
const tokenNumberFormatter = new Intl.NumberFormat("en-US");
const CJK_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const NAME_SUFFIX_RE = /^(?:jr|sr|ii|iii)$/iu;

function graphemes(text: string): string[] {
  return Array.from(graphemeSegmenter.segment(text), (s) => s.segment);
}

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export function formatShortcut(key: string): string {
  const isMac =
    typeof navigator !== "undefined" &&
    /Mac|iPhone|iPad/.test(navigator.platform);
  return isMac ? `⌘${key}` : `Ctrl ${key}`;
}

export function formatInitials(
  name?: string | null,
  email?: string | null,
): string {
  const clean = (value: string) =>
    value
      .normalize("NFC")
      .replace(/[(\uFF08][^)\uFF09]*[)\uFF09]?/gu, "")
      .trim();
  const source =
    (name ? clean(name) : "") ||
    (email ? clean(email.trim().split("@")[0] ?? email) : "");
  if (!source) return "?";
  const cjk = graphemes(source).filter((g) => CJK_RE.test(g));
  if (cjk.length > 0) return cjk.slice(0, 2).join("");
  const rawTokens = source.split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
  const filtered = rawTokens.filter((token) => !NAME_SUFFIX_RE.test(token));
  const tokens = filtered.length > 0 ? filtered : rawTokens;
  if (tokens.length >= 2) {
    const first = graphemes(tokens[0] ?? "")[0] ?? "";
    const last = graphemes(tokens[tokens.length - 1] ?? "")[0] ?? "";
    return `${first}${last}`.toUpperCase();
  }
  if (tokens.length === 1) {
    return graphemes(tokens[0] ?? "")
      .slice(0, 2)
      .join("")
      .toUpperCase();
  }
  const fallback = graphemes(source).filter((g) => !/^\s+$/u.test(g));
  return fallback.length > 0 ? fallback.slice(0, 1).join("") : "?";
}

export function formatTokenCount(count: number): string {
  if (!Number.isFinite(count)) return "0";
  return tokenNumberFormatter.format(Math.max(0, Math.round(count)));
}

export function middleTruncate(text: string, maxLen = 44): string {
  if (maxLen <= 0) return "";
  const chars = graphemes(text);
  if (chars.length <= maxLen) return text;
  if (maxLen === 1) return "…";
  const budget = maxLen - 1;
  const head = Math.ceil(budget / 2);
  const tail = budget - head;
  if (tail === 0) return `${chars.slice(0, head).join("")}…`;
  return `${chars.slice(0, head).join("")}…${chars.slice(-tail).join("")}`;
}
