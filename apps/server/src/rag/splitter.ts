import { Document } from "@langchain/core/documents";
import {
  MarkdownTextSplitter,
  RecursiveCharacterTextSplitter,
} from "@langchain/textsplitters";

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

export async function splitSourceText(
  text: string,
  options: SplitSourceOptions,
): Promise<SplitSourceChunk[]> {
  const trimmed = text.trim();
  if (!trimmed) return [];

  const chunkSize = options.chunkSize ?? 1200;
  const chunkOverlap = options.chunkOverlap ?? 150;
  const isMarkdown =
    options.mimeType?.includes("markdown") ||
    options.name.toLowerCase().endsWith(".md") ||
    /^#{1,3}\s+/mu.test(trimmed);

  const splitter = isMarkdown
    ? new MarkdownTextSplitter({ chunkSize, chunkOverlap })
    : new RecursiveCharacterTextSplitter({ chunkSize, chunkOverlap });

  const docs = await splitter.splitDocuments([
    new Document({
      pageContent: trimmed,
      metadata: {
        sourceId: options.sourceId,
        sourceName: options.name,
      },
    }),
  ]);

  return docs
    .map((doc, chunkIndex): SplitSourceChunk => ({
      chunkIndex,
      content: doc.pageContent.trim(),
      metadata: {
        ...doc.metadata,
        charCount: doc.pageContent.length,
      },
    }))
    .filter((chunk) => chunk.content.length > 0);
}
