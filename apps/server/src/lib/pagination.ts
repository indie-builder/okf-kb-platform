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

export function encodePaginationCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ o: offset }), "utf8").toString(
    "base64url",
  );
}

export function decodePaginationCursor(cursor: string): number {
  try {
    const raw = Buffer.from(cursor, "base64url").toString("utf8");
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "o" in parsed &&
      typeof parsed.o === "number" &&
      Number.isInteger(parsed.o) &&
      parsed.o >= 0
    ) {
      return parsed.o;
    }
  } catch {
    // Throw uniform badRequest below
  }
  throw badRequest("Invalid pagination cursor.");
}

export function parsePaginationQuery(
  urlOrParams: string | URLSearchParams,
  defaults: PaginationDefaults = {},
): ParsedPaginationQuery {
  const params =
    typeof urlOrParams === "string"
      ? new URL(urlOrParams).searchParams
      : urlOrParams;

  const defaultPageSize = defaults.pageSize ?? 20;
  const rawPage = params.get("page");
  const rawPageSize = params.get("pageSize");
  const rawLimit = params.get("limit");
  const rawOffset = params.get("offset");
  const rawCursor = params.get("cursor")?.trim() || undefined;
  const rawSortBy = params.get("sortBy")?.trim() || defaults.sortBy;
  const rawSortOrder = params.get("sortOrder")?.trim().toLowerCase();
  const q = params.get("q")?.trim() || undefined;

  const pageSizeSource = rawPageSize ?? rawLimit;
  const pageSize =
    pageSizeSource !== null
      ? parseBoundedInt(pageSizeSource, "pageSize", 1, 100)
      : defaultPageSize;

  let offset = 0;
  let page = 1;
  if (rawCursor) {
    offset = decodePaginationCursor(rawCursor);
    page = Math.floor(offset / pageSize) + 1;
  } else if (rawOffset !== null) {
    offset = parseBoundedInt(rawOffset, "offset", 0, 1_000_000);
    page = Math.floor(offset / pageSize) + 1;
  } else if (rawPage !== null) {
    page = parseBoundedInt(rawPage, "page", 1, 1_000_000);
    offset = (page - 1) * pageSize;
  }

  let sortOrder: SortOrder = defaults.sortOrder ?? "desc";
  if (rawSortOrder) {
    if (rawSortOrder !== "asc" && rawSortOrder !== "desc") {
      throw badRequest("Query parameter 'sortOrder' must be 'asc' or 'desc'.");
    }
    sortOrder = rawSortOrder;
  }

  return {
    page,
    pageSize,
    offset,
    ...(rawCursor ? { cursor: rawCursor } : {}),
    ...(rawSortBy ? { sortBy: rawSortBy } : {}),
    sortOrder,
    ...(q ? { q } : {}),
  };
}

export function buildPaginationMeta(
  total: number,
  offset: number,
  pageSize: number,
): PaginationMeta {
  const totalPages = total === 0 ? 0 : Math.ceil(total / pageSize);
  const page = Math.floor(offset / pageSize) + 1;
  const hasNext = offset + pageSize < total;
  const hasPrev = offset > 0;
  return {
    page,
    pageSize,
    total,
    totalPages,
    hasNext,
    hasPrev,
    nextCursor: hasNext ? encodePaginationCursor(offset + pageSize) : null,
  };
}

export interface PaginateItemsOptions<T> {
  filterText?: (item: T) => string;
  sorters?: Record<string, (left: T, right: T) => number>;
  defaultSortBy?: string;
}

export function paginateItems<T>(
  items: readonly T[],
  query: ParsedPaginationQuery,
  options: PaginateItemsOptions<T> = {},
): { items: T[]; pagination: PaginationMeta } {
  let working = [...items];

  if (query.q && options.filterText) {
    const needle = query.q.toLowerCase();
    working = working.filter((item) =>
      options.filterText?.(item).toLowerCase().includes(needle),
    );
  }

  const sortKey = query.sortBy ?? options.defaultSortBy;
  const sorter = sortKey ? options.sorters?.[sortKey] : undefined;
  if (sorter) {
    const dir = query.sortOrder === "asc" ? 1 : -1;
    working.sort((left, right) => sorter(left, right) * dir);
  }

  const total = working.length;
  const sliced = working.slice(query.offset, query.offset + query.pageSize);
  const pagination = buildPaginationMeta(total, query.offset, query.pageSize);

  return { items: sliced, pagination };
}

function parseBoundedInt(
  raw: string,
  name: string,
  min: number,
  max: number,
): number {
  if (!/^\d+$/u.test(raw.trim())) {
    throw badRequest(`Query parameter '${name}' must be an integer.`);
  }
  const value = Number(raw.trim());
  if (!Number.isInteger(value) || value < min || value > max) {
    throw badRequest(
      `Query parameter '${name}' must be an integer between ${min} and ${max}.`,
    );
  }
  return value;
}
