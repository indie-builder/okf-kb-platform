import { OpenAIEmbeddings } from "@langchain/openai";
import type { ServerConfig } from "../config.js";

export interface EmbeddingProvider {
  readonly enabled: boolean;
  readonly model: string;
  embedQuery(text: string): Promise<number[] | null>;
  embedDocuments(texts: readonly string[]): Promise<Array<number[] | null>>;
}

export function createEmbeddingProvider(
  config: ServerConfig,
): EmbeddingProvider {
  if (!config.openaiApiKey) {
    return {
      enabled: false,
      model: config.embeddingModel,
      async embedQuery() {
        return null;
      },
      async embedDocuments(texts) {
        return texts.map(() => null);
      },
    };
  }

  const client = new OpenAIEmbeddings({
    apiKey: config.openaiApiKey,
    model: config.embeddingModel,
    ...(config.openaiBaseUrl
      ? { configuration: { baseURL: config.openaiBaseUrl } }
      : {}),
  });

  return {
    enabled: true,
    model: config.embeddingModel,
    async embedQuery(text) {
      if (!text.trim()) return null;
      try {
        return await client.embedQuery(text);
      } catch {
        return null;
      }
    },
    async embedDocuments(texts) {
      if (texts.length === 0) return [];
      try {
        const vectors = await client.embedDocuments([...texts]);
        return vectors;
      } catch {
        return texts.map(() => null);
      }
    },
  };
}

export function cosineSimilarity(
  left: readonly number[],
  right: readonly number[],
): number {
  if (left.length === 0 || left.length !== right.length) return 0;
  let dot = 0;
  let normLeft = 0;
  let normRight = 0;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];
    dot += a * b;
    normLeft += a * a;
    normRight += b * b;
  }
  const denom = Math.sqrt(normLeft) * Math.sqrt(normRight);
  return denom > 0 ? dot / denom : 0;
}

export function computeRrfScore(
  lexicalRank: number | undefined,
  semanticRank: number | undefined,
  k = 60,
): number {
  const lexicalPart = lexicalRank !== undefined ? 1 / (k + lexicalRank) : 0;
  const semanticPart = semanticRank !== undefined ? 1 / (k + semanticRank) : 0;
  return lexicalPart + semanticPart;
}

export function computePathBoost(
  sourcePaths: readonly string[],
  pagePath: string,
  hintPaths?: readonly string[],
): number {
  if (!hintPaths || hintPaths.length === 0) return 1;
  const normalizedHints = hintPaths
    .map((hint) =>
      hint
        .replaceAll("\\", "/")
        .replace(/^\/+|^\.\//u, "")
        .toLowerCase(),
    )
    .filter(Boolean);
  if (normalizedHints.length === 0) return 1;

  const normalizedPage = pagePath.toLowerCase();
  const matched = normalizedHints.some(
    (hint) =>
      normalizedPage.includes(hint) ||
      sourcePaths.some(
        (sourcePath) =>
          sourcePath === hint ||
          sourcePath.endsWith(`/${hint}`) ||
          sourcePath.includes(hint) ||
          hint.includes(sourcePath),
      ),
  );
  return matched ? 1.45 : 1;
}
