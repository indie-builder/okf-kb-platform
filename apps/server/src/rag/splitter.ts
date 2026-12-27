export interface SplitSourceChunk {
  chunkIndex: number;
  content: string;
  metadata: Record<string, unknown>;
}

export interface SplitSourceOptions {
  sourceId: string;
  name: string;
  mimeType?: string;
  chunkSize?: number;
  chunkOverlap?: number;
}

const MARKDOWN_SEPARATORS = [
  "\n## ",
  "\n### ",
  "\n#### ",
  "\n\n",
  "\n",
  " ",
  "",
];
const PLAIN_SEPARATORS = ["\n\n", "\n", "。", ". ", " ", ""];

function splitBySeparator(text: string, separator: string): string[] {
  if (!separator) return Array.from(text);
  const raw = text.split(separator);
  if (raw.length <= 1) return [text];
  return raw.map((part, idx) => (idx === 0 ? part : `${separator}${part}`));
}

function recursiveSplit(
  text: string,
  separators: readonly string[],
  chunkSize: number,
  chunkOverlap: number,
): string[] {
  if (text.length <= chunkSize) return [text];

  const sepIdx = separators.findIndex((s) => s === "" || text.includes(s));
  const sep = sepIdx >= 0 ? separators[sepIdx]! : "";
  const nextSeparators =
    sepIdx >= 0 ? separators.slice(sepIdx + 1) : ([] as string[]);

  const pieces = splitBySeparator(text, sep);
  const chunks: string[] = [];
  let current = "";

  const pushCurrent = () => {
    const cleaned = current.trim();
    if (cleaned) chunks.push(cleaned);
  };

  for (const piece of pieces) {
    if (piece.length > chunkSize && nextSeparators.length > 0) {
      pushCurrent();
      current = "";
      chunks.push(
        ...recursiveSplit(piece, nextSeparators, chunkSize, chunkOverlap),
      );
      continue;
    }

    if (current.length + piece.length <= chunkSize) {
      current += piece;
    } else {
      pushCurrent();
      const overlap =
        chunkOverlap > 0 && current.length > chunkOverlap
          ? current.slice(current.length - chunkOverlap)
          : "";
      current = overlap + piece;
      while (current.length > chunkSize) {
        chunks.push(current.slice(0, chunkSize).trim());
        current = current.slice(Math.max(1, chunkSize - chunkOverlap));
      }
    }
  }

  pushCurrent();
  return chunks.filter((chunk) => chunk.length > 0);
}

export async function splitSourceText(
  text: string,
  options: SplitSourceOptions,
): Promise<SplitSourceChunk[]> {
  const trimmed = text.trim();
  if (!trimmed) return [];

  const chunkSize = options.chunkSize ?? 1200;
  const chunkOverlap = Math.min(options.chunkOverlap ?? 150, chunkSize - 1);
  const isMarkdown =
    options.mimeType?.includes("markdown") ||
    options.name.toLowerCase().endsWith(".md") ||
    /^#{1,3}\s+/mu.test(trimmed);

  const chunks = recursiveSplit(
    trimmed,
    isMarkdown ? MARKDOWN_SEPARATORS : PLAIN_SEPARATORS,
    chunkSize,
    chunkOverlap,
  );

  return chunks.map((content, chunkIndex) => ({
    chunkIndex,
    content,
    metadata: {
      sourceId: options.sourceId,
      sourceName: options.name,
      charCount: content.length,
    },
  }));
}
