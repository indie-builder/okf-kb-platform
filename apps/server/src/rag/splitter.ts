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

const MD_SEPS = ["\n## ", "\n### ", "\n#### ", "\n\n", "\n", " ", ""];
const PLAIN_SEPS = ["\n\n", "\n", "。", ". ", " ", ""];

function recursiveSplit(
  text: string,
  seps: readonly string[],
  size: number,
  overlap: number,
): string[] {
  if (text.length <= size) return [text];
  const idx = seps.findIndex((s) => !s || text.includes(s));
  const sep = idx >= 0 ? seps[idx]! : "";
  const rest = idx >= 0 ? seps.slice(idx + 1) : [];
  const pieces = sep
    ? text.split(sep).map((p, i) => (i ? `${sep}${p}` : p))
    : Array.from(text);

  const chunks: string[] = [];
  let cur = "";
  const flush = () => {
    const t = cur.trim();
    if (t) chunks.push(t);
  };
  for (const p of pieces) {
    if (p.length > size && rest.length) {
      flush();
      cur = "";
      chunks.push(...recursiveSplit(p, rest, size, overlap));
    } else if (cur.length + p.length <= size) {
      cur += p;
    } else {
      flush();
      cur =
        (overlap > 0 && cur.length > overlap ? cur.slice(-overlap) : "") + p;
      while (cur.length > size) {
        chunks.push(cur.slice(0, size).trim());
        cur = cur.slice(Math.max(1, size - overlap));
      }
    }
  }
  flush();
  return chunks.filter(Boolean);
}

export async function splitSourceText(
  text: string,
  options: SplitSourceOptions,
): Promise<SplitSourceChunk[]> {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const size = options.chunkSize ?? 1200;
  const overlap = Math.min(options.chunkOverlap ?? 150, size - 1);
  const isMd =
    options.mimeType?.includes("markdown") ||
    options.name.toLowerCase().endsWith(".md") ||
    /^#{1,3}\s+/mu.test(trimmed);
  return recursiveSplit(
    trimmed,
    isMd ? MD_SEPS : PLAIN_SEPS,
    size,
    overlap,
  ).map((content, chunkIndex) => ({
    chunkIndex,
    content,
    metadata: {
      sourceId: options.sourceId,
      sourceName: options.name,
      charCount: content.length,
    },
  }));
}
