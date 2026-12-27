import * as SDK from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
export type McpCfg = SDK.McpSdkServerConfigWithInstance;
export const ms = (t0: number) =>
  Math.round((performance.now() - t0) * 100) / 100;
export const errMsg = (e: unknown) =>
  e instanceof Error ? e.message : String(e);
export const str = (v: unknown) => (typeof v === "string" ? v : undefined);
export const stripFm = (md: string) =>
  md.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/u, "");
export const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
export const joinLines = (
  ls: ReadonlyArray<string | false | 0 | undefined | null>,
) => ls.filter(Boolean).join("\n");
export const trunc = (s: string, m: number) =>
  s.length <= m ? s : `${s.slice(0, Math.max(0, m - 3)).trimEnd()}...`;
export const def = <T extends Record<string, unknown>>(o: T): Partial<T> =>
  Object.fromEntries(
    Object.entries(o).filter(([, v]) => v !== undefined),
  ) as Partial<T>;
export const useSdk = (o: { mode?: string; anthropicApiKey?: string }) =>
  o.mode !== "fallback" &&
  Boolean(
    o.mode === "claude-agent-sdk" ||
    (o.anthropicApiKey ?? process.env.ANTHROPIC_API_KEY)?.trim(),
  );
type SdkIn = Partial<Record<"model" | "cwd" | "anthropicApiKey", string>> & {
  abortController?: AbortController;
};
export const sdkOpts = (
  o: SdkIn,
  name: string,
  srv: McpCfg,
  allowed: readonly string[],
  maxTurns: number,
  systemPrompt: string,
  inc?: boolean,
): Parameters<typeof SDK.query>[0]["options"] => ({
  mcpServers: { [name]: srv },
  tools: [],
  allowedTools: [...allowed],
  permissionMode: "bypassPermissions",
  allowDangerouslySkipPermissions: true,
  strictMcpConfig: true,
  persistSession: false,
  settingSources: [],
  maxTurns,
  systemPrompt,
  ...(inc && { includePartialMessages: true }),
  ...def({
    model: o.model,
    cwd: o.cwd,
    abortController: o.abortController,
    env: o.anthropicApiKey
      ? { ...process.env, ANTHROPIC_API_KEY: o.anthropicApiKey }
      : undefined,
  }),
});
export function normPath(raw: string): string {
  const c = raw
    .trim()
    .replaceAll("\\", "/")
    .replace(/^(\.\/|\/)+/u, "")
    .replace(/\/+/gu, "/");
  if (!c) throw new Error("Wiki page path must not be empty");
  const segs = c.split("/");
  if (segs.some((s) => !s || s === "." || s === ".."))
    throw new Error(`Invalid wiki page path: ${raw}`);
  return segs.join("/");
}
export const ok = (v: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(v, null, 2) }],
});
export const err = (
  code: string,
  message: string,
  extra?: Record<string, unknown>,
) => ({
  isError: true,
  ...ok({ error: code, message, ...extra }),
});
const ro = { annotations: { readOnlyHint: true } };
export const [s1, so] = [z.string().min(1), z.string().optional()];
export const [s1o, s1a] = [s1.optional(), z.array(s1).optional()];
export const iMin = (m: number, max?: number) =>
  (max ? z.number().int().min(m).max(max) : z.number().int().min(m)).optional();
type Res = ReturnType<typeof ok> | ReturnType<typeof err>;
type ZIn<S extends z.ZodRawShape> = z.infer<z.ZodObject<S>>;
export const reg = <S extends z.ZodRawShape>(
  n: string,
  d: string,
  s: S,
  fn: (a: ZIn<S>) => Promise<Res>,
  r?: boolean,
  c = `${n}_failed`,
) =>
  SDK.tool(
    n,
    d,
    s,
    async (a) => {
      try {
        return await fn(a as unknown as ZIn<S>);
      } catch (e) {
        return err(c, errMsg(e));
      }
    },
    r ? ro : undefined,
  );
export const rro = <S extends z.ZodRawShape>(
  n: string,
  d: string,
  s: S,
  fn: (a: ZIn<S>) => Promise<Res>,
  c?: string,
) => reg(n, d, s, fn, true, c);
export const mkServer = (
  name: string,
  tools: Parameters<typeof SDK.createSdkMcpServer>[0]["tools"],
) =>
  SDK.createSdkMcpServer({ name, version: "0.1.0", alwaysLoad: true, tools });
