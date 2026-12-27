import type { KbQaMessage } from "./types.js";

export type QueryRewriteResult = {
  original: string;
  rewritten: string;
  wasRewritten: boolean;
  contextTerms: string[];
};

const MAX_REWRITTEN_CHARS = 400;
const MAX_CONTEXT_TERMS = 8;

const ZH_EXPLICIT_COREF_RE =
  /(?:它的|它|这个|那个|上面|刚才|前者|后者|这几个)/u;
const ZH_FOLLOWUP_CUE_RE = /(?:默认|怎么配|怎么用|为什么|报错|超时|区别)/u;
const ZH_SHORT_FOLLOWUP_PREFIX_RE = /^(?:那|还有|如果|怎么|能否|支持吗)/u;

const EN_EXPLICIT_COREF_RE =
  /\b(?:it|its|this|that|they|them|their|those|these|above|previous|same)\b/iu;
const EN_SHORT_FOLLOWUP_PREFIX_RE =
  /^(?:and\s|what about\b|how about\b|why\s|how do i configure\b)/iu;

const PATH_TOKEN_RE =
  /(?:repo:\/\/(?:[a-zA-Z0-9_.-]+\/)*[a-zA-Z0-9_.-]+|(?:[a-z0-9_.-]+\/)+[a-zA-Z0-9_.-]+)(?:#[a-zA-Z0-9_.-]+)?/gu;
const FILE_TOKEN_RE =
  /\b[a-zA-Z0-9_-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|md|mdx|json|yml|yaml|sql|toml|sh|go|rs|java|cpp|h)\b/gu;
const INLINE_CODE_RE = /`([^`\r\n]{2,60})`/gu;
const CODE_IDENT_RE =
  /\b(?:[A-Z]{2,}(?:_[A-Z0-9]+)+|[a-z]+(?:[A-Z][a-z0-9]+)+|[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]+)+|[a-zA-Z][a-zA-Z0-9]*(?:_[a-zA-Z0-9]+)+|[a-zA-Z][a-zA-Z0-9]*(?:-[a-zA-Z0-9]+)+)\b/gu;
const EN_CAPITALIZED_PHRASE_RE =
  /\b[A-Z][a-zA-Z0-9]*(?:\s+[A-Z][a-zA-Z0-9]*){0,2}\b/gu;
const EN_WORD_RE = /\b[a-zA-Z][a-zA-Z0-9]{2,}\b/gu;
const CJK_RUN_RE = /[\u4e00-\u9fff]+/gu;

const ZH_FUNCTION_SPLIT_RE =
  /(?:介绍一下|解释一下|说明一下|告诉我|支持哪些|是什么|什么是|有哪些|有没有|怎么样|怎么配|怎么用|能不能|是不是|为什么|请问|想问|帮我|以及|或者|还是|如果|但是|不过|已经|主要|基本|相关|关于|针对|有关|具体|详细|目前|现在|一下|可以|需要|使用|支持|负责|用于|通过|进行|提供|包括|包含|属于|作为|哪些|什么|多少|怎样|怎么|如何|能否|是否|这个|那个|这些|那些|这几个|刚才|上面|前者|后者|默认|报错|区别|它的|它们|它|的|了|和|与|或|及|等|在|从|对|把|被|给|让|用|为|中|上|下|里|吗|呢|吧|啊|呀)/gu;

const EN_STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "these",
  "those",
  "they",
  "them",
  "their",
  "there",
  "here",
  "what",
  "when",
  "where",
  "which",
  "who",
  "whom",
  "whose",
  "why",
  "how",
  "does",
  "did",
  "done",
  "doing",
  "are",
  "was",
  "were",
  "been",
  "being",
  "have",
  "has",
  "had",
  "will",
  "would",
  "could",
  "should",
  "can",
  "may",
  "might",
  "must",
  "shall",
  "not",
  "but",
  "into",
  "onto",
  "about",
  "above",
  "below",
  "under",
  "over",
  "between",
  "through",
  "during",
  "before",
  "after",
  "also",
  "just",
  "only",
  "very",
  "more",
  "most",
  "some",
  "any",
  "all",
  "each",
  "other",
  "such",
  "than",
  "then",
  "same",
  "previous",
  "work",
  "works",
  "working",
  "use",
  "used",
  "using",
  "explain",
  "describe",
  "tell",
  "show",
  "give",
  "please",
  "help",
  "based",
  "indexed",
  "knowledge",
  "base",
  "supporting",
  "evidence",
  "freshness",
  "verification",
  "notice",
  "sources",
  "source",
  "page",
  "pages",
  "section",
  "sections",
  "true",
  "false",
  "null",
  "undefined",
  "yes",
  "none",
  "example",
  "examples",
  "details",
  "detail",
  "overview",
  "summary",
  "note",
  "notes",
  "question",
  "answer",
  "happens",
  "happen",
  "configure",
  "configured",
  "fails",
  "fail",
  "failed",
]);

const ZH_STOPWORDS = new Set([
  "问题",
  "方式",
  "方法",
  "内容",
  "信息",
  "情况",
  "时候",
  "东西",
  "方面",
  "部分",
  "地方",
  "这里",
  "那里",
  "上面",
  "下面",
  "刚才",
  "这个",
  "那个",
  "默认",
  "报错",
  "区别",
  "工作",
  "支持",
  "使用",
  "介绍",
  "说明",
  "解释",
  "如何",
  "怎么",
  "哪些",
  "什么",
  "知识库",
  "以下",
  "如下",
  "如下表",
  "根据",
  "参考",
  "来源",
  "证据",
  "提示",
  "注意",
]);

function hasFollowUpCue(question: string): boolean {
  const cjkCount = (question.match(/[\u4e00-\u9fff]/gu) ?? []).length;

  if (ZH_SHORT_FOLLOWUP_PREFIX_RE.test(question) && question.length <= 18) {
    return true;
  }

  if (EN_SHORT_FOLLOWUP_PREFIX_RE.test(question) && question.length <= 48) {
    return true;
  }

  if (ZH_EXPLICIT_COREF_RE.test(question)) {
    return cjkCount <= 60 && question.length <= 140;
  }

  if (EN_EXPLICIT_COREF_RE.test(question)) {
    return question.length <= 120;
  }

  if (ZH_FOLLOWUP_CUE_RE.test(question)) {
    return cjkCount <= 36 && question.length <= 64;
  }

  return false;
}

function stripMarkdownBoilerplate(text: string, isAssistant: boolean): string {
  let cleaned = text
    .replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/u, "")
    .replace(/```[\s\S]*?```/gu, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/gu, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, "$1")
    .replace(/\[\d+\]/gu, " ")
    .replace(/https?:\/\/\S+/gu, " ");

  if (isAssistant) {
    cleaned = cleaned
      .replace(/###\s*Supporting Evidence[\s\S]*$/iu, "")
      .replace(/^>\s*(?:Freshness|Verification)\s+notice:.*$/gmu, "")
      .replace(
        /^Based on the indexed knowledge base\s*\([^)]*\)\s*,?\s*/imu,
        "",
      );
  }

  return cleaned;
}

function cleanCandidate(raw: string): string {
  return raw
    .trim()
    .replace(/^[\s"'`.,:;!?()[\]{}<>《》「」『』【】、，。；：！？]+/u, "")
    .replace(/[\s"'`.,:;!?()[\]{}<>《》「」『』【】、，。；：！？]+$/u, "");
}

function isUsefulTerm(term: string): boolean {
  if (term.length < 2 || term.length > 64) {
    return false;
  }
  if (/^\d+(?:\.\d+)*$/u.test(term)) {
    return false;
  }
  if (/^[\u4e00-\u9fff]+$/u.test(term)) {
    return term.length >= 2 && term.length <= 12 && !ZH_STOPWORDS.has(term);
  }
  const lower = term.toLowerCase();
  if (EN_STOPWORDS.has(lower)) {
    return false;
  }
  const words = lower.split(/\s+/u).filter(Boolean);
  if (words.length > 1 && words.every((word) => EN_STOPWORDS.has(word))) {
    return false;
  }
  return /[a-zA-Z\u4e00-\u9fff]/u.test(term);
}

function extractCjkPhrases(text: string): string[] {
  const runs = text.match(CJK_RUN_RE) ?? [];
  return runs.flatMap((run) =>
    run
      .split(ZH_FUNCTION_SPLIT_RE)
      .map((part) => cleanCandidate(part))
      .filter((part) => isUsefulTerm(part)),
  );
}

function trimLeadingEnStopwords(phrase: string): string {
  const words = phrase.split(/\s+/u);
  let start = 0;
  while (start < words.length && EN_STOPWORDS.has(words[start].toLowerCase())) {
    start += 1;
  }
  let end = words.length;
  while (end > start && EN_STOPWORDS.has(words[end - 1].toLowerCase())) {
    end -= 1;
  }
  return words.slice(start, end).join(" ");
}

function extractTermsFromText(
  text: string,
  includeLowerWords: boolean,
): string[] {
  const results: string[] = [];

  for (const match of text.matchAll(PATH_TOKEN_RE)) {
    const cleaned = cleanCandidate(match[0]);
    if (isUsefulTerm(cleaned)) {
      results.push(cleaned);
    }
  }

  for (const match of text.matchAll(FILE_TOKEN_RE)) {
    const cleaned = cleanCandidate(match[0]);
    if (isUsefulTerm(cleaned)) {
      results.push(cleaned);
    }
  }

  for (const match of text.matchAll(INLINE_CODE_RE)) {
    const cleaned = cleanCandidate(match[1]);
    if (isUsefulTerm(cleaned) && !cleaned.includes(" ")) {
      results.push(cleaned);
    }
  }

  for (const match of text.matchAll(CODE_IDENT_RE)) {
    const cleaned = cleanCandidate(match[0]);
    if (isUsefulTerm(cleaned)) {
      results.push(cleaned);
    }
  }

  for (const match of text.matchAll(EN_CAPITALIZED_PHRASE_RE)) {
    const trimmed = trimLeadingEnStopwords(cleanCandidate(match[0]));
    if (isUsefulTerm(trimmed)) {
      results.push(trimmed);
    }
  }

  for (const phrase of extractCjkPhrases(text)) {
    results.push(phrase);
  }

  if (includeLowerWords) {
    for (const match of text.matchAll(EN_WORD_RE)) {
      const cleaned = cleanCandidate(match[0]);
      if (isUsefulTerm(cleaned)) {
        results.push(cleaned);
      }
    }
  }

  return results;
}

function extractAssistantAnchorTerms(content: string): string[] {
  const cleaned = stripMarkdownBoilerplate(content, true);
  const headings = Array.from(cleaned.matchAll(/^#{1,4}\s+(.+)$/gmu))
    .map((match) => cleanCandidate(match[1]))
    .filter((heading) => heading.length > 0)
    .slice(0, 3);

  const boldTerms = Array.from(cleaned.matchAll(/\*\*([^*\r\n]{2,48})\*\*/gu))
    .map((match) => cleanCandidate(match[1]))
    .filter((term) => isUsefulTerm(term))
    .slice(0, 4);

  const leadSnippet = cleaned
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
    .slice(0, 2)
    .join(" ")
    .slice(0, 260);

  return [
    ...headings.flatMap((heading) => extractTermsFromText(heading, false)),
    ...boldTerms,
    ...extractTermsFromText(leadSnippet, false),
  ];
}

function containsTerm(haystackLower: string, term: string): boolean {
  const needleLower = term.toLowerCase();
  if (/^[\u4e00-\u9fff]+$/u.test(needleLower)) {
    return haystackLower.includes(needleLower);
  }
  const escaped = needleLower.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  if (/^[a-z0-9]+$/u.test(needleLower)) {
    return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, "u").test(
      haystackLower,
    );
  }
  return haystackLower.includes(needleLower);
}

function deduplicateContextTerms(
  candidates: readonly string[],
  question: string,
): string[] {
  const questionLower = question.toLowerCase();
  const selected: string[] = [];

  for (const candidate of candidates) {
    if (selected.length >= MAX_CONTEXT_TERMS) {
      break;
    }
    if (!isUsefulTerm(candidate)) {
      continue;
    }
    if (containsTerm(questionLower, candidate)) {
      continue;
    }
    const duplicate = selected.some((existing) => {
      const existingLower = existing.toLowerCase();
      const candidateLower = candidate.toLowerCase();
      return (
        existingLower === candidateLower ||
        containsTerm(existingLower, candidate)
      );
    });
    if (duplicate) {
      continue;
    }
    selected.push(candidate);
  }

  return selected;
}

export function rewriteConversationalQuery(
  question: string,
  history?: readonly KbQaMessage[],
): QueryRewriteResult {
  const original = question.trim();

  if (!original || !history || history.length === 0) {
    return {
      original,
      rewritten: original,
      wasRewritten: false,
      contextTerms: [],
    };
  }

  if (!hasFollowUpCue(original)) {
    return {
      original,
      rewritten: original,
      wasRewritten: false,
      contextTerms: [],
    };
  }

  const recentUserTurns = history
    .filter((entry) => entry.role === "user" && entry.content.trim().length > 0)
    .slice(-2)
    .reverse();

  const lastAssistantTurn = [...history]
    .reverse()
    .find(
      (entry) => entry.role === "assistant" && entry.content.trim().length > 0,
    );

  const userCandidates = recentUserTurns.flatMap((entry) =>
    extractTermsFromText(stripMarkdownBoilerplate(entry.content, false), true),
  );

  const assistantCandidates = lastAssistantTurn
    ? extractAssistantAnchorTerms(lastAssistantTurn.content).slice(0, 6)
    : [];

  const deduped = deduplicateContextTerms(
    [...userCandidates, ...assistantCandidates],
    original,
  );

  if (deduped.length === 0) {
    return {
      original,
      rewritten: original,
      wasRewritten: false,
      contextTerms: [],
    };
  }

  const boundedQuestion = original.slice(0, MAX_REWRITTEN_CHARS);
  const usedTerms: string[] = [];
  let prefixLength = 0;

  for (const term of deduped) {
    const addedLength = (usedTerms.length === 0 ? 0 : 1) + term.length;
    if (
      prefixLength + addedLength + 1 + boundedQuestion.length >
      MAX_REWRITTEN_CHARS
    ) {
      break;
    }
    usedTerms.push(term);
    prefixLength += addedLength;
  }

  if (usedTerms.length === 0) {
    return {
      original,
      rewritten: original,
      wasRewritten: false,
      contextTerms: [],
    };
  }

  const rewritten = `${usedTerms.join(" ")} ${boundedQuestion}`;
  return {
    original,
    rewritten,
    wasRewritten: true,
    contextTerms: usedTerms,
  };
}
