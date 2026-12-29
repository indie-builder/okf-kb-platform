import { badRequest } from "../services/errors.js";

export type SortOrder = "asc" | "desc";

export interface PaginationMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  hasNext: boolean;
  hasPrev: boolean;
  nextCursor: string | null;
}

export interface ParsedPaginationQuery {
  page: number;
  pageSize: number;
  offset: number;
  cursor?: string;
  sortBy?: string;
  sortOrder: SortOrder;
  q?: string;
}

export interface PaginationDefaults {
  pageSize?: number;
  sortOrder?: SortOrder;
  sortBy?: string;
}

export interface PaginateItemsOptions<T> {
  filterText?: (item: T) => string;
  sorters?: Record<string, (left: T, right: T) => number>;
  defaultSortBy?: string;
}

export const encodePaginationCursor = (offset: number) =>
  Buffer.from(JSON.stringify({ o: offset }), "utf8").toString("base64url");

export function decodePaginationCursor(cursor: string): number {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw badRequest("Invalid pagination cursor.");
  }
  const o =
    typeof parsed === "object" && parsed !== null && "o" in parsed
      ? parsed.o
      : null;
  if (typeof o === "number" && Number.isInteger(o) && o >= 0) return o;
  throw badRequest("Invalid pagination cursor.");
}

export function parsePaginationQuery(
  urlOrParams: string | URLSearchParams,
  defaults: PaginationDefaults = {},
): ParsedPaginationQuery {
  const p =
    typeof urlOrParams === "string"
      ? new URL(urlOrParams).searchParams
      : urlOrParams;
  const rawSize = p.get("pageSize") ?? p.get("limit");
  const pageSize =
    rawSize !== null
      ? parseBoundedInt(rawSize, "pageSize", 1, 100)
      : (defaults.pageSize ?? 20);
  const cursor = p.get("cursor")?.trim() || undefined;
  const rawOffset = p.get("offset");
  const rawPage = p.get("page");
  const sortBy = p.get("sortBy")?.trim() || defaults.sortBy;
  const rawOrder = p.get("sortOrder")?.trim().toLowerCase();
  const q = p.get("q")?.trim() || undefined;

  const offset = cursor
    ? decodePaginationCursor(cursor)
    : rawOffset !== null
      ? parseBoundedInt(rawOffset, "offset", 0, 1_000_000)
      : rawPage !== null
        ? (parseBoundedInt(rawPage, "page", 1, 1_000_000) - 1) * pageSize
        : 0;
  if (rawOrder && rawOrder !== "asc" && rawOrder !== "desc") {
    throw badRequest("Query parameter 'sortOrder' must be 'asc' or 'desc'.");
  }
  return {
    page: Math.floor(offset / pageSize) + 1,
    pageSize,
    offset,
    ...(cursor ? { cursor } : {}),
    ...(sortBy ? { sortBy } : {}),
    sortOrder:
      rawOrder === "asc" || rawOrder === "desc"
        ? rawOrder
        : (defaults.sortOrder ?? "desc"),
    ...(q ? { q } : {}),
  };
}

export function buildPaginationMeta(
  total: number,
  offset: number,
  pageSize: number,
): PaginationMeta {
  const hasNext = offset + pageSize < total;
  return {
    page: Math.floor(offset / pageSize) + 1,
    pageSize,
    total,
    totalPages: total === 0 ? 0 : Math.ceil(total / pageSize),
    hasNext,
    hasPrev: offset > 0,
    nextCursor: hasNext ? encodePaginationCursor(offset + pageSize) : null,
  };
}

export function paginateItems<T>(
  items: readonly T[],
  query: ParsedPaginationQuery,
  options: PaginateItemsOptions<T> = {},
): { items: T[]; pagination: PaginationMeta } {
  const needle = query.q && options.filterText ? query.q.toLowerCase() : null;
  const working = needle
    ? items.filter((i) =>
        options.filterText?.(i).toLowerCase().includes(needle),
      )
    : [...items];
  const sorter = options.sorters?.[query.sortBy ?? options.defaultSortBy ?? ""];
  if (sorter) {
    const dir = query.sortOrder === "asc" ? 1 : -1;
    working.sort((l, r) => sorter(l, r) * dir);
  }
  return {
    items: working.slice(query.offset, query.offset + query.pageSize),
    pagination: buildPaginationMeta(
      working.length,
      query.offset,
      query.pageSize,
    ),
  };
}

function parseBoundedInt(
  raw: string,
  name: string,
  min: number,
  max: number,
): number {
  const t = raw.trim();
  if (!/^\d+$/u.test(t)) {
    throw badRequest(`Query parameter '${name}' must be an integer.`);
  }
  const v = Number(t);
  if (!Number.isInteger(v) || v < min || v > max) {
    throw badRequest(
      `Query parameter '${name}' must be an integer between ${min} and ${max}.`,
    );
  }
  return v;
}
