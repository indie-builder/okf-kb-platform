import { randomUUID } from "node:crypto";
import { type Context, Hono } from "hono";
import type { z } from "zod";
import { matchesIfNoneMatch } from "../lib/cache.js";
import * as P from "../lib/pagination.js";
import * as A from "../services/auth.js";
import { badRequest } from "../services/errors.js";

export type Ctx = Context<{ Variables: A.AppVariables }>;
export type Actor = A.AuthPrincipal | A.AuthContext;

export const createRouter = () => new Hono<{ Variables: A.AppVariables }>();
export const principalOf = (c: Ctx): A.AuthPrincipal =>
  c.get("principal") ?? A.authContextToPrincipal(c.get("auth"));
export const uid = (len = 16) => randomUUID().replaceAll("-", "").slice(0, len);
export const shortId = (pre: string, len = 16) => `${pre}_${uid(len)}`;
export const compact = <T extends Record<string, unknown>>(o: T) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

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
  const q = P.parsePaginationQuery(c.req.url, { sortBy: sKeys[0], ...def });
  const { items, pagination } = P.paginateItems(all, q, {
    filterText,
    sorters,
    defaultSortBy: sKeys[0],
  });
  return { [key]: items, pagination };
}

export async function parseBody<T>(c: Ctx, s: z.ZodType<T>) {
  let raw: unknown;
  try {
    raw = await c.req.raw.json();
  } catch {
    throw badRequest("Request body must be valid JSON.");
  }
  return s.parse(raw);
}

export function checkEtag(c: Ctx, etag: string): Response | null {
  c.header("ETag", etag);
  c.header("Cache-Control", "private, no-cache");
  const hit = matchesIfNoneMatch(c.req.header("if-none-match"), etag);
  return hit ? c.body(null, 304) : null;
}
