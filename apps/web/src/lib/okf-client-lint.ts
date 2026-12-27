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

const DLP_RULES: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  {
    label: "本地路径",
    pattern:
      /(?<![a-zA-Z0-9._-])(?:\/Users\/[a-zA-Z0-9._-]+|\/home\/[a-zA-Z0-9._-]+)|[A-Za-z]:\\Users\\[a-zA-Z0-9._-]+/gu,
  },
  {
    label: "GitHub 令牌",
    pattern: /(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/gu,
  },
  {
    label: "GitLab 令牌",
    pattern: /glpat-[A-Za-z0-9_-]{20,}/gu,
  },
  {
    label: "Anthropic 密钥",
    pattern: /sk-ant-[A-Za-z0-9_-]{20,}/gu,
  },
  {
    label: "OpenAI 密钥",
    pattern: /sk-(?!ant-)(?:proj-)?[A-Za-z0-9_-]{24,}/gu,
  },
  {
    label: "AWS 访问密钥",
    pattern: /\bAKIA[0-9A-Z]{16}\b/gu,
  },
  {
    label: "Google API 密钥",
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/gu,
  },
];

const MERMAID_DIAGRAM_HEADERS = new Set([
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
    const ch = line[i];
    if (ch === "\\" && inQuotes) {
      i += 1;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
    }
  }
  return inQuotes;
}

function validateMermaidBlock(
  blockIndex: number,
  lines: readonly string[],
): ClientOkfWarning[] {
  const warnings: ClientOkfWarning[] = [];
  const meaningful: Array<{ lineNo: number; trimmed: string }> = [];
  let inDirective = false;

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    if (inDirective) {
      if (trimmed.includes("}%%")) {
        inDirective = false;
      }
      continue;
    }
    if (trimmed.startsWith("%%{")) {
      if (!trimmed.includes("}%%")) {
        inDirective = true;
      }
      continue;
    }
    if (trimmed.startsWith("%%")) {
      continue;
    }
    meaningful.push({ lineNo: i + 1, trimmed });
  }

  let startIndex = 0;
  if (meaningful[0]?.trimmed === "---") {
    const closingIdx = meaningful.findIndex(
      (entry, idx) => idx > 0 && entry.trimmed === "---",
    );
    if (closingIdx > 0) {
      startIndex = closingIdx + 1;
    }
  }

  const contentLines = meaningful.slice(startIndex);
  if (contentLines.length === 0) {
    warnings.push({
      code: "invalid_mermaid",
      message: `Mermaid 图表 #${blockIndex} 内容为空。`,
    });
    return warnings;
  }

  const headerLine = contentLines[0];
  const headerMatch = /^([A-Za-z0-9_-]+)(?=$|[\s:{])/u.exec(headerLine.trimmed);
  const diagramType = headerMatch?.[1] ?? "";
  if (!MERMAID_DIAGRAM_HEADERS.has(diagramType)) {
    warnings.push({
      code: "invalid_mermaid",
      message: `Mermaid 图表 #${blockIndex} 首行图表类型无法识别：「${headerLine.trimmed}」。`,
    });
    return warnings;
  }

  const isFlowchart = diagramType === "graph" || diagramType === "flowchart";
  let subgraphDepth = 0;

  for (let i = 0; i < contentLines.length; i += 1) {
    const { lineNo, trimmed } = contentLines[i];
    if (hasUnbalancedDoubleQuotes(trimmed)) {
      warnings.push({
        code: "invalid_mermaid",
        message: `Mermaid 图表 #${blockIndex} 第 ${lineNo} 行存在未闭合的双引号。`,
      });
    }

    if (i === 0 || !isFlowchart) continue;

    if (/^subgraph(?:\s|$)/iu.test(trimmed)) {
      subgraphDepth += 1;
    } else if (/^end(?:\s*;)?$/iu.test(trimmed)) {
      if (subgraphDepth === 0) {
        warnings.push({
          code: "invalid_mermaid",
          message: `Mermaid 图表 #${blockIndex} 第 ${lineNo} 行存在多余的 end。`,
        });
      } else {
        subgraphDepth -= 1;
      }
    }
  }

  if (isFlowchart && subgraphDepth > 0) {
    warnings.push({
      code: "invalid_mermaid",
      message: `Mermaid 图表 #${blockIndex} 有 ${subgraphDepth} 个 subgraph 缺少对应的 end。`,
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

  const invisibleMatches = markdown.match(INVISIBLE_UNICODE_CHARS);
  if (invisibleMatches && invisibleMatches.length > 0) {
    warnings.push({
      code: "dlp_leak",
      message: `检测到 ${invisibleMatches.length} 个隐藏零宽或双向控制字符，建议清理后再保存。`,
    });
  }

  const normalized = markdown
    .normalize("NFKC")
    .replace(HTML_COMMENT, "")
    .replace(INVISIBLE_UNICODE_CHARS, "");

  for (const rule of DLP_RULES) {
    const matches = normalized.match(rule.pattern);
    if (matches && matches.length > 0) {
      warnings.push({
        code: "dlp_leak",
        message: `检测到疑似${rule.label}泄露（${matches.length} 处），请脱敏后保存。`,
      });
    }
  }

  const lines = body.split(/\r?\n/u);
  let activeFence: {
    char: string;
    length: number;
    isMermaid: boolean;
    blockIndex: number;
    lines: string[];
  } | null = null;
  let mermaidBlockCount = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!activeFence) {
      const openMatch = /^[ \t]*(`{3,}|~{3,})(.*)$/u.exec(line);
      if (openMatch) {
        const fence = openMatch[1];
        const info = (openMatch[2] ?? "").trim();
        const fenceChar = fence[0];
        const lang = info.split(/\s+/u)[0]?.toLowerCase() ?? "";
        const isMermaid = fenceChar === "`" && lang === "mermaid";
        if (isMermaid) {
          mermaidBlockCount += 1;
        }
        activeFence = {
          char: fenceChar,
          length: fence.length,
          isMermaid,
          blockIndex: mermaidBlockCount,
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

    const closeMatch = /^[ \t]*(`{3,}|~{3,})[ \t]*$/u.exec(line);
    if (
      closeMatch &&
      closeMatch[1][0] === activeFence.char &&
      closeMatch[1].length >= activeFence.length
    ) {
      if (activeFence.isMermaid) {
        warnings.push(
          ...validateMermaidBlock(activeFence.blockIndex, activeFence.lines),
        );
      }
      activeFence = null;
      continue;
    }

    if (activeFence.isMermaid) {
      activeFence.lines.push(line);
    }
  }

  if (activeFence?.isMermaid) {
    warnings.push({
      code: "invalid_mermaid",
      message: `Mermaid 图表 #${activeFence.blockIndex} 缺少闭合代码围栏。`,
    });
  }

  return warnings;
}
