import type {
  InferContractRouterInputs,
  InferContractRouterOutputs,
} from "@orpc/contract";
import type { HealthCheckStatus, ServerRole, StorageMode } from "./common.js";
import type { ClientContract } from "./contract/index.js";

export type { HealthCheckStatus };

export interface HealthResponse {
  status: string;
  runtime?: string;
  storageMode?: StorageMode;
  version?: string;
}

export interface HealthReadyResponse {
  status: "ok" | "degraded";
  runtime?: string;
  role?: ServerRole;
  storageMode?: StorageMode;
  version?: string;
  checks?: {
    database?: HealthCheckStatus;
    redis?: HealthCheckStatus;
    docreader?: HealthCheckStatus;
    objectStore?: HealthCheckStatus;
  };
}

export type WireHeaderMap = Readonly<
  Record<string, string | readonly string[] | undefined>
>;

export interface PaginationQueryInput {
  page?: number | string;
  pageSize?: number | string;
  limit?: number | string;
  offset?: number | string;
  cursor?: string;
  q?: string;
  sortBy?: string;
  sortOrder?: string;
}

const TRACEPARENT_RE = /^00-([0-9a-f]{32})-[0-9a-f]{16}-[0-9a-f]{2}$/iu;
const TRACE_ID_HEX_RE = /^[0-9a-f]{32}$/i;

const nonEmptyString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const firstHeaderValue = (
  value: string | readonly string[] | undefined,
): string | undefined => (typeof value === "string" ? value : value?.[0]);

const parseTraceparentTraceId = (value?: string | null): string | undefined => {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  return TRACEPARENT_RE.exec(trimmed)?.[1];
};

const toQueryScalar = (
  value: number | string | undefined,
  trim: boolean,
): string | undefined => {
  if (value === undefined) return undefined;
  if (!trim) return String(value);
  const trimmed = String(value).trim();
  return trimmed || undefined;
};

const toQueryString = (
  value: string | undefined,
  trim: boolean,
): string | undefined => {
  if (value === undefined) return undefined;
  if (!trim) return value;
  const trimmed = value.trim();
  return trimmed || undefined;
};

export function normalizeBaseUrl(serverUrl: string): string {
  return serverUrl.trim().replace(/\/+$/u, "");
}

export function readStandardHeader(
  headers: WireHeaderMap,
  name: string,
): string | undefined {
  const exact = firstHeaderValue(headers[name])?.trim();
  if (exact) return exact;
  const lower = name.toLowerCase();
  const lowerValue = firstHeaderValue(headers[lower])?.trim();
  if (lowerValue) return lowerValue;
  const matchedKey = Object.keys(headers).find(
    (key) => key.toLowerCase() === lower,
  );
  const matched = matchedKey
    ? firstHeaderValue(headers[matchedKey])?.trim()
    : undefined;
  return matched || undefined;
}

export function extractTraceparentTraceId(
  value?: string | null,
): string | undefined {
  const parts = value?.trim().split("-");
  return parts && parts.length >= 4 && TRACE_ID_HEX_RE.test(parts[1] ?? "")
    ? parts[1]
    : undefined;
}

export function extractTraceIdFromHeaders(headers: {
  get(name: string): string | null;
}): string | undefined {
  return (
    headers.get("x-trace-id")?.trim() ||
    parseTraceparentTraceId(headers.get("traceparent"))
  );
}

export function extractTraceIdFromStandardHeaders(
  headers: WireHeaderMap,
): string | undefined {
  return (
    readStandardHeader(headers, "x-trace-id") ||
    parseTraceparentTraceId(readStandardHeader(headers, "traceparent"))
  );
}

export function extractRequestIdFromStandardHeaders(
  headers: WireHeaderMap,
): string | undefined {
  return readStandardHeader(headers, "x-request-id");
}

export function extractErrorEnvelopeFields(payload: unknown): {
  isStandardEnvelope: boolean;
  message?: string;
  code?: string;
  requestId?: string;
  traceId?: string;
  details?: unknown;
} {
  const raw = nonEmptyString(payload);
  if (raw) return { isStandardEnvelope: false, message: raw };
  if (!isPlainRecord(payload)) return { isStandardEnvelope: false };
  const topRequestId = nonEmptyString(payload.requestId);
  const topTraceId = nonEmptyString(payload.traceId);
  if (isPlainRecord(payload.error)) {
    const nested = payload.error;
    const code = nonEmptyString(nested.code);
    const message = nonEmptyString(nested.message);
    const requestId = nonEmptyString(nested.requestId) ?? topRequestId;
    const traceId = nonEmptyString(nested.traceId) ?? topTraceId;
    return {
      isStandardEnvelope: Boolean(code && message),
      ...(message !== undefined ? { message } : {}),
      ...(code !== undefined ? { code } : {}),
      ...(requestId !== undefined ? { requestId } : {}),
      ...(traceId !== undefined ? { traceId } : {}),
      ...(nested.details !== undefined ? { details: nested.details } : {}),
    };
  }
  const message =
    nonEmptyString(payload.error) ?? nonEmptyString(payload.message);
  if (!message) return { isStandardEnvelope: false, details: payload };
  return {
    isStandardEnvelope: false,
    message,
    ...(topRequestId !== undefined ? { requestId: topRequestId } : {}),
    ...(topTraceId !== undefined ? { traceId: topTraceId } : {}),
  };
}

export function serializePaginationQuery(
  query: PaginationQueryInput | undefined,
  options: { trim: boolean; allowBothPageSizeAndLimit: boolean },
):
  | {
      page?: string;
      pageSize?: string;
      limit?: string;
      offset?: string;
      cursor?: string;
      q?: string;
      sortBy?: string;
      sortOrder?: string;
    }
  | undefined {
  if (!query) return undefined;
  const out: {
    page?: string;
    pageSize?: string;
    limit?: string;
    offset?: string;
    cursor?: string;
    q?: string;
    sortBy?: string;
    sortOrder?: string;
  } = {};
  const page = toQueryScalar(query.page, options.trim);
  if (page !== undefined) out.page = page;
  const pageSize = toQueryScalar(query.pageSize, options.trim);
  if (pageSize !== undefined) out.pageSize = pageSize;
  if (options.allowBothPageSizeAndLimit || query.pageSize === undefined) {
    const limit = toQueryScalar(query.limit, options.trim);
    if (limit !== undefined) out.limit = limit;
  }
  const offset = toQueryScalar(query.offset, options.trim);
  if (offset !== undefined) out.offset = offset;
  const cursor = toQueryString(query.cursor, options.trim);
  if (cursor !== undefined) out.cursor = cursor;
  const q = toQueryString(query.q, options.trim);
  if (q !== undefined) out.q = q;
  const sortBy = toQueryString(query.sortBy, options.trim);
  if (sortBy !== undefined) out.sortBy = sortBy;
  const sortOrder = toQueryString(query.sortOrder, options.trim);
  if (sortOrder !== undefined) out.sortOrder = sortOrder;
  return Object.keys(out).length ? out : undefined;
}

type ClientContractOutputs = InferContractRouterOutputs<ClientContract>;
type ClientContractInputs = InferContractRouterInputs<ClientContract>;

export type SetupResponse = ClientContractOutputs["auth"]["setup"];
export type LoginResponse = ClientContractOutputs["auth"]["login"];
export type RegisterResponse = ClientContractOutputs["auth"]["register"];
export type InvitationPreviewResponse =
  ClientContractOutputs["auth"]["inspectInvitation"];
export type AcceptInvitationResponse =
  ClientContractOutputs["auth"]["acceptInvitation"];
export type CreateInvitationResponse =
  ClientContractOutputs["workspaces"]["createInvitation"];
export type WorkspaceDetailResponse =
  ClientContractOutputs["workspaces"]["get"];
export type ChatSessionDetailResponse =
  ClientContractOutputs["chat"]["getSession"];
export type CreateKbFaqFromFeedbackInput =
  ClientContractInputs["kbs"]["createFaqFromFeedback"]["body"];
export type FactSweepInput =
  ClientContractInputs["kbs"]["runFactSweep"]["body"];
export type FactSweepResponse = Extract<
  ClientContractOutputs["kbs"]["runFactSweep"],
  { status: 200 }
>["body"];
export type FactSweepPlannedEdit = FactSweepResponse["restatements"][number];
export type FactSweepHistoricalRecord =
  FactSweepResponse["historicalPreserved"][number];
export type FactSweepCreatedProposal =
  FactSweepResponse["createdProposals"][number];
export type OkfLintReportResponse = Extract<
  ClientContractOutputs["cachedKbRead"]["lint"],
  { status: 200 }
>["body"];
export type OkfWantedPage = OkfLintReportResponse["wantedPages"][number];
export type KbReindexResult = ClientContractOutputs["kbs"]["reindex"];
export type AuditLog =
  ClientContractOutputs["workspaces"]["listAuditLogs"]["logs"][number];
