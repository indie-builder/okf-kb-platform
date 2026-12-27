export type ClientOkfWarningCode =
  "missing_frontmatter" | "dlp_leak" | "invalid_mermaid" | "table_escaped_pipe";

export interface ClientOkfWarning {
  code: ClientOkfWarningCode;
  message: string;
}

const FRONTMATTER_BLOCK =
  /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u;
const FRONTMATTER_TYPE_FIELD = /^type[ \t]*:[ \t]*\S+/mu;
const INVISIBLE_UNICODE_CHARS =
  /\u00ad|\u034f|\u061c|\u180e|\u200b|\u200c|\u200d|\u200e|\u200f|[\u202a-\u202e\u2060-\u2069\ufeff\u{e0000}-\u{e007f}]/gu;
const HTML_COMMENT = /<!--[\s\S]*?-->/gu;
const TABLE_ESCAPED_PIPE_WIKILINK = /\[\[[^\]]*\\\|[^\]]*\]\]/gu;

const DLP_RULES: ReadonlyArray<[string, RegExp]> = [
  [
    "本地路径",
    /(?<![a-zA-Z0-9._-])(?:\/Users\/[a-zA-Z0-9._-]+|\/home\/[a-zA-Z0-9._-]+)|[A-Za-z]:\\Users\\[a-zA-Z0-9._-]+/gu,
  ],
  ["GitHub 令牌", /(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/gu],
  ["GitLab 令牌", /glpat-[A-Za-z0-9_-]{20,}/gu],
  ["Anthropic 密钥", /sk-ant-[A-Za-z0-9_-]{20,}/gu],
  ["OpenAI 密钥", /sk-(?!ant-)(?:proj-)?[A-Za-z0-9_-]{24,}/gu],
  ["AWS 访问密钥", /\bAKIA[0-9A-Z]{16}\b/gu],
  ["Google API 密钥", /\bAIza[0-9A-Za-z_-]{35}\b/gu],
];

const MERMAID_HEADERS = new Set([
  "graph",
  "flowchart",
  "sequenceDiagram",
  "classDiagram",
  "stateDiagram",
  "stateDiagram-v2",
  "erDiagram",
  "gantt",
  "pie",
  "journey",
  "gitGraph",
  "mindmap",
  "timeline",
  "quadrantChart",
  "requirementDiagram",
  "C4Context",
  "C4Container",
  "C4Component",
  "C4Dynamic",
  "C4Deployment",
  "sankey-beta",
  "xychart-beta",
  "block-beta",
  "packet-beta",
  "architecture-beta",
  "kanban",
  "radar-beta",
]);

function hasUnbalancedDoubleQuotes(line: string): boolean {
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === "\\" && inQuotes) i += 1;
    else if (line[i] === '"') inQuotes = !inQuotes;
  }
  return inQuotes;
}

function validateMermaidBlock(
  idx: number,
  lines: readonly string[],
): ClientOkfWarning[] {
  const warnings: ClientOkfWarning[] = [];
  const meaningful: Array<{ lineNo: number; trimmed: string }> = [];
  let inDirective = false;

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    if (inDirective) {
      if (trimmed.includes("}%%")) inDirective = false;
      continue;
    }
    if (trimmed.startsWith("%%{")) {
      if (!trimmed.includes("}%%")) inDirective = true;
      continue;
    }
    if (!trimmed.startsWith("%%")) meaningful.push({ lineNo: i + 1, trimmed });
  }

  let start = 0;
  if (meaningful[0]?.trimmed === "---") {
    const close = meaningful.findIndex((e, i) => i > 0 && e.trimmed === "---");
    if (close > 0) start = close + 1;
  }
  const content = meaningful.slice(start);
  if (content.length === 0) {
    return [
      { code: "invalid_mermaid", message: `Mermaid 图表 #${idx} 内容为空。` },
    ];
  }

  const diagramType =
    /^([A-Za-z0-9_-]+)(?=$|[\s:{])/u.exec(content[0].trimmed)?.[1] ?? "";
  if (!MERMAID_HEADERS.has(diagramType)) {
    return [
      {
        code: "invalid_mermaid",
        message: `Mermaid 图表 #${idx} 首行图表类型无法识别：「${content[0].trimmed}」。`,
      },
    ];
  }

  const isFlowchart = diagramType === "graph" || diagramType === "flowchart";
  let subgraphDepth = 0;
  for (let i = 0; i < content.length; i += 1) {
    const { lineNo, trimmed } = content[i];
    if (hasUnbalancedDoubleQuotes(trimmed)) {
      warnings.push({
        code: "invalid_mermaid",
        message: `Mermaid 图表 #${idx} 第 ${lineNo} 行存在未闭合的双引号。`,
      });
    }
    if (i === 0 || !isFlowchart) continue;
    if (/^subgraph(?:\s|$)/iu.test(trimmed)) subgraphDepth += 1;
    else if (/^end(?:\s*;)?$/iu.test(trimmed)) {
      if (subgraphDepth === 0) {
        warnings.push({
          code: "invalid_mermaid",
          message: `Mermaid 图表 #${idx} 第 ${lineNo} 行存在多余的 end。`,
        });
      } else {
        subgraphDepth -= 1;
      }
    }
  }
  if (isFlowchart && subgraphDepth > 0) {
    warnings.push({
      code: "invalid_mermaid",
      message: `Mermaid 图表 #${idx} 有 ${subgraphDepth} 个 subgraph 缺少对应的 end。`,
    });
  }
  return warnings;
}

export function lintOkfClientDraft(markdown: string): ClientOkfWarning[] {
  const warnings: ClientOkfWarning[] = [];
  const fmMatch = FRONTMATTER_BLOCK.exec(markdown);
  let body = markdown;
  if (!fmMatch) {
    warnings.push({
      code: "missing_frontmatter",
      message: "缺少 YAML Frontmatter（需以 --- 包裹并声明 type 字段）。",
    });
  } else {
    if (!FRONTMATTER_TYPE_FIELD.test(fmMatch[1])) {
      warnings.push({
        code: "missing_frontmatter",
        message: "YAML Frontmatter 缺少必填字段 type。",
      });
    }
    body = markdown.slice(fmMatch[0].length);
  }

  const invisible = markdown.match(INVISIBLE_UNICODE_CHARS);
  if (invisible?.length) {
    warnings.push({
      code: "dlp_leak",
      message: `检测到 ${invisible.length} 个隐藏零宽或双向控制字符，建议清理后再保存。`,
    });
  }

  const normalized = markdown
    .normalize("NFKC")
    .replace(HTML_COMMENT, "")
    .replace(INVISIBLE_UNICODE_CHARS, "");
  for (const [label, pattern] of DLP_RULES) {
    const matches = normalized.match(pattern);
    if (matches?.length) {
      warnings.push({
        code: "dlp_leak",
        message: `检测到疑似${label}泄露（${matches.length} 处），请脱敏后保存。`,
      });
    }
  }

  const lines = body.split(/\r?\n/u);
  let fence: {
    char: string;
    length: number;
    isMermaid: boolean;
    blockIndex: number;
    lines: string[];
  } | null = null;
  let mermaidCount = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!fence) {
      const open = /^[ \t]*(`{3,}|~{3,})(.*)$/u.exec(line);
      if (open) {
        const char = open[1][0];
        const lang =
          (open[2] ?? "").trim().split(/\s+/u)[0]?.toLowerCase() ?? "";
        const isMermaid = char === "`" && lang === "mermaid";
        if (isMermaid) mermaidCount += 1;
        fence = {
          char,
          length: open[1].length,
          isMermaid,
          blockIndex: mermaidCount,
          lines: [],
        };
        continue;
      }
      if (line.trimStart().startsWith("|")) {
        for (const match of line.matchAll(TABLE_ESCAPED_PIPE_WIKILINK)) {
          warnings.push({
            code: "table_escaped_pipe",
            message: `正文第 ${i + 1} 行表格中包含转义管道双链「${match[0]}」，建议改用标准 Markdown 链接。`,
          });
        }
      }
      continue;
    }

    const close = /^[ \t]*(`{3,}|~{3,})[ \t]*$/u.exec(line);
    if (
      close &&
      close[1][0] === fence.char &&
      close[1].length >= fence.length
    ) {
      if (fence.isMermaid)
        warnings.push(...validateMermaidBlock(fence.blockIndex, fence.lines));
      fence = null;
      continue;
    }
    if (fence.isMermaid) fence.lines.push(line);
  }

  if (fence?.isMermaid) {
    warnings.push({
      code: "invalid_mermaid",
      message: `Mermaid 图表 #${fence.blockIndex} 缺少闭合代码围栏。`,
    });
  }
  return warnings;
}
