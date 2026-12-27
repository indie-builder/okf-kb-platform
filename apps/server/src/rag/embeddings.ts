import type { EmbeddingProvider } from "../config.js";

const EMBEDDING_BATCH_SIZE = 64;
const DEFAULT_TIMEOUT_MS = 30_000;
const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

const SYNONYM_BUCKETS: Readonly<Record<string, string>> = {
  auth: "syn_auth",
  authentication: "syn_auth",
  authorize: "syn_auth",
  authorization: "syn_auth",
  login: "syn_auth",
  signin: "syn_auth",
  oauth: "syn_auth",
  rbac: "syn_auth",
  认证: "syn_auth",
  登录: "syn_auth",
  鉴权: "syn_auth",
  权限: "syn_auth",
  token: "syn_token",
  jwt: "syn_token",
  session: "syn_token",
  cookie: "syn_token",
  apikey: "syn_token",
  令牌: "syn_token",
  会话: "syn_token",
  密钥: "syn_token",
  cache: "syn_cache",
  redis: "syn_cache",
  memo: "syn_cache",
  ttl: "syn_cache",
  缓存: "syn_cache",
  db: "syn_db",
  database: "syn_db",
  sql: "syn_db",
  sqlite: "syn_db",
  postgres: "syn_db",
  postgresql: "syn_db",
  migration: "syn_db",
  schema: "syn_db",
  数据库: "syn_db",
  迁移: "syn_db",
  search: "syn_search",
  query: "syn_search",
  retrieve: "syn_search",
  retrieval: "syn_search",
  hybrid: "syn_search",
  bm25: "syn_search",
  vector: "syn_search",
  embedding: "syn_search",
  rerank: "syn_search",
  搜索: "syn_search",
  检索: "syn_search",
  召回: "syn_search",
  向量: "syn_search",
  重排: "syn_search",
  deploy: "syn_deploy",
  deployment: "syn_deploy",
  docker: "syn_deploy",
  kubernetes: "syn_deploy",
  k8s: "syn_deploy",
  ci: "syn_deploy",
  cd: "syn_deploy",
  部署: "syn_deploy",
  发布: "syn_deploy",
  config: "syn_config",
  configuration: "syn_config",
  env: "syn_config",
  setting: "syn_config",
  settings: "syn_config",
  配置: "syn_config",
  设置: "syn_config",
  api: "syn_api",
  endpoint: "syn_api",
  route: "syn_api",
  http: "syn_api",
  rest: "syn_api",
  mcp: "syn_api",
  接口: "syn_api",
  路由: "syn_api",
  error: "syn_error",
  exception: "syn_error",
  failure: "syn_error",
  retry: "syn_error",
  timeout: "syn_error",
  错误: "syn_error",
  异常: "syn_error",
  失败: "syn_error",
  重试: "syn_error",
  超时: "syn_error",
  ratelimit: "syn_ratelimit",
  throttle: "syn_ratelimit",
  quota: "syn_ratelimit",
  backoff: "syn_ratelimit",
  限流: "syn_ratelimit",
  配额: "syn_ratelimit",
  proposal: "syn_proposal",
  review: "syn_proposal",
  approve: "syn_proposal",
  reject: "syn_proposal",
  diff: "syn_proposal",
  drift: "syn_proposal",
  提案: "syn_proposal",
  审批: "syn_proposal",
  漂移: "syn_proposal",
  compile: "syn_compile",
  compiler: "syn_compile",
  index: "syn_compile",
  ingest: "syn_compile",
  sync: "syn_compile",
  编译: "syn_compile",
  索引: "syn_compile",
  同步: "syn_compile",
};

export interface EmbeddingServiceOptions {
  embeddingProvider?: EmbeddingProvider;
  embeddingApiUrl?: string;
  embeddingApiKey?: string;
  embeddingModel?: string;
  embeddingDimensions?: number;
  rerankApiUrl?: string;
  rerankApiKey?: string;
  rerankModel?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface RerankResult {
  index: number;
  score: number;
}

interface OpenAiEmbeddingResponse {
  data?: Array<{
    index?: number;
    embedding?: number[];
  }>;
}

interface RerankApiResponse {
  results?: Array<{
    index?: number;
    relevance_score?: number;
    score?: number;
  }>;
  data?: Array<{
    index?: number;
    relevance_score?: number;
    score?: number;
  }>;
}

function fnv1a32(input: string, seed = FNV_OFFSET_BASIS): number {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, FNV_PRIME) >>> 0;
  }
  return hash >>> 0;
}

function addHashedFeature(
  vector: Float32Array,
  feature: string,
  weight: number,
): void {
  const index = fnv1a32(feature, FNV_OFFSET_BASIS) % vector.length;
  const sign = (fnv1a32(feature, 0x9e3779b1) & 1) === 0 ? 1 : -1;
  vector[index] = (vector[index] ?? 0) + sign * weight;
}

function normalizeLatinToken(token: string): string {
  if (token.length <= 4) return token;
  if (token.endsWith("ies") && token.length > 5) {
    return `${token.slice(0, -3)}y`;
  }
  if (token.endsWith("ing") && token.length > 6) {
    return token.slice(0, -3);
  }
  if (token.endsWith("ed") && token.length > 5) {
    return token.slice(0, -2);
  }
  if (token.endsWith("es") && token.length > 5) {
    return token.slice(0, -2);
  }
  if (token.endsWith("s") && !token.endsWith("ss")) {
    return token.slice(0, -1);
  }
  return token;
}

function computeLocalHashEmbedding(
  text: string,
  dimensions: number,
): Float32Array {
  const vec = new Float32Array(dimensions);
  const normalized = text.normalize("NFKC").toLowerCase();
  const wordTokens = normalized.match(/[a-z0-9]+/gu) ?? [];

  for (let i = 0; i < wordTokens.length; i += 1) {
    const rawToken = wordTokens[i];
    if (!rawToken) continue;
    const stem = normalizeLatinToken(rawToken);
    addHashedFeature(vec, `w:${rawToken}`, 2.0);
    if (stem !== rawToken) {
      addHashedFeature(vec, `s:${stem}`, 1.6);
    }
    const syn = SYNONYM_BUCKETS[rawToken] ?? SYNONYM_BUCKETS[stem];
    if (syn) {
      addHashedFeature(vec, `b:${syn}`, 2.2);
    }
    if (rawToken.length >= 3) {
      const padded = `^${rawToken}$`;
      for (let j = 0; j <= padded.length - 3; j += 1) {
        addHashedFeature(vec, `c3:${padded.slice(j, j + 3)}`, 0.65);
      }
    }
    const nextToken = wordTokens[i + 1];
    if (nextToken) {
      addHashedFeature(
        vec,
        `bg:${stem}_${normalizeLatinToken(nextToken)}`,
        1.1,
      );
    }
  }

  const cjkRuns = normalized.match(/[\u3400-\u9fff\uf900-\ufaff]+/gu) ?? [];
  for (const run of cjkRuns) {
    for (let i = 0; i < run.length; i += 1) {
      const ch = run[i];
      if (ch) {
        addHashedFeature(vec, `z1:${ch}`, 0.8);
      }
      if (i + 1 < run.length) {
        const bg = run.slice(i, i + 2);
        addHashedFeature(vec, `z2:${bg}`, 1.8);
        const syn = SYNONYM_BUCKETS[bg];
        if (syn) {
          addHashedFeature(vec, `b:${syn}`, 2.2);
        }
      }
      if (i + 2 < run.length) {
        addHashedFeature(vec, `z3:${run.slice(i, i + 3)}`, 1.4);
      }
    }
  }

  return normalizeVector(vec);
}

const IS_LITTLE_ENDIAN =
  new Uint8Array(new Uint32Array([0x11223344]).buffer)[0] === 0x44;

export function normalizeVector(vec: Float32Array): Float32Array {
  const normSq = dotProductAt(vec, 0, vec, vec.length);
  if (normSq === 0) return vec;
  const invNorm = 1 / Math.sqrt(normSq);
  const out = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i += 1) {
    out[i] = vec[i] * invNorm;
  }
  return out;
}

export function encodeVector(vec: Float32Array): Uint8Array {
  const bytes = new Uint8Array(vec.byteLength);
  if (IS_LITTLE_ENDIAN) {
    bytes.set(new Uint8Array(vec.buffer, vec.byteOffset, vec.byteLength));
    return bytes;
  }
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < vec.length; i += 1) {
    view.setFloat32(i * 4, vec[i], true);
  }
  return bytes;
}

export function decodeVector(bytes: Uint8Array | Buffer): Float32Array {
  const count = Math.floor(bytes.byteLength / 4);
  const out = new Float32Array(count);
  if (IS_LITTLE_ENDIAN) {
    new Uint8Array(out.buffer).set(bytes.subarray(0, count * 4));
    return out;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, count * 4);
  for (let i = 0; i < count; i += 1) {
    out[i] = view.getFloat32(i * 4, true);
  }
  return out;
}

export function dotProductAt(
  matrix: Float32Array,
  rowOffset: number,
  query: Float32Array,
  dims: number,
): number {
  if (
    dims <= 0 ||
    rowOffset < 0 ||
    dims > query.length ||
    rowOffset + dims > matrix.length
  ) {
    return 0;
  }
  let sum0 = 0;
  let sum1 = 0;
  let sum2 = 0;
  let sum3 = 0;
  let i = 0;
  let o = rowOffset;
  const limit = dims - 3;
  for (; i < limit; i += 4, o += 4) {
    sum0 += matrix[o] * query[i];
    sum1 += matrix[o + 1] * query[i + 1];
    sum2 += matrix[o + 2] * query[i + 2];
    sum3 += matrix[o + 3] * query[i + 3];
  }
  let sum = sum0 + sum1 + sum2 + sum3;
  for (; i < dims; i += 1, o += 1) {
    sum += matrix[o] * query[i];
  }
  return sum;
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  const len = a.length;
  if (len === 0 || len !== b.length) return 0;
  let dot0 = 0;
  let dot1 = 0;
  let dot2 = 0;
  let dot3 = 0;
  let normA0 = 0;
  let normA1 = 0;
  let normA2 = 0;
  let normA3 = 0;
  let normB0 = 0;
  let normB1 = 0;
  let normB2 = 0;
  let normB3 = 0;
  let i = 0;
  const limit = len - 3;
  for (; i < limit; i += 4) {
    const a0 = a[i];
    const b0 = b[i];
    const a1 = a[i + 1];
    const b1 = b[i + 1];
    const a2 = a[i + 2];
    const b2 = b[i + 2];
    const a3 = a[i + 3];
    const b3 = b[i + 3];
    dot0 += a0 * b0;
    dot1 += a1 * b1;
    dot2 += a2 * b2;
    dot3 += a3 * b3;
    normA0 += a0 * a0;
    normA1 += a1 * a1;
    normA2 += a2 * a2;
    normA3 += a3 * a3;
    normB0 += b0 * b0;
    normB1 += b1 * b1;
    normB2 += b2 * b2;
    normB3 += b3 * b3;
  }
  let dot = dot0 + dot1 + dot2 + dot3;
  let normA = normA0 + normA1 + normA2 + normA3;
  let normB = normB0 + normB1 + normB2 + normB3;
  for (; i < len; i += 1) {
    const av = a[i];
    const bv = b[i];
    dot += av * bv;
    normA += av * av;
    normB += bv * bv;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / Math.sqrt(normA * normB);
}

export function reciprocalRankFusion<T>(
  lists: ReadonlyArray<ReadonlyArray<{ key: string; item: T }>>,
  k = 60,
): Array<{ key: string; item: T; score: number }> {
  const safeK = Math.max(1, k);
  const merged = new Map<string, { key: string; item: T; score: number }>();

  for (const list of lists) {
    const seenInList = new Set<string>();
    for (let index = 0; index < list.length; index += 1) {
      const entry = list[index];
      if (!entry || seenInList.has(entry.key)) continue;
      seenInList.add(entry.key);
      const contribution = 1 / (safeK + index + 1);
      const existing = merged.get(entry.key);
      if (existing) {
        existing.score += contribution;
      } else {
        merged.set(entry.key, {
          key: entry.key,
          item: entry.item,
          score: contribution,
        });
      }
    }
  }

  return Array.from(merged.values()).sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score;
    return left.key.localeCompare(right.key);
  });
}

export class EmbeddingService {
  private readonly provider?: EmbeddingProvider;
  private readonly apiUrl?: string;
  private readonly apiKey?: string;
  private readonly model: string;
  private readonly dimensions: number;
  private readonly rerankApiUrl?: string;
  private readonly rerankApiKey?: string;
  private readonly rerankModel?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: EmbeddingServiceOptions) {
    this.provider =
      options.embeddingProvider ??
      (options.embeddingApiUrl ? "openai-compatible" : undefined);
    this.apiUrl = options.embeddingApiUrl;
    this.apiKey = options.embeddingApiKey;
    this.model =
      options.embeddingModel ??
      (this.provider === "local-hash"
        ? "local-hash"
        : "text-embedding-3-small");
    this.dimensions =
      options.embeddingDimensions ??
      (this.provider === "local-hash" ? 256 : 1536);
    this.rerankApiUrl = options.rerankApiUrl;
    this.rerankApiKey = options.rerankApiKey;
    this.rerankModel = options.rerankModel;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  isEnabled(): boolean {
    if (this.provider === "local-hash") return true;
    return this.provider === "openai-compatible" && Boolean(this.apiUrl);
  }

  isRerankEnabled(): boolean {
    return Boolean(this.rerankApiUrl);
  }

  getModelId(): string {
    if (this.provider === "local-hash") {
      return `${this.model}:${this.dimensions}`;
    }
    return this.model;
  }

  getDimensions(): number {
    return this.dimensions;
  }

  async embedTexts(texts: readonly string[]): Promise<Float32Array[]> {
    if (texts.length === 0) return [];
    if (!this.isEnabled()) {
      throw new Error("Embedding service is not enabled.");
    }

    if (this.provider === "local-hash") {
      return texts.map((text) =>
        computeLocalHashEmbedding(text, this.dimensions),
      );
    }

    const apiUrl = this.apiUrl;
    if (!apiUrl) {
      throw new Error("EMBEDDING_API_URL is not configured.");
    }

    const vectors: Float32Array[] = [];
    for (
      let offset = 0;
      offset < texts.length;
      offset += EMBEDDING_BATCH_SIZE
    ) {
      const batch = texts.slice(offset, offset + EMBEDDING_BATCH_SIZE);
      const batchVectors = await this.embedBatchOpenAiCompatible(apiUrl, batch);
      vectors.push(...batchVectors);
    }
    return vectors;
  }

  async rerank(
    query: string,
    documents: readonly string[],
    topN?: number,
  ): Promise<RerankResult[] | null> {
    if (!this.rerankApiUrl || documents.length === 0) {
      return null;
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (this.rerankApiKey) {
      headers.Authorization = `Bearer ${this.rerankApiKey}`;
    }

    const payload: Record<string, unknown> = {
      query,
      documents: [...documents],
    };
    if (this.rerankModel) {
      payload.model = this.rerankModel;
    }
    if (topN !== undefined) {
      payload.top_n = Math.max(1, Math.min(documents.length, Math.trunc(topN)));
    }

    try {
      const response = await this.fetchImpl(this.rerankApiUrl, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!response.ok) {
        return null;
      }
      const parsed = (await response.json()) as RerankApiResponse;
      const rawItems = Array.isArray(parsed.results)
        ? parsed.results
        : Array.isArray(parsed.data)
          ? parsed.data
          : null;
      if (!rawItems) {
        return null;
      }

      const scored = rawItems
        .map((item): RerankResult | null => {
          const index = item.index;
          const score = item.relevance_score ?? item.score;
          if (
            typeof index !== "number" ||
            !Number.isInteger(index) ||
            index < 0 ||
            index >= documents.length ||
            typeof score !== "number" ||
            !Number.isFinite(score)
          ) {
            return null;
          }
          return { index, score };
        })
        .filter((item): item is RerankResult => item !== null)
        .sort((left, right) => right.score - left.score);

      if (scored.length === 0) {
        return null;
      }
      return topN !== undefined
        ? scored.slice(0, Math.max(1, Math.trunc(topN)))
        : scored;
    } catch {
      return null;
    }
  }

  private async embedBatchOpenAiCompatible(
    apiUrl: string,
    batch: readonly string[],
  ): Promise<Float32Array[]> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    const body: Record<string, unknown> = {
      model: this.model,
      input: [...batch],
    };
    if (this.dimensions > 0) {
      body.dimensions = this.dimensions;
    }

    const response = await this.fetchImpl(apiUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(
        `Embedding API request failed (${response.status}): ${detail.slice(0, 300)}`,
      );
    }

    const parsed = (await response.json()) as OpenAiEmbeddingResponse;
    if (!Array.isArray(parsed.data) || parsed.data.length !== batch.length) {
      throw new Error(
        `Embedding API returned ${Array.isArray(parsed.data) ? parsed.data.length : 0} vectors for ${batch.length} inputs.`,
      );
    }

    const ordered = parsed.data
      .map((item, position) => ({
        index: typeof item.index === "number" ? item.index : position,
        embedding: item.embedding,
      }))
      .sort((left, right) => left.index - right.index);

    return ordered.map((item) => {
      if (!Array.isArray(item.embedding) || item.embedding.length === 0) {
        throw new Error("Embedding API returned an empty embedding vector.");
      }
      const vec = new Float32Array(item.embedding.length);
      for (let i = 0; i < item.embedding.length; i += 1) {
        const value = item.embedding[i];
        vec[i] =
          typeof value === "number" && Number.isFinite(value) ? value : 0;
      }
      return normalizeVector(vec);
    });
  }
}
