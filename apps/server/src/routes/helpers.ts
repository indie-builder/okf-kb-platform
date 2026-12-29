import { randomUUID } from "node:crypto";
import { type Context, Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import { matchesIfNoneMatch } from "../lib/cache.js";
import * as P from "../lib/pagination.js";
import * as A from "../services/auth.js";
import { badRequest } from "../services/errors.js";

export type Ctx = Context<{ Variables: A.AppVariables }>;
export type Actor = A.AuthPrincipal | A.AuthContext;
type Status = ContentfulStatusCode;
type Opt = Status | string | [Status, string];
type M = "get" | "post" | "put" | "patch" | "delete";
type HFn = (a: Actor, p1: string, p2: string, c: Ctx) => unknown;
type JFn<T> = (a: Actor, p1: string, d: T, p2: string, c: Ctx) => unknown;

export const createRouter = () => new Hono<{ Variables: A.AppVariables }>();
export const principalOf = (c: Ctx): A.AuthPrincipal =>
  c.get("principal") ?? A.authContextToPrincipal(c.get("auth"));
export const p = (c: Ctx, k: string) => c.req.param(k) ?? "";
export const pq = (c: Ctx, d?: P.PaginationDefaults) =>
  P.parsePaginationQuery(c.req.url, d);
export const uid = (len = 16) => randomUUID().replaceAll("-", "").slice(0, len);
export const shortId = (pre: string, len = 16) => `${pre}_${uid(len)}`;
export const compact = <T extends Record<string, unknown>>(o: T) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
const s1 = z.string().min(1);
const str = (m: number) => s1.max(m);
export const Z = {
  s1,
  os: z.string().optional(),
  ob: z.boolean().optional(),
  str,
  ostr: (m: number) => str(m).optional(),
  tstr: (m: number) => z.string().trim().min(1).max(m),
  intMax: (m: number) => z.number().int().min(1).max(m).optional(),
  mode: z.enum(["auto", "claude-agent-sdk", "fallback"]).optional(),
};

export function pag<T>(
  c: Ctx,
  all: readonly T[],
  spec: string,
  def?: P.PaginationDefaults,
  ex?: Record<string, (a: T, b: T) => number>,
) {
  const [key = "items", fk = "", sk = ""] = spec.split("|");
  const [sKeys, fKeys] = [sk.split(" "), fk.split(" ")];
  const g = (x: T, k: string) => (x as Record<string, unknown>)[k];
  const s = (u: unknown) => (Array.isArray(u) ? u.join(" ") : String(u ?? ""));
  const sorters = {
    ...ex,
    ...Object.fromEntries(
      sKeys.map((k) => [
        k,
        (a: T, b: T) => s(g(a, k)).localeCompare(s(g(b, k))),
      ]),
    ),
  };
  const filterText = (x: T) => fKeys.map((k) => s(g(x, k))).join(" ");
  const q = pq(c, { sortBy: sKeys[0], ...def });
  const { items, pagination } = P.paginateItems(all, q, {
    filterText,
    sorters,
    defaultSortBy: sKeys[0],
  });
  return { [key]: items, pagination };
}

export async function parseBody<T>(c: Ctx, s: z.ZodType<T>, opt = false) {
  let raw: unknown;
  try {
    const t = opt ? await c.req.raw.text() : "";
    raw = opt ? (t.trim() ? JSON.parse(t) : {}) : await c.req.raw.json();
  } catch {
    throw badRequest("Request body must be valid JSON.");
  }
  return s.parse(opt ? (raw ?? {}) : raw);
}

export function checkEtag(c: Ctx, etag: string): Response | null {
  c.header("ETag", etag);
  c.header("Cache-Control", "private, no-cache");
  const hit = matchesIfNoneMatch(c.req.header("if-none-match"), etag);
  return hit ? c.body(null, 304) : null;
}

function send(c: Ctx, res: unknown, opt: Opt | undefined, del: boolean) {
  if (res instanceof Response) return res;
  const [st, k]: [Status, string] = Array.isArray(opt)
    ? opt
    : typeof opt === "number"
      ? [opt, ""]
      : [200, opt ?? ""];
  const body =
    res === undefined && del ? { deleted: true } : k ? { [k]: res } : res;
  return c.json(body, st);
}

export function bind(r: Hono<{ Variables: A.AppVariables }>, pre = "") {
  const on = (m: M) => (path: string, fn: HFn, opt?: Opt) => {
    const [k1, k2] = [...(pre + path).matchAll(/:(\w+)/gu)].map(
      (x) => x[1] ?? "",
    );
    r[m](pre + path, async (c) => {
      const a = c.get("principal") ?? c.get("auth");
      const res = await fn(a, k1 ? p(c, k1) : "", k2 ? p(c, k2) : "", c);
      return send(c, res, opt, m === "delete");
    });
  };
  const onJ =
    (m: "post" | "patch" | "put", opt = false) =>
    <T>(path: string, s: z.ZodType<T>, fn: JFn<T>, so?: Opt) => {
      const h: HFn = async (a, p1, p2, c) =>
        fn(a, p1, await parseBody(c, s, opt), p2, c);
      on(m)(path, h, so);
    };
  return {
    g: on("get"),
    p: on("post"),
    d: on("delete"),
    pj: onJ("post"),
    oj: onJ("post", true),
    pa: onJ("patch"),
    pu: onJ("put"),
  };
}
