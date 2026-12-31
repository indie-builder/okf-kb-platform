const BM25_STOP_OPS = new Set(["and", "or", "not", "near"]);
const INVIS_RE =
  /(?:[\u00ad\u061c\u180e\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff\u{e0000}-\u{e007f}]|\u034f|\u200d)/gu;
const ALNUM_WORD_RE = /[\p{L}\p{M}\p{N}]+/gu;
const NON_ASCII_RE = /[\u0080-\u{10ffff}]/u;
const LOWER_CH = /\p{Ll}/u;
const UPPER_CH = /\p{Lu}/u;
const DIGIT_CH = /\d/u;
const isValidBm25Tok = (tok: string): boolean => {
  if (!tok || BM25_STOP_OPS.has(tok)) return false;
  if (tok.length >= 2 || /^\d+$/u.test(tok)) return true;
  return NON_ASCII_RE.test(tok);
};
const foldLatinDiacritics = (word: string): string =>
  NON_ASCII_RE.test(word)
    ? word
        .normalize("NFKD")
        .replace(/\p{Mn}+/gu, "")
        .normalize("NFKC")
    : word;
const isCjkCp = (cp: number) => cp >= 0x2e80;
function pushBm25Tok(out: string[], lowTok: string, emitBigrams = true): void {
  if (isValidBm25Tok(lowTok)) out.push(lowTok);
  if (NON_ASCII_RE.test(lowTok)) {
    const folded = foldLatinDiacritics(lowTok).toLowerCase();
    if (folded !== lowTok && isValidBm25Tok(folded)) out.push(folded);
    if (emitBigrams) {
      const chars = Array.from(lowTok);
      if (chars.length > 2) {
        for (let i = 1; i < chars.length; i += 1) {
          const prev = chars[i - 1]!;
          const curr = chars[i]!;
          if (isCjkCp(prev.codePointAt(0)!) && isCjkCp(curr.codePointAt(0)!)) {
            out.push(`${prev}${curr}`);
          }
        }
      }
    }
  }
}
function splitCamelAndAcronym(word: string): string[] {
  const chars = Array.from(word);
  if (chars.length <= 1) return [word];
  const low = word.toLowerCase();
  if (word === low || word === word.toUpperCase() || /^\d+$/u.test(word))
    return [word];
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
export function tokenizeOkfBm25(text: string): string[] {
  if (!text) return [];
  const norm = NON_ASCII_RE.test(text)
    ? text.replace(INVIS_RE, "").normalize("NFKC")
    : text;
  const out: string[] = [];
  for (const m of norm.matchAll(ALNUM_WORD_RE)) {
    const raw = m[0];
    const low = raw.toLowerCase();
    if (BM25_STOP_OPS.has(low)) continue;
    const parts = splitCamelAndAcronym(raw);
    if (parts.length <= 1) {
      pushBm25Tok(out, low, true);
      continue;
    }
    pushBm25Tok(out, low, false);
    for (const part of parts) {
      const lp = part.toLowerCase();
      if (!BM25_STOP_OPS.has(lp)) pushBm25Tok(out, lp, true);
    }
  }
  return out;
}
