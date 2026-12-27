import type { EmbeddingProvider } from "../config.js";

const FNV_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const IS_LE = new Uint8Array(new Uint32Array([0x11223344]).buffer)[0] === 0x44;

const SYNONYM_BUCKETS: Readonly<Record<string, string>> = Object.fromEntries(
  (
    "syn_auth:auth,authentication,authorize,authorization,login,signin,oauth,rbac,认证,登录,鉴权,权限;" +
    "syn_token:token,jwt,session,cookie,apikey,令牌,会话,密钥;" +
    "syn_cache:cache,redis,memo,ttl,缓存;" +
    "syn_db:db,database,sql,sqlite,postgres,postgresql,migration,schema,数据库,迁移;" +
    "syn_search:search,query,retrieve,retrieval,hybrid,bm25,vector,embedding,rerank,搜索,检索,召回,向量,重排;" +
    "syn_deploy:deploy,deployment,docker,kubernetes,k8s,ci,cd,部署,发布;" +
    "syn_config:config,configuration,env,setting,settings,配置,设置;" +
    "syn_api:api,endpoint,route,http,rest,mcp,接口,路由;" +
    "syn_error:error,exception,failure,retry,timeout,错误,异常,失败,重试,超时;" +
    "syn_ratelimit:ratelimit,throttle,quota,backoff,限流,配额;" +
    "syn_proposal:proposal,review,approve,reject,diff,drift,提案,审批,漂移;" +
    "syn_compile:compile,compiler,index,ingest,sync,编译,索引,同步"
  )
    .split(";")
    .flatMap((g) => {
      const [b, ws] = g.split(":");
      return ws!.split(",").map((w) => [w, b!]);
    }),
);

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

function fnv1a32(input: string, seed = FNV_BASIS): number {
  let h = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    h = Math.imul(h ^ input.charCodeAt(i), FNV_PRIME) >>> 0;
  }
  return h >>> 0;
}

function addFeat(vec: Float32Array, feat: string, w: number) {
  const idx = fnv1a32(feat) % vec.length;
  vec[idx] = (vec[idx] ?? 0) + (fnv1a32(feat, 0x9e3779b1) & 1 ? -w : w);
}

function stemLatin(t: string): string {
  if (t.length <= 4) return t;
  if (t.endsWith("ies") && t.length > 5) return `${t.slice(0, -3)}y`;
  if (t.endsWith("ing") && t.length > 6) return t.slice(0, -3);
  if ((t.endsWith("ed") || t.endsWith("es")) && t.length > 5)
    return t.slice(0, -2);
  return t.endsWith("s") && !t.endsWith("ss") ? t.slice(0, -1) : t;
}

function computeLocalHashEmbedding(text: string, dims: number): Float32Array {
  const vec = new Float32Array(dims);
  const norm = text.normalize("NFKC").toLowerCase();
  const words = norm.match(/[a-z0-9]+/gu) ?? [];
  for (let i = 0; i < words.length; i += 1) {
    const raw = words[i]!;
    const stem = stemLatin(raw);
    addFeat(vec, `w:${raw}`, 2.0);
    if (stem !== raw) addFeat(vec, `s:${stem}`, 1.6);
    const syn = SYNONYM_BUCKETS[raw] ?? SYNONYM_BUCKETS[stem];
    if (syn) addFeat(vec, `b:${syn}`, 2.2);
    if (raw.length >= 3) {
      const p = `^${raw}$`;
      for (let j = 0; j <= p.length - 3; j += 1) {
        addFeat(vec, `c3:${p.slice(j, j + 3)}`, 0.65);
      }
    }
    if (words[i + 1])
      addFeat(vec, `bg:${stem}_${stemLatin(words[i + 1]!)}`, 1.1);
  }
  for (const run of norm.match(/[\u3400-\u9fff\uf900-\ufaff]+/gu) ?? []) {
    for (let i = 0; i < run.length; i += 1) {
      addFeat(vec, `z1:${run[i]}`, 0.8);
      if (i + 1 < run.length) {
        const bg = run.slice(i, i + 2);
        addFeat(vec, `z2:${bg}`, 1.8);
        if (SYNONYM_BUCKETS[bg]) addFeat(vec, `b:${SYNONYM_BUCKETS[bg]}`, 2.2);
      }
      if (i + 2 < run.length) addFeat(vec, `z3:${run.slice(i, i + 3)}`, 1.4);
    }
  }
  return normalizeVector(vec);
}

export function normalizeVector(vec: Float32Array): Float32Array {
  const normSq = dotProductAt(vec, 0, vec, vec.length);
  if (normSq === 0) return vec;
  const inv = 1 / Math.sqrt(normSq);
  const out = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i += 1) out[i] = vec[i] * inv;
  return out;
}

export function encodeVector(vec: Float32Array): Uint8Array {
  const bytes = new Uint8Array(vec.byteLength);
  if (IS_LE) {
    bytes.set(new Uint8Array(vec.buffer, vec.byteOffset, vec.byteLength));
  } else {
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < vec.length; i += 1)
      view.setFloat32(i * 4, vec[i], true);
  }
  return bytes;
}

export function decodeVector(bytes: Uint8Array | Buffer): Float32Array {
  const count = Math.floor(bytes.byteLength / 4);
  const out = new Float32Array(count);
  if (IS_LE) {
    new Uint8Array(out.buffer).set(bytes.subarray(0, count * 4));
  } else {
    const view = new DataView(bytes.buffer, bytes.byteOffset, count * 4);
    for (let i = 0; i < count; i += 1) out[i] = view.getFloat32(i * 4, true);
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
  let s0 = 0,
    s1 = 0,
    s2 = 0,
    s3 = 0,
    i = 0,
    o = rowOffset;
  const limit = dims - 3;
  for (; i < limit; i += 4, o += 4) {
    s0 += matrix[o] * query[i];
    s1 += matrix[o + 1] * query[i + 1];
    s2 += matrix[o + 2] * query[i + 2];
    s3 += matrix[o + 3] * query[i + 3];
  }
  let sum = s0 + s1 + s2 + s3;
  for (; i < dims; i += 1, o += 1) sum += matrix[o] * query[i];
  return sum;
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  const len = a.length;
  if (!len || len !== b.length) return 0;
  const normA = dotProductAt(a, 0, a, len);
  const normB = dotProductAt(b, 0, b, len);
  return normA === 0 || normB === 0
    ? 0
    : dotProductAt(a, 0, b, len) / Math.sqrt(normA * normB);
}

export function reciprocalRankFusion<T>(
  lists: ReadonlyArray<ReadonlyArray<{ key: string; item: T }>>,
  k = 60,
): Array<{ key: string; item: T; score: number }> {
  const safeK = Math.max(1, k);
  const merged = new Map<string, { key: string; item: T; score: number }>();
  for (const list of lists) {
    const seen = new Set<string>();
    for (let i = 0; i < list.length; i += 1) {
      const e = list[i];
      if (!e || seen.has(e.key)) continue;
      seen.add(e.key);
      const contrib = 1 / (safeK + i + 1);
      const cur = merged.get(e.key);
      if (cur) cur.score += contrib;
      else merged.set(e.key, { key: e.key, item: e.item, score: contrib });
    }
  }
  return Array.from(merged.values()).sort(
    (l, r) => r.score - l.score || l.key.localeCompare(r.key),
  );
}

export class EmbeddingService {
  private readonly provider?: EmbeddingProvider;
  private readonly model: string;
  private readonly dimensions: number;

  constructor(private readonly opts: EmbeddingServiceOptions) {
    this.provider =
      opts.embeddingProvider ??
      (opts.embeddingApiUrl ? "openai-compatible" : undefined);
    this.model =
      opts.embeddingModel ??
      (this.provider === "local-hash"
        ? "local-hash"
        : "text-embedding-3-small");
    this.dimensions =
      opts.embeddingDimensions ?? (this.provider === "local-hash" ? 256 : 1536);
  }

  isEnabled() {
    return (
      this.provider === "local-hash" ||
      (this.provider === "openai-compatible" &&
        Boolean(this.opts.embeddingApiUrl))
    );
  }
  isRerankEnabled() {
    return Boolean(this.opts.rerankApiUrl);
  }
  getModelId() {
    return this.provider === "local-hash"
      ? `${this.model}:${this.dimensions}`
      : this.model;
  }
  getDimensions() {
    return this.dimensions;
  }

  private postJson(url: string, apiKey: string | undefined, body: unknown) {
    return (this.opts.fetchImpl ?? fetch)(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.opts.timeoutMs ?? 30_000),
    });
  }

  async embedTexts(texts: readonly string[]): Promise<Float32Array[]> {
    if (!texts.length) return [];
    if (!this.isEnabled()) throw new Error("Embedding service is not enabled.");
    if (this.provider === "local-hash") {
      return texts.map((t) => computeLocalHashEmbedding(t, this.dimensions));
    }
    const apiUrl = this.opts.embeddingApiUrl;
    if (!apiUrl) throw new Error("EMBEDDING_API_URL is not configured.");
    const vectors: Float32Array[] = [];
    for (let i = 0; i < texts.length; i += 64) {
      const batch = texts.slice(i, i + 64);
      const res = await this.postJson(apiUrl, this.opts.embeddingApiKey, {
        model: this.model,
        input: [...batch],
        ...(this.dimensions > 0 ? { dimensions: this.dimensions } : {}),
      });
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        throw new Error(
          `Embedding API request failed (${res.status}): ${detail.slice(0, 300)}`,
        );
      }
      const parsed = (await res.json()) as {
        data?: Array<{ index?: number; embedding?: number[] }>;
      };
      if (!Array.isArray(parsed.data) || parsed.data.length !== batch.length) {
        throw new Error(
          `Embedding API returned ${Array.isArray(parsed.data) ? parsed.data.length : 0} vectors for ${batch.length} inputs.`,
        );
      }
      vectors.push(
        ...parsed.data
          .map((item, pos) => ({
            index: typeof item.index === "number" ? item.index : pos,
            embedding: item.embedding,
          }))
          .sort((l, r) => l.index - r.index)
          .map((item) => {
            if (!Array.isArray(item.embedding) || !item.embedding.length) {
              throw new Error(
                "Embedding API returned an empty embedding vector.",
              );
            }
            const vec = new Float32Array(item.embedding.length);
            for (let j = 0; j < item.embedding.length; j += 1) {
              const v = item.embedding[j];
              vec[j] = typeof v === "number" && Number.isFinite(v) ? v : 0;
            }
            return normalizeVector(vec);
          }),
      );
    }
    return vectors;
  }

  async rerank(
    query: string,
    documents: readonly string[],
    topN?: number,
  ): Promise<RerankResult[] | null> {
    if (!this.opts.rerankApiUrl || !documents.length) return null;
    try {
      const res = await this.postJson(
        this.opts.rerankApiUrl,
        this.opts.rerankApiKey,
        {
          query,
          documents: [...documents],
          ...(this.opts.rerankModel ? { model: this.opts.rerankModel } : {}),
          ...(topN !== undefined
            ? {
                top_n: Math.max(
                  1,
                  Math.min(documents.length, Math.trunc(topN)),
                ),
              }
            : {}),
        },
      );
      if (!res.ok) return null;
      const parsed = (await res.json()) as {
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
      };
      const raw = Array.isArray(parsed.results)
        ? parsed.results
        : Array.isArray(parsed.data)
          ? parsed.data
          : null;
      if (!raw) return null;
      const scored = raw
        .flatMap((it): RerankResult[] => {
          const score = it.relevance_score ?? it.score;
          return typeof it.index === "number" &&
            Number.isInteger(it.index) &&
            it.index >= 0 &&
            it.index < documents.length &&
            typeof score === "number" &&
            Number.isFinite(score)
            ? [{ index: it.index, score }]
            : [];
        })
        .sort((l, r) => r.score - l.score);
      if (!scored.length) return null;
      return topN !== undefined
        ? scored.slice(0, Math.max(1, Math.trunc(topN)))
        : scored;
    } catch {
      return null;
    }
  }
}
